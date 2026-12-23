import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Writable } from "node:stream";
import {
  providerProfileSchema,
  type WorkNode,
  type ProviderProfile,
} from "@work-graph/contracts";
import type { FastifyInstance, LightMyRequestResponse } from "fastify";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { GraphRepository } from "../../src/graph/repository";
import { buildServer } from "../../src/http/server";
import { RunCommandRepository } from "../../src/runs/commands-repository";
import { CommentRepository } from "../../src/comments/repository";
import { DurableRunCommandService } from "../../src/runs/commands-service";
import { RunRepository } from "../../src/runs/repository";
import { DEFAULT_ENGINE_HOST, loadEngineConfig } from "../../src/server";
import { WorkflowMetadataRepository } from "../../src/workflow/repository";
import * as ids from "../support/ids";

const LOCAL_TOKEN = "local-http-test-token";
const ALLOWED_ORIGIN = "http://127.0.0.1:4318";
const AUTHORIZATION = { authorization: `Bearer ${LOCAL_TOKEN}` };

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;
let graph: GraphRepository;
let runs: RunRepository;
let workflow: WorkflowMetadataRepository;
let comments: CommentRepository;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-http-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(database);
  runs = new RunRepository(database);
  comments = new CommentRepository(database);
  workflow = new WorkflowMetadataRepository(database);
  app = buildServer({
    database,
    localToken: LOCAL_TOKEN,
    allowedOrigin: ALLOWED_ORIGIN,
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
  options: {
    payload?: Record<string, unknown>;
    headers?: Record<string, string>;
    authorize?: boolean;
  } = {},
): Promise<LightMyRequestResponse> {
  return await app.inject({
    method,
    url,
    headers: {
      ...(options.authorize === false ? {} : AUTHORIZATION),
      ...options.headers,
    },
    ...(options.payload === undefined ? {} : { payload: options.payload }),
  });
}

function expectError(
  response: Awaited<ReturnType<typeof request>>,
  status: number,
  code: string,
) {
  expect(response.statusCode).toBe(status);
  expect(response.json()).toEqual({
    error: {
      code,
      message: expect.any(String),
      details: expect.any(Object),
    },
  });
}

async function createBoard(name = "Board"): Promise<string> {
  const response = await request("POST", "/api/boards", {
    payload: { name, goal: "Ship the HTTP boundary." },
  });
  expect(response.statusCode).toBe(201);
  return response.json().id as string;
}

/** The default template names its stages deterministically. */
function stageIdForState(boardId: string, state: string): string {
  return `c_${boardId}_${state}`;
}

async function createNode(
  boardId: string,
  overrides: Record<string, unknown> = {},
): Promise<WorkNode> {
  const {
    workflow_state: requestedState,
    stage_node_id: requestedStage,
    ...rest
  } = overrides;
  const stageNodeId =
    (requestedStage as string | undefined) ??
    stageIdForState(
      boardId,
      typeof requestedState === "string" ? requestedState : "ready",
    );
  const response = await request("POST", "/api/nodes", {
    payload: {
      board_id: boardId,
      title: "Implement readiness",
      body: "Keep the graph deterministic.",
      acceptance_criteria: ["Ready nodes expose their blockers."],
      ...rest,
      stage_node_id: stageNodeId,
    },
  });
  expect(response.statusCode).toBe(201);
  return response.json() as WorkNode;
}

function makeProfile(): ProviderProfile {
  return providerProfileSchema.parse({
    id: "pp_hermes",
    platform: "hermes",
    name: "Hermes default",
    config: {},
    models: [{ id: "hermes-worker" }, { id: "hermes-reviewer" }],
    role_defaults: {
      worker: "hermes-worker",
      orchestrator: null,
      reviewer: "hermes-reviewer",
    },
    capabilities: { liveStreaming: true, sessionResume: true },
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    created_at: "2026-11-29T00:00:00.000Z",
    updated_at: "2026-11-29T00:00:00.000Z",
  });
}

function makeReviewerProfile(): ProviderProfile {
  return providerProfileSchema.parse({
    id: "pp_claude",
    platform: "claude",
    name: "Claude reviewer",
    config: {},
    models: [{ id: "claude-reviewer" }],
    role_defaults: {
      worker: null,
      orchestrator: null,
      reviewer: "claude-reviewer",
    },
    capabilities: { liveStreaming: true, sessionResume: true },
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    created_at: "2026-11-29T00:00:00.000Z",
    updated_at: "2026-11-29T00:00:00.000Z",
  });
}

function rowCount(table: "events" | "transitions"): number {
  return (
    database.sqlite.prepare(`select count(*) as count from ${table}`).get() as {
      count: number;
    }
  ).count;
}

function commandRowCount(): number {
  return (
    database.sqlite
      .prepare("select count(*) as count from run_commands")
      .get() as { count: number }
  ).count;
}

function commandEventPayloads(runId: number, type: string): unknown[] {
  return (
    database.sqlite
      .prepare(
        "select payload_json as payload from events where run_id = ? and type = ? order by id",
      )
      .all(runId, type) as Array<{ payload: string }>
  ).map((row) => JSON.parse(row.payload) as unknown);
}

/**
 * A run advertises mid-run input only when its pinned provider snapshot says
 * so; the snapshot fields must be written together.
 */
function grantMidRunInput(nodeId: string): void {
  const run = runs.listRuns(nodeId)[0]!;
  runs.updateRun({
    ...run,
    provider_version: "0.23.4",
    provider_profile: "default",
    provider_name: "provider-a",
    provider_capabilities: { tier: "tier2_stream_json", mid_run_input: true },
  });
}

async function seedExecutableNode(): Promise<{
  boardId: string;
  node: WorkNode;
}> {
  graph.createProviderProfile(makeProfile());
  const boardId = await createBoard("Execution board");
  const node = await createNode(boardId, {
    title: "Run the implementation",
    workflow_state: "running",
    executor_platform: "hermes",
    executor_profile_id: "pp_hermes",
    model_override: "hermes-worker",
  });
  return { boardId, node };
}

async function seedRunningNode(): Promise<{
  boardId: string;
  node: WorkNode;
  runId: number;
}> {
  graph.createProviderProfile(makeProfile());
  const boardId = await createBoard("Execution board");
  const node = await createNode(boardId, {
    title: "Run the implementation",
    workflow_state: "running",
    executor_platform: "hermes",
    executor_profile_id: "pp_hermes",
    model_override: "hermes-worker",
  });
  const now = new Date().toISOString();
  const workspace = workflow.createWorkspace({
    id: `w_${node.id}`,
    board_id: boardId,
    node_id: node.id,
    path: join(directory, "workspace"),
    status: "active",
    created_at: now,
    updated_at: now,
  });
  const run = runs.createRun({
    node_id: node.id,
    platform: "hermes",
    model: "hermes-worker",
    executor_profile_id: "pp_hermes",
    policy_version: 1,
    provider_session_id: null,
    role: "worker",
    status: "running",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: workspace.id,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: now,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
  });
  return { boardId, node: graph.getNode(node.id)!, runId: run.id };
}

describe("engine HTTP security and health", () => {
  it("serves health without authentication", async () => {
    const response = await request("GET", "/health", { authorize: false });

    expect(response.statusCode).toBe(200);
    // The body the desktop watchdog and the browser harness probe: `"ok"` and
    // nothing else is what the old route always said, so the fields it now adds
    // are asserted rather than the whole shape.
    expect(response.json()).toMatchObject({
      status: "ok",
      engine: "ready",
      version: "dev",
      database: { ok: true, error: null },
      supervisor: null,
      open_sse_streams: 0,
      stalled_runs: 0,
    });
    expect(response.json().active_runs).toBe(0);
    expect(typeof response.json().wal_bytes).toBe("number");
  });

  it("keeps health public even when a bad token is supplied", async () => {
    const response = await request("GET", "/health", {
      headers: { authorization: "Bearer wrong" },
    });

    expect(response.statusCode).toBe(200);
  });

  it.each([
    ["missing", undefined, "AUTH_REQUIRED"],
    ["bad", "Bearer wrong", "AUTH_INVALID"],
  ])("rejects a %s token on API routes", async (_label, token, code) => {
    const response = await request("GET", "/api/boards", {
      authorize: false,
      headers: token === undefined ? {} : { authorization: token },
    });

    expectError(response, 401, code);
  });

  it("never writes the supplied token to request logs", async () => {
    await app.close();
    const logChunks: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        logChunks.push(chunk.toString());
        callback();
      },
    });
    app = buildServer({
      database,
      localToken: LOCAL_TOKEN,
      allowedOrigin: ALLOWED_ORIGIN,
      logger: { level: "info", stream },
    });
    await app.ready();

    const response = await request("GET", "/api/boards", {
      headers: { authorization: `Bearer ${LOCAL_TOKEN}-wrong` },
    });

    expect(response.statusCode).toBe(401);
    expect(response.body).not.toContain(LOCAL_TOKEN);
    expect(logChunks.join("")).not.toContain(LOCAL_TOKEN);
  });

  it("rejects encoded API paths without authentication", async () => {
    for (const path of ["/%61pi/boards", "/%61pi/events?board_id=b_1"]) {
      const response = await request("GET", path, { authorize: false });
      expectError(response, 401, "AUTH_REQUIRED");
    }
  });

  it("rejects encoded mutation paths with a disallowed Origin", async () => {
    const response = await request("POST", "/%61pi/boards", {
      payload: { name: "Rejected", goal: "" },
      headers: { origin: "https://example.invalid" },
    });

    expectError(response, 403, "ORIGIN_REJECTED");
    expect(graph.listBoards()).toEqual([]);
  });

  it("rejects a mutating request with a disallowed Origin", async () => {
    const response = await request("POST", "/api/boards", {
      payload: { name: "Rejected", goal: "" },
      headers: { origin: "https://example.invalid" },
    });

    expectError(response, 403, "ORIGIN_REJECTED");
    expect(graph.listBoards()).toEqual([]);
  });

  it("rejects a cross-origin mutation even when no token is configured", async () => {
    // A token is optional for a loopback, single-user engine. The Origin check is
    // not: without it any page the person has open could POST to this engine, and
    // the engine would execute it with full authority.
    const tokenless = buildServer({
      database,
      localToken: undefined,
      allowedOrigin: ALLOWED_ORIGIN,
      logger: false,
    });
    await tokenless.ready();
    try {
      const response = await tokenless.inject({
        method: "POST",
        url: "/api/boards",
        headers: { origin: "https://example.invalid" },
        payload: { name: "Cross-origin", goal: "" },
      });

      expect(response.statusCode).toBe(403);
      expect(response.json()).toMatchObject({
        error: { code: "ORIGIN_REJECTED" },
      });
      expect(graph.listBoards()).toEqual([]);
    } finally {
      await tokenless.close();
    }
  });

  it("defaults engine configuration to loopback", () => {
    expect(
      loadEngineConfig({
        LOCAL_TOKEN: LOCAL_TOKEN,
        WORK_GRAPH_ENGINE_PORT: "4317",
        WORK_GRAPH_WEB_PORT: "4318",
      }),
    ).toMatchObject({
      host: DEFAULT_ENGINE_HOST,
      port: 4317,
      localToken: LOCAL_TOKEN,
      allowedOrigin: ALLOWED_ORIGIN,
    });
    expect(DEFAULT_ENGINE_HOST).toBe("127.0.0.1");
  });

  it("keeps Hermes execution disabled by default", () => {
    const config = loadEngineConfig({ LOCAL_TOKEN: LOCAL_TOKEN });

    expect(config.hermes).toBeUndefined();
  });

  it("loads bounded Hermes execution only when explicitly enabled", () => {
    const config = loadEngineConfig({
      LOCAL_TOKEN: LOCAL_TOKEN,
      WORK_GRAPH_HERMES_ENABLED: "1",
      WORK_GRAPH_HERMES_BINARY: "/opt/hermes",
      WORK_GRAPH_HERMES_PROFILE: "worker",
      WORK_GRAPH_HERMES_TOOLSETS: "file",
      WORK_GRAPH_HERMES_MAX_TURNS: "2",
      WORK_GRAPH_HERMES_RUN_BUDGET_SECONDS: "120",
      WORK_GRAPH_HERMES_RAW_ROOT: "/tmp/work-graph-raw",
    });

    expect(config.hermes).toEqual({
      binary: "/opt/hermes",
      profile: "worker",
      toolsets: "file",
      maxTurns: 2,
      runBudgetSeconds: 120,
      // The engine resolves the root it was given, so the expectation spells the
      // same path through the same call rather than assuming a separator.
      rawRoot: resolve("/tmp/work-graph-raw"),
    });
  });

  it("rejects an unbounded Hermes turn configuration", () => {
    expect(
      () =>
        loadEngineConfig({
          LOCAL_TOKEN: LOCAL_TOKEN,
          WORK_GRAPH_HERMES_ENABLED: "1",
          WORK_GRAPH_HERMES_MAX_TURNS: "0",
        }),
      // The knob names itself: an operator reading the boot failure should not
      // have to guess which variable the engine rejected.
    ).toThrow(/WORK_GRAPH_HERMES_MAX_TURNS must be a positive integer/);
  });

  it("rejects a Hermes run budget that would overflow Node timers", () => {
    expect(() =>
      loadEngineConfig({
        LOCAL_TOKEN: LOCAL_TOKEN,
        WORK_GRAPH_HERMES_ENABLED: "1",
        WORK_GRAPH_HERMES_RUN_BUDGET_SECONDS: "2147484",
      }),
    ).toThrow(
      /WORK_GRAPH_HERMES_RUN_BUDGET_SECONDS must be a positive integer/,
    );
  });

  it("ignores a disabled adapter's variables", () => {
    // A stale variable for a provider this process does not run must not stop it
    // booting, and one adapter's knobs are all governed by its own switch.
    expect(() =>
      loadEngineConfig({
        LOCAL_TOKEN: LOCAL_TOKEN,
        WORK_GRAPH_CLAUDE_MAX_TURNS: "0",
        WORK_GRAPH_CLAUDE_MAX_BUDGET_USD: "not-a-number",
        WORK_GRAPH_HERMES_MAX_TURNS: "",
      }),
    ).not.toThrow();
  });

  it("starts without a token rather than refusing to launch", () => {
    // A single-user local engine: the operator who starts it is the operator who
    // uses it. The old contract made the app refuse to run until someone invented a
    // credential, which is a launch failure dressed as a security control.
    expect(loadEngineConfig({}).localToken).toBeUndefined();
  });

  it("keeps the token as a boundary when one is configured", () => {
    expect(loadEngineConfig({ LOCAL_TOKEN: "abc" }).localToken).toBe("abc");
    // An empty value is not a token, and must not be treated as one.
    expect(loadEngineConfig({ LOCAL_TOKEN: "" }).localToken).toBeUndefined();
  });
});

