import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../src/db/client";
import { GraphRepository } from "../src/graph/repository";
import { buildServer } from "../src/http/server";
import { RunCommandService, retryRunInput } from "../src/runs/commands";
import { RunRepository, type CreateRunInput } from "../src/runs/repository";
import type { FastifyInstance } from "fastify";
import {
  providerProfileSchema,
  retryPolicySchema,
  stageNodeSchema,
  workNodeSchema,
  type Run,
} from "@work-graph/contracts";
import * as ids from "./support/ids";

const TOKEN = "retry-token";
const ORIGIN = "http://127.0.0.1:4318";
const NOW = "2026-11-29T00:00:00.000Z";
const directories: string[] = [];

const HERMES_PROFILE = "profile_hermes";
const CLAUDE_PROFILE = "profile_claude";
const HERMES_PROFILE_2 = "profile_hermes_two";

let handle: DatabaseHandle;
let graph: GraphRepository;
let runs: RunRepository;
let commands: RunCommandService;
let app: FastifyInstance;
let boardId: ReturnType<typeof ids.boardId>;
let nodeId: ReturnType<typeof ids.nodeId>;

function hermesRun(overrides: Partial<CreateRunInput> = {}): CreateRunInput {
  return {
    node_id: nodeId,
    platform: "hermes",
    model: "model-a",
    executor_profile_id: HERMES_PROFILE,
    policy_version: 1,
    provider_session_id: "s_hermes",
    provider_profile: "hermes",
    provider_name: "hermes",
    provider_version: "1.2.3",
    // The contract keeps the runtime snapshot all-or-nothing, so a run with a
    // session carries every field.
    provider_capabilities: {
      transport: "oneshot_stream_json",
      protocol_version: "1",
      source_liveness: "unverified",
      session_identity: true,
      exact_resume: true,
      resume_fallback: "none",
      steering: false,
      interrupt: true,
      permission_prompts: false,
      question_prompts: false,
      plan_dialogs: false,
      elicitation: false,
      usage: true,
      cost: false,
      context_window: null,
      structured_activity: true,
      access_modes: ["read_only"],
    },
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
    ...overrides,
  } as CreateRunInput;
}

beforeEach(async () => {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-retry-"));
  directories.push(directory);
  handle = openDatabase(join(directory, "work-graph.sqlite"));
  graph = new GraphRepository(handle);
  runs = new RunRepository(handle);
  commands = new RunCommandService({ database: handle, runs, graph });

  boardId = graph.createBoard({
    id: ids.boardId("b_retry"),
    name: "Retry",
    goal: "Switch provider on a finished run",
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: NOW,
    updated_at: NOW,
  }).id;
  // A work node is projected only once it sits in a stage, and the retry path
  // reads the projected node.
  const stageId = graph.createStageNode(
    stageNodeSchema.parse({
      id: "s_retry",
      board_id: boardId,
      kind: "stage",
      title: "Todo",
      body: "",
      workflow_state: "todo",
      stage_node_id: null,
      stage: {
        description: "Todo stage",
        guide_markdown: "Work the node.",
        color_token: "blue",
        icon: "list-checks",
        policy: {},
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      },
      metadata: {},
      created_at: NOW,
      updated_at: NOW,
    }),
  ).id;
  for (const profile of [
    {
      id: HERMES_PROFILE,
      name: "hermes",
      platform: "hermes" as const,
      model: "model-a",
    },
    {
      id: HERMES_PROFILE_2,
      name: "hermes two",
      platform: "hermes" as const,
      model: "model-a",
    },
    {
      id: CLAUDE_PROFILE,
      name: "claude",
      platform: "claude" as const,
      model: "model-c",
    },
  ]) {
    graph.createProviderProfile(
      providerProfileSchema.parse({
        id: profile.id,
        name: profile.name,
        platform: profile.platform,
        config: {},
        models: [{ id: profile.model }],
        role_defaults: {
          worker: profile.model,
          orchestrator: null,
          reviewer: null,
        },
        capabilities: {},
        tool_permissions: {
          allowed_tools: ["Read"],
          denied_tools: [],
          filesystem_scope: "workspace",
          network_access: false,
        },
        created_at: NOW,
        updated_at: NOW,
      }),
    );
  }
  nodeId = graph.createWorkNode(
    workNodeSchema.parse({
      id: "n_retry",
      board_id: boardId,
      kind: "work",
      title: "A task",
      body: "",
      workflow_state: "todo",
      stage_node_id: stageId,
      parent_node_id: null,
      executor_platform: "hermes",
      executor_profile_id: HERMES_PROFILE,
      model_override: null,
      reviewer_profile_id: null,
      review_required: false,
      allow_decompose_override: null,
      retry_policy: retryPolicySchema.parse({ max_attempts: 3 }),
      workspace_id: null,
      priority: 0,
      acceptance_criteria: [],
      metadata: {},
      created_at: NOW,
      updated_at: NOW,
    }),
  ).id;

  app = await buildServer({
    database: handle,
    localToken: TOKEN,
    allowedOrigin: ORIGIN,
    runCommands: commands,
  });
});

