import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { appendEngineEvent } from "../../src/graph/engine-state";
import { GraphRepository } from "../../src/graph/repository";
import { buildServer } from "../../src/http/server";
import { QuestionRepository } from "../../src/questions/repository";
import {
  QuestionRunner,
  type QuestionAnswerer,
} from "../../src/questions/runner";
import { RunRepository } from "../../src/runs/repository";
import type { NodeQuestion } from "@work-graph/contracts";
import { WorkflowMetadataRepository } from "../../src/workflow/repository";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let graph: GraphRepository;
let questions: QuestionRepository;
let nodeId: string;
let published: {
  type: string;
  node_id: string | null;
  run_id: number | null;
  payload: unknown;
}[];
let asked: string[];

/**
 * A model that answers instantly and records what it was shown, so the route's
 * behaviour is provable without spawning a CLI.
 */
function fakeAnswerer(
  answer: string | (() => Promise<string>),
): QuestionAnswerer {
  return {
    async answer({ question }) {
      asked.push(question.body);
      return {
        text: typeof answer === "string" ? answer : await answer(),
        usage: { input_tokens: 120, output_tokens: 8 },
      };
    },
  };
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-question-routes-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  questions = new QuestionRepository(database);
  asked = [];
  published = [];

  const runs = new RunRepository(database);
  const workflow = new WorkflowMetadataRepository(database);
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
    questionRunner: new QuestionRunner({
      graph,
      runs,
      workflow,
      questions,
      workspaceRoot: join(directory, "workspaces"),
      answerer: fakeAnswerer("The away rule is a client-side check."),
    }),
  });
  await app.ready();

  const board = await request("POST", "/api/boards", {
    name: "Questions",
    goal: "Ask beside the card",
    template: "scratch",
  });
  const boardId = (board.json() as { id: string }).id;
  const stage = graph.listStageColumns(boardId)[0];
  const node = await request("POST", "/api/nodes", {
    board_id: boardId,
    kind: "work",
    stage_node_id: stage?.id,
    title: "Review PROJ-489",
    body: "Review the epic.",
  });
  nodeId = (node.json() as { id: string }).id;

  // The card's own executor resolves the answerer, so the lane needs one even
  // though the fake model is what answers.
  const profile = await request("POST", "/api/provider-profiles", {
    platform: "claude",
    name: "Questions",
    models: [{ id: "sonnet" }],
    role_defaults: { worker: "sonnet", orchestrator: null, reviewer: null },
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
  });
  const profileId = (profile.json() as { id: string }).id;
  graph.updateWorkNode(nodeId, {
    executor_profile_id: profileId,
    executor_platform: "claude",
  });
});

afterEach(async () => {
  await app.close();
  closeDatabase(database);
  rmSync(directory, { recursive: true, force: true });
});

async function request(method: "GET" | "POST", url: string, body?: unknown) {
  const response = await app.inject({
    method,
    url,
    headers: {
      origin: "http://127.0.0.1:4318",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
  return {
    status: response.statusCode,
    json: () => response.json() as unknown,
  };
}

async function settled(id: string) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const question = questions.get(id);
    if (question !== null && question.status === "answered") return question;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return questions.get(id);
}

describe("attaching a file to a question", () => {
  it("writes the file down and keeps what it was on the row", async () => {
    const png = readFileSync(join(__dirname, "..", "fixtures", "pixel.png"));
    const asked_ = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "What is wrong in this screenshot?",
      attachments: [
        {
          name: "bug.png",
          media_type: "image/png",
          data_base64: png.toString("base64"),
        },
      ],
    });

    expect(asked_.status).toBe(202);
    const row = (asked_.json() as { question: NodeQuestion }).question;
    expect(row.attachments).toEqual([
      { name: "bug.png", media_type: "image/png", size_bytes: png.length },
    ]);
    // The bytes are on disk under the question, which is where the snapshot, and an
    // answerer that takes images, read them from.
    const settledRow = await settled(row.id);
    const stored = join(
      directory,
      "workspaces",
      "questions",
      row.id,
      "attachments",
      "bug.png",
    );
    expect(existsSync(stored)).toBe(true);
    expect(readFileSync(stored).equals(png)).toBe(true);
    expect(settledRow?.attachments).toHaveLength(1);
  });

  it("takes a screenshot larger than the engine's small JSON body limit", async () => {
    // Four six-megabyte images are legal, so the ask cannot be held to the 1 MiB
    // limit every other route uses: a phone screenshot is regularly two.
    const png = Buffer.alloc(2_000_000, 0x89);
    const asked_ = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "What does this screenshot show?",
      attachments: [
        {
          name: "screenshot.png",
          media_type: "image/png",
          data_base64: png.toString("base64"),
        },
      ],
    });

    expect(asked_.status).toBe(202);
    const row = (asked_.json() as { question: NodeQuestion }).question;
    expect(row.attachments[0]?.size_bytes).toBe(png.length);
  });

  it("refuses a file that is not an image the answerer can be shown", async () => {
    const refused = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "Here is some text.",
      attachments: [
        {
          name: "notes.pdf",
          media_type: "application/pdf",
          data_base64: "AAAA",
        },
      ],
    });

    expect(refused.status).toBe(400);
  });
});