describe("engine HTTP boards and graph", () => {
  it("creates a board with the six default stages and lists it", async () => {
    const created = await request("POST", "/api/boards", {
      payload: { name: "Default", goal: "Build a local AI work system." },
      headers: { origin: ALLOWED_ORIGIN },
    });

    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      id: expect.stringMatching(/^b_/),
      name: "Default",
      goal: "Build a local AI work system.",
      latest_event_id: 0,
    });
    const stages = graph.listStageNodes(created.json().id);
    expect(stages.map((stage) => stage.workflow_state)).toEqual([
      "triage",
      "ready",
      "running",
      "review",
      "done",
      "archived",
    ]);
    expect(stages.map((stage) => stage.order)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(stages.map((stage) => stage.title)).toEqual([
      "Triage",
      "Ready",
      "Running",
      "Review",
      "Done",
      "Archived",
    ]);
    expect(
      database.sqlite
        .prepare(
          "select name from sqlite_master where type = 'table' and name = 'columns'",
        )
        .get(),
    ).toBeUndefined();

    const listed = await request("GET", "/api/boards");
    expect(listed.statusCode).toBe(200);
    expect(listed.json().boards).toEqual([created.json()]);
  });

  it("rejects an invalid board name with stable validation details", async () => {
    const response = await request("POST", "/api/boards", {
      payload: { name: " ", goal: "Build a local AI work system." },
    });

    expectError(response, 400, "VALIDATION_ERROR");
    expect(response.json().error.details.issues).toEqual([
      expect.objectContaining({ path: ["name"], message: expect.any(String) }),
    ]);
  });

  it("rejects an empty board goal at the boundary", async () => {
    const response = await request("POST", "/api/boards", {
      payload: { name: "Default", goal: " " },
    });

    expectError(response, 400, "VALIDATION_ERROR");
    expect(response.json().error.details.issues).toEqual([
      expect.objectContaining({ path: ["goal"], message: expect.any(String) }),
    ]);
  });

  it("queues an immutable executable run and publishes its policy snapshot", async () => {
    const { node } = await seedExecutableNode();

    const response = await request("POST", `/api/nodes/${node.id}/runs`, {
      payload: {},
    });

    expect(response.statusCode, response.body).toBe(201);
    const run = response.json().run as {
      id: number;
      status: string;
      attempt: number;
      platform: string;
      model: string;
      executor_profile_id: string;
    };
    expect(run).toMatchObject({
      status: "queued",
      attempt: 1,
      platform: "hermes",
      model: "hermes-worker",
      executor_profile_id: "pp_hermes",
    });
    const events = database.sqlite
      .prepare("select type, payload_json from events where run_id = ?")
      .all(run.id) as { type: string; payload_json: string }[];
    expect(events).toEqual([
      expect.objectContaining({
        type: "run.queued",
        payload_json: expect.stringContaining('"max_attempts":2'),
      }),
    ]);
  });

  it("rolls back run creation when the queued snapshot exceeds the event bound", async () => {
    const { node } = await seedExecutableNode();
    graph.updateWorkNode({
      ...node,
      retry_policy: {
        ...node.retry_policy,
        allowed_models: Array.from(
          { length: 600 },
          (_, index) => `${index}-${"x".repeat(180)}`,
        ),
      },
      updated_at: "2026-11-29T00:00:00.000Z",
    });

    const response = await request("POST", `/api/nodes/${node.id}/runs`, {
      payload: {},
    });

    expect(response.statusCode).toBe(400);
    expect(runs.listRuns(node.id)).toEqual([]);
  });

  it("starts a new attempt chain after a completed run", async () => {
    const { node } = await seedRunningNode();
    const run = runs.listRuns(node.id)[0]!;
    runs.updateRun({
      ...run,
      status: "completed",
      workspace_id: "w_previous",
      started_at: run.created_at,
      ended_at: run.created_at,
      exit_reason: "success",
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });

    const response = await request("POST", `/api/nodes/${node.id}/runs`, {
      payload: {},
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().run).toMatchObject({
      attempt: 1,
      retry_of_run_id: null,
    });
  });

  it("links a manual rerun to a failed attempt", async () => {
    const { node } = await seedRunningNode();
    const run = runs.listRuns(node.id)[0]!;
    runs.updateRun({
      ...run,
      provider_session_id: "session-previous",
      provider_version: "0.23.4",
      provider_profile: "default",
      provider_name: "provider-a",
      provider_capabilities: { tier: "tier2_stream_json", resume: true },
      status: "failed",
      workspace_id: "w_previous",
      started_at: run.created_at,
      ended_at: run.created_at,
      exit_reason: "provider_error",
      retryability: "retriable",
      retry_reason: "retry_same_configuration",
      error: {
        code: "provider_error",
        message: "Provider failed.",
        detail: null,
      },
      retry_actions: [
        {
          action: "retry_same",
          enabled: true,
          disabled_reason: null,
        },
      ],
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });

    const response = await request("POST", `/api/nodes/${node.id}/runs`, {
      payload: {},
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().run).toMatchObject({
      attempt: 2,
      retry_of_run_id: run.id,
      provider_session_id: "session-previous",
      provider_version: "0.23.4",
      provider_profile: "default",
      provider_name: "provider-a",
      provider_capabilities: { tier: "tier2_stream_json", resume: true },
    });
  });

  it("does not resume a provider session after the executor model changes", async () => {
    const { node } = await seedRunningNode();
    const run = runs.listRuns(node.id)[0]!;
    runs.updateRun({
      ...run,
      provider_session_id: "session-previous",
      provider_version: "0.23.4",
      provider_profile: "default",
      provider_name: "provider-a",
      provider_capabilities: { tier: "tier2_stream_json", resume: true },
      status: "failed",
      workspace_id: "w_previous",
      started_at: run.created_at,
      ended_at: run.created_at,
      exit_reason: "provider_error",
      retryability: "retriable",
      retry_reason: "retry_same_configuration",
      error: {
        code: "provider_error",
        message: "Provider failed.",
        detail: null,
      },
      retry_actions: [
        {
          action: "retry_same",
          enabled: true,
          disabled_reason: null,
        },
      ],
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });
    graph.updateWorkNode({
      ...node,
      model_override: "hermes-reviewer",
      updated_at: "2026-11-29T00:00:00.000Z",
    });

    const response = await request("POST", `/api/nodes/${node.id}/runs`, {
      payload: {},
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().run).toMatchObject({
      attempt: 2,
      retry_of_run_id: run.id,
      model: "hermes-reviewer",
      provider_session_id: null,
    });
    expect(response.json().run.provider_version).toBeUndefined();
    expect(response.json().run.provider_capabilities).toBeUndefined();
  });

  it("rejects a second run while the node already has an active run", async () => {
    const { node } = await seedRunningNode();

    const response = await request("POST", `/api/nodes/${node.id}/runs`, {
      payload: {},
    });

    expectError(response, 409, "ACTIVE_RUN_EXISTS");
  });

  it("reports runtime unavailability when cancellation has no supervisor", async () => {
    const { runId } = await seedRunningNode();

    const response = await request("POST", `/api/runs/${runId}/cancel`, {
      payload: {},
    });

    expectError(response, 409, "RUNTIME_UNAVAILABLE");
  });

  it("rejects extra fields in a cancellation request", async () => {
    const { runId } = await seedRunningNode();

    const response = await request("POST", `/api/runs/${runId}/cancel`, {
      payload: { unexpected: true },
    });

    expectError(response, 400, "VALIDATION_ERROR");
  });

  it("delegates cancellation to the configured supervisor", async () => {
    const { runId } = await seedRunningNode();
    const cancelRun = vi.fn(async () => true);
    await app.close();
    app = buildServer({
      database,
      localToken: LOCAL_TOKEN,
      allowedOrigin: ALLOWED_ORIGIN,
      logger: false,
      cancelRun,
    });
    await app.ready();

    const response = await request("POST", `/api/runs/${runId}/cancel`, {
      payload: {},
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ cancelled: true });
    expect(cancelRun).toHaveBeenCalledWith(runId);
  });

  it("accepts an answer while the run advertises no mid-run input", async () => {
    // A provider can block on a permission ask without accepting mid-run input:
    // the answer resolves the dialog, it does not edit a running turn.
    const { node, runId } = await seedRunningNode();
    workflow.createInteraction({
      id: ids.interactionId("i_command_answer_no_midrun"),
      node_id: node.id,
      run_id: runId,
      type: "question",
      status: "waiting",
      request: {
        title: "Approve the command",
        prompt: "Run the pending command?",
        options: [],
        context: {},
      },
      response: null,
      answered_at: null,
      approver_kind: null,
      approver_run_id: null,
      approver_node_id: null,
      stale_at: null,
      stale_reason: null,
      created_at: "2026-11-30T00:00:00.000Z",
    });

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "answer",
        idempotency_key: "answer_dialog_only",
        payload: {
          interaction_id: "i_command_answer_no_midrun",
          response: { approved: true, answer: null, note: null },
        },
      },
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().command).toMatchObject({ kind: "answer" });
  });

  it("returns the stored answer for an idempotent replay instead of a duplicate refusal", async () => {
    // A client that retries an answer after a timeout sends the same
    // `idempotency_key`. The duplicate fence must not read that retry as a second
    // answer for the same interaction, or the retry is refused with 409 and the
    // caller cannot tell a lost response from a rejected one.
    const { node, runId } = await seedRunningNode();
    workflow.createInteraction({
      id: ids.interactionId("i_answer_replay_once"),
      node_id: node.id,
      run_id: runId,
      type: "question",
      status: "waiting",
      request: {
        title: "Approve the command",
        prompt: "Run the pending command?",
        options: [],
        context: {},
      },
      response: null,
      answered_at: null,
      approver_kind: null,
      approver_run_id: null,
      approver_node_id: null,
      stale_at: null,
      stale_reason: null,
      created_at: "2026-11-30T00:00:00.000Z",
    });
    const payload = {
      kind: "answer",
      idempotency_key: "answer_replay_once",
      payload: {
        interaction_id: "i_answer_replay_once",
        response: { approved: true, answer: null, note: null },
      },
    };

    const first = await request("POST", `/api/runs/${runId}/commands`, {
      payload,
    });
    const replay = await request("POST", `/api/runs/${runId}/commands`, {
      payload,
    });

    expect(first.statusCode, first.body).toBe(201);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().command.id).toBe(first.json().command.id);
    expect(replay.json().event_id).toBeNull();
    expect(commandRowCount()).toBe(1);
  });

  it("accepts an answer for an expired interaction whose run has ended", async () => {
    // A dialog can expire while its run is still alive, and that answer is a
    // refusal. When the run has ended the answer is late but not wrong: it is the
    // input that continues the work, so the supervisor has to see it. Refusing it
    // here leaves `settleLateAnswers()` with nothing to settle.
    const { node, runId } = await seedRunningNode();
    workflow.createInteraction({
      id: ids.interactionId("i_answer_late_expired"),
      node_id: node.id,
      run_id: runId,
      type: "question",
      status: "expired",
      request: {
        title: "Approve the command",
        prompt: "Run the pending command?",
        options: [],
        context: {},
      },
      response: null,
      answered_at: null,
      approver_kind: null,
      approver_run_id: null,
      approver_node_id: null,
      stale_at: null,
      stale_reason: null,
      created_at: "2026-11-30T00:00:00.000Z",
    });
    const run = runs.listRuns(node.id)[0]!;
    runs.updateRun({
      ...run,
      status: "completed",
      ended_at: new Date(
        new Date(run.started_at ?? run.created_at).getTime() + 60_000,
      ).toISOString(),
    });

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "answer",
        idempotency_key: "answer_late_expired",
        payload: {
          interaction_id: "i_answer_late_expired",
          response: { approved: true, answer: null, note: null },
        },
      },
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().command).toMatchObject({
      kind: "answer",
      state: "accepted",
    });
  });

  it("still refuses an answer for an expired interaction on a live run", async () => {
    // The run is alive and its dialog is dead: taking the answer would apply it
    // to a turn that is no longer waiting on it.
    const { node, runId } = await seedRunningNode();
    workflow.createInteraction({
      id: ids.interactionId("i_answer_expired_live"),
      node_id: node.id,
      run_id: runId,
      type: "question",
      status: "expired",
      request: {
        title: "Approve the command",
        prompt: "Run the pending command?",
        options: [],
        context: {},
      },
      response: null,
      answered_at: null,
      approver_kind: null,
      approver_run_id: null,
      approver_node_id: null,
      stale_at: null,
      stale_reason: null,
      created_at: "2026-11-30T00:00:00.000Z",
    });

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "answer",
        idempotency_key: "answer_expired_live",
        payload: {
          interaction_id: "i_answer_expired_live",
          response: { approved: true, answer: null, note: null },
        },
      },
    });

    expectError(response, 409, "COMMAND_INTERACTION_MISMATCH");
    expect(commandRowCount()).toBe(0);
  });

  it("refuses mid-run input when the run does not advertise the capability", async () => {
    const { runId } = await seedRunningNode();

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "steer",
        idempotency_key: "steer_capability_off",
        payload: { message: "Use per-account limits." },
      },
    });

    expectError(response, 409, "COMMAND_UNSUPPORTED");
    expect(commandRowCount()).toBe(0);
  });

  it("accepts a steer command and records one acceptance event", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "steer",
        idempotency_key: "steer_accepted_once",
        payload: { message: "  Use per-account limits.  " },
      },
    });

    expect(response.statusCode, response.body).toBe(201);
    const body = response.json();
    expect(body.command).toMatchObject({
      run_id: runId,
      kind: "steer",
      payload: { message: "Use per-account limits." },
      state: "accepted",
    });
    expect(typeof body.event_id).toBe("number");
    expect(commandEventPayloads(runId, "run.command.accepted")).toEqual([
      { command_id: body.command.id, kind: "steer", state: "accepted" },
    ]);
    expect(commandRowCount()).toBe(1);
  });

  it("does not record a second acceptance event for an idempotent replay", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);
    const payload = {
      kind: "steer",
      idempotency_key: "steer_replay_once",
      payload: { message: "Stay on the failing test." },
    };

    const first = await request("POST", `/api/runs/${runId}/commands`, {
      payload,
    });
    const replay = await request("POST", `/api/runs/${runId}/commands`, {
      payload,
    });

    expect(first.statusCode, first.body).toBe(201);
    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().command.id).toBe(first.json().command.id);
    expect(replay.json().event_id).toBeNull();
    expect(commandEventPayloads(runId, "run.command.accepted")).toHaveLength(1);
    expect(commandRowCount()).toBe(1);
  });

  it("returns the stored command when a replay arrives after a restart", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);
    const payload = {
      kind: "steer",
      idempotency_key: "steer_survives_restart",
      payload: { message: "Keep the durable row." },
    };
    const first = await request("POST", `/api/runs/${runId}/commands`, {
      payload,
    });
    expect(first.statusCode, first.body).toBe(201);

    await app.close();
    app = buildServer({
      database,
      localToken: LOCAL_TOKEN,
      allowedOrigin: ALLOWED_ORIGIN,
      logger: false,
    });
    await app.ready();
    const replay = await request("POST", `/api/runs/${runId}/commands`, {
      payload,
    });

    expect(replay.statusCode, replay.body).toBe(200);
    expect(replay.json().command).toMatchObject({
      id: first.json().command.id,
      state: "accepted",
    });
    expect(replay.json().event_id).toBeNull();
    expect(commandEventPayloads(runId, "run.command.accepted")).toHaveLength(1);
  });

  it("refuses an unknown command kind", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: { kind: "pause", idempotency_key: "pause_01", payload: {} },
    });

    expectError(response, 409, "COMMAND_UNSUPPORTED");
    expect(commandRowCount()).toBe(0);
  });

  it("rejects a steer command without a message", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "steer",
        idempotency_key: "steer_invalid",
        payload: {},
      },
    });

    expectError(response, 400, "COMMAND_INVALID");
    expect(commandRowCount()).toBe(0);
  });

  it("returns not found for a command on an unknown run", async () => {
    const response = await request("POST", "/api/runs/99999/commands", {
      payload: {
        kind: "steer",
        idempotency_key: "steer_unknown_run",
        payload: { message: "Hello." },
      },
    });

    expectError(response, 404, "NOT_FOUND");
  });

  it("refuses a command for a run that already ended", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);
    const run = runs.getRun(runId)!;
    runs.updateRun({
      ...run,
      status: "completed",
      ended_at: run.started_at,
      exit_reason: "Completed.",
    });

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "steer",
        idempotency_key: "steer_terminal",
        payload: { message: "Too late." },
      },
    });

    expectError(response, 409, "COMMAND_RUN_TERMINAL");
    expect(commandRowCount()).toBe(0);
  });

  it("maps an interrupt to cancellation without recording a command", async () => {
    const { runId } = await seedRunningNode();
    const cancelRun = vi.fn(async () => true);
    await app.close();
    app = buildServer({
      database,
      localToken: LOCAL_TOKEN,
      allowedOrigin: ALLOWED_ORIGIN,
      logger: false,
      cancelRun,
    });
    await app.ready();

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: { kind: "interrupt", idempotency_key: "stop_01", payload: {} },
    });

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toEqual({ accepted: true, cancelled: true });
    expect(cancelRun).toHaveBeenCalledWith(runId);
    expect(commandRowCount()).toBe(0);
    expect(commandEventPayloads(runId, "run.command.accepted")).toEqual([]);
  });

  it("does not report an interrupt as cancelled when cancellation is refused", async () => {
    const { runId } = await seedRunningNode();
    await app.close();
    app = buildServer({
      database,
      localToken: LOCAL_TOKEN,
      allowedOrigin: ALLOWED_ORIGIN,
      logger: false,
      cancelRun: async () => false,
    });
    await app.ready();

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: { kind: "interrupt", idempotency_key: "stop_02", payload: {} },
    });

    expectError(response, 409, "RUN_NOT_CANCELLABLE");
    expect(commandRowCount()).toBe(0);
  });

  it("reports runtime unavailability for an interrupt without a supervisor", async () => {
    const { runId } = await seedRunningNode();

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: { kind: "interrupt", idempotency_key: "stop_03", payload: {} },
    });

    expectError(response, 409, "RUNTIME_UNAVAILABLE");
    expect(commandRowCount()).toBe(0);
  });

  it("accepts an answer bound to a waiting interaction on the same run", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);
    workflow.createInteraction({
      id: ids.interactionId("i_command_answer"),
      node_id: node.id,
      run_id: runId,
      type: "question",
      status: "waiting",
      request: {
        title: "Choose a database",
        prompt: "Should workflow metadata live in SQLite?",
        options: [],
        context: {},
      },
      response: null,
      answered_at: null,
      approver_kind: null,
      approver_run_id: null,
      approver_node_id: null,
      stale_at: null,
      stale_reason: null,
      created_at: "2026-11-30T00:00:00.000Z",
    });

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "answer",
        idempotency_key: "answer_waiting",
        payload: {
          interaction_id: "i_command_answer",
          response: { answer: "sqlite" },
        },
      },
    });

    expect(response.statusCode, response.body).toBe(201);
    expect(response.json().command).toMatchObject({
      kind: "answer",
      state: "accepted",
      payload: { interaction_id: "i_command_answer" },
    });
  });

  it("lists a run's durable commands", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);
    const accepted = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "steer",
        idempotency_key: "steer_listed",
        payload: { message: "Show the command." },
      },
    });
    expect(accepted.statusCode, accepted.body).toBe(201);

    const listed = await request("GET", `/api/runs/${runId}/commands`);

    expect(listed.statusCode, listed.body).toBe(200);
    expect(listed.json().commands).toEqual([
      expect.objectContaining({
        id: accepted.json().command.id,
        state: "accepted",
      }),
    ]);
  });

  it("returns not found when listing commands for an unknown run", async () => {
    const response = await request("GET", "/api/runs/99999/commands");

    expectError(response, 404, "NOT_FOUND");
  });

  it("rejects a command body without a kind", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: { idempotency_key: "no_kind", payload: {} },
    });

    expectError(response, 400, "VALIDATION_ERROR");
    expect(commandRowCount()).toBe(0);
  });

  it("returns not found for a body without a kind on an unknown run", async () => {
    const response = await request("POST", "/api/runs/99999/commands", {
      payload: { payload: {} },
    });

    expectError(response, 404, "NOT_FOUND");
  });

  it("refuses an answer whose interaction is no longer waiting", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);
    workflow.createInteraction({
      id: ids.interactionId("i_command_answered"),
      node_id: node.id,
      run_id: runId,
      type: "question",
      status: "answered",
      request: {
        title: "Choose a database",
        prompt: "Should workflow metadata live in SQLite?",
        options: [],
        context: {},
      },
      response: {
        answer: "sqlite",
        approved: null,
        note: null,
        responded_by: "human_local",
      },
      answered_at: "2026-11-30T00:00:01.000Z",
      approver_kind: null,
      approver_run_id: null,
      approver_node_id: null,
      stale_at: null,
      stale_reason: null,
      created_at: "2026-11-30T00:00:00.000Z",
    });

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "answer",
        idempotency_key: "answer_stale",
        payload: {
          interaction_id: "i_command_answered",
          response: { answer: "postgres" },
        },
      },
    });

    expectError(response, 409, "COMMAND_INTERACTION_MISMATCH");
    expect(commandRowCount()).toBe(0);
  });

  it("refuses a second pending answer for the same interaction", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);
    workflow.createInteraction({
      id: ids.interactionId("i_command_duplicate_answer"),
      node_id: node.id,
      run_id: runId,
      type: "question",
      status: "waiting",
      request: {
        title: "Choose a database",
        prompt: "Should workflow metadata live in SQLite?",
        options: [],
        context: {},
      },
      response: null,
      answered_at: null,
      approver_kind: null,
      approver_run_id: null,
      approver_node_id: null,
      stale_at: null,
      stale_reason: null,
      created_at: "2026-11-30T00:00:00.000Z",
    });
    const answer = (idempotencyKey: string) => ({
      kind: "answer",
      idempotency_key: idempotencyKey,
      payload: {
        interaction_id: "i_command_duplicate_answer",
        response: { answer: "sqlite" },
      },
    });

    const first = await request("POST", `/api/runs/${runId}/commands`, {
      payload: answer("answer_first"),
    });
    const second = await request("POST", `/api/runs/${runId}/commands`, {
      payload: answer("answer_second"),
    });

    expect(first.statusCode, first.body).toBe(201);
    expectError(second, 409, "COMMAND_INTERACTION_MISMATCH");
    expect(commandRowCount()).toBe(1);
  });

  it("refuses another answer after the first was applied", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);
    workflow.createInteraction({
      id: ids.interactionId("i_command_applied_answer"),
      node_id: node.id,
      run_id: runId,
      type: "question",
      status: "waiting",
      request: {
        title: "Choose a database",
        prompt: "Should workflow metadata live in SQLite?",
        options: [],
        context: {},
      },
      response: null,
      answered_at: null,
      approver_kind: null,
      approver_run_id: null,
      approver_node_id: null,
      stale_at: null,
      stale_reason: null,
      created_at: "2026-11-30T00:00:00.000Z",
    });
    const answer = (idempotencyKey: string) => ({
      kind: "answer",
      idempotency_key: idempotencyKey,
      payload: {
        interaction_id: "i_command_applied_answer",
        response: { answer: "sqlite" },
      },
    });
    const first = await request("POST", `/api/runs/${runId}/commands`, {
      payload: answer("answer_applied_first"),
    });
    expect(first.statusCode, first.body).toBe(201);
    const durable = new DurableRunCommandService({
      commands: new RunCommandRepository(database),
      runs,
    });
    const commandId = first.json().command.id as number;
    expect(durable.claim(commandId, "engine_apply")).not.toBeNull();
    expect(durable.apply(commandId, "engine_apply")).not.toBeNull();

    const second = await request("POST", `/api/runs/${runId}/commands`, {
      payload: answer("answer_applied_second"),
    });

    expectError(second, 409, "COMMAND_INTERACTION_MISMATCH");
    expect(commandRowCount()).toBe(1);
  });

  it("returns not found for an answer naming an unknown interaction", async () => {
    const { node, runId } = await seedRunningNode();
    grantMidRunInput(node.id);

    const response = await request("POST", `/api/runs/${runId}/commands`, {
      payload: {
        kind: "answer",
        idempotency_key: "answer_missing",
        payload: {
          interaction_id: "i_missing",
          response: { answer: "sqlite" },
        },
      },
    });

    expectError(response, 404, "NOT_FOUND");
    expect(commandRowCount()).toBe(0);
  });

  it("returns board, columns, nodes, edges, readiness, and event cursor", async () => {
    const boardId = await createBoard();
    const source = await createNode(boardId, { title: "Source" });
    const target = await createNode(boardId, {
      title: "Target",
      workflow_state: "ready",
    });
    const edgeResponse = await request("POST", "/api/edges", {
      payload: {
        board_id: boardId,
        source_node_id: source.id,
        target_node_id: target.id,
        type: "blocks",
        required: true,
      },
    });
    expect(edgeResponse.statusCode).toBe(201);

    const snapshotSpy = vi.spyOn(
      GraphRepository.prototype,
      "loadGraphSnapshot",
    );
    try {
      const response = await request("GET", `/api/boards/${boardId}/graph`);

      expect(response.statusCode).toBe(200);
      expect(snapshotSpy).toHaveBeenCalledTimes(1);
      // `columns` and `nodes` were the duplicate aliases of `stage_nodes` and
      // `work_nodes`; the surface was deliberately removed, so the graph read is
      // asserted by its canonical names only.
      expect(response.json()).toMatchObject({
        board: { id: boardId },
        stage_nodes: expect.arrayContaining([
          expect.objectContaining({ id: source.stage_node_id }),
          expect.objectContaining({ id: target.stage_node_id }),
        ]),
        work_nodes: expect.arrayContaining([
          expect.objectContaining({ id: source.id }),
          expect.objectContaining({ id: target.id }),
        ]),
        edges: [expect.objectContaining({ id: edgeResponse.json().id })],
        runs: [],
        interactions: [],
        latest_event_id: expect.any(Number),
        // The unblocked card is ready: this engine creates the workspace a run
        // needs, so readiness no longer reports every card as unable to start.
        readiness_summary: { total: 2, ready: 1, blocked: 1 },
        readiness: expect.arrayContaining([
          expect.objectContaining({ node_id: target.id, ready: false }),
          expect.objectContaining({ node_id: source.id, ready: true }),
        ]),
      });
      expect(response.json().latest_event_id).toBeGreaterThan(0);
    } finally {
      snapshotSpy.mockRestore();
    }
  });

  it("projects stage nodes and work nodes in one graph", async () => {
    const boardId = await createBoard();
    const stageResponse = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        kind: "stage",
        title: "Intermission",
        workflow_state: "intermission",
        order: 99,
        stage: makeStageConfig(),
      },
    });
    expect(stageResponse.statusCode).toBe(201);
    const stage = stageResponse.json();

    const work = await createNode(boardId, {
      title: "Between-stage work",
      stage_node_id: stage.id,
    });

    const response = await request("GET", `/api/boards/${boardId}/graph`);

    expect(response.statusCode).toBe(200);
    expect(response.json().stage_nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: stage.id,
          kind: "stage",
          title: "Intermission",
        }),
      ]),
    );
    expect(response.json().work_nodes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: work.id,
          kind: "work",
          stage_node_id: stage.id,
        }),
      ]),
    );
    // The duplicate `columns` and `nodes` aliases were deliberately removed: the
    // graph answers with `stage_nodes` and `work_nodes` only.
    expect(response.json()).not.toHaveProperty("columns");
    expect(response.json()).not.toHaveProperty("nodes");
  });

  it("returns a stable 404 for a missing board graph", async () => {
    const response = await request("GET", "/api/boards/b_missing/graph");

    expectError(response, 404, "NOT_FOUND");
    expect(response.json().error.details).toMatchObject({
      resource: "board",
      id: "b_missing",
    });
  });

  it("keeps the effort each role runs at", async () => {
    const created = await request("POST", "/api/provider-profiles", {
      payload: {
        platform: "hermes",
        name: "Roles at levels",
        models: [{ id: "hermes-worker", effort: "low", provider: null }],
        role_defaults: {
          worker: "hermes-worker",
          orchestrator: null,
          reviewer: null,
        },
        role_efforts: {
          worker: "max",
          orchestrator: "high",
          reviewer: null,
        },
        tool_permissions: {
          allowed_tools: [],
          denied_tools: [],
          filesystem_scope: "workspace",
          network_access: false,
        },
      },
    });
    expect(created.statusCode, JSON.stringify(created.json())).toBe(201);

    const listed = await request("GET", "/api/provider-profiles");
    const stored = (
      listed.json() as {
        profiles: Array<{ name: string; role_efforts: unknown }>;
      }
    ).profiles.find((entry) => entry.name === "Roles at levels");
    expect(stored?.role_efforts).toEqual({
      worker: "max",
      orchestrator: "high",
      reviewer: null,
    });
  });

  it("lists provider profiles using the API projection", async () => {
    graph.createProviderProfile(makeProfile());

    const response = await request("GET", "/api/provider-profiles");

    expect(response.statusCode).toBe(200);
    expect(response.json().profiles).toEqual([
      {
        id: "pp_hermes",
        platform: "hermes",
        name: "Hermes default",
        models: [
          { id: "hermes-worker", effort: null, label: null, provider: null },
          { id: "hermes-reviewer", effort: null, label: null, provider: null },
        ],
        capabilities: { liveStreaming: true, sessionResume: true },
        effort: null,
        role_defaults: {
          worker: "hermes-worker",
          orchestrator: null,
          reviewer: "hermes-reviewer",
        },
        role_efforts: {
          worker: null,
          orchestrator: null,
          reviewer: null,
        },
        // The edit form initialises from this projection; without the permissions it
        // would save an edit that silently resets them.
        tool_permissions: {
          allowed_tools: [],
          denied_tools: [],
          filesystem_scope: "workspace",
          network_access: false,
        },
      },
    ]);
  });
});

