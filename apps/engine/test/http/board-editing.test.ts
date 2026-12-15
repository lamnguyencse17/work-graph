import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as ids from "../support/ids";

import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { GraphRepository } from "../../src/graph/repository";
import { RunRepository } from "../../src/runs/repository";
import { buildServer } from "../../src/http/server";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let graph: GraphRepository;
let runs: RunRepository;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-board-editing-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  runs = new RunRepository(database);
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
  });
  await app.ready();
});

afterEach(async () => {
  await app.close();
  closeDatabase(database);
  rmSync(directory, { recursive: true, force: true });
});

async function request(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  url: string,
  body?: unknown,
) {
  const response = await app.inject({
    method,
    url,
    headers: {
      origin: "http://127.0.0.1:4318",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
  });
  return { status: response.statusCode, json: () => response.json() };
}

async function createBoard(
  template: "default" | "scratch",
  stages?: { name: string; workflow_state: string }[],
): Promise<string> {
  const response = await request("POST", "/api/boards", {
    name: "Editing",
    goal: "Build a workflow",
    template,
    ...(stages === undefined ? {} : { stages }),
  });
  expect(response.status).toBe(201);
  return (response.json() as { id: string }).id;
}

interface GraphBody {
  stage_nodes: {
    id: string;
    title: string;
    order: number;
    workflow_state: string;
    stage: {
      policy: { satisfying_states: string[]; allow_decompose: boolean | null };
    };
  }[];
  work_nodes: { id: string; title: string; stage_node_id: string | null }[];
}

async function readGraph(boardId: string): Promise<GraphBody> {
  const response = await request("GET", `/api/boards/${boardId}/graph`);
  expect(response.status).toBe(200);
  return response.json() as GraphBody;
}

async function createTask(boardId: string, stageId: string, title = "Task") {
  return request("POST", "/api/nodes", {
    board_id: boardId,
    kind: "work",
    stage_node_id: stageId,
    title,
  });
}

describe("board creation", () => {
  it("seeds the six template stages as nodes, in order, and no column table", async () => {
    const boardId = await createBoard("default");
    const graph = await readGraph(boardId);

    expect(graph.stage_nodes.map((stage) => stage.workflow_state)).toEqual([
      "triage",
      "ready",
      "running",
      "review",
      "done",
      "archived",
    ]);
    expect(graph.stage_nodes.map((stage) => stage.order)).toEqual([
      0, 1, 2, 3, 4, 5,
    ]);
    expect(
      database.sqlite
        .prepare(
          "select name from sqlite_master where type = 'table' and name = 'columns'",
        )
        .get(),
    ).toBeUndefined();
  });

  it("only offers transitions to stages the board creates", async () => {
    const boardId = await createBoard("default");
    const body = (
      await request("GET", `/api/boards/${boardId}/graph`)
    ).json() as {
      stage_nodes: {
        workflow_state: string;
        stage: { policy: { allowed_from: string[]; allowed_to: string[] } };
      }[];
    };
    const states = new Set(
      body.stage_nodes.map((stage) => stage.workflow_state),
    );

    for (const stage of body.stage_nodes) {
      for (const target of [
        ...stage.stage.policy.allowed_from,
        ...stage.stage.policy.allowed_to,
      ]) {
        expect(
          states.has(target),
          `${stage.workflow_state} offers ${target}, which the board does not create`,
        ).toBe(true);
      }
    }
  });

  it("seeds a single definition-of-done stage when the board starts from scratch", async () => {
    const boardId = await createBoard("scratch");
    const graph = await readGraph(boardId);

    expect(graph.stage_nodes).toHaveLength(1);
    const [done] = graph.stage_nodes;
    expect(done).toMatchObject({ title: "Done", workflow_state: "done" });
    expect(done!.stage.policy.satisfying_states).toEqual(["done"]);
  });

  it("uses the caller's stages, in the order given, for a scratch board", async () => {
    const boardId = await createBoard("scratch", [
      { name: "Triage", workflow_state: "triage" },
      { name: "Ship", workflow_state: "shipped" },
    ]);
    const graph = await readGraph(boardId);

    expect(graph.stage_nodes.map((stage) => stage.title)).toEqual([
      "Triage",
      "Ship",
    ]);
    expect(graph.stage_nodes.map((stage) => stage.order)).toEqual([0, 1]);
  });
});

describe("the board's own policy", () => {
  it("remembers the board's answer on splitting", async () => {
    const boardId = await createBoard("default");

    const patched = await request("PATCH", `/api/boards/${boardId}`, {
      allow_decompose: true,
    });
    expect(patched.status, JSON.stringify(patched.json())).toBe(200);

    // The write has to reach the row, not just the response: the lanes read this
    // value when they inherit, so a dropped column is a silent refusal.
    expect(
      (
        database.sqlite
          .prepare("select allow_decompose from boards where id = ?")
          .get(boardId) as { allow_decompose: number }
      ).allow_decompose,
    ).toBe(1);
    const graph = await readGraph(boardId);
    expect(graph.stage_nodes[0]!.stage.policy.allow_decompose).toBeNull();
  });
});

describe("deleting nodes", () => {
  it("deletes an empty stage", async () => {
    const boardId = await createBoard("scratch");
    const graph = await readGraph(boardId);
    const stageId = graph.stage_nodes[0]!.id;

    const response = await request("DELETE", `/api/nodes/${stageId}`);

    expect(response.status).toBe(204);
    expect(graph_after(boardId).stage_nodes).toHaveLength(0);
  });

  it("deletes a stage created through the API, whose creation is in the event log", async () => {
    const boardId = await createBoard("scratch");
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "stage",
      workflow_state: "triage",
      title: "Triage",
      stage: {
        description: "",
        guide_markdown: "New work lands here.",
        color_token: null,
        icon: null,
        policy: {},
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      },
    });
    expect(created.status).toBe(201);
    const stageId = (created.json() as { id: string }).id;

    const response = await request("DELETE", `/api/nodes/${stageId}`);

    // The creation event names this stage. Events are append-only, so the FK from events
    // to nodes is gone and the audit row outlives the stage it describes.
    expect(response.status).toBe(204);
    expect(
      graph_after(boardId).stage_nodes.map((stage) => stage.id),
    ).not.toContain(stageId);
  });

  it("refuses to delete a stage that holds tasks and names the count", async () => {
    const boardId = await createBoard("scratch");
    const stageId = (await readGraph(boardId)).stage_nodes[0]!.id;
    expect((await createTask(boardId, stageId)).status).toBe(201);

    const response = await request("DELETE", `/api/nodes/${stageId}`);

    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: {
        code: "STAGE_NOT_EMPTY",
        details: { stage_node_id: stageId, count: 1 },
      },
    });
    expect(graph_after(boardId).stage_nodes).toHaveLength(1);
  });

  it("archives a task rather than deleting the event that created it", async () => {
    const boardId = await createBoard("scratch");
    const stageId = (await readGraph(boardId)).stage_nodes[0]!.id;
    const created = await createTask(boardId, stageId, "Drop me");
    const nodeId = (created.json() as { id: string }).id;

    const response = await request("DELETE", `/api/nodes/${nodeId}`);

    // Events are append-only by trigger and the creation event references the node, so a
    // real delete cannot keep the trail. Archiving keeps both.
    expect(response.status, JSON.stringify(response.json())).toBe(200);
    expect(response.json()).toMatchObject({
      id: nodeId,
      workflow_state: "archived",
    });
    expect(graph_after(boardId).work_nodes).toHaveLength(1);
  });

  it("moves an archived card into the board's archived lane", async () => {
    const boardId = await createBoard("default");
    const before = await readGraph(boardId);
    const intake = before.stage_nodes[0]!;
    const archivedLane = before.stage_nodes.find(
      (stage) => stage.workflow_state === "archived",
    )!;
    const created = await createTask(boardId, intake.id, "Drop me from Intake");
    const nodeId = (created.json() as { id: string }).id;

    const response = await request("DELETE", `/api/nodes/${nodeId}`);
    expect(response.status, JSON.stringify(response.json())).toBe(200);

    // The board draws cards by their stage, so a card that keeps its old stage is
    // drawn in the old lane: the archive looked like it did nothing.
    const after = await readGraph(boardId);
    const card = after.work_nodes.find((node) => node.id === nodeId)!;
    expect(card.stage_node_id).toBe(archivedLane.id);
  });

  it("archives a task that has run instead of deleting its history", async () => {
    const boardId = await createBoard("scratch");
    const stageId = (await readGraph(boardId)).stage_nodes[0]!.id;
    const created = await createTask(boardId, stageId, "Ran once");
    const nodeId = (created.json() as { id: string }).id;
    insertRun(nodeId);

    const archived = await request("DELETE", `/api/nodes/${nodeId}`);
    expect(archived.status).toBe(200);
    expect(archived.json()).toMatchObject({
      id: nodeId,
      workflow_state: "archived",
    });
    expect(runs.listRuns(nodeId)).toHaveLength(1);
  });

  it("deletes a card for good, and no view ever shows it again", async () => {
    const boardId = await createBoard("default");
    const intake = (await readGraph(boardId)).stage_nodes[0]!;
    const created = await createTask(
      boardId,
      intake.id,
      "PROBE - never existed",
    );
    const nodeId = (created.json() as { id: string }).id;

    const purged = await request("POST", `/api/nodes/${nodeId}/purge`);
    expect(purged.status, JSON.stringify(purged.json())).toBe(200);
    expect(purged.json()).toMatchObject({ purged: true, node_id: nodeId });

    // Archiving is where finished work rests. A card that should never have existed
    // leaves every view instead: the board draws nothing, and its own route answers 404.
    const after = await readGraph(boardId);
    expect(after.work_nodes.find((node) => node.id === nodeId)).toBeUndefined();
    const read = await request("GET", `/api/nodes/${nodeId}`);
    expect(read.status).toBe(404);
  });

  it("keeps the run record of a deleted card, and refuses to delete one mid-run", async () => {
    const boardId = await createBoard("scratch");
    const stageId = (await readGraph(boardId)).stage_nodes[0]!.id;
    const created = await createTask(boardId, stageId, "Has a run");
    const nodeId = (created.json() as { id: string }).id;
    insertRun(nodeId);

    const refused = await request("POST", `/api/nodes/${nodeId}/purge`);
    expect(refused.status, JSON.stringify(refused.json())).toBe(409);
    expect(refused.json()).toMatchObject({ error: { code: "RUN_ACTIVE" } });

    const [queued] = runs.listRuns(nodeId);
    runs.updateRun({
      ...queued!,
      status: "cancelled",
      retryability: "non_retriable",
      retry_reason: "operator_cancelled",
      retry_actions: [{ action: "stop", enabled: true, disabled_reason: null }],
      ended_at: new Date().toISOString(),
    });
    const purged = await request("POST", `/api/nodes/${nodeId}/purge`);
    expect(purged.status, JSON.stringify(purged.json())).toBe(200);
    expect(purged.json()).toMatchObject({ purged: true, run_count: 1 });

    // The trail outlives the card: a run is a record of work that happened.
    expect(runs.listRuns(nodeId)).toHaveLength(1);
  });

  it("refuses to treat a lane as a card", async () => {
    const boardId = await createBoard("scratch");
    const stageId = (await readGraph(boardId)).stage_nodes[0]!.id;

    const response = await request("POST", `/api/nodes/${stageId}/purge`);
    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: "STAGE_NODE_NOT_PURGEABLE" },
    });
  });

  it("answers 404 for a node that does not exist", async () => {
    const response = await request("DELETE", "/api/nodes/n_missing");
    expect(response.status).toBe(404);
    expect(response.json()).toMatchObject({
      error: { code: "NODE_NOT_FOUND" },
    });
  });
});

