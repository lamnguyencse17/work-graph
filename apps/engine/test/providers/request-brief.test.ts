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
import { RunRepository } from "../../src/runs/repository";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let graph: GraphRepository;
let runs: RunRepository;
let comments: CommentRepository;
let nodeId: string;
let boardId: string;
let profileId: string;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-request-brief-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  runs = new RunRepository(database);
  comments = new CommentRepository(database);
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
  });
  await app.ready();

  const board = await request("POST", "/api/boards", {
    name: "Follow-ups",
    goal: "Carry a request into the next run",
    template: "scratch",
  });
  boardId = (board.json() as { id: string }).id;
  // The scratch template's only lane is Done; the card lives there so the brief
  // has a real column and a real policy to render.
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
    name: "Follow-ups",
    models: [{ id: "sonnet" }],
    role_defaults: { worker: "sonnet", orchestrator: null, reviewer: null },
    tool_permissions: {
      allowed_tools: ["file"],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    effort: "medium",
  });
  profileId = (profile.json() as { id: string }).id;

  const now = new Date().toISOString();
  database.sqlite
    .prepare(
      `insert into workspaces (id, board_id, node_id, path, status, created_at, updated_at)
       values ('ws_1', ?, ?, ?, 'active', ?, ?)`,
    )
    .run(boardId, nodeId, join(directory, "workspace"), now, now);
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

function insertRun(id: number, status: string): number {
  const now = new Date().toISOString();
  // A queued run has not ended; the contract refuses an end time on a live run.
  const endedAt = status === "queued" ? null : now;
  // An unsuccessful terminal run has to say why it may be retried; a cancelled
  // run is the operator's decision, so it is not retriable at all.
  const unsuccessful = status === "cancelled" || status === "failed";
  const retryability = unsuccessful ? "non_retriable" : "not_applicable";
  const retryReason = unsuccessful ? "operator_cancelled" : null;
  const retryActions = unsuccessful
    ? '[{"action":"stop","enabled":true,"disabled_reason":null}]'
    : "[]";
  const exitReason = unsuccessful ? "Cancelled." : "Completed.";
  database.sqlite
    .prepare(
      `insert into runs (
        id, node_id, platform, model, executor_profile_id, policy_version, role,
        attempt, status, retryability, retry_reason, retry_actions_json,
        exit_reason, error_json, created_at, updated_at, started_at, ended_at,
        workspace_id
      ) values (?, ?, 'claude', 'sonnet', ?, 1, 'worker', 1, ?, ?,
        ?, ?, ?, null, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      nodeId,
      profileId,
      status,
      retryability,
      retryReason,
      retryActions,
      exitReason,
      now,
      now,
      // A started run carries a start time; a queued one has not started.
      status === "queued" ? null : now,
      endedAt,
      // A run that started owns a workspace; a queued one has not been given one.
      status === "queued" ? null : "ws_1",
    );
  return id;
}

function briefFor(runId: number): string {
  const node = graph.getNode(nodeId)!;
  const run = runs.getRun(runId)!;
  const profile = graph
    .listProviderProfiles()
    .find((candidate) => candidate.id === profileId)!;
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

describe("a resumed session", () => {
  it("is sent only what changed since the brief it already holds", () => {
    insertRun(11, "completed");
    // A session id is what makes the next attempt a resume rather than a fresh
    // conversation, so the brief can leave out everything already in it.
    database.sqlite
      .prepare("update runs set provider_session_id = 'sess_1' where id = 11")
      .run();

    const brief = briefFor(11);

    expect(brief).toContain("# Workflow brief (continuation)");
    expect(brief).toContain("still applies");
    // The sections a resumed session already holds are the ones it stops paying
    // for; the safety sentence above is what replaces them.
    expect(brief).not.toContain("## Approval boundaries");
    expect(brief).not.toContain("## Workspace scope");
    expect(brief).not.toContain("## Column policy");
  });

  it("gives a fresh run the whole brief, because it holds nothing yet", () => {
    insertRun(12, "completed");

    const brief = briefFor(12);

    expect(brief).toContain("# Workflow brief\n");
    expect(brief).toContain("## Approval boundaries");
    expect(brief).toContain("## Workspace scope");
  });
});

describe("the reviewer the brief names", () => {
  it("names the resolved reviewer instead of leaving the worker to guess", async () => {
    // A worker arguing its case to nobody argues badly: it cannot know what the
    // reviewer will check. This used to be a hardcoded null.
    const reviewer = await request("POST", "/api/provider-profiles", {
      platform: "hermes",
      name: "Reviewers",
      models: [{ id: "review-model" }],
      role_defaults: {
        worker: null,
        orchestrator: null,
        reviewer: "review-model",
      },
      tool_permissions: {
        allowed_tools: ["file"],
        denied_tools: [],
        filesystem_scope: "workspace",
        network_access: false,
      },
      effort: "medium",
    });
    const reviewerId = (reviewer.json() as { id: string }).id;
    graph.updateWorkNode(nodeId, {
      reviewer_profile_id: reviewerId,
      review_required: true,
    });
    insertRun(9, "completed");

    const text = briefFor(9);

    expect(text).toContain(`Profile: ${reviewerId}`);
    expect(text).toContain("Platform: hermes");
    expect(text).toContain("Model: review-model");
  });

  it("says review is not required when the card has no reviewer", () => {
    insertRun(10, "completed");

    const text = briefFor(10);

    expect(text).toContain("## Reviewer\nStatus: not required");
  });
});

describe("a request reaching the run", () => {
  it("quotes the unread request, then never quotes it again", () => {
    const waiting = comments.create({
      node_id: nodeId,
      author: "human",
      body: "Include the draft comment in the review.",
    });
    // One live run per card, so the reader is a settled run and the newcomer is
    // the queued one that follows it.
    insertRun(1, "completed");

    const first = briefFor(1);
    expect(first).toContain("## Requests from the operator");
    expect(first).toContain("Include the draft comment in the review.");
    expect(comments.list(nodeId)[0]?.read_by_run_id).toBe(1);

    insertRun(2, "queued");
    const second = briefFor(2);
    // The second run is told nothing it already carries: repeating a request on
    // every run is how a thread turns into noise.
    expect(second).not.toContain("## Requests from the operator");
    expect(comments.list(nodeId)[0]?.read_by_run_id).toBe(1);
    expect(waiting.id).toBe(comments.list(nodeId)[0]?.id);
  });

  it("hands a hand-started run the conclusion of the last completed one", () => {
    insertRun(3, "completed");
    insertRun(4, "queued");

    // A run started from the Run button carries no retry or continuation link.
    // Without the fallback it would begin as if the card had never run.
    const text = briefFor(4);
    expect(text).toContain("## Prior run");
    expect(text).toContain("Run 3 (");
  });

  it("carries a request again when the run that read it was cancelled", () => {
    // A run compiles its brief, then stops before concluding anything. The
    // operator asked for something and nothing happened, so the next run is told.
    comments.create({
      node_id: nodeId,
      author: "human",
      body: "Drop the .err files from the artifacts.",
    });

    insertRun(5, "cancelled");
    const cancelled = briefFor(5);
    expect(cancelled).toContain("Drop the .err files from the artifacts.");
    expect(comments.list(nodeId)[0]?.read_by_run_status).toBe("cancelled");

    insertRun(6, "queued");
    const next = briefFor(6);
    expect(next).toContain("Drop the .err files from the artifacts.");
    // The read follows the attempt that can still act on it, so the thread does
    // not credit a run that produced nothing.
    expect(comments.list(nodeId)[0]?.read_by_run_id).toBe(6);
  });
});