describe("handing a question to a run", () => {
  it("records the question as a request, starts the run, and points at it", async () => {
    const asked_ = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "What is the pull request behind commit 9a716548c8?",
    });
    const questionId = (asked_.json() as { question: { id: string } }).question
      .id;
    const settledQuestion = await settled(questionId);
    expect(settledQuestion?.status).toBe("answered");

    const handed = await request(
      "POST",
      `/api/nodes/${nodeId}/questions/${questionId}/escalate`,
      {},
    );

    expect(handed.status).toBe(201);
    const body = handed.json() as {
      run: { id: number; node_id: string };
      question: { escalated_run_id: number | null };
    };
    expect(body.run.node_id).toBe(nodeId);
    expect(body.question.escalated_run_id).toBe(body.run.id);

    // A run reads the card's requests; a run started without one would not know
    // what it was started for. The panel then says where the answer went.
    const thread = await request("GET", `/api/nodes/${nodeId}/comments`);
    const comments = (thread.json() as { comments: { body: string }[] })
      .comments;
    expect(
      comments.some((comment) =>
        comment.body.includes("What is the pull request behind commit"),
      ),
    ).toBe(true);
    expect(questions.get(questionId)?.escalated_run_id).toBe(body.run.id);
  });

  it("starts no run when the hand-over cannot be recorded", async () => {
    // The hand-over is the link between the question and the run that answers it.
    // Committing the run and then failing to write the link leaves a question
    // pointing at nothing and a run nobody can tie back to it, so the link is
    // written inside the same transaction as the run and the comment.
    const asked_ = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "Which commit introduced the away rule?",
    });
    const questionId = (asked_.json() as { question: { id: string } }).question
      .id;
    expect((await settled(questionId))?.status).toBe("answered");
    const runsBefore = new RunRepository(database).listRuns(nodeId).length;

    const link = vi.spyOn(questions, "handedTo").mockImplementation(() => {
      throw new Error("the link could not be written");
    });
    const handed = await request(
      "POST",
      `/api/nodes/${nodeId}/questions/${questionId}/escalate`,
      {},
    );
    link.mockRestore();

    expect(handed.status).toBe(500);
    expect(new RunRepository(database).listRuns(nodeId)).toHaveLength(
      runsBefore,
    );
    const thread = await request("GET", `/api/nodes/${nodeId}/comments`);
    const comments = (thread.json() as { comments: { body: string }[] })
      .comments;
    expect(
      comments.some((comment) =>
        comment.body.includes("A question asked beside the card"),
      ),
    ).toBe(false);
  });

  it("leaves no comment behind when the hand-off cannot start a run", async () => {
    // The hand-off writes the question into the card's thread and then starts a
    // run. When the start is refused, the refusal must take the comment with it:
    // a card left holding a request for a run that does not exist reads as work
    // in flight that nobody is doing.
    const asked_ = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "Which commit introduced the away rule?",
    });
    const questionId = (asked_.json() as { question: { id: string } }).question
      .id;
    expect((await settled(questionId))?.status).toBe("answered");

    // A live run on the node is what makes the second start a refusal.
    const live = await request("POST", `/api/nodes/${nodeId}/runs`, {});
    expect(live.status).toBe(201);
    const before = (
      (await request("GET", `/api/nodes/${nodeId}/comments`)).json() as {
        comments: unknown[];
      }
    ).comments.length;

    const handed = await request(
      "POST",
      `/api/nodes/${nodeId}/questions/${questionId}/escalate`,
      {},
    );

    expect(handed.status).toBe(409);
    const after = (
      (await request("GET", `/api/nodes/${nodeId}/comments`)).json() as {
        comments: unknown[];
      }
    ).comments.length;
    expect(after).toBe(before);
    expect(questions.get(questionId)?.escalated_run_id).toBeNull();
  });

  it("refuses to hand over a question that is still being answered", async () => {
    // A row that is still open is the one state the hand-off must refuse: the
    // runner owns it, and a run started now would race the answer being written.
    const open = questions.create({
      node_id: nodeId,
      body: "Which file holds the away rule?",
    });

    const handed = await request(
      "POST",
      `/api/nodes/${nodeId}/questions/${open.id}/escalate`,
      {},
    );

    expect(handed.status).toBe(409);
    expect((handed.json() as { error: { code: string } }).error.code).toBe(
      "QUESTION_OPEN",
    );
  });
});