describe("engine HTTP nodes", () => {
  it("creates a node in the named stage and derives its column", async () => {
    const boardId = await createBoard();

    const node = await createNode(boardId, {
      priority: 3,
      metadata: { source: "http-test" },
    });

    expect(node).toMatchObject({
      id: expect.stringMatching(/^n_/),
      board_id: boardId,
      stage_node_id: `c_${boardId}_ready`,
      workflow_state: "ready",
      title: "Implement readiness",
      priority: 3,
      executor_platform: null,
      executor_profile_id: null,
      metadata: { source: "http-test" },
    });
  });

  it("creates interstitial work when the caller says there is no stage", async () => {
    const boardId = await createBoard();

    const response = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        stage_node_id: null,
        workflow_state: "in_progress",
        title: "Homeless work",
      },
    });

    // An explicit null is how the board inserts work between two stages; the state
    // it carries is the source node's, because no stage supplies one.
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      title: "Homeless work",
      stage_node_id: null,
      workflow_state: "in_progress",
    });
    expect(graph.listWorkNodes(boardId)).toHaveLength(1);
  });

  it("refuses a work node placed in another board's stage", async () => {
    const boardId = await createBoard("Home board");
    const otherBoardId = await createBoard("Other board");

    const response = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        title: "Stray work",
        stage_node_id: `c_${otherBoardId}_ready`,
      },
    });

    expectError(response, 400, "STAGE_REQUIRED");
    expect(graph.listWorkNodes(boardId)).toEqual([]);
    expect(graph.listWorkNodes(otherBoardId)).toEqual([]);
  });

  it("patches allowed node fields without changing immutable state", async () => {
    const boardId = await createBoard();
    const node = await createNode(boardId);

    const response = await request("PATCH", `/api/nodes/${node.id}`, {
      payload: {
        title: "Updated title",
        body: "Updated body",
        priority: 0,
        acceptance_criteria: ["Updated criterion"],
      },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      id: node.id,
      title: "Updated title",
      body: "Updated body",
      priority: 0,
      acceptance_criteria: ["Updated criterion"],
      workflow_state: "ready",
      stage_node_id: node.stage_node_id,
    });
  });

  it("carries a node's decompose override and clears it back to inherited", async () => {
    const boardId = await createBoard();
    const node = await createNode(boardId);

    const granted = await request("PATCH", `/api/nodes/${node.id}`, {
      payload: { allow_decompose_override: true },
    });
    expect(granted.statusCode).toBe(200);
    expect(granted.json()).toMatchObject({
      allow_decompose_override: true,
    });

    const inherited = await request("PATCH", `/api/nodes/${node.id}`, {
      payload: { allow_decompose_override: null },
    });
    expect(inherited.statusCode).toBe(200);
    expect(inherited.json()).toMatchObject({
      allow_decompose_override: null,
    });
  });

  it("rejects workflow state changes through the patch route", async () => {
    const boardId = await createBoard();
    const node = await createNode(boardId);

    const response = await request("PATCH", `/api/nodes/${node.id}`, {
      payload: { workflow_state: "done" },
    });

    expectError(response, 400, "VALIDATION_ERROR");
    expect(graph.getNode(node.id)?.workflow_state).toBe("ready");
  });

  it("rejects an incomplete executor assignment", async () => {
    const boardId = await createBoard();

    const response = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        title: "Invalid executor",
        stage_node_id: stageIdForState(boardId, "ready"),
        executor_platform: "hermes",
      },
    });

    expectError(response, 400, "VALIDATION_ERROR");
    expect(graph.listPlacedNodes(boardId)).toEqual([]);
  });

  it("returns a stable 404 for a missing node patch", async () => {
    const response = await request("PATCH", "/api/nodes/n_missing", {
      payload: { title: "Updated" },
    });

    expectError(response, 404, "NOT_FOUND");
    expect(response.json().error.details).toMatchObject({
      resource: "node",
      id: "n_missing",
    });
  });
});

