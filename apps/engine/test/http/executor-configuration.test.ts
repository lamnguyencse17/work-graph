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
import { buildServer } from "../../src/http/server";
import { RunRepository } from "../../src/runs/repository";

let directory: string;
let database: DatabaseHandle;
let app: FastifyInstance;

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-executor-config-"));
  database = openDatabase(join(directory, "work-graph.sqlite"));
  app = buildServer({
    database,
    localToken: undefined,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
    // temporary: surface the route error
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

interface ProfileInput {
  platform?: "hermes" | "claude";
  name?: string;
  models?: { id: string; label?: string }[];
  role_defaults?: {
    worker: string | null;
    orchestrator: string | null;
    reviewer: string | null;
  };
  tool_permissions?: Record<string, unknown>;
  config?: Record<string, unknown>;
  capabilities?: Record<string, boolean>;
  effort?: string | null;
}

function profileBody(overrides: ProfileInput = {}) {
  return {
    platform: "hermes",
    name: "Local Hermes",
    models: [{ id: "gpt-5.4-mini" }],
    role_defaults: {
      worker: "gpt-5.4-mini",
      orchestrator: null,
      reviewer: null,
    },
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    ...overrides,
  };
}

async function createProfile(overrides: ProfileInput = {}) {
  const response = await request(
    "POST",
    "/api/provider-profiles",
    profileBody(overrides),
  );
  expect(response.status, JSON.stringify(response.json())).toBe(201);
  return response.json() as {
    id: string;
    platform: string;
    name: string;
    models: string[];
    capabilities: Record<string, boolean>;
    effort: string | null;
    role_defaults: {
      worker: string | null;
      orchestrator: string | null;
      reviewer: string | null;
    };
  };
}

async function createBoard(
  overrides: Record<string, unknown> = {},
): Promise<string> {
  const response = await request("POST", "/api/boards", {
    name: "Executor board",
    goal: "Prove an executor can be configured.",
    template: "default",
    ...overrides,
  });
  expect(response.status, JSON.stringify(response.json())).toBe(201);
  return (response.json() as { id: string }).id;
}

async function createTask(boardId: string): Promise<string> {
  const response = await request("POST", "/api/nodes", {
    board_id: boardId,
    kind: "work",
    stage_node_id: `c_${boardId}_ready`,
    title: "Run me",
  });
  expect(response.status, JSON.stringify(response.json())).toBe(201);
  return (response.json() as { id: string }).id;
}

async function runsForNode(
  boardId: string,
  nodeId: string,
): Promise<Array<Record<string, unknown>>> {
  const response = await request("GET", `/api/boards/${boardId}/graph`);
  expect(response.status, JSON.stringify(response.json())).toBe(200);
  const runs = (response.json() as { runs: Array<{ node_id: string }> }).runs;
  return runs.filter((run) => run.node_id === nodeId) as Array<
    Record<string, unknown>
  >;
}

describe("executor resolution endpoint", () => {
  it("reports every empty level so a screen can name the missing one", async () => {
    const boardId = await createBoard();
    const taskId = await createTask(boardId);

    const response = await request(
      "GET",
      `/api/nodes/${taskId}/executor-resolution`,
    );

    expect(response.status).toBe(200);
    const resolution = response.json().resolution as {
      ok: boolean;
      issues: EngineIssue[];
    };
    expect(resolution.ok).toBe(false);
    expect(resolution.issues.map((issue) => issue.level)).toEqual(
      expect.arrayContaining(["node", "stage", "board", "profiles"]),
    );
  });

  it("answers with the executor a configured board will actually use", async () => {
    const profile = await createProfile();
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    const taskId = await createTask(boardId);

    const response = await request(
      "GET",
      `/api/nodes/${taskId}/executor-resolution`,
    );

    expect(response.status).toBe(200);
    expect(response.json().resolution).toMatchObject({
      ok: true,
      platform: "hermes",
      profile_id: profile.id,
      model: "gpt-5.4-mini",
    });
  });
});

describe("triage pickup", () => {
  it("queues the specifier's run when work is created in triage", async () => {
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });

    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "Unclear request",
      body: "The epics are not written yet.",
    });
    expect(created.status, JSON.stringify(created.json())).toBe(201);
    const nodeId = (created.json() as { id: string }).id;

    const runs = await runsForNode(boardId, nodeId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      node_id: nodeId,
      status: "queued",
      // The pickup runs the specifier's orchestrator default, not the worker's.
      role: "orchestrator",
      platform: "hermes",
      executor_profile_id: profile.id,
    });
  });

  it("parks a manually started run in Ready instead of failing it", async () => {
    // No orchestrator default, so triage queues no pickup: the run here is the one
    // a person pressed. Intake allows Ready, which is where a queued run waits.
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: null,
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    // The shipped template's Intake leads only to Archived; a lane that leads to
    // Ready is what makes a queued run visible while it waits.
    const graphBefore = await request("GET", `/api/boards/${boardId}/graph`);
    const intake = (
      graphBefore.json() as {
        stage_nodes: Array<{
          id: string;
          stage: { policy: Record<string, unknown> };
        }>;
      }
    ).stage_nodes[0]!;
    await request("PATCH", `/api/stages/${intake.id}`, {
      policy: { ...intake.stage.policy, allowed_to: ["ready", "archived"] },
    });
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "A card a person starts by hand",
    });
    const nodeId = (created.json() as { id: string }).id;

    const response = await request("POST", `/api/nodes/${nodeId}/runs`, {});

    // The run has not started, so the engine records where it will park. Refusing
    // that move because the run is not yet active made every manual run on a card
    // outside Ready answer with an internal error.
    expect(response.status, JSON.stringify(response.json())).toBe(201);
    const graph = await request("GET", `/api/boards/${boardId}/graph`);
    const node = (
      graph.json() as {
        work_nodes: Array<{ id: string; workflow_state: string }>;
      }
    ).work_nodes.find((candidate) => candidate.id === nodeId)!;
    expect(node.workflow_state).toBe("ready");
  });

  it("refuses to run an archived card and names the way back", async () => {
    const profile = await createProfile();
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "A card the operator dropped",
    });
    const nodeId = (created.json() as { id: string }).id;
    const archived = await request("DELETE", `/api/nodes/${nodeId}`);
    expect(archived.status, JSON.stringify(archived.json())).toBe(200);

    const response = await request("POST", `/api/nodes/${nodeId}/runs`, {});

    // An archived card is not work. Answering with a 500 told the operator nothing
    // about what to do next.
    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: "NODE_ARCHIVED" },
    });
  });

  it("lets a person move a card out of Intake into a lane that runs", async () => {
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    // The shipped template's Intake leads only to Archived, so the lane is opened
    // to Ready the way a hand-built board already is.
    const graphBefore = await request("GET", `/api/boards/${boardId}/graph`);
    const intake = (
      graphBefore.json() as {
        stage_nodes: Array<{
          id: string;
          stage: { policy: Record<string, unknown> };
        }>;
      }
    ).stage_nodes[0]!;
    await request("PATCH", `/api/stages/${intake.id}`, {
      policy: { ...intake.stage.policy, allowed_to: ["ready", "archived"] },
    });
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "A card a person moves by hand",
    });
    const nodeId = (created.json() as { id: string }).id;
    const runId = (await runsForNode(boardId, nodeId))[0]!.id as number;

    const response = await request("POST", `/api/nodes/${nodeId}/transitions`, {
      run_id: runId,
      proposed_state: "ready",
      summary: "Intake is written up; Verify is next.",
    });

    // Readiness is what decides this, and it only passes when the engine admits it
    // creates workspaces. Answering no made every move out of Intake a refusal,
    // so the card sat there however complete its run was.
    expect(response.status, JSON.stringify(response.json())).toBe(200);
    expect(response.json(), JSON.stringify(response.json())).toMatchObject({
      accepted: true,
    });
  });

  it("leaves work alone in a lane that does not dispatch by itself", async () => {
    const profile = await createProfile();
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    // Review is a person's lane: the engine starts nothing there.
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_review`,
      title: "Waiting for a person",
    });
    expect(created.status, JSON.stringify(created.json())).toBe(201);

    expect(
      await runsForNode(boardId, (created.json() as { id: string }).id),
    ).toEqual([]);
  });

  it("queues nothing when no executor can be resolved", async () => {
    const boardId = await createBoard();

    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "Nobody to pick this up",
    });

    expect(created.status).toBe(201);
    const nodeId = (created.json() as { id: string }).id;
    expect(await runsForNode(boardId, nodeId)).toEqual([]);
  });
});

describe("automatic start", () => {
  it("starts a card that lands in the lane that runs", async () => {
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });

    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_ready`,
      title: "Ready and unblocked",
    });

    const nodeId = (created.json() as { id: string }).id;
    const runs = await runsForNode(boardId, nodeId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "queued", role: "worker" });

    // Opening the app again is not a retry: the card has not moved since the run
    // that was just queued, so the second pass adds nothing.
    (app as unknown as { dispatchPending?: () => void }).dispatchPending?.();
    expect(await runsForNode(boardId, nodeId)).toHaveLength(1);
  });

  it("starts the blocked card once its blocker finishes", async () => {
    const repoRuns = new RunRepository(database);
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    const blocker = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_ready`,
      title: "The blocker",
    });
    const blockerId = (blocker.json() as { id: string }).id;
    const blocked = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_ready`,
      title: "Waits for the blocker",
    });
    const blockedId = (blocked.json() as { id: string }).id;

    // The card's own run is cancelled and the blocker is wired in after the fact,
    // so the state under test is exactly one: ready, blocked, nothing running.
    const ownRunId = (await runsForNode(boardId, blockedId))[0]!.id as number;
    await request("POST", `/api/runs/${ownRunId}/cancel`, {});
    await request("POST", "/api/edges", {
      board_id: boardId,
      source_node_id: blockerId,
      target_node_id: blockedId,
      type: "blocks",
    });

    const blockerRunId = (await runsForNode(boardId, blockerId))[0]!
      .id as number;
    repoRuns.updateRun({
      ...repoRuns.getRun(blockerRunId)!,
      status: "starting",
    });
    repoRuns.updateRun({
      ...repoRuns.getRun(blockerRunId)!,
      status: "running",
      started_at: new Date().toISOString(),
      workspace_id: "w_blocker",
    });

    // Ready reaches Done the long way round: the lane that runs, then the lane
    // that finishes. Two proposals from the run that is going.
    for (const state of ["running", "done"]) {
      const moved = await request(
        "POST",
        `/api/nodes/${blockerId}/transitions`,
        {
          run_id: blockerRunId,
          proposed_state: state,
          summary: `Blocker to ${state}`,
          // Done is a state a person signs off, so the proposal carries the ask.
          approval_request:
            state === "done"
              ? { approver: "human", reason: "The blocker is finished." }
              : null,
        },
      );
      expect(
        moved.json(),
        `${state}: ${JSON.stringify(moved.json())}`,
      ).toMatchObject({ accepted: true });
    }

    const workerRuns = (await runsForNode(boardId, blockedId)).filter(
      (run) => run.role === "worker",
    );
    expect(workerRuns).toHaveLength(1);
    expect(workerRuns[0]).toMatchObject({ status: "queued" });
  });

  it("starts the card that was already waiting when the engine came up", async () => {
    const boardId = await createBoard();
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_ready`,
      title: "Waiting before the executor existed",
    });
    const nodeId = (created.json() as { id: string }).id;
    // No board default yet, so the card could not start when it landed.
    expect(await runsForNode(boardId, nodeId)).toEqual([]);

    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    await request("PATCH", `/api/boards/${boardId}`, {
      default_executor_profile_id: profile.id,
    });
    (app as unknown as { dispatchPending?: () => void }).dispatchPending?.();

    const runs = await runsForNode(boardId, nodeId);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "queued", role: "worker" });
  });
});

describe("child creation", () => {
  it("refuses a child when the card has not been granted decomposition", async () => {
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "One card only",
    });
    const nodeId = (created.json() as { id: string }).id;
    const runs = await runsForNode(boardId, nodeId);
    const runId = runs[0]!.id as number;

    const response = await request("POST", `/api/nodes/${nodeId}/children`, {
      run_id: runId,
      title: "A child nobody asked for",
    });

    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: "DECOMPOSE_NOT_GRANTED" },
    });
  });

  it("creates a child that blocks its parent once the card grants it", async () => {
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "An epic that is really five cards",
    });
    const nodeId = (created.json() as { id: string }).id;
    const runId = (await runsForNode(boardId, nodeId))[0]!.id as number;

    const granted = await request("PATCH", `/api/nodes/${nodeId}`, {
      allow_decompose_override: true,
    });
    expect(granted.status, JSON.stringify(granted.json())).toBe(200);

    const response = await request("POST", `/api/nodes/${nodeId}/children`, {
      run_id: runId,
      title: "First slice",
      acceptance_criteria: ["Ships on its own"],
    });

    expect(response.status, JSON.stringify(response.json())).toBe(201);
    const child = response.json() as { id: string; parent_node_id: string };
    expect(child.parent_node_id).toBe(nodeId);

    const graph = await request("GET", `/api/boards/${boardId}/graph`);
    const edges = (
      graph.json() as {
        edges: Array<{
          type: string;
          source_node_id: string;
          target_node_id: string;
        }>;
      }
    ).edges;
    expect(edges).toContainEqual(
      expect.objectContaining({
        type: "blocks",
        source_node_id: child.id,
        target_node_id: nodeId,
      }),
    );
    expect(edges).toContainEqual(
      expect.objectContaining({
        type: "decomposes",
        source_node_id: nodeId,
        target_node_id: child.id,
      }),
    );
  });

  it("creates a child when only the board allows splitting", async () => {
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
      allow_decompose: true,
    });
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "A card the board lets its lanes split",
    });
    const nodeId = (created.json() as { id: string }).id;
    const runId = (await runsForNode(boardId, nodeId))[0]!.id as number;

    // Neither the card nor its stage says anything, so the board's own answer is
    // the one that decides. Without the board level this request is a 409.
    const response = await request("POST", `/api/nodes/${nodeId}/children`, {
      run_id: runId,
      title: "First slice",
      acceptance_criteria: ["Ships on its own"],
    });

    expect(response.status, JSON.stringify(response.json())).toBe(201);
    expect((response.json() as { parent_node_id: string }).parent_node_id).toBe(
      nodeId,
    );
  });

  it("refuses a child when the card overrides the board off", async () => {
    const profile = await createProfile({
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
      allow_decompose: true,
    });
    const created = await request("POST", "/api/nodes", {
      board_id: boardId,
      kind: "work",
      stage_node_id: `c_${boardId}_triage`,
      title: "A card that stays whole",
    });
    const nodeId = (created.json() as { id: string }).id;
    const runId = (await runsForNode(boardId, nodeId))[0]!.id as number;

    await request("PATCH", `/api/nodes/${nodeId}`, {
      allow_decompose_override: false,
    });
    const response = await request("POST", `/api/nodes/${nodeId}/children`, {
      run_id: runId,
      title: "A slice nobody asked for",
      acceptance_criteria: ["Ships on its own"],
    });

    // The card's word is the last one: a board that allows it does not overrule a
    // card that refuses.
    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: "DECOMPOSE_NOT_GRANTED" },
    });
  });
});

describe("board default validation", () => {
  it("refuses a model list with no worker default, which would fail every run", async () => {
    const profile = await createProfile({
      models: [{ id: "gpt-5.4-mini" }],
      role_defaults: {
        worker: null,
        orchestrator: "gpt-5.4-mini",
        reviewer: null,
      },
    });

    const response = await request("POST", "/api/boards", {
      name: "Board with a silent default",
      goal: "Prove the refusal.",
      template: "default",
      default_executor_profile_id: profile.id,
    });

    // The fallback to models[0] used to accept this, and the first run then failed with
    // executor_model_missing — a board that looked configured and could not run.
    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
  });

  it("carries effort through create, list and patch", async () => {
    const created = await createProfile({ effort: "high" });
    expect(created).toMatchObject({ effort: "high" });

    const listed = await request("GET", "/api/provider-profiles");
    expect(listed.json().profiles[0]).toMatchObject({ effort: "high" });

    const cleared = await request(
      "PATCH",
      `/api/provider-profiles/${created.id}`,
      { effort: null },
    );
    expect(cleared.status, JSON.stringify(cleared.json())).toBe(200);
    expect(cleared.json()).toMatchObject({ effort: null });
  });

  it("refuses an effort level no platform documents", async () => {
    const response = await request(
      "POST",
      "/api/provider-profiles",
      profileBody({ effort: "turbo" }),
    );

    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
  });

  it("carries tool permissions in the list, so an edit does not reset them", async () => {
    await createProfile({
      tool_permissions: {
        allowed_tools: ["fs.read"],
        denied_tools: ["fs.write"],
        filesystem_scope: "read_only",
        network_access: false,
      },
    });

    const response = await request("GET", "/api/provider-profiles");

    expect(response.status).toBe(200);
    const [listed] = response.json().profiles as {
      tool_permissions: Record<string, unknown>;
    }[];
    expect(listed?.tool_permissions).toMatchObject({
      allowed_tools: ["fs.read"],
      denied_tools: ["fs.write"],
      filesystem_scope: "read_only",
      network_access: false,
    });
  });
});

interface EngineIssue {
  code?: string;
  level?: string;
  reason?: string;
  message?: string;
}

describe("provider profile API", () => {
  it("creates a profile and lists it with role_defaults", async () => {
    const created = await createProfile({
      capabilities: { liveStreaming: true },
    });

    expect(created).toMatchObject({
      platform: "hermes",
      name: "Local Hermes",
      models: [{ id: "gpt-5.4-mini", effort: null }],
      capabilities: { liveStreaming: true },
      role_defaults: {
        worker: "gpt-5.4-mini",
        orchestrator: null,
        reviewer: null,
      },
    });
    expect(created.id).toMatch(/^pp_/);

    const listed = await request("GET", "/api/provider-profiles");
    expect(listed.status).toBe(200);
    expect(listed.json().profiles).toEqual([created]);
  });

  it("refuses a duplicate name on the same platform regardless of case", async () => {
    await createProfile({ name: "Local Hermes" });

    const duplicate = await request(
      "POST",
      "/api/provider-profiles",
      profileBody({ name: "local hermes" }),
    );

    expect(duplicate.status).toBe(409);
    expect(duplicate.json()).toMatchObject({
      error: { code: "PROFILE_NAME_TAKEN" },
    });
  });

  it("allows the same name on a different platform", async () => {
    await createProfile({ platform: "hermes", name: "Shared" });

    const other = await request(
      "POST",
      "/api/provider-profiles",
      profileBody({ platform: "claude", name: "Shared" }),
    );

    expect(other.status, JSON.stringify(other.json())).toBe(201);
  });

  it("refuses a profile that carries a credential", async () => {
    const response = await request(
      "POST",
      "/api/provider-profiles",
      profileBody({ config: { api_key: "not-even-needed" } }),
    );

    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
    expect(response.json().error.details.issues.length).toBeGreaterThan(0);
  });

  it("refuses a role default that names a model the profile does not carry", async () => {
    const response = await request(
      "POST",
      "/api/provider-profiles",
      profileBody({
        role_defaults: {
          worker: "absent-model",
          orchestrator: null,
          reviewer: null,
        },
      }),
    );

    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
    expect(response.json().error.details.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: ["role_defaults", "worker"] }),
      ]),
    );
  });

  it("patches a profile's name and models", async () => {
    const created = await createProfile();

    const patched = await request(
      "PATCH",
      `/api/provider-profiles/${created.id}`,
      {
        name: "Renamed Hermes",
        models: [{ id: "gpt-5.4" }],
        role_defaults: {
          worker: "gpt-5.4",
          orchestrator: null,
          reviewer: null,
        },
      },
    );

    expect(patched.status, JSON.stringify(patched.json())).toBe(200);
    expect(patched.json()).toMatchObject({
      id: created.id,
      name: "Renamed Hermes",
      models: [{ id: "gpt-5.4", effort: null }],
      role_defaults: {
        worker: "gpt-5.4",
        orchestrator: null,
        reviewer: null,
      },
    });

    const listed = await request("GET", "/api/provider-profiles");
    expect(listed.json().profiles).toEqual([patched.json()]);
  });

  it("refuses a patch that takes another profile's name", async () => {
    await createProfile({ name: "First" });
    const second = await createProfile({ name: "Second" });

    const response = await request(
      "PATCH",
      `/api/provider-profiles/${second.id}`,
      { name: "first" },
    );

    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: "PROFILE_NAME_TAKEN" },
    });
  });

  it("answers PROFILE_NOT_FOUND when patching a missing profile", async () => {
    const response = await request("PATCH", "/api/provider-profiles/pp_gone", {
      name: "Still gone",
    });

    expect(response.status).toBe(404);
    expect(response.json()).toMatchObject({
      error: { code: "PROFILE_NOT_FOUND" },
    });
  });

  it("answers PROFILE_NOT_FOUND when deleting a missing profile", async () => {
    const response = await request("DELETE", "/api/provider-profiles/pp_gone");

    expect(response.status).toBe(404);
    expect(response.json()).toMatchObject({
      error: { code: "PROFILE_NOT_FOUND" },
    });
  });

  it("deletes a profile nothing references", async () => {
    const created = await createProfile();

    const response = await request(
      "DELETE",
      `/api/provider-profiles/${created.id}`,
    );

    expect(response.status).toBe(204);
    const listed = await request("GET", "/api/provider-profiles");
    expect(listed.json().profiles).toEqual([]);
  });

  it("refuses to delete a profile a board default names and reports the count", async () => {
    const profile = await createProfile();
    const boardId = await createBoard();
    const setDefault = await request("PATCH", `/api/boards/${boardId}`, {
      default_executor_profile_id: profile.id,
    });
    expect(setDefault.status).toBe(200);

    const response = await request(
      "DELETE",
      `/api/provider-profiles/${profile.id}`,
    );

    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: {
        code: "PROFILE_IN_USE",
        details: {
          board_count: 1,
          stage_count: 0,
          node_count: 0,
          run_count: 0,
        },
      },
    });
  });

  it("refuses to delete a profile a run names", async () => {
    const profile = await createProfile();
    const boardId = await createBoard({
      default_executor_profile_id: profile.id,
    });
    const nodeId = await createTask(boardId);
    // The card started itself when it landed ready; that run is the reference.
    expect(await runsForNode(boardId, nodeId)).toHaveLength(1);

    // Clearing the board default isolates the run reference.
    const cleared = await request("PATCH", `/api/boards/${boardId}`, {
      default_executor_profile_id: null,
    });
    expect(cleared.status).toBe(200);

    const response = await request(
      "DELETE",
      `/api/provider-profiles/${profile.id}`,
    );

    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: {
        code: "PROFILE_IN_USE",
        details: {
          board_count: 0,
          stage_count: 0,
          node_count: 0,
          run_count: 1,
        },
      },
    });
  });
});

describe("board executor default", () => {
  it("sets and clears a board's default executor profile", async () => {
    const profile = await createProfile();
    const boardId = await createBoard();

    const set = await request("PATCH", `/api/boards/${boardId}`, {
      default_executor_profile_id: profile.id,
    });
    expect(set.status).toBe(200);
    expect(set.json()).toMatchObject({
      id: boardId,
      default_executor_profile_id: profile.id,
    });

    const cleared = await request("PATCH", `/api/boards/${boardId}`, {
      default_executor_profile_id: null,
    });
    expect(cleared.status).toBe(200);
    expect(cleared.json()).toMatchObject({
      id: boardId,
      default_executor_profile_id: null,
    });
  });

  it("edits a board's name and goal", async () => {
    const boardId = await createBoard();

    const response = await request("PATCH", `/api/boards/${boardId}`, {
      name: "Renamed board",
      goal: "A sharper goal.",
    });

    expect(response.status).toBe(200);
    expect(response.json()).toMatchObject({
      id: boardId,
      name: "Renamed board",
      goal: "A sharper goal.",
    });
  });

  it("creates a board that names a default executor profile", async () => {
    const profile = await createProfile();

    const response = await request("POST", "/api/boards", {
      name: "Defaulted",
      goal: "Start with an executor.",
      template: "default",
      default_executor_profile_id: profile.id,
    });

    expect(response.status, JSON.stringify(response.json())).toBe(201);
    expect(response.json()).toMatchObject({
      default_executor_profile_id: profile.id,
    });
  });

  it("refuses a stage reviewer that offers no reviewer model", async () => {
    // The board gate alone left the stage — which is the level resolution reads
    // first — accepting a profile whose every review would then fail.
    const worker = await createProfile({ name: "Worker only" });
    const boardId = await createBoard({
      default_executor_profile_id: worker.id,
    });
    const graph = await request("GET", `/api/boards/${boardId}/graph`);
    const stage = (graph.json() as { stage_nodes: { id: string }[] })
      .stage_nodes[0]!;

    const refused = await request("PATCH", `/api/stages/${stage.id}`, {
      default_reviewer_profile_id: worker.id,
    });

    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.json())).toContain("no reviewer model");
  });

  it("refuses to take the reviewer model from a profile a board reviews with", async () => {
    const reviewer = await createProfile({
      name: "Reviewer",
      models: [{ id: "review-model" }],
      role_defaults: {
        worker: "review-model",
        orchestrator: null,
        reviewer: "review-model",
      },
    });
    const boardId = await createBoard({
      default_reviewer_profile_id: reviewer.id,
    });

    const stripped = await request(
      "PATCH",
      `/api/provider-profiles/${reviewer.id}`,
      {
        role_defaults: {
          worker: "review-model",
          orchestrator: null,
          reviewer: null,
        },
      },
    );

    expect(stripped.status).toBe(409);
    expect(JSON.stringify(stripped.json())).toContain(
      "reviewer default elsewhere",
    );
    expect(boardId).toBeTruthy();
  });

  it("refuses an effort level the platform does not offer", async () => {
    // Claude stops at `max`. `none` is a Hermes level; accepting it would store a
    // profile that throws at provider construction on its first run.
    const response = await request("POST", "/api/provider-profiles", {
      platform: "claude",
      name: "Wrong level",
      models: [{ id: "sonnet" }],
      role_defaults: { worker: "sonnet", orchestrator: null, reviewer: null },
      tool_permissions: {
        allowed_tools: [],
        denied_tools: [],
        filesystem_scope: "workspace",
        network_access: false,
      },
      effort: "none",
    });

    expect(response.status).toBe(400);
    expect(JSON.stringify(response.json())).toContain("does not offer effort");
    expect(JSON.stringify(response.json())).toContain("low, medium, high");
  });

  it("refuses to take the worker model from a profile a board defaults to", async () => {
    const worker = await createProfile({ name: "In use" });
    await createBoard({ default_executor_profile_id: worker.id });

    const stripped = await request(
      "PATCH",
      `/api/provider-profiles/${worker.id}`,
      { role_defaults: { worker: null, orchestrator: null, reviewer: null } },
    );

    expect(stripped.status).toBe(409);
    expect(JSON.stringify(stripped.json())).toContain("PROFILE_IN_USE");
  });

  it("refuses a board default whose platform has no adapter", async () => {
    // `platforms.enabled` is the adapter set this process actually has. A profile
    // for a platform outside it is still storable config, but naming it as a board
    // default promises a run the engine will refuse later — so it refuses now.
    const soloDirectory = mkdtempSync(join(tmpdir(), "work-graph-solo-"));
    const soloDatabase = openDatabase(join(soloDirectory, "work-graph.sqlite"));
    const solo = buildServer({
      database: soloDatabase,
      localToken: undefined,
      allowedOrigin: "http://127.0.0.1:4318",
      logger: false,
      platforms: { enabled: ["hermes"], loginShellLookup: () => null },
    });
    await solo.ready();

    try {
      const profile = await solo.inject({
        method: "POST",
        url: "/api/provider-profiles",
        headers: { origin: "http://127.0.0.1:4318" },
        payload: {
          platform: "claude",
          name: "Claude",
          models: [{ id: "sonnet" }],
          role_defaults: {
            worker: "sonnet",
            orchestrator: null,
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
      expect(profile.statusCode).toBe(201);
      const profileId = (profile.json() as { id: string }).id;

      const refused = await solo.inject({
        method: "POST",
        url: "/api/boards",
        headers: { origin: "http://127.0.0.1:4318" },
        payload: {
          name: "Promises a run",
          goal: "The engine cannot run claude here.",
          default_executor_profile_id: profileId,
        },
      });
      expect(refused.statusCode).toBe(400);
      expect(refused.body).toContain("claude");
      expect(refused.body).toContain("hermes");
    } finally {
      await solo.close();
      closeDatabase(soloDatabase);
      rmSync(soloDirectory, { recursive: true, force: true });
    }
  });

  it("sets a board reviewer and clears it again", async () => {
    const worker = await createProfile({ name: "Worker" });
    const reviewer = await createProfile({
      name: "Reviewer",
      models: [{ id: "review-model" }],
      role_defaults: {
        worker: "review-model",
        orchestrator: null,
        reviewer: "review-model",
      },
    });
    const boardId = await createBoard({
      default_executor_profile_id: worker.id,
      default_reviewer_profile_id: reviewer.id,
    });

    const created = await request("GET", `/api/boards`);
    const board = (
      created.json() as {
        boards: { id: string; default_reviewer_profile_id: string | null }[];
      }
    ).boards.find((entry) => entry.id === boardId);
    expect(board?.default_reviewer_profile_id).toBe(reviewer.id);

    // A profile with no reviewer model cannot be the reviewer: the reference would
    // be accepted and every review would then fail as reviewer_model_missing.
    const noReviewerModel = await request("PATCH", `/api/boards/${boardId}`, {
      default_reviewer_profile_id: worker.id,
    });
    expect(noReviewerModel.status).toBe(400);
    expect(JSON.stringify(noReviewerModel.json())).toContain(
      "no reviewer model",
    );

    const cleared = await request("PATCH", `/api/boards/${boardId}`, {
      default_reviewer_profile_id: null,
    });
    expect(cleared.status).toBe(200);
    expect(
      (cleared.json() as { default_reviewer_profile_id: string | null })
        .default_reviewer_profile_id,
    ).toBeNull();
  });

  it("refuses a board default naming a profile that does not exist", async () => {
    const boardId = await createBoard();

    const response = await request("PATCH", `/api/boards/${boardId}`, {
      default_executor_profile_id: "pp_missing",
    });

    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
  });

  it("refuses board creation with a default profile that does not exist", async () => {
    const response = await request("POST", "/api/boards", {
      name: "Broken default",
      goal: "Refuse an unresolvable executor.",
      template: "default",
      default_executor_profile_id: "pp_missing",
    });

    expect(response.status).toBe(400);
    expect(response.json()).toMatchObject({
      error: { code: "VALIDATION_ERROR" },
    });
  });
});

describe("executor resolution failures", () => {
  it("reports every empty level when no executor profile is assigned", async () => {
    const boardId = await createBoard();
    const nodeId = await createTask(boardId);

    const response = await request("POST", `/api/nodes/${nodeId}/runs`, {});

    expect(response.status).toBe(409);
    expect(response.json()).toMatchObject({
      error: { code: "EXECUTOR_UNAVAILABLE" },
    });
    const issues = response.json().error.details.issues as EngineIssue[];
    expect(issues.map((issue) => issue.level)).toEqual(
      expect.arrayContaining(["node", "stage", "board", "profiles"]),
    );
    for (const issue of issues) {
      expect(typeof issue.reason).toBe("string");
      expect(issue.reason!.length).toBeGreaterThan(0);
    }
  });

  it("does not name the profiles level when a profile exists but is unassigned", async () => {
    await createProfile();
    const boardId = await createBoard();
    const nodeId = await createTask(boardId);

    const response = await request("POST", `/api/nodes/${nodeId}/runs`, {});

    expect(response.status).toBe(409);
    const issues = response.json().error.details.issues as EngineIssue[];
    const levels = issues.map((issue) => issue.level);
    expect(levels).toEqual(expect.arrayContaining(["node", "stage", "board"]));
    expect(levels).not.toContain("profiles");
  });
});
