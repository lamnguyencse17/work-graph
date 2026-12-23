import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  retryPolicySchema,
  type Event,
  type RetryPolicy,
} from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../../src/db/client";
import { closeDatabase, openDatabase } from "../../src/db/client";
import { EventBroker } from "../../src/events";
import { GraphRepository } from "../../src/graph/repository";
import { RunQueueRepository } from "../../src/runtime/queue";
import type { RunProvider } from "../../src/runtime/provider";
import { RunSupervisor } from "../../src/runtime/supervisor";
import { RunRepository, type CreateRunInput } from "../../src/runs/repository";
import { WorkflowMetadataRepository } from "../../src/workflow/repository";
import * as ids from "../support/ids";

/**
 * The idle sweep: what the supervisor does when nobody is asking for anything.
 *
 * A loop that only reacts to writes never notices a lease whose engine stopped
 * renewing it, and never notices a provider that has gone quiet. Both look like
 * a working engine from the outside, which is why they are swept on a timer
 * rather than checked when convenient.
 */

const CREATED_AT = "2026-11-29T00:00:00.000Z";
const BOARD_ID = "b_watchdog";
const STAGE_ID = "s_watchdog";
const NODE_ID = "n_watchdog";
const PROFILE_ID = "pp_watchdog";

class ManualClock {
  now = CREATED_AT;
  readonly sleepers: Array<{ at: number; resolve: () => void }> = [];

  clock = (): string => this.now;

  sleep = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => {
      this.sleepers.push({
        at: new Date(this.now).getTime() + milliseconds,
        resolve,
      });
    });

  advance(milliseconds: number): void {
    const target = new Date(this.now).getTime() + milliseconds;
    for (;;) {
      const due = this.sleepers
        .filter((sleeper) => sleeper.at <= target)
        .sort((left, right) => left.at - right.at)[0];
      if (due === undefined) break;
      this.sleepers.splice(this.sleepers.indexOf(due), 1);
      this.now = new Date(due.at).toISOString();
      due.resolve();
    }
    this.now = new Date(target).toISOString();
  }
}

/** A provider that produces one progress record and then holds the turn open. */
class HangingProvider implements RunProvider {
  entered = false;

