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

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let graph: GraphRepository;
let nodeId: string;
let profileId: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-comments-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
  });
  await app.ready();

  const board = await request("POST", "/api/boards", {
    name: "Requests",
    goal: "Follow up on a card",
    template: "scratch",
  });
  const boardId = (board.json() as { id: string }).id;
  const stage = graph
    .listStageColumns(boardId)
    .find((column) => column.workflow_state === "todo");
  const node = await request("POST", "/api/nodes", {
    board_id: boardId,
    kind: "work",
    stage_node_id: stage?.id,
    title: "Review PROJ-489",
  });
  nodeId = (node.json() as { id: string }).id;

  const profile = await request("POST", "/api/provider-profiles", {
    platform: "claude",
    name: "Requests",
    models: [{ id: "sonnet" }],
    role_defaults: { worker: "sonnet", orchestrator: null, reviewer: null },
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    effort: "medium",
  });
  profileId = (profile.json() as { id: string }).id;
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
  return {
    status: response.statusCode,
    json: () => response.json() as unknown,
  };
}

describe("a card's requests", () => {
  it("keeps every request in the order it was written", async () => {
    await request("POST", `/api/nodes/${nodeId}/comments`, {
      body: "Add the draft comment to the review.",
    });
    await request("POST", `/api/nodes/${nodeId}/comments`, {
      body: "Also file the Jira key in the title.",
    });

    const listed = await request("GET", `/api/nodes/${nodeId}/comments`);
    const body = listed.json() as {
      comments: {
        body: string;
        author: string;
        read_by_run_id: number | null;
      }[];
    };
    // Appended, never rewritten: both survive, oldest first, and neither has been
    // read by a run yet.
    expect(body.comments.map((comment) => comment.body)).toEqual([
      "Add the draft comment to the review.",
      "Also file the Jira key in the title.",
    ]);
    expect(body.comments[0]?.author).toBe("human");
    expect(body.comments[0]?.read_by_run_id).toBeNull();
  });

  it("refuses a request that says nothing", async () => {
    const response = await request("POST", `/api/nodes/${nodeId}/comments`, {
      body: "   ",
    });
    expect(response.status).toBe(400);
  });

  it("refuses a request that carries a credential", async () => {
    const response = await request("POST", `/api/nodes/${nodeId}/comments`, {
      body: "use sk-ant-api03-AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    });
    expect(response.status).toBe(400);
  });

  it("keeps a request out of a card nobody will run again", async () => {
    // Archiving is the delete: a work node keeps its row and its history.
    const archived = await request("DELETE", `/api/nodes/${nodeId}`);
    expect(archived.status).toBe(200);
    const response = await request("POST", `/api/nodes/${nodeId}/comments`, {
      body: "one more thing",
    });
    // Archived cards take no work, so a request on one would sit unread forever.
    expect(response.status).toBe(409);
    expect((response.json() as { error: { code: string } }).error.code).toBe(
      "NODE_ARCHIVED",
    );
  });

  it("answers for a node that does not exist", async () => {
    const response = await request("GET", "/api/nodes/n_missing/comments");
    expect(response.status).toBe(404);
  });
});

function insertRun(id: number, status = "completed"): number {
  const now = new Date().toISOString();
  database.sqlite
    .prepare(
      `insert into runs (
        id, node_id, platform, model, executor_profile_id, policy_version, role,
        attempt, status, retryability, retry_reason, retry_actions_json,
        exit_reason, error_json, created_at, updated_at, ended_at
      ) values (?, ?, 'hermes', 'model-a', ?, 1, 'worker', 1, ?,
        'not_applicable', null, '[]', 'Completed.', null, ?, ?, ?)`,
    )
    .run(id, nodeId, profileId, status, now, now, now);
  return id;
}

describe("which run read a request", () => {
  it("records the first run that carried it, and stops repeating it", () => {
    const comments = new CommentRepository(database);
    const created = comments.create({
      node_id: nodeId,
      author: "human",
      body: "Use the template we agreed on.",
    });

    expect(comments.pending(nodeId).map((comment) => comment.id)).toEqual([
      created.id,
    ]);

    insertRun(7, "completed");
    comments.markRead([created.id], 7);
    // A second run must not be told again what the first one already carried.
    expect(comments.pending(nodeId)).toEqual([]);
    const listed = comments.list(nodeId);
    expect(listed[0]?.read_by_run_id).toBe(7);
    expect(listed[0]?.read_by_run_status).toBe("completed");

    // A retry of the same brief cannot move the read to another run.
    insertRun(9, "completed");
    comments.markRead([created.id], 9);
    expect(comments.list(nodeId)[0]?.read_by_run_id).toBe(7);
  });

  it("never quotes a run's own answer back to the next run", () => {
    // The thread carries both what a person asked and what a run concluded. Only
    // the first is a request: quoting the second would tell the next run to do
    // what the last one already did.
    const comments = new CommentRepository(database);
    const request = comments.create({
      node_id: nodeId,
      author: "human",
      body: "Add the draft comment beside the review.",
    });

    comments.recordRunSummary({
      node_id: nodeId,
      run_id: insertRun(11, "completed"),
      body: "Done: DRAFT-COMMENT-R3.txt sits beside the review.",
    });

    expect(comments.pending(nodeId).map((comment) => comment.id)).toEqual([
      request.id,
    ]);
    const summary = comments
      .list(nodeId)
      .find((comment) => comment.run_id !== null);
    expect(summary?.author).toBe("agent");
    expect(summary?.run_id).toBe(11);
  });

  it("writes one entry per run, however many times settlement runs", () => {
    const comments = new CommentRepository(database);
    const first = comments.recordRunSummary({
      node_id: nodeId,
      run_id: insertRun(12, "completed"),
      body: "The review is filed.",
    });
    const second = comments.recordRunSummary({
      node_id: nodeId,
      run_id: 12,
      body: "The review is filed.",
    });

    expect(second?.id).toBe(first?.id);
    expect(
      comments.list(nodeId).filter((comment) => comment.run_id === 12),
    ).toHaveLength(1);
  });

  it("hands the request back when the run that read it was cancelled", () => {
    // A run compiles its brief, then dies before concluding anything. The request
    // was never acted on, so the next run has to be able to pick it up.
    const comments = new CommentRepository(database);
    const created = comments.create({
      node_id: nodeId,
      author: "human",
      body: "Leave the .err files out of the artifacts.",
    });

    insertRun(14, "cancelled");
    comments.markRead([created.id], 14);
    expect(comments.pending(nodeId).map((comment) => comment.id)).toEqual([
      created.id,
    ]);
    expect(comments.list(nodeId)[0]?.read_by_run_status).toBe("cancelled");

    // The retry reads it again and takes the read over, so the thread says which
    // attempt actually concluded with the request.
    insertRun(15, "completed");
    comments.markRead([created.id], 15);
    const listed = comments.list(nodeId)[0];
    expect(listed?.read_by_run_id).toBe(15);
    expect(listed?.read_by_run_status).toBe("completed");
    expect(comments.pending(nodeId)).toEqual([]);
  });

  it("holds a request still in flight for the run carrying it", () => {
    const comments = new CommentRepository(database);
    const created = comments.create({
      node_id: nodeId,
      author: "human",
      body: "Add the Jira key to the title.",
    });

    insertRun(20, "running");
    comments.markRead([created.id], 20);
    // The live run is carrying it right now: a second brief would duplicate the
    // request the operator already has in flight.
    expect(comments.pending(nodeId)).toEqual([]);
  });
});