function makeStageConfig(): Record<string, unknown> {
  return {
    description: "Review completed work.",
    guide_markdown: "Check the evidence before accepting.",
    color_token: "amber",
    icon: "eye",
    policy: {
      allowed_from: ["running"],
      allowed_to: ["done"],
      entry_criteria: [],
      exit_criteria: ["Evidence is attached."],
      required_artifacts: [],
      required_checks: [],
      satisfying_states: [],
      approval_policy: "none",
      approval_condition: null,
      executor_override: null,
      wip_limit: null,
      runtime_controlled: false,
    },
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    retry_policy: {
      max_attempts: 2,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: [],
      allowed_models: [],
      non_retriable_reasons: [],
    },
    policy_version: 1,
  };
}

describe("engine HTTP stage nodes", () => {
  it("creates a stage through the node route and projects it as a stage", async () => {
    const boardId = await createBoard("Stage board");

    const response = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        kind: "stage",
        title: "Review",
        workflow_state: "acceptance",
        order: 99,
        stage: makeStageConfig(),
      },
    });

    expect(response.statusCode).toBe(201);
    const stage = response.json();
    expect(stage).toMatchObject({
      board_id: boardId,
      kind: "stage",
      title: "Review",
      workflow_state: "acceptance",
      stage: { policy_version: 1 },
    });
    expect(graph.getStageNode(stage.id)).toMatchObject({ title: "Review" });
    expect(graph.getStageColumn(stage.id)).toMatchObject({
      id: stage.id,
      name: "Review",
      workflow_state: "acceptance",
    });
    expect(
      database.sqlite
        .prepare(
          "select name from sqlite_master where type = 'table' and name = 'columns'",
        )
        .get(),
    ).toBeUndefined();

    const graphResponse = await request(
      "GET",
      `/api/boards/${encodeURIComponent(boardId)}/graph`,
    );
    // The `columns` alias was deliberately removed; the stage is read back from
    // the canonical `stage_nodes`.
    expect(graphResponse.json().stage_nodes).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: stage.id })]),
    );
  });

  it("refuses a stage order another stage on the board already holds", async () => {
    const boardId = await createBoard("Unique lanes");
    const first = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        kind: "stage",
        title: "First",
        workflow_state: "todo",
        order: 99,
        stage: makeStageConfig(),
      },
    });
    expect(first.statusCode).toBe(201);

    const clash = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        kind: "stage",
        title: "Second",
        workflow_state: "todo",
        order: 99,
        stage: makeStageConfig(),
      },
    });
    expect(clash.statusCode).toBe(400);
    expect(clash.body).toContain("already taken");
    expect(clash.body).toContain("First");

    // Moving the other stage onto the same position is refused too, and a stage
    // keeping its own order is not a clash with itself.
    const second = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        kind: "stage",
        title: "Second",
        workflow_state: "todo",
        order: 100,
        stage: makeStageConfig(),
      },
    });
    expect(second.statusCode).toBe(201);

    const move = await request(
      "PATCH",
      `/api/stages/${encodeURIComponent(second.json<{ id: string }>().id)}`,
      { payload: { title: "Second", order: 99 } },
    );
    expect(move.statusCode).toBe(400);

    const keep = await request(
      "PATCH",
      `/api/stages/${encodeURIComponent(second.json<{ id: string }>().id)}`,
      { payload: { title: "Second renamed", order: 100 } },
    );
    expect(keep.statusCode).toBe(200);
  });

  it("inherits the placed stage retry policy when work omits it", async () => {
    const boardId = await createBoard("Stage inheritance");
    const ready = graph
      .listStageColumns(boardId)
      .find((column) => column.workflow_state === "ready")!;
    const retryPolicy = {
      ...(makeStageConfig().retry_policy as Record<string, unknown>),
      max_attempts: 4,
    };
    const patchResponse = await request("PATCH", `/api/stages/${ready.id}`, {
      payload: { retry_policy: retryPolicy },
    });
    expect(patchResponse.statusCode).toBe(200);

    const node = await createNode(boardId, { stage_node_id: ready.id });

    expect(node.retry_policy).toMatchObject({ max_attempts: 4 });
  });

  it("preserves an explicit work retry policy over the stage default", async () => {
    const boardId = await createBoard("Stage override");
    const ready = graph
      .listStageColumns(boardId)
      .find((column) => column.workflow_state === "ready")!;
    const retryPolicy = {
      ...(makeStageConfig().retry_policy as Record<string, unknown>),
      max_attempts: 0,
    };
    const patchResponse = await request("PATCH", `/api/stages/${ready.id}`, {
      payload: {
        retry_policy: {
          ...(makeStageConfig().retry_policy as Record<string, unknown>),
          max_attempts: 4,
        },
      },
    });
    expect(patchResponse.statusCode).toBe(200);

    const node = await createNode(boardId, {
      stage_node_id: ready.id,
      retry_policy: retryPolicy,
    });

    expect(node.retry_policy).toMatchObject({ max_attempts: 0 });
  });

  it("defaults a new stage after existing stages", async () => {
    const boardId = await createBoard("Stage board");
    const stages = graph.listStageNodes(boardId);
    const expectedOrder = Math.max(...stages.map((stage) => stage.order)) + 1;

    const response = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        kind: "stage",
        title: "Next stage",
        workflow_state: "next_stage",
        stage: makeStageConfig(),
      },
    });

    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({
      kind: "stage",
      workflow_state: "next_stage",
      order: expectedOrder,
    });
  });

  it("refuses a transition for work that is in no stage", async () => {
    // A stage-less node has no current column to leave. That is a workflow state the
    // caller can fix, not engine corruption, so the route answers 409 and names it
    // instead of reporting GRAPH_STATE_INVALID.
    const boardId = await createBoard();
    const node = await createNode(boardId);
    graph.updateWorkNode(node.id, { stage_node_id: null });

    const response = await request(
      "POST",
      `/api/nodes/${node.id}/transitions`,
      {
        payload: {
          run_id: 1,
          proposed_state: "running",
          summary: "Move it",
        },
      },
    );

    expectError(response, 409, "STAGE_REQUIRED");
    expect(graph.getNode(node.id)?.workflow_state).toBe("ready");
  });

  it("rejects a field the node contract does not name", async () => {
    // `column_id` used to be the placement alias the server accepted. It is not part
    // of the contract any more, so a caller still sending it is refused rather than
    // silently given one of the two placements it named.
    const boardId = await createBoard("Stage board");

    const response = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        title: "Stale alias",
        stage_node_id: stageIdForState(boardId, "ready"),
        column_id: stageIdForState(boardId, "running"),
      },
    });

    expectError(response, 400, "VALIDATION_ERROR");
    expect(graph.listWorkNodes(boardId)).toEqual([]);
  });

  it("requires stage config when creating a stage", async () => {
    const boardId = await createBoard("Stage board");

    const response = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        kind: "stage",
        title: "Review",
        workflow_state: "review",
      },
    });

    expectError(response, 400, "VALIDATION_ERROR");
    expect(response.json().error.details.issues).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: ["stage"] })]),
    );
  });

  it("rejects stage config on a work node", async () => {
    const boardId = await createBoard("Stage board");

    const response = await request("POST", "/api/nodes", {
      payload: {
        board_id: boardId,
        kind: "work",
        title: "Implement",
        stage_node_id: stageIdForState(boardId, "ready"),
        stage: makeStageConfig(),
      },
    });

    expectError(response, 400, "VALIDATION_ERROR");
    expect(graph.listWorkNodes(boardId)).toEqual([]);
    expect(graph.listPlacedNodes(boardId)).toEqual([]);
  });

  it("edits a stage's guide, description and policy", async () => {
    const boardId = await createBoard("Stage board");
    const ready = graph
      .listStageColumns(boardId)
      .find((column) => column.workflow_state === "ready")!;

    const response = await request("PATCH", `/api/stages/${ready.id}`, {
      payload: {
        // A stage is patched by `title`, the same field a stage is created with:
        // `name` was the retired column-shaped spelling of it.
        title: "Ready to start",
        description: "Picked from the readiness queue.",
        guide_markdown: "Confirm the queue is clear, then start work.",
        policy: { ...ready.policy, wip_limit: 3 },
      },
    });

    expect(response.statusCode).toBe(200);
    // The answer is the stage the route edits, not a column-shaped view of it.
    expect(response.json()).toMatchObject({
      id: ready.id,
      kind: "stage",
      title: "Ready to start",
      body: "Picked from the readiness queue.",
      stage: {
        guide_markdown: "Confirm the queue is clear, then start work.",
        policy: { wip_limit: 3 },
        policy_version: 2,
      },
    });
    expect(graph.getStageNode(ready.id)).toMatchObject({
      title: "Ready to start",
      body: "Picked from the readiness queue.",
      stage: {
        guide_markdown: "Confirm the queue is clear, then start work.",
        policy_version: 2,
      },
    });
    // `policy_versions.column_id` was the retired mirror of this stage id; the
    // version is scoped and read back by its stage node alone.
    expect(
      database.sqlite
        .prepare(
          "select version, stage_node_id, policy_json from policy_versions where stage_node_id = ? order by version",
        )
        .all(ready.id),
    ).toEqual([
      {
        version: 2,
        stage_node_id: ready.id,
        policy_json: expect.stringContaining('"wip_limit":3'),
      },
    ]);
  });

  it("returns a stable 404 for a missing stage patch", async () => {
    const response = await request("PATCH", "/api/stages/c_missing", {
      payload: { name: "Nowhere" },
    });

    expectError(response, 404, "NOT_FOUND");
  });
});

