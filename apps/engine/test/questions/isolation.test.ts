import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { CommentRepository } from "../../src/comments/repository";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { GraphRepository } from "../../src/graph/repository";
import { buildServer } from "../../src/http/server";
import { compileProviderBrief } from "../../src/providers/shared/brief";
import { QuestionRepository } from "../../src/questions/repository";
import { QuestionRunner } from "../../src/questions/runner";
import { WorkflowMetadataRepository } from "../../src/workflow/repository";
import { RunRepository } from "../../src/runs/repository";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let graph: GraphRepository;
let runs: RunRepository;
let comments: CommentRepository;
let questions: QuestionRepository;
let nodeId: string;
let boardId: string;
let profileId: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-questions-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  runs = new RunRepository(database);
  comments = new CommentRepository(database);
  questions = new QuestionRepository(database);
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
  });
  await app.ready();

  const board = await request("POST", "/api/boards", {
    name: "Questions",
    goal: "Ask beside the card without changing it",
    template: "scratch",
  });
  boardId = (board.json() as { id: string }).id;
  const stage = graph.listStageColumns(boardId)[0];
  const node = await request("POST", "/api/nodes", {
    board_id: boardId,
    kind: "work",
    stage_node_id: stage?.id,
    title: "Review PROJ-489",
    body: "Review the epic and file the findings.",
  });
  nodeId = (node.json() as { id: string }).id;

  const profile = await request("POST", "/api/provider-profiles", {
    platform: "claude",
    name: "Questions",
    models: [{ id: "sonnet" }],
    role_defaults: { worker: "sonnet", orchestrator: null, reviewer: null },
    tool_permissions: {
      allowed_tools: ["file"],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
  });
  profileId = (profile.json() as { id: string }).id;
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

function insertRun(id: number): number {
  const now = new Date().toISOString();
  database.sqlite
    .prepare(
      `insert into runs (
        id, node_id, platform, model, executor_profile_id, policy_version, role,
        attempt, status, retryability, retry_reason, retry_actions_json,
        exit_reason, error_json, created_at, updated_at, started_at, ended_at,
        workspace_id
      ) values (?, ?, 'claude', 'sonnet', ?, 1, 'worker', 1, 'completed',
        'not_applicable', null, '[]', 'Completed.', null, ?, ?, ?, ?, ?)`,
    )
    .run(id, nodeId, profileId, now, now, now, now, "ws_1");
  return id;
}

function briefFor(runId: number): string {
  const node = graph.getNode(nodeId)!;
  const run = runs.getRun(runId)!;
  const profile = graph.listProviderProfiles().find((p) => p.id === profileId)!;
  return compileProviderBrief({
    graph,
    runs,
    comments,
    run,
    node,
    workspacePath: join(directory, "workspace"),
    executorProfile: profile,
    availableTools: ["file"],
    deniedTools: [],
  });
}

describe("the isolation guarantee", () => {
  it("keeps a question out of the brief a run is given", () => {
    // The whole reason for a separate table: there is no path from a question into
    // a brief, so the guarantee is shown by compiling a real brief while a question
    // exists and reading it.
    questions.create({
      node_id: nodeId,
      body: "SECRET-SIDE-QUESTION does the away rule need a server check?",
    });
    comments.create({
      node_id: nodeId,
      author: "human",
      body: "A request the run does carry.",
    });

    const brief = briefFor(insertRun(1));

    expect(brief).toContain("A request the run does carry.");
    expect(brief).not.toContain("SECRET-SIDE-QUESTION");
    expect(brief).not.toContain("## Questions");
  });

  it("adds no run row and no event when a question is asked", () => {
    insertRun(1);
    const runsBefore = runs.listRuns(nodeId).length;
    const eventsBefore = database.sqlite
      .prepare("select count(*) as count from events where node_id = ?")
      .get(nodeId) as { count: number };

    questions.create({
      node_id: nodeId,
      body: "Where does the away rule live?",
    });

    expect(runs.listRuns(nodeId)).toHaveLength(runsBefore);
    const eventsAfter = database.sqlite
      .prepare("select count(*) as count from events where node_id = ?")
      .get(nodeId) as { count: number };
    expect(eventsAfter.count).toBe(eventsBefore.count);
  });
});

describe("two questions do not collide on disk", () => {
  it("gives each question its own raw directory", () => {
    // The provider writes its brief and raw stream exclusively, so two questions in
    // one process must not share a directory — the second would fail to start.
    const runner = new QuestionRunner({
      graph,
      runs,
      workflow: new WorkflowMetadataRepository(database),
      questions,
      workspaceRoot: join(directory, "workspaces"),
      hermes: {
        binary: "hermes",
        profile: "default",
        toolsets: "file",
        maxTurns: 1,
        runBudgetSeconds: 5,
        rawRoot: join(directory, "provider-runs"),
      },
    });

    const first = runner.rawRootFor("q_one");
    const second = runner.rawRootFor("q_two");

    expect(first).not.toBe(second);
    expect(
      first.startsWith(join(directory, "provider-runs", "questions")),
    ).toBe(true);
  });
});

describe("one answer at a time", () => {
  it("refuses a second question while one is open, and allows one after an answer", () => {
    const first = questions.create({ node_id: nodeId, body: "First?" });

    expect(() =>
      questions.create({ node_id: nodeId, body: "Second?" }),
    ).toThrow(/still being answered/);

    questions.answered(first.id, { answer: "Because.", usage: null });
    const third = questions.create({ node_id: nodeId, body: "Third?" });

    expect(third.status).toBe("queued");
  });
});

describe("a question is settled once", () => {
  it("does not relabel an answer when a later write arrives", () => {
    const question = questions.create({ node_id: nodeId, body: "Which file?" });
    questions.answered(question.id, { answer: "R3.", usage: null });

    // The bookkeeping that follows an answer cannot turn it into a failure: the
    // guarded update matches nothing once the row has left queued/running.
    expect(
      questions.failed(question.id, {
        code: "QUESTION_FAILED",
        message: "announcement failed",
      }),
    ).toBeNull();

    const stored = questions.get(question.id)!;
    expect(stored.status).toBe("answered");
    expect(stored.answer).toBe("R3.");
    expect(stored.error).toBeNull();
  });

  it("releases the rows a stopped engine left open, so the card can be asked again", () => {
    const question = questions.create({
      node_id: nodeId,
      body: "Still there?",
    });
    questions.markRunning(question.id, "hermes", "model-a");

    // A crash leaves queued/running behind, and the partial unique index would
    // refuse every later question on that card forever.
    expect(questions.abandonOpen()).toEqual([question.id]);

    const stored = questions.get(question.id)!;
    expect(stored.status).toBe("failed");
    expect(stored.error).toMatchObject({ code: "QUESTION_ABANDONED" });
    const again = questions.create({ node_id: nodeId, body: "Again?" });
    expect(again.status).toBe("queued");
    // A sweep at the next boot releases that one too: an open row never survives
    // the engine that opened it.
    expect(questions.abandonOpen()).toEqual([again.id]);
    expect(questions.abandonOpen()).toEqual([]);
  });
});