describe("asking a question beside a card", () => {
  it("accepts the question, answers it, and stores the answer with the row", async () => {
    const response = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "Does the away rule need a server check?",
    });

    expect(response.status).toBe(202);
    const created = (
      response.json() as { question: { id: string; status: string } }
    ).question;
    expect(created.status).toBe("queued");

    const answer = await settled(created.id);
    expect(answer?.status).toBe("answered");
    expect(answer?.answer).toBe("The away rule is a client-side check.");
    expect(answer?.usage).toEqual({ input_tokens: 120, output_tokens: 8 });
    expect(asked).toEqual(["Does the away rule need a server check?"]);
  });

  it("returns the row, not a blocking request, so a slow model cannot hold the connection", async () => {
    let release!: () => void;
    const blocked = new Promise<string>((resolve) => {
      release = () => resolve("Answered late.");
    });
    await app.close();
    const runs = new RunRepository(database);
    app = buildServer({
      database,
      localToken: undefined,
      allowedOrigin: "http://127.0.0.1:4318",
      logger: false,
      questionRunner: new QuestionRunner({
        graph,
        runs,
        workflow: new WorkflowMetadataRepository(database),
        questions,
        workspaceRoot: join(directory, "workspaces"),
        answerer: fakeAnswerer(() => blocked),
      }),
    });
    await app.ready();

    const response = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "Still working?",
    });

    expect(response.status).toBe(202);
    expect(questions.list(nodeId)[0]?.status).not.toBe("answered");
    release();
    await settled(
      (response.json() as { question: { id: string } }).question.id,
    );
  });

  it("refuses a second question while one is open", async () => {
    // A model that has not answered yet: the second question is refused because
    // the first is still in flight, not because the card is busy elsewhere.
    let release!: () => void;
    const blocked = new Promise<string>((resolve) => {
      release = () => resolve("Answered.");
    });
    await app.close();
    app = buildServer({
      database,
      localToken: undefined,
      allowedOrigin: "http://127.0.0.1:4318",
      logger: false,
      questionRunner: new QuestionRunner({
        graph,
        runs: new RunRepository(database),
        workflow: new WorkflowMetadataRepository(database),
        questions,
        workspaceRoot: join(directory, "workspaces"),
        answerer: fakeAnswerer(() => blocked),
      }),
    });
    await app.ready();

    await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "First?",
    });

    const second = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "Second?",
    });

    expect(second.status).toBe(409);
    expect((second.json() as { error: { code: string } }).error.code).toBe(
      "QUESTION_OPEN",
    );
    release();
    await settled(questions.list(nodeId)[0]!.id);
  });

  it("refuses an empty question and one carrying a credential", async () => {
    const empty = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "   ",
    });
    const credential = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "use sk-abcdefghijklmnop for the import",
    });

    expect(empty.status).toBe(400);
    expect(credential.status).toBe(400);
    expect(questions.list(nodeId)).toEqual([]);
  });

  it("announces the answer on the board stream, and the row is what is read", async () => {
    // The panel folds this frame and then reads the row: the event carries the id
    // and the status, never the answer, so there is one copy of the text.
    const runner = new QuestionRunner({
      graph,
      runs: new RunRepository(database),
      workflow: new WorkflowMetadataRepository(database),
      questions,
      workspaceRoot: join(directory, "workspaces"),
      answerer: fakeAnswerer("A short answer."),
      notify: ({ boardId, nodeId, questionId, status }) => {
        const event = appendEngineEvent(
          new RunRepository(database),
          "question.settled",
          boardId,
          { question_id: questionId, status },
          nodeId,
        );
        published.push(event);
      },
    });
    await app.close();
    app = buildServer({
      database,
      localToken: undefined,
      allowedOrigin: "http://127.0.0.1:4318",
      logger: false,
      questionRunner: runner,
    });
    await app.ready();

    const response = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "Streamed?",
    });
    const id = (response.json() as { question: { id: string } }).question.id;
    await settled(id);

    expect(published).toHaveLength(1);
    expect(published[0]?.type).toBe("question.settled");
    expect(published[0]?.node_id).toBe(nodeId);
    expect(published[0]?.run_id).toBeNull();
    expect(published[0]?.payload).toEqual({
      question_id: id,
      status: "answered",
    });
  });

  it("stops a question even when no answer is in flight, so the card is usable again", async () => {
    // The row is what holds the card: an engine that has no controller for this
    // question — a restart, an answer that hung — must still be able to end it.
    const created = questions.create({ node_id: nodeId, body: "Still going?" });
    questions.markRunning(created.id, "hermes", "model-a");

    const response = await request(
      "POST",
      `/api/questions/${created.id}/cancel`,
      {
        body: {},
      },
    );

    expect(response.status).toBe(200);
    expect(
      (response.json() as { question: { status: string } }).question.status,
    ).toBe("cancelled");
    // The card can be asked again, which is the point of cancelling.
    expect(() =>
      questions.create({ node_id: nodeId, body: "Again?" }),
    ).not.toThrow();
  });

  it("keeps an answer answered when announcing it fails", async () => {
    // Announcing is bookkeeping. It runs after the row is written, so a failure
    // there must not relabel the answer or announce a second time.
    const reported: unknown[] = [];
    await app.close();
    const runs = new RunRepository(database);
    const announced: string[] = [];
    app = buildServer({
      database,
      localToken: undefined,
      allowedOrigin: "http://127.0.0.1:4318",
      logger: false,
      questionRunner: new QuestionRunner({
        graph,
        runs,
        workflow: new WorkflowMetadataRepository(database),
        questions,
        workspaceRoot: join(directory, "workspaces"),
        answerer: fakeAnswerer("Answered anyway."),
        notify: ({ status }) => {
          announced.push(status);
          throw new Error("the stream is gone");
        },
        onError: (error) => reported.push(error),
      }),
    });
    await app.ready();

    const response = await request("POST", `/api/nodes/${nodeId}/questions`, {
      body: "Does the away rule need a server check?",
    });
    const id = (response.json() as { question: { id: string } }).question.id;
    const row = await settled(id);

    expect(row?.status).toBe("answered");
    expect(row?.answer).toBe("Answered anyway.");
    expect(row?.error).toBeNull();
    expect(announced).toEqual(["answered"]);
    expect(reported).toHaveLength(1);
  });

  it("lists what was asked, so the panel can read the thread of questions", async () => {
    await request("POST", `/api/nodes/${nodeId}/questions`, { body: "First?" });
    await settled(questions.list(nodeId)[0]!.id);

    const listed = await request("GET", `/api/nodes/${nodeId}/questions`);

    expect(listed.status).toBe(200);
    const rows = (listed.json() as { questions: { body: string }[] }).questions;
    expect(rows.map((row) => row.body)).toEqual(["First?"]);
  });
});