describe("engine HTTP edges", () => {
  it("creates and deletes an edge and reports readiness changes", async () => {
    const boardId = await createBoard();
    const source = await createNode(boardId, { title: "Source" });
    const target = await createNode(boardId, {
      title: "Target",
      workflow_state: "ready",
    });

    const created = await request("POST", "/api/edges", {
      payload: {
        board_id: boardId,
        source_node_id: source.id,
        target_node_id: target.id,
        type: "blocks",
        required: true,
      },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({
      id: expect.stringMatching(/^e_/),
      board_id: boardId,
      source_node_id: source.id,
      target_node_id: target.id,
      type: "blocks",
    });

    const deleted = await request("DELETE", `/api/edges/${created.json().id}`);
    expect(deleted.statusCode).toBe(200);
    expect(deleted.json()).toEqual({
      deleted: true,
      readiness_changed: expect.arrayContaining([target.id]),
    });
    expect(graph.getEdge(created.json().id)).toBeNull();
  });

  it("rejects a blocking cycle without persisting the second edge", async () => {
    const boardId = await createBoard();
    const first = await createNode(boardId, { title: "First" });
    const second = await createNode(boardId, { title: "Second" });
    const forward = await request("POST", "/api/edges", {
      payload: {
        board_id: boardId,
        source_node_id: first.id,
        target_node_id: second.id,
        type: "blocks",
        required: true,
      },
    });
    expect(forward.statusCode).toBe(201);

    const response = await request("POST", "/api/edges", {
      payload: {
        board_id: boardId,
        source_node_id: second.id,
        target_node_id: first.id,
        type: "blocks",
        required: true,
      },
    });

    expectError(response, 409, "BLOCKING_CYCLE");
    expect(response.json().error.details.cycles).toEqual([
      expect.objectContaining({
        node_ids: [first.id, second.id].sort(),
        edge_ids: expect.arrayContaining([forward.json().id]),
      }),
    ]);
    expect(graph.listEdges(boardId)).toHaveLength(1);
  });

  it("rejects a self edge as a validation error", async () => {
    const boardId = await createBoard();
    const node = await createNode(boardId);

    const response = await request("POST", "/api/edges", {
      payload: {
        board_id: boardId,
        source_node_id: node.id,
        target_node_id: node.id,
        type: "blocks",
        required: true,
      },
    });

    expectError(response, 400, "VALIDATION_ERROR");
  });

  it("returns a stable 404 for a missing edge delete", async () => {
    const response = await request("DELETE", "/api/edges/e_missing");

    expectError(response, 404, "NOT_FOUND");
    expect(response.json().error.details).toMatchObject({
      resource: "edge",
      id: "e_missing",
    });
  });
});

describe("engine HTTP transitions", () => {
  it("validates and records a valid transition atomically", async () => {
    const { boardId, node, runId } = await seedRunningNode();

    const response = await request(
      "POST",
      `/api/nodes/${node.id}/transitions`,
      {
        payload: {
          run_id: runId,
          proposed_state: "triage",
          summary: "Sending the work back for triage.",
        },
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      accepted: true,
      node: {
        id: node.id,
        workflow_state: "triage",
        stage_node_id: `c_${boardId}_triage`,
      },
      event_id: expect.any(Number),
    });
    expect(response.json().event_id).toBeGreaterThan(0);
    expect(graph.getNode(node.id)?.workflow_state).toBe("triage");
    expect(rowCount("transitions")).toBe(1);
    expect(rowCount("events")).toBeGreaterThan(0);
  });

  it("rejects an invalid transition without mutating node or ledger", async () => {
    const { node, runId } = await seedRunningNode();
    const eventCount = rowCount("events");

    const response = await request(
      "POST",
      `/api/nodes/${node.id}/transitions`,
      {
        payload: {
          run_id: runId,
          proposed_state: "todo",
          summary: "Skip the required workflow path.",
        },
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      accepted: false,
      reason: "TRANSITION_NOT_ALLOWED",
      details: {
        issues: expect.arrayContaining([
          expect.objectContaining({ code: "transition_not_allowed" }),
        ]),
      },
    });
    expect(graph.getNode(node.id)).toMatchObject({
      workflow_state: "running",
      stage_node_id: node.stage_node_id,
    });
    expect(rowCount("transitions")).toBe(0);
    expect(rowCount("events")).toBe(eventCount);
  });

  it("returns the documented rejection payload for a missing required check", async () => {
    const { boardId, node, runId } = await seedRunningNode();
    const transitionCount = rowCount("transitions");
    const eventCount = rowCount("events");
    // Entering Review needs a reviewer that is not the executor, and the check gate is
    // evaluated after that: without this the refusal is about the reviewer, not the check.
    graph.createProviderProfile(makeReviewerProfile());
    // The gates this test is not about are cleared, as the board is on a live install:
    // the review and done lanes require no artifacts.
    for (const state of ["review", "done"]) {
      const stage = graph.getStageNode(`c_${node.board_id}_${state}`)!;
      graph.updateStageNode(stage.id, {
        stage: {
          ...stage.stage,
          policy: { ...stage.stage.policy, required_artifacts: [] },
        },
      });
    }
    graph.updateWorkNode(node.id, { reviewer_profile_id: "pp_claude" });
    const stage = graph.getStageNode(`c_${boardId}_review`)!;
    graph.updateStageNode(stage.id, {
      stage: {
        ...stage.stage,
        // Artifacts are cleared so the only gate left to fail is the check itself.
        policy: {
          ...stage.stage.policy,
          required_checks: ["unit"],
          required_artifacts: [],
        },
      },
    });

    const response = await request(
      "POST",
      `/api/nodes/${node.id}/transitions`,
      {
        payload: {
          run_id: runId,
          proposed_state: "review",
          summary: "Implementation awaits review.",
        },
      },
    );

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      accepted: false,
      reason: "REQUIRED_CHECK_MISSING",
      details: { check: "unit" },
    });
    expect(graph.getNode(node.id)?.workflow_state).toBe("running");
    expect(graph.getNode(node.id)?.stage_node_id).toBe(node.stage_node_id);
    expect(rowCount("transitions")).toBe(transitionCount);
    expect(rowCount("events")).toBe(eventCount);
  });

  it("rejects a malformed transition proposal at the boundary", async () => {
    const { node, runId } = await seedRunningNode();

    const response = await request(
      "POST",
      `/api/nodes/${node.id}/transitions`,
      {
        payload: { run_id: runId, proposed_state: "blocked" },
      },
    );

    expectError(response, 400, "VALIDATION_ERROR");
    expect(graph.getNode(node.id)?.workflow_state).toBe("running");
    expect(rowCount("transitions")).toBe(0);
  });

  it("returns a stable 404 for a missing transition node", async () => {
    const response = await request("POST", "/api/nodes/n_missing/transitions", {
      payload: {
        run_id: 1,
        proposed_state: "blocked",
        summary: "No node exists.",
      },
    });

    expectError(response, 404, "NOT_FOUND");
  });
});