  async *execute(input: {
    run: unknown;
    workspacePath: string;
    signal: AbortSignal;
  }): AsyncIterable<{ type: "progress"; payload: Record<string, number> }> {
    this.entered = true;
    yield { type: "progress", payload: { step: 1, total: 1 } };
    await new Promise<void>((resolve) => {
      if (input.signal.aborted) {
        resolve();
        return;
      }
      input.signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }
}

class FinishingProvider implements RunProvider {
  async *execute(): AsyncIterable<{
    type: "completion";
    payload: { summary: string };
  }> {
    yield { type: "completion", payload: { summary: "Done." } };
  }
}

const POLICY: RetryPolicy = retryPolicySchema.parse({
  max_attempts: 1,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
});

let directory: string;
let handle: DatabaseHandle;
let clock: ManualClock;
let runs: RunRepository;
let queue: RunQueueRepository;
let supervisor: RunSupervisor | undefined;

function seed(): void {
  handle.sqlite
    .prepare(
      "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      PROFILE_ID,
      "hermes",
      "Watchdog",
      '[{"id":"model-a"}]',
      "{}",
      '{"allowed_tools":[],"denied_tools":[],"filesystem_scope":"workspace","network_access":false}',
      CREATED_AT,
      CREATED_AT,
    );
  handle.sqlite
    .prepare(
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
    )
    .run(BOARD_ID, "Watchdog", "Goal", CREATED_AT, CREATED_AT);
  handle.sqlite
    .prepare(
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, 'stage', ?, '', ?, ?, ?, '{}', ?, ?)`,
    )
    .run(
      STAGE_ID,
      BOARD_ID,
      "todo",
      "todo",
      0,
      JSON.stringify({
        description: "Work that has not started",
        guide_markdown: "Pick this up.",
        color_token: null,
        icon: null,
        policy: {},
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      }),
      CREATED_AT,
      CREATED_AT,
    );
  handle.sqlite
    .prepare(
      "insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      NODE_ID,
      BOARD_ID,
      "Task",
      "",
      "todo",
      STAGE_ID,
      "{}",
      CREATED_AT,
      CREATED_AT,
    );
}

function createRun(): number {
  const input: CreateRunInput = {
    node_id: ids.nodeId(NODE_ID),
    platform: "hermes",
    model: "model-a",
    executor_profile_id: PROFILE_ID,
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
  };
  const run = runs.createRun(input);
  runs.appendEvent({
    board_id: ids.boardId(BOARD_ID),
    node_id: ids.nodeId(NODE_ID),
    run_id: run.id,
    type: "run.queued",
    actor_type: "engine",
    actor_id: "engine",
    payload: {
      platform: run.platform,
      model: run.model,
      attempt: run.attempt,
      retry_policy: POLICY,
    },
  });
  return run.id;
}

const errors: Array<{ operation: string; message: string }> = [];

function start(
  provider: RunProvider,
  overrides: { readonly idleSweepMs: number; readonly stallAfterMs?: number },
): RunSupervisor {
  errors.length = 0;
  supervisor = new RunSupervisor({
    database: handle,
    queue,
    runs,
    workflow: new WorkflowMetadataRepository(handle),
    graph: new GraphRepository(handle),
    eventBroker: new EventBroker(),
    workspaceRoot: join(directory, "workspaces"),
    provider,
    owner: "engine_watchdog",
    leaseMs: 60_000,
    heartbeatMs: 5_000,
    clock: clock.clock,
    sleep: clock.sleep,
    idleSweepMs: overrides.idleSweepMs,
    onError: (error) => errors.push(error),
    ...(overrides.stallAfterMs === undefined
      ? {}
      : { stallAfterMs: overrides.stallAfterMs }),
  });
  return supervisor;
}

async function flush(rounds = 8): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

/**
 * Moves the clock in small steps, giving the loop a turn after each one.
 *
 * The trailing flush is not decoration: a sweep released by the last advance
 * runs its continuation on a microtask, and asserting before that turn reads the
 * state from before the sweep.
 */
async function settle(rounds = 8): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await flush(2);
    clock.advance(50);
  }
  await flush(10);
}

function eventsOf(runId: number, type: Event["type"]): Event[] {
  return runs.listRunEvents(runId).filter((event) => event.type === type);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-watchdog-"));
  handle = openDatabase(join(directory, "watchdog.sqlite"));
  clock = new ManualClock();
  runs = new RunRepository(handle, { clock: clock.clock });
  queue = new RunQueueRepository(handle, clock.clock);
  seed();
});

afterEach(async () => {
  await supervisor?.stop();
  supervisor = undefined;
  closeDatabase(handle);
  rmSync(directory, { recursive: true, force: true });
});

describe("the idle sweep", () => {
  it("reclaims a lease that expired while nobody was watching", async () => {
    // The supervisor is already running and has found nothing to do. A lease
    // that expires after that is only visible to a sweep: nothing writes, so
    // nothing wakes the loop.
    const running = start(new FinishingProvider(), { idleSweepMs: 1_000 });
    await running.start();
    await settle();

    const runId = createRun();
    const claimedAt = clock.clock();
    expect(
      queue.claim(
        runId,
        "engine_dead",
        claimedAt,
        new Date(Date.parse(claimedAt) + 1_000).toISOString(),
      ),
    ).not.toBeNull();
    expect(runs.getRun(runId)?.lease_owner).toBe("engine_dead");

    // The sweeper is told nothing; the clock is the only thing that moves.
    clock.advance(2_000);
    await settle(20);

    const reclaimed = runs.getRun(runId);
    expect(reclaimed).not.toBeNull();
    // The claim never started a provider, so it goes back in the queue and the
    // live engine picks it up rather than the run being lost.
    expect(reclaimed?.lease_owner).toBeNull();
    expect(["queued", "starting", "running", "completed"]).toContain(
      reclaimed?.status,
    );
    await settle(20);
    expect(runs.getRun(runId)?.status).toBe("completed");
  });

  it("stamps the sweep so a watchdog can tell idle from wedged", async () => {
    const running = start(new FinishingProvider(), { idleSweepMs: 1_000 });
    await running.start();
    await settle();

    expect(running.health).toMatchObject({
      owner: "engine_watchdog",
      running: true,
      active_runs: 0,
      stalled_runs: 0,
    });
    // The boot stamp: a fresh engine has swept as recently as it started.
    const booted = running.health.last_sweep_at;
    expect(booted).not.toBeNull();

    clock.advance(1_000);
    await settle(10);

    const swept = running.health.last_sweep_at;
    expect(swept).not.toBe(booted);
    // A sweep ran after the boot stamp and within one interval of now: the loop
    // is alive, which is the whole signal a watchdog needs.
    expect(Date.parse(swept!)).toBeGreaterThan(Date.parse(booted!));
    expect(Date.parse(clock.clock()) - Date.parse(swept!)).toBeLessThanOrEqual(
      1_000,
    );
  });

  it("records a silent run once, and keeps the card working", async () => {
    const provider = new HangingProvider();
    const runId = createRun();
    const running = start(provider, {
      idleSweepMs: 1_000,
      stallAfterMs: 3_000,
    });
    await running.start();

    for (let tick = 0; tick < 40 && !provider.entered; tick += 1) {
      await flush(2);
      clock.advance(250);
    }
    expect(provider.entered).toBe(true);
    // The progress record has to be on disk before the silence starts, or the
    // measurement below is of a run that had not written anything yet.
    await settle(4);

    // Past the stall threshold: one progress record, then silence.
    clock.advance(4_000);
    await settle(20);

    const stalled = eventsOf(runId, "run.stalled");
    expect(errors, "the sweep reported no errors").toEqual([]);
    expect(stalled).toHaveLength(1);
    expect(stalled[0]?.payload).toMatchObject({ phase: "executing" });
    expect(Number(stalled[0]?.payload.silent_for_ms)).toBeGreaterThanOrEqual(
      3_000,
    );
    expect(running.health.stalled_runs).toBe(1);
    // A stall is a report, not a kill: the run is still the one executing.
    expect(runs.getRun(runId)?.status).toBe("running");

    // Sweeping again must not repeat it: one silence is one fact.
    clock.advance(5_000);
    await settle(20);
    expect(eventsOf(runId, "run.stalled")).toHaveLength(1);
  });
});