afterEach(async () => {
  await app.close();
  closeDatabase(handle);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function settled(run: Run): Run {
  return runs.updateRun({
    ...run,
    status: "failed",
    ended_at: NOW,
    exit_reason: "Provider failed.",
    retryability: "retriable",
    retry_reason: "provider_failed",
    retry_actions: [
      { action: "retry_same", enabled: true, disabled_reason: null },
    ],
    error: { code: "provider_failed", message: "boom", detail: null },
  });
}

async function retry(runId: number, body: Record<string, unknown> = {}) {
  return app.inject({
    method: "POST",
    url: `/api/runs/${runId}/retry`,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      origin: ORIGIN,
      "content-type": "application/json",
    },
    payload: body,
  });
}

describe("retryRunInput", () => {
  it("keeps the session when nothing about the runtime changes", () => {
    const failed = runs.createRun(hermesRun());

    expect(
      retryRunInput(failed, {
        platform: failed.platform,
        profile_id: failed.executor_profile_id,
        model: failed.model,
      }).provider_session_id,
    ).toBe("s_hermes");
  });

  it("drops the session when the caller asks for a fresh one", () => {
    const failed = runs.createRun(hermesRun());

    // Keeping the runtime identical would normally resume; a spent turn budget is
    // the case for starting over, so the request wins.
    expect(
      retryRunInput(
        failed,
        {
          platform: failed.platform,
          profile_id: failed.executor_profile_id,
          model: failed.model,
        },
        true,
      ).provider_session_id,
    ).toBeNull();
  });

  it("drops the session when the platform changes", () => {
    const failed = runs.createRun(hermesRun());

    const next = retryRunInput(failed, {
      platform: "claude",
      profile_id: CLAUDE_PROFILE,
      model: "model-c",
    });

    // A session belongs to the provider that produced it: resuming it under
    // another adapter is a session id nothing on that side can honour.
    expect(next.provider_session_id).toBeNull();
    expect(next.provider_profile).toBeUndefined();
    expect(next.platform).toBe("claude");
    expect(next.retry_of_run_id).toBe(failed.id);
  });
});

describe("POST /api/runs/:id/retry", () => {
  it("switches a settled run to the other provider with a fresh session", async () => {
    const failed = settled(runs.createRun(hermesRun()));

    const response = await retry(failed.id, {
      platform: "claude",
      executor_profile_id: CLAUDE_PROFILE,
    });

    const body = response.json();
    expect(response.statusCode, JSON.stringify(body)).toBe(201);
    const run = body.run as Run;
    expect(run.platform).toBe("claude");
    expect(run.provider_session_id).toBeNull();
    expect(run.retry_of_run_id).toBe(failed.id);
    // The previous provider's model is not carried across: the target profile's
    // worker model is what the new run asks for.
    expect(run.model).toBe("model-c");
    const events = runs.listRunEvents(run.id);
    expect(events.map((event) => event.type)).toEqual([
      "run.retry_scheduled",
      "run.queued",
    ]);
    // The scheduling event is the audit record of why a run was replaced.
    expect(events[0]!.payload).toMatchObject({
      strategy: "change_platform",
      prior_run_id: failed.id,
    });
  });

  it("names a profile-only switch in the scheduling event", async () => {
    const failed = settled(runs.createRun(hermesRun()));

    const response = await retry(failed.id, {
      executor_profile_id: HERMES_PROFILE_2,
    });

    expect(response.statusCode).toBe(201);
    const run = response.json().run as Run;
    expect(run.executor_profile_id).toBe(HERMES_PROFILE_2);
    expect(run.provider_session_id).toBeNull();
    const scheduled = runs
      .listRunEvents(run.id)
      .find((event) => event.type === "run.retry_scheduled");
    expect(scheduled?.payload).toMatchObject({ strategy: "change_profile" });
  });

  it("keeps the run's own profile when the request names none", async () => {
    const failed = settled(
      runs.createRun(hermesRun({ executor_profile_id: HERMES_PROFILE_2 })),
    );

    const response = await retry(failed.id, {});

    const body = response.json();
    expect(response.statusCode, JSON.stringify(body)).toBe(201);
    // Two profiles share the hermes platform; an empty body must not move the
    // run to whichever profile of that platform comes first.
    expect(body.run.executor_profile_id).toBe(HERMES_PROFILE_2);
    expect(body.run.provider_session_id).toBe(failed.provider_session_id);
    expect(body.run.model).toBe(failed.model);
  });

  it("refuses a model the target profile does not offer", async () => {
    const failed = settled(runs.createRun(hermesRun()));

    const response = await retry(failed.id, {
      platform: "claude",
      model: "model-a",
    });

    // model-a is the hermes model; the claude profile offers model-c.
    expect(response.statusCode, JSON.stringify(response.json())).toBe(409);
    expect(response.json().error).toMatchObject({ code: "MODEL_NOT_OFFERED" });
  });

  it("refuses a second replacement while the first is still live", async () => {
    const failed = settled(runs.createRun(hermesRun()));
    await retry(failed.id, { platform: "claude" });

    const again = await retry(failed.id, { platform: "claude" });

    // Two replacements of one run would fork the lineage; the node already has
    // the run the first request queued.
    expect(again.statusCode, JSON.stringify(again.json())).toBe(409);
    expect(again.json().error).toMatchObject({ code: "ACTIVE_RUN_EXISTS" });
  });

  it("refuses a second replacement once the first has settled", async () => {
    const failed = settled(runs.createRun(hermesRun()));
    const first = (await retry(failed.id, { platform: "claude" })).json()
      .run as Run;
    settled(first);

    const again = await retry(failed.id, { platform: "claude" });

    expect(again.statusCode, JSON.stringify(again.json())).toBe(409);
    expect(again.json().error).toMatchObject({ code: "RUN_ALREADY_REPLACED" });
  });

  it("refuses a live run whose status only looks settled", async () => {
    const waiting = runs.createRun(
      hermesRun({
        status: "waiting_input",
        started_at: NOW,
        workspace_id: "ws_retry",
      }),
    );

    const response = await retry(waiting.id, { platform: "claude" });

    // waiting_input is live: the run still holds its provider, so replacing it
    // would give one node two live runs.
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({ code: "RUN_NOT_SETTLED" });
  });

  it("replaces a run whose node is no longer placed in a stage", async () => {
    const failed = settled(runs.createRun(hermesRun()));
    graph.moveNode(nodeId, null);

    const response = await retry(failed.id, { platform: "claude" });

    // The policy and the board live on the work row, so an unplaced node is not
    // a reason to tell the reader its node does not exist.
    expect(response.statusCode, JSON.stringify(response.json())).toBe(201);
  });

  it("refuses to replace a run that has not settled", async () => {
    const running = runs.createRun(
      hermesRun({
        status: "running",
        started_at: NOW,
        // A started run always has a workspace; the contract enforces it.
        workspace_id: "ws_retry",
      }),
    );

    const response = await retry(running.id, { platform: "claude" });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({
      code: "RUN_NOT_SETTLED",
    });
  });

  it("refuses a profile that does not belong to the requested platform", async () => {
    const failed = settled(runs.createRun(hermesRun()));

    const response = await retry(failed.id, {
      platform: "claude",
      executor_profile_id: HERMES_PROFILE,
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({
      code: "EXECUTOR_UNAVAILABLE",
    });
  });
});

describe("RunRepository.completionSummary", () => {
  it("returns what the run concluded, and null when nothing was recorded", () => {
    const run = runs.createRun(
      hermesRun({
        status: "completed",
        started_at: NOW,
        ended_at: NOW,
        exit_reason: "Completed.",
        workspace_id: "ws_retry",
      }),
    );
    expect(runs.completionSummary(run.id)).toBeNull();

    runs.appendEvent({
      board_id: boardId,
      node_id: nodeId,
      run_id: run.id,
      type: "run.completed",
      actor_type: "engine",
      actor_id: "engine",
      payload: {
        platform: "hermes",
        model: "model-a",
        attempt: 1,
        summary: "Fixed the parser in two places.",
      },
    } as Parameters<RunRepository["appendEvent"]>[0]);

    // A provider switch inherits this line; without it the next adapter knows
    // only that an attempt happened.
    expect(runs.completionSummary(run.id)).toBe(
      "Fixed the parser in two places.",
    );
  });
});

describe("RunCommandService.retryWith", () => {
  it("refuses a platform the node's retry policy excludes", () => {
    // The run carries the policy, which is the one the door reads: the scheduling
    // event records it, so a switch it forbids is refused rather than accepted
    // and logged.
    graph.updateWorkNode(nodeId, {
      retry_policy: retryPolicySchema.parse({
        max_attempts: 3,
        allowed_platforms: ["hermes"],
      }),
    });
    const failed = settled(runs.createRun(hermesRun()));

    expect(() =>
      commands.replacementFor(failed, {
        platform: "claude",
        executor_profile_id: CLAUDE_PROFILE,
        model: "model-c",
      }),
    ).toThrow(
      expect.objectContaining({ code: "PLATFORM_NOT_ALLOWED" }) as Error,
    );
  });

  it("moves a platform-only override to that platform's own profile and model", () => {
    const failed = settled(runs.createRun(hermesRun()));
    // Naming only the platform asks to move there. Keeping the old provider's
    // profile and model would queue a run no adapter can start, so the target is
    // resolved to the platform's own executor — the same answer the route gives
    // for the same request, because one door must not be stricter than another.
    const queued = commands.replacementFor(failed, { platform: "claude" });

    expect(queued.run.platform).toBe("claude");
    expect(queued.run.executor_profile_id).toBe(CLAUDE_PROFILE);
    expect(queued.run.model).toBe("model-c");
    expect(queued.run.provider_session_id).toBeNull();
    const scheduled = queued.events.find(
      (event) => event.type === "run.retry_scheduled",
    );
    expect(scheduled?.payload).toMatchObject({ strategy: "change_platform" });
  });

  it("accepts a same-platform override that names the model it runs", () => {
    const failed = settled(runs.createRun(hermesRun()));
    // Naming the platform the run already has is not a switch: the run keeps its
    // own profile, and the model named is one that profile offers, so there is
    // nothing incoherent left to refuse.
    const queued = commands.replacementFor(failed, {
      platform: "hermes",
      model: "model-a",
    });

    expect(queued.run.platform).toBe("hermes");
    expect(queued.run.executor_profile_id).toBe(HERMES_PROFILE);
    expect(queued.run.model).toBe("model-a");
    expect(queued.run.provider_session_id).toBe("s_hermes");
  });

  it("settles the run's status before it judges the override", () => {
    const running = runs.createRun(
      hermesRun({
        status: "running",
        started_at: NOW,
        workspace_id: "ws_retry",
      }),
    );
    // A partial override used to be refused before the run was looked at, so a
    // live run heard about its request instead of about its own state.
    expect(() =>
      commands.replacementFor(running, { platform: "claude" }),
    ).toThrow(expect.objectContaining({ code: "RUN_NOT_SETTLED" }) as Error);
  });

  it("validates the executor even when no override is named", () => {
    const created = settled(runs.createRun(hermesRun({ model: "model-b" })));
    const policy = retryPolicySchema.parse({ max_attempts: 3 });

    // The supervisor retries with no overrides at all, and a run used to be
    // created blind. Resolution sits where the run is created, so that door is
    // checked too: model-b is not one the run's profile offers.
    expect(() =>
      commands.retryFailed(created, policy, {
        retryability: "not_applicable",
        reason: null,
        retry_actions: [],
      }),
    ).toThrow(expect.objectContaining({ code: "MODEL_NOT_OFFERED" }) as Error);
    expect(runs.listRuns(nodeId)).toHaveLength(1);
  });

  it("refuses to re-home a run whose executor profile is gone", () => {
    const created = settled(runs.createRun(hermesRun()));
    // No delete path exists yet, so the state is built on the value the route
    // would hold after one: the resolution runs before anything is written.
    const failed = { ...created, executor_profile_id: "profile_removed" };

    // The caller named nothing, so it asked to keep its executor. Falling back
    // to the first profile on the platform would move the run and drop its
    // session without saying so.
    expect(() => commands.replacementFor(failed, {})).toThrow(
      expect.objectContaining({ code: "EXECUTOR_UNAVAILABLE" }) as Error,
    );
  });

  it("drops the session when only the model changes", () => {
    const failed = runs.createRun(hermesRun());

    const next = retryRunInput(failed, {
      platform: failed.platform,
      profile_id: failed.executor_profile_id,
      model: "model-b",
    });

    expect(next.provider_session_id).toBeNull();
    expect(next.model).toBe("model-b");
    expect(next.platform).toBe(failed.platform);
  });
});