describe("placing work", () => {
  it("creates interstitial work when no stage is named", async () => {
    const boardId = await createBoard("default");

    const response = await request("POST", "/api/nodes", {
      board_id: boardId,
      title: "Between lanes",
    });

    // Work the board owns and no lane holds still has to exist: the canvas inserts
    // it on a dependency, and a transition against it is the thing that is refused.
    expect(response.status).toBe(201);
    expect(response.json()).toMatchObject({
      title: "Between lanes",
      kind: "work",
      stage_node_id: null,
      workflow_state: "todo",
    });
  });

  it("refuses a work node naming another board's stage", async () => {
    const boardId = await createBoard("default");
    const otherBoardId = await createBoard("default");
    const foreignStage = (await readGraph(otherBoardId)).stage_nodes[0]!.id;

    const response = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: foreignStage,
      title: "Wrong board",
    });

    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: "STAGE_REQUIRED" },
    });
  });
});

function graph_after(boardId: string): GraphBody {
  const nodes = graph.listWorkNodes(boardId);
  return {
    stage_nodes: graph.listStageNodes(boardId).map((stage) => ({
      id: stage.id,
      title: stage.title,
      order: stage.order,
      workflow_state: stage.workflow_state,
      stage: {
        policy: {
          satisfying_states: stage.stage.policy.satisfying_states,
          allow_decompose: stage.stage.policy.allow_decompose,
        },
      },
    })),
    work_nodes: nodes.map((node) => ({
      id: node.id,
      title: node.title,
      stage_node_id: node.stage_node_id,
    })),
  };
}

function insertRun(nodeId: string): void {
  database.sqlite
    .prepare(
      "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      "pp_test",
      "hermes",
      "Test profile",
      JSON.stringify([{ id: "test-model" }]),
      JSON.stringify({
        worker: "test-model",
        orchestrator: null,
        reviewer: null,
      }),
      JSON.stringify({
        allowed_tools: [],
        denied_tools: [],
        filesystem_scope: "workspace",
        network_access: false,
      }),
      "2026-11-29T00:00:00.000Z",
      "2026-11-29T00:00:00.000Z",
    );
  runs.createRun({
    node_id: ids.nodeId(nodeId),
    platform: "hermes",
    model: "test-model",
    executor_profile_id: "pp_test",
    policy_version: 1,
    provider_session_id: null,
    role: "worker",
    status: "queued",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: null,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: null,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
  });
}