describe("engine HTTP fallback errors", () => {
  it("normalizes unknown API routes to the stable error shape", async () => {
    const response = await request("GET", "/api/not-a-route");

    expectError(response, 404, "NOT_FOUND");
    expect(response.json().error.details).toMatchObject({
      resource: "route",
    });
  });
});

describe("a person moving a card", () => {
  it("accepts the move after the card's run has settled", async () => {
    // A drag on the board is the person's proposal, and the run it names is the
    // evidence behind it, not a live owner. Requiring an active run refused every
    // drag of a card whose run had finished — the reported RUN_OWNERSHIP_MISMATCH.
    const { node, runId } = await seedRunningNode();
    runs.updateRun({
      ...runs.getRun(runId)!,
      status: "completed",
      ended_at: new Date().toISOString(),
      exit_reason: "Completed.",
    });

    const response = await request(
      "POST",
      `/api/nodes/${node.id}/transitions`,
      {
        payload: {
          run_id: runId,
          proposed_state: "triage",
          summary: "Move to Intake",
        },
      },
    );

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({
      accepted: true,
      node: { id: node.id, workflow_state: "triage" },
    });
  });

  it("records the person as the actor of the move", async () => {
    const { node, runId } = await seedRunningNode();
    runs.updateRun({
      ...runs.getRun(runId)!,
      status: "completed",
      ended_at: new Date().toISOString(),
      exit_reason: "Completed.",
    });

    const response = await request(
      "POST",
      `/api/nodes/${node.id}/transitions`,
      {
        payload: {
          run_id: runId,
          proposed_state: "triage",
          summary: "Move to Intake",
        },
      },
    );

    expect(response.json().accepted).toBe(true);
    const row = database.sqlite
      .prepare(
        "select actor_type, actor_id from transitions order by id desc limit 1",
      )
      .get() as { actor_type: string; actor_id: string };
    expect(row).toEqual({ actor_type: "human", actor_id: "human" });
  });

  it("counts the run's answer as the recorded decision a lane asks for", async () => {
    // The Decision lane's exit criterion is review_decision_recorded. The route
    // supplied no facts at all, so that gate could never be met and the lane
    // could never be left.
    const { node, runId } = await seedRunningNode();
    runs.updateRun({
      ...runs.getRun(runId)!,
      status: "completed",
      ended_at: new Date().toISOString(),
      exit_reason: "Completed.",
    });
    // A reviewer is assigned, as it is on a real board: the Done lane's approval
    // policy is the reviewer's, and a card without one cannot resolve it.
    graph.createProviderProfile(makeReviewerProfile());
    // The lanes on a live install require no artifacts or checks; this test is about
    // the decision fact, so the other gates are cleared rather than satisfied.
    for (const state of ["review", "done"]) {
      const stage = graph.getStageNode(`c_${node.board_id}_${state}`)!;
      graph.updateStageNode(stage.id, {
        stage: {
          ...stage.stage,
          policy: {
            ...stage.stage.policy,
            required_artifacts: [],
            required_checks: [],
            // As on the live board: the lane the card leaves asks nothing further,
            // and the lane it enters asks for the person's approval.
            approval_policy: state === "done" ? "human_required" : "none",
          },
        },
      });
    }
    graph.updateWorkNode(node.id, {
      workflow_state: "review",
      stage_node_id: ids.stageId(`c_${node.board_id}_review`),
      reviewer_profile_id: "pp_claude",
    });
    comments.create({
      node_id: node.id,
      author: "agent",
      body: "Review complete. Decision: approved.",
      run_id: runId,
    });

    const response = await request(
      "POST",
      `/api/nodes/${node.id}/transitions`,
      {
        payload: {
          run_id: runId,
          proposed_state: "done",
          summary: "Move to Done",
        },
      },
    );

    expect(response.statusCode, response.body).toBe(200);
    expect(response.json(), JSON.stringify(response.json())).toMatchObject({
      accepted: true,
      node: { workflow_state: "done" },
    });
  });
});
