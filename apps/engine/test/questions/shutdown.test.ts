import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { GraphRepository } from "../../src/graph/repository";
import { buildServer } from "../../src/http/server";
import { QuestionRepository } from "../../src/questions/repository";
import { QuestionRunner } from "../../src/questions/runner";
import { RunRepository } from "../../src/runs/repository";
import { WorkflowMetadataRepository } from "../../src/workflow/repository";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let graph: GraphRepository;
let runs: RunRepository;
let questions: QuestionRepository;
let nodeId: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-shutdown-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  runs = new RunRepository(database);
  questions = new QuestionRepository(database);
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
  });
  await app.ready();

  const board = await request("POST", "/api/boards", {
    name: "Shutdown",
    goal: "Stop without stranding a question",
    template: "scratch",
  });
  const boardId = (board.json() as { id: string }).id;
  const stage = graph.listStageColumns(boardId)[0];
  // The card names its executor, so a question resolves one and reaches the
  // answerer this suite injects.
  const profile = await request("POST", "/api/provider-profiles", {
    platform: "claude",
    name: "Shutdown",
    models: [{ id: "sonnet" }],
    role_defaults: { worker: "sonnet", orchestrator: null, reviewer: null },
    tool_permissions: {
      allowed_tools: ["file"],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
  });
  const node = await request("POST", "/api/nodes", {
    board_id: boardId,
    kind: "work",
    stage_node_id: stage?.id,
    title: "Review PROJ-489",
    body: "Review the epic and file the findings.",
    executor_platform: "claude",
    executor_profile_id: (profile.json() as { id: string }).id,
  });
  nodeId = (node.json() as { id: string }).id;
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

function runnerWith(answer: (signal: AbortSignal) => Promise<string>) {
  return new QuestionRunner({
    graph,
    runs,
    workflow: new WorkflowMetadataRepository(database),
    questions,
    workspaceRoot: join(directory, "workspaces"),
    answerer: {
      answer: async ({ signal }) => ({
        text: await answer(signal),
        usage: null,
      }),
    },
  });
}

describe("stopping the engine with a question in flight", () => {
  it("waits for the answer in flight before the database is closed", async () => {
    // The row is written by the answer, so a shutdown that returns first closes
    // SQLite under a write that is still coming.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const runner = runnerWith(async () => {
      entered();
      await gate;
      return "The epic needs one more story.";
    });
    const node = graph.getNode(nodeId)!;
    const question = questions.create({
      node_id: nodeId,
      body: "Anything else?",
    });
    runner.start(node, question);
    await started;

    let stopped = false;
    const stopping = runner.stop().then(() => {
      stopped = true;
    });
    // The answer is still waiting on its provider, so the stop cannot have
    // finished: waiting is the whole point.
    await Promise.resolve();
    await Promise.resolve();
    expect(stopped).toBe(false);

    release();
    await stopping;

    expect(stopped).toBe(true);
    expect(questions.get(question.id)?.status).not.toBe("running");
    expect(questions.get(question.id)?.status).not.toBe("queued");
  });

  it("aborts an answer that never returns, so shutdown cannot hang", async () => {
    // A provider that stops answering must not keep the process alive: the
    // signal is the only thing that ends it.
    let sawAbort = false;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const runner = runnerWith(
      (signal) =>
        new Promise<string>((resolve) => {
          entered();
          signal.addEventListener("abort", () => {
            sawAbort = true;
            resolve("stopped");
          });
        }),
    );
    const node = graph.getNode(nodeId)!;
    const question = questions.create({
      node_id: nodeId,
      body: "Anything else?",
    });
    runner.start(node, question);
    await started;

    await runner.stop();

    expect(sawAbort).toBe(true);
    expect(questions.get(question.id)?.status).toBe("cancelled");
  });
});
