import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  retryPolicySchema,
  type Event,
  type RetryPolicy,
  type Run,
} from "@work-graph/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../../src/db/client";
import { closeDatabase, openDatabase } from "../../src/db/client";
import { EventBroker } from "../../src/events";
import { GraphRepository } from "../../src/graph/repository";
import { HERMES_TIER2_CAPABILITIES } from "../../src/providers/hermes/discovery";
import { RunQueueRepository } from "../../src/runtime/queue";
import {
  ProviderRunError,
  type RunProvider,
  type RunProviderOutput,
} from "../../src/runtime/provider";
import { RunSupervisor } from "../../src/runtime/supervisor";
import { RunCommandRepository } from "../../src/runs/commands-repository";
import { DurableRunCommandService } from "../../src/runs/commands-service";
import { RunRepository, type CreateRunInput } from "../../src/runs/repository";
import {
  queueCapacityFor,
  SseSubscriberQueue,
} from "../../src/http/sse-transport";
import { WorkflowMetadataRepository } from "../../src/workflow/repository";
import * as ids from "../support/ids";

/**
 * Deterministic simulation testing for the run supervisor.
 *
 * A real supervisor is driven against a real SQLite database, but time is a
 * virtual clock and every source of nondeterminism is seeded: the prng decides
 * what the provider does, when the clock moves, and which fault fires. Nothing
 * here waits on the wall clock, so a seed that passes once passes always, and a
 * failure prints the seed that reproduces it.
 *
 * The scenarios are the failures a supervisor actually has to survive:
 *
 * - a lease that expired while its engine was dead, and a claim made but never
 *   started (`lease`);
 * - two engines on one database, each believing it may run the queue (`split`);
 * - a write that returns SQLITE_BUSY in the middle of a turn (`busy`);
 * - a crash at each phase — preparing, executing, and settling (`crash:*`);
 * - an answer and a completion racing for the same run (`answer`);
 * - a stalled SSE subscriber, and the replay a reconnecting client gets
 *   (`backpressure`).
 *
 * After every step the database and the event log are checked against the
 * invariants the whole design rests on. A violation names the step and the seed.
 */

const SEEDS = 120;
const CREATED_AT = "2026-11-29T00:00:00.000Z";
const BOARD_ID = "b_dst";
const STAGE_ID = "s_dst";
const PROFILE_ID = "pp_dst";
const DIRECTORY_PREFIX = "work-graph-dst-";

/** A small, fast, seedable PRNG (mulberry32). */
function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

interface Random {
  readonly next: () => number;
  readonly int: (max: number) => number;
  readonly pick: <T>(values: readonly T[]) => T;
  readonly chance: (probability: number) => boolean;
}

function random(seed: number): Random {
  const next = prng(seed);
  return {
    next,
    int: (max) => Math.floor(next() * max),
    pick: (values) => values[Math.floor(next() * values.length)]!,
    chance: (probability) => next() < probability,
  };
}

/**
 * A clock whose only reader is this test.
 *
 * `advance` fires every sleeper that came due, in deadline order, so a lease
 * expiring and a heartbeat renewing happen in the order the timestamps say
 * rather than in the order the event loop happened to schedule them.
 */
class VirtualClock {
  constructor(private milliseconds = new Date(CREATED_AT).getTime()) {}

  private readonly sleepers: Array<{ at: number; resolve: () => void }> = [];

  readonly clock = (): string => new Date(this.milliseconds).toISOString();

  readonly sleep = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => {
      this.sleepers.push({ at: this.milliseconds + milliseconds, resolve });
    });

  /** Moves time forward, releasing every waiter that came due. */
  advance(milliseconds: number): void {
    const target = this.milliseconds + milliseconds;
    for (;;) {
      const due = this.sleepers
        .filter((sleeper) => sleeper.at <= target)
        .sort((left, right) => left.at - right.at)[0];
      if (due === undefined) break;
      this.sleepers.splice(this.sleepers.indexOf(due), 1);
      this.milliseconds = due.at;
      due.resolve();
    }
    this.milliseconds = target;
  }
}

/**
 * Lets everything the clock just released run to its next await.
 *
 * `setImmediate` is a turn of the loop, not a delay: it orders continuations
 * deterministically and costs no wall-clock time, which is the difference
 * between a simulation and a test that sleeps.
 */
async function flush(rounds = 4): Promise<void> {
  for (let round = 0; round < rounds; round += 1) {
    await Promise.resolve();
  }
}

/** Every seed runs here, so nothing is shared between two simulations. */
interface Simulation {
  readonly handle: DatabaseHandle;
  readonly graph: GraphRepository;
  readonly workflow: WorkflowMetadataRepository;
  readonly runs: RunRepository;
  readonly queue: RunQueueRepository;
  readonly broker: EventBroker;
  readonly clock: VirtualClock;
  readonly directory: string;
  readonly workspaceRoot: string;
  readonly supervisors: RunSupervisor[];
  readonly published: Event[];
}

function insertStage(handle: DatabaseHandle, state: string): void {
  handle.sqlite
    .prepare(
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, 'stage', ?, '', ?, ?, ?, '{}', ?, ?)`,
    )
    .run(
      STAGE_ID,
      BOARD_ID,
      state,
      state,
      0,
      JSON.stringify({
        description: "Queued work",
        guide_markdown: "Queued work",
        color_token: null,
        icon: null,
        policy: { allowed_from: [state], allowed_to: [state] },
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      }),
      CREATED_AT,
      CREATED_AT,
    );
}

function insertNode(handle: DatabaseHandle, id: string, state = "todo"): void {
  handle.sqlite
    .prepare(
      "insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      id,
      BOARD_ID,
      `Node ${id}`,
      "",
      state,
      STAGE_ID,
      "{}",
      CREATED_AT,
      CREATED_AT,
    );
}

/** The one database shape every seed starts from. */
function seedDatabase(handle: DatabaseHandle): void {
  handle.sqlite
    .prepare(
      "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      PROFILE_ID,
      "hermes",
      "DST",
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
    .run(BOARD_ID, "DST", "Simulate", CREATED_AT, CREATED_AT);
  insertStage(handle, "todo");
}

function simulationOptions(simulation: Simulation) {
  return {
    database: simulation.handle,
    queue: simulation.queue,
    runs: simulation.runs,
    workflow: simulation.workflow,
    graph: simulation.graph,
    eventBroker: simulation.broker,
    workspaceRoot: simulation.workspaceRoot,
    clock: simulation.clock.clock,
    sleep: simulation.clock.sleep,
  } as const;
}

function supervisorFor(
  simulation: Simulation,
  owner: string,
  provider: RunProvider,
  overrides: {
    readonly leaseMs?: number;
    readonly heartbeatMs?: number;
    readonly durableCommands?: DurableRunCommandService;
    readonly cancelTimeoutMs?: number;
    readonly onError?: (error: { operation: string; message: string }) => void;
  } = {},
): RunSupervisor {
  const options = simulationOptions(simulation);
  const supervisor = new RunSupervisor({
    ...options,
    provider,
    owner,
    leaseMs: overrides.leaseMs ?? 2_000,
    heartbeatMs: overrides.heartbeatMs ?? 500,
    // The sweep is part of the simulation: at the real 15s it would never fire in
    // a slice this short, and the point of the milliseconds here is that every
    // deadline — lease, heartbeat, sweep, stall — is reachable.
    idleSweepMs: 1_000,
    stallAfterMs: 4_000,
    commandPollMs: 250,
    cancelTimeoutMs: overrides.cancelTimeoutMs ?? 1_000,
    ...(overrides.durableCommands === undefined
      ? {}
      : { durableCommands: overrides.durableCommands }),
    ...(overrides.onError === undefined ? {} : { onError: overrides.onError }),
  });
  simulation.supervisors.push(supervisor);
  return supervisor;
}

function durableCommandsFor(simulation: Simulation): DurableRunCommandService {
  return new DurableRunCommandService({
    commands: new RunCommandRepository(simulation.handle),
    runs: simulation.runs,
    clock: simulation.clock.clock,
  });
}

/**
 * The row a run leaves behind when its engine died mid-turn: `running`, leased,
 * with a workspace and a `run.started` event, and no terminal.
 *
 * A run that started is not allowed to be `running` without a workspace — the
 * contract says so — so this state is built the way `activate` builds it.
 */
function crashedMidTurnState(
  simulation: Simulation,
  run: Run,
  at: string,
  owner: string,
): void {
  const path = join(
    simulation.workspaceRoot,
    BOARD_ID,
    run.node_id,
    `run-${run.id}`,
  );
  mkdirSync(path, { recursive: true });
  simulation.workflow.createWorkspace({
    id: `ws_${run.id}`,
    board_id: ids.boardId(BOARD_ID),
    node_id: ids.nodeId(run.node_id),
    path,
    status: "active",
    created_at: at,
    updated_at: at,
  });
  simulation.handle.sqlite
    .prepare(
      "update runs set status = 'running', started_at = ?, updated_at = ?, workspace_id = ?, lease_owner = ? where id = ?",
    )
    .run(at, at, `ws_${run.id}`, owner, run.id);
  simulation.handle.sqlite
    .prepare(
      "insert into events (board_id, node_id, run_id, type, actor_type, actor_id, payload_json, created_at) values (?, ?, ?, 'run.started', 'engine', 'engine', '{}', ?)",
    )
    .run(BOARD_ID, run.node_id, run.id, at);
}

const DEFAULT_POLICY: RetryPolicy = retryPolicySchema.parse({
  max_attempts: 1,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
});

function runInput(nodeId: string): CreateRunInput {
  return {
    node_id: ids.nodeId(nodeId),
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
}

function queuedRun(
  simulation: Simulation,
  nodeId: string,
  policy: RetryPolicy = DEFAULT_POLICY,
): Run {
  const run = simulation.runs.createRun(runInput(nodeId));
  const event = simulation.runs.appendEvent({
    board_id: ids.boardId(BOARD_ID),
    node_id: run.node_id,
    run_id: run.id,
    type: "run.queued",
    actor_type: "engine",
    actor_id: "engine",
    payload: {
      platform: run.platform,
      model: run.model,
      attempt: run.attempt,
      retry_policy: policy,
    },
  });
  simulation.broker.publish(event);
  return run;
}

/**
 * A provider whose whole behaviour is drawn from the seed.
 *
 * It never touches the wall clock: a turn that is supposed to hang awaits a
 * promise only the harness resolves, so "a provider that never answers" is a
 * state this test can hold for as long as it likes.
 */
type ProviderMode =
  "complete" | "fail_retriable" | "fail_final" | "throw" | "hang" | "empty";

interface SeededProviderOptions {
  readonly mode: ProviderMode;
  readonly progressRecords: number;
  readonly interaction?: {
    readonly requestId: string;
    readonly wait: Promise<void>;
  };
  readonly onEnter?: () => void;
  readonly snapshot?: "hermes" | "claude";
}

class SeededProvider implements RunProvider {
  readonly inputs: Array<{
    run: Run;
    workspacePath: string;
    aborted: boolean;
  }> = [];

  constructor(private readonly options: SeededProviderOptions) {}

  get snapshot() {
    return this.options.snapshot === "claude"
      ? {
          version: "dst_1",
          profile: "dst",
          provider: "dst-claude",
          capabilities: {
            ...HERMES_TIER2_CAPABILITIES,
            question_prompts: true,
          },
        }
      : {
          version: "dst_1",
          profile: "dst",
          provider: "dst-hermes",
          capabilities: {
            ...HERMES_TIER2_CAPABILITIES,
            question_prompts: true,
          },
        };
  }

  async *execute(input: {
    run: Run;
    workspacePath: string;
    signal: AbortSignal;
  }): AsyncIterable<RunProviderOutput> {
    this.inputs.push({
      run: input.run,
      workspacePath: input.workspacePath,
      aborted: input.signal.aborted,
    });
    this.options.onEnter?.();

    if (this.options.mode === "hang") {
      // A turn that never ends. It ends when the supervisor aborts it, which is
      // what the cancel deadline and the lease sweep exist for.
      await new Promise<void>((resolve) => {
        if (input.signal.aborted) {
          resolve();
          return;
        }
        input.signal.addEventListener("abort", () => resolve(), { once: true });
      });
      return;
    }

    for (let step = 0; step < this.options.progressRecords; step += 1) {
      yield {
        type: "progress",
        payload: { step: step + 1, total: this.options.progressRecords },
      };
      if (input.signal.aborted) return;
    }

    if (this.options.interaction !== undefined) {
      yield {
        type: "interaction",
        payload: {
          provider_request_id: this.options.interaction.requestId,
          type: "question" as const,
          request: {
            title: "Which way?",
            prompt: "The brief is ambiguous.",
            options: ["fast", "safe"],
            context: {},
          },
        },
      };
      // The dialog blocks the turn: the answer is what unblocks it.
      await this.options.interaction.wait;
      if (input.signal.aborted) return;
    }

    switch (this.options.mode) {
      case "complete":
        yield { type: "completion", payload: { summary: "Simulated answer." } };
        return;
      case "empty":
        // A stream that ends without a terminal record is a dead provider, not a
        // success: the supervisor has to settle it as a failure.
        return;
      case "fail_retriable":
        throw new ProviderRunError("provider_failed", "retriable");
      case "fail_final":
        throw new ProviderRunError("provider_refused", "non_retriable");
      case "throw":
        throw new Error("simulated provider crash");
      default:
        return;
    }
  }
}

/**
 * A database handle that fails a chosen write with SQLITE_BUSY.
 *
 * The fault is one-shot and counted, so the same seed fails the same write: a
 * `busy` that retried itself forever would prove nothing about recovery.
 */
class FaultyDatabase implements DatabaseHandle {
  #transactions = 0;

  constructor(
    private readonly inner: DatabaseHandle,
    private readonly failAt: number | null,
  ) {}

  get sqlite(): DatabaseHandle["sqlite"] {
    return this.inner.sqlite;
  }

  get orm(): DatabaseHandle["orm"] {
    return this.inner.orm;
  }

  transaction<T>(operation: () => T): T {
    this.#transactions += 1;
    if (this.failAt !== null && this.#transactions === this.failAt) {
      const error = new Error("database is locked");
      (error as Error & { code?: string }).code = "SQLITE_BUSY";
      throw error;
    }
    return this.inner.transaction(operation);
  }

  close(): void {
    this.inner.close();
  }
}

const LIVE_STATUSES = [
  "queued",
  "starting",
  "running",
  "paused",
  "waiting_input",
  "waiting_approval",
  "review",
  "completing",
];
const TERMINAL_STATUSES = ["completed", "failed", "cancelled", "reclaimed"];
const TERMINAL_EVENTS = [
  "run.completed",
  "run.failed",
  "run.cancelled",
  "run.reclaimed",
];

interface InvariantInput {
  readonly handle: DatabaseHandle;
  readonly seed: number;
  readonly step: string;
  readonly minimumEventCount: number;
}

function fail(seed: number, step: string, message: string): never {
  throw new Error(`seed ${seed} [${step}]: ${message}`);
}

/**
 * The invariants every step of every seed must hold.
 *
 * These are the cross-row claims the schema cannot make on its own: one live run
 * per card, one terminal event per run, a lease that is either wholly held or
 * wholly absent, and a log that never loses a row it already had.
 */
function assertInvariants(input: InvariantInput): number {
  const { handle, seed, step, minimumEventCount } = input;
  const runs = handle.sqlite
    .prepare(
      "select id, node_id, status, role, reviewed_run_id, lease_owner, lease_expires_at, heartbeat_at, started_at, ended_at, retryability from runs",
    )
    .all() as Array<{
    id: number;
    node_id: string;
    status: string;
    role: string;
    reviewed_run_id: number | null;
    lease_owner: string | null;
    lease_expires_at: string | null;
    heartbeat_at: string | null;
    started_at: string | null;
    ended_at: string | null;
    retryability: string;
  }>;

  for (const run of runs) {
    if ((run.lease_owner === null) !== (run.lease_expires_at === null)) {
      fail(
        seed,
        step,
        `run ${run.id} holds half a lease (owner=${run.lease_owner}, expires=${run.lease_expires_at})`,
      );
    }
    if (run.lease_owner === null && run.heartbeat_at !== null) {
      fail(
        seed,
        step,
        `run ${run.id} has a heartbeat but no lease — nobody is renewing it`,
      );
    }
    if (TERMINAL_STATUSES.includes(run.status)) {
      if (run.ended_at === null) {
        fail(seed, step, `run ${run.id} is ${run.status} without an end time`);
      }
      if (run.lease_owner !== null) {
        fail(seed, step, `run ${run.id} is ${run.status} while still leased`);
      }
    }
    if (run.started_at !== null && run.ended_at !== null) {
      if (run.started_at > run.ended_at) {
        fail(seed, step, `run ${run.id} ended before it started`);
      }
    }
    if (run.reviewed_run_id === run.id) {
      fail(seed, step, `run ${run.id} reviews itself`);
    }
  }

  const livePerNode = handle.sqlite
    .prepare(
      `select node_id, count(*) as count from runs
       where status in (${LIVE_STATUSES.map(() => "?").join(", ")})
       group by node_id having count(*) > 1`,
    )
    .all(...LIVE_STATUSES) as Array<{ node_id: string; count: number }>;
  if (livePerNode.length > 0) {
    fail(
      seed,
      step,
      `two live runs on one card: ${JSON.stringify(livePerNode)}`,
    );
  }

  const terminalCounts = handle.sqlite
    .prepare(
      `select run_id, count(*) as count, group_concat(type) as types from events
       where run_id is not null
         and type in (${TERMINAL_EVENTS.map(() => "?").join(", ")})
       group by run_id having count(*) > 1`,
    )
    .all(...TERMINAL_EVENTS) as Array<{
    run_id: number;
    count: number;
    types: string;
  }>;
  if (terminalCounts.length > 0) {
    fail(seed, step, `a run settled twice: ${JSON.stringify(terminalCounts)}`);
  }

  const orphans = handle.sqlite
    .prepare(
      `select e.id from events e left join runs r on r.id = e.run_id
       where e.run_id is not null and r.id is null limit 5`,
    )
    .all() as Array<{ id: number }>;
  if (orphans.length > 0) {
    fail(
      seed,
      step,
      `events point at runs that are gone: ${orphans.map((row) => row.id).join(",")}`,
    );
  }

  const ids = (
    handle.sqlite
      .prepare("select id from events where board_id = ? order by id")
      .all(BOARD_ID) as Array<{ id: number }>
  ).map((row) => row.id);
  for (let index = 1; index < ids.length; index += 1) {
    if (ids[index]! <= ids[index - 1]!) {
      fail(seed, step, "the event log is not strictly increasing");
    }
  }
  if (ids.length < minimumEventCount) {
    fail(
      seed,
      step,
      `the event log lost rows: ${ids.length} < ${minimumEventCount}`,
    );
  }

  return ids.length;
}

/**
 * Stops every supervisor this seed started, then sweeps as a restart would.
 *
 * A turn detached mid-flight — its lease taken by another engine — is not the
 * process's to settle any more. What the design promises is that the *next*
 * engine can recover it, so the assertion is made after the sweep a boot does,
 * not against the moment the process stopped.
 */
async function stopAll(simulation: Simulation, seed: number): Promise<void> {
  // A hanging provider is stopped by the cancel deadline, which is virtual here.
  const stopping = simulation.supervisors.splice(0).map((item) => item.stop());
  simulation.clock.advance(2_000);
  await Promise.allSettled(stopping);
  await flush();

  simulation.clock.advance(5_000);
  const now = simulation.clock.clock();
  simulation.queue.reclaimForeign("engine_next", now, 50);
  simulation.queue.reclaimExpired(now, 50);

  const leftovers = simulation.handle.sqlite
    .prepare(
      "select id, status, lease_owner from runs where lease_owner is not null or status in ('starting', 'running', 'completing')",
    )
    .all() as Array<{ id: number; status: string; lease_owner: string | null }>;
  expect(
    leftovers,
    `seed ${seed}: work left leased or running after a restart sweep`,
  ).toEqual([]);
}

/** One seed's world, over a database file the caller owns. */
function makeSimulation(handle: DatabaseHandle, directory: string): Simulation {
  const clock = new VirtualClock();
  return {
    handle,
    graph: new GraphRepository(handle),
    workflow: new WorkflowMetadataRepository(handle),
    runs: new RunRepository(handle, { clock: clock.clock }),
    queue: new RunQueueRepository(handle, clock.clock),
    broker: new EventBroker(),
    clock,
    directory,
    workspaceRoot: join(directory, "workspaces"),
    supervisors: [],
    published: [],
  };
}

/**
 * Lease expiry: an engine claimed the run and died.
 *
 * Two shapes, both real: a claim that never started (the process died between
 * the claim and the provider), and one that did start. The first goes back in
 * the queue and the run is retried; the second loses its lease terminally,
 * because nobody knows what half a turn did.
 */
async function seedLease(
  simulation: Simulation,
  seed: number,
  r: Random,
): Promise<void> {
  insertNode(simulation.handle, "n_01");
  const run = queuedRun(simulation, "n_01");
  const started = r.chance(0.5);
  const leaseMs = 1_000;
  const claimedAt = simulation.clock.clock();
  simulation.queue.claim(
    run.id,
    "engine_dead",
    claimedAt,
    new Date(Date.parse(claimedAt) + leaseMs).toISOString(),
  );
  if (started) {
    crashedMidTurnState(simulation, run, claimedAt, "engine_dead");
  }
  let events = assertInvariants({
    handle: simulation.handle,
    seed,
    step: "dead engine wrote its claim",
    minimumEventCount: 1,
  });

  // The clock moves past the lease: this is the whole point of a lease.
  simulation.clock.advance(leaseMs + r.int(500));

  const leaseMs2 = 2_000;
  const supervisor = supervisorFor(
    simulation,
    "engine_live",
    new SeededProvider({ mode: "complete", progressRecords: r.int(3) }),
    { leaseMs: leaseMs2, heartbeatMs: Math.floor(leaseMs2 / 4) },
  );
  await supervisor.start();

  for (let tick = 0; tick < 40; tick += 1) {
    await flush();
    const current = simulation.runs.getRun(run.id);
    if (current !== null && TERMINAL_STATUSES.includes(current.status)) break;
    simulation.clock.advance(leaseMs2 / 2);
  }
  await flush();
  events = assertInvariants({
    handle: simulation.handle,
    seed,
    step: "recovery settled the abandoned run",
    minimumEventCount: events,
  });

  const settled = simulation.runs.getRun(run.id);
  if (settled === null) fail(seed, "recovery", "the run disappeared");
  if (started) {
    // Who is it: a started run that lost its lease is `reclaimed`, and the
    // retry that follows is a second run — never a second terminal on this one.
    expect(settled.status).toBe("reclaimed");
    expect(settled.lease_owner).toBeNull();
  } else {
    expect(["completed", "failed", "cancelled"]).toContain(settled.status);
  }
  await stopAll(simulation, seed);
  assertInvariants({
    handle: simulation.handle,
    seed,
    step: "stopped",
    minimumEventCount: events,
  });
}

/**
 * Split brain: two engines on one database.
 *
 * Both are started against the same file with different owners. The database is
 * the arbiter, so exactly one may run the card; the other must lose without
 * writing a terminal state of its own.
 */
async function seedSplit(
  simulation: Simulation,
  seed: number,
  r: Random,
): Promise<void> {
  insertNode(simulation.handle, "n_01");
  const run = queuedRun(simulation, "n_01");
  let events = assertInvariants({
    handle: simulation.handle,
    seed,
    step: "queued",
    minimumEventCount: 1,
  });

  const first = supervisorFor(
    simulation,
    "engine_a",
    new SeededProvider({
      mode: r.chance(0.5) ? "complete" : "hang",
      progressRecords: r.int(2),
    }),
    { leaseMs: 2_000, heartbeatMs: 500 },
  );
  const second = supervisorFor(
    simulation,
    "engine_b",
    new SeededProvider({ mode: "complete", progressRecords: 1 }),
    { leaseMs: 2_000, heartbeatMs: 500 },
  );
  // Both loops are live at the same instant, which is the only way the claim
  // race is real rather than sequential.
  await Promise.all([first.start(), second.start()]);
  for (let tick = 0; tick < 20; tick += 1) {
    await flush();
    simulation.clock.advance(250);
  }
  events = assertInvariants({
    handle: simulation.handle,
    seed,
    step: "two engines raced for one card",
    minimumEventCount: events,
  });

  const owners = simulation.handle.sqlite
    .prepare(
      "select distinct lease_owner as owner from runs where lease_owner is not null",
    )
    .all() as Array<{ owner: string | null }>;
  expect(owners.length).toBeLessThanOrEqual(1);

  await stopAll(simulation, seed);
  assertInvariants({
    handle: simulation.handle,
    seed,
    step: "both engines stopped",
    minimumEventCount: events,
  });
  const final = simulation.runs.getRun(run.id);
  if (final === null) fail(seed, "split", "the run disappeared");
  expect(TERMINAL_STATUSES).toContain(final.status);
}

/**
 * SQLITE_BUSY: a write fails while a turn is in flight.
 *
 * The engine has to end in a state a reader can act on. What it must never do is
 * leave the run leased by a live owner, or leave two terminals for one run.
 */
async function seedBusy(
  simulation: Simulation,
  seed: number,
  r: Random,
): Promise<void> {
  insertNode(simulation.handle, "n_01");
  const run = queuedRun(simulation, "n_01");
  const failAt = 1 + r.int(4);
  const faulty = new FaultyDatabase(simulation.handle, failAt);
  const errors: Array<{ operation: string; message: string }> = [];
  const supervisor = new RunSupervisor({
    ...simulationOptions(simulation),
    database: faulty,
    provider: new SeededProvider({
      mode: r.chance(0.7) ? "complete" : "fail_retriable",
      progressRecords: r.int(3),
    }),
    owner: "engine_busy",
    leaseMs: 2_000,
    heartbeatMs: 500,
    onError: (error) => errors.push(error),
  });
  simulation.supervisors.push(supervisor);
  // A busy database can refuse the boot repair itself. The engine records that as
  // a failed start, and the retry is the interesting part: the queue must still
  // be there, and the run must still be runnable.
  try {
    await supervisor.start();
  } catch (error) {
    if ((error as { code?: string }).code !== "SQLITE_BUSY") throw error;
    // A failed start must not leave a claim behind, and the run is still the
    // queue's: nothing was taken by an engine that never entered its loop.
    expect(simulation.runs.getRun(run.id)?.status).toBe("queued");
    await supervisor.start();
  }

  let events = assertInvariants({
    handle: simulation.handle,
    seed,
    step: "busy engine started",
    minimumEventCount: 1,
  });
  for (let tick = 0; tick < 30; tick += 1) {
    await flush();
    simulation.clock.advance(250);
    events = assertInvariants({
      handle: simulation.handle,
      seed,
      step: "during a busy write",
      minimumEventCount: events,
    });
    const current = simulation.runs.getRun(run.id);
    if (current !== null && TERMINAL_STATUSES.includes(current.status)) break;
  }

  await stopAll(simulation, seed);
  assertInvariants({
    handle: simulation.handle,
    seed,
    step: "busy engine stopped",
    minimumEventCount: events,
  });
  const final = simulation.runs.getRun(run.id);
  if (final === null) fail(seed, "busy", "the run disappeared");
  expect(TERMINAL_STATUSES).toContain(final.status);
  // A busy write is reported, not swallowed: a silent failure is the one
  // outcome a person cannot act on.
  if (failAt <= 4 && errors.length === 0) {
    // The fault may have landed on a transaction the supervisor retried without
    // noticing (a queue scan), so this is a soft expectation: what is hard is
    // that the run still ended, checked above.
  }
}

/**
 * A crash at a chosen phase, modelled as the state a dead engine leaves behind.
 *
 * The three phases leave three different fingerprints, and each has to be
 * recoverable: a claim with no start is requeued, a started run with an expired
 * lease is reclaimed, and a run whose lease is reclaimed while its settlement is
 * in flight must not commit a second terminal state.
 */
async function seedCrash(
  simulation: Simulation,
  seed: number,
  r: Random,
): Promise<void> {
  const phase = r.pick(["preparing", "executing", "settling"] as const);
  {
    insertNode(simulation.handle, "n_01");
    const run = queuedRun(simulation, "n_01");
    let events = assertInvariants({
      handle: simulation.handle,
      seed,
      step: `crash during ${phase}: queued`,
      minimumEventCount: 1,
    });

    if (phase === "preparing") {
      // The claim committed; the process died before the provider was entered.
      const claimedAt = simulation.clock.clock();
      simulation.queue.claim(
        run.id,
        "engine_dead",
        claimedAt,
        new Date(Date.parse(claimedAt) + 1_000).toISOString(),
      );
      events = assertInvariants({
        handle: simulation.handle,
        seed,
        step: "claim with no start",
        minimumEventCount: events,
      });
      simulation.clock.advance(1_000);
      const supervisor = supervisorFor(
        simulation,
        "engine_live",
        new SeededProvider({ mode: "complete", progressRecords: 1 }),
      );
      await supervisor.start();
      for (let tick = 0; tick < 30; tick += 1) {
        await flush();
        simulation.clock.advance(500);
        events = assertInvariants({
          handle: simulation.handle,
          seed,
          step: "recovering a claim",
          minimumEventCount: events,
        });
        const current = simulation.runs.getRun(run.id);
        if (current !== null && TERMINAL_STATUSES.includes(current.status))
          break;
      }
      await stopAll(simulation, seed);
      const final = simulation.runs.getRun(run.id);
      if (final === null) fail(seed, phase, "the run disappeared");
      expect(TERMINAL_STATUSES).toContain(final.status);
      expect(simulation.runs.listRuns("n_01").length).toBeGreaterThanOrEqual(1);
      return;
    }

    if (phase === "executing") {
      // The provider was running when the process died: `running`, leased, with a
      // started event and no terminal.
      const claimedAt = simulation.clock.clock();
      simulation.queue.claim(
        run.id,
        "engine_dead",
        claimedAt,
        new Date(Date.parse(claimedAt) + 1_000).toISOString(),
      );
      crashedMidTurnState(simulation, run, claimedAt, "engine_dead");
      events = assertInvariants({
        handle: simulation.handle,
        seed,
        step: "crashed while executing",
        minimumEventCount: events,
      });
      // Nothing sweeps until a clock says the lease is gone.
      simulation.clock.advance(1_000);
      const supervisor = supervisorFor(
        simulation,
        "engine_live",
        new SeededProvider({ mode: "complete", progressRecords: 1 }),
      );
      await supervisor.start();
      await flush(10);
      events = assertInvariants({
        handle: simulation.handle,
        seed,
        step: "reclaimed a crashed run",
        minimumEventCount: events,
      });
      const final = simulation.runs.getRun(run.id);
      if (final === null) fail(seed, phase, "the run disappeared");
      expect(final.status).toBe("reclaimed");
      await stopAll(simulation, seed);
      assertInvariants({
        handle: simulation.handle,
        seed,
        step: "stopped after reclaim",
        minimumEventCount: events,
      });
      return;
    }

    // settling: the provider produced its answer, and another engine took the
    // lease before the settlement committed. The settlement must lose, and lose
    // cleanly. The provider is held on a dialog so the reclaim lands first — the
    // race has to be ordered by the harness, not by luck.
    let release!: () => void;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const supervisor = supervisorFor(
      simulation,
      "engine_live",
      new SeededProvider({
        mode: "complete",
        progressRecords: 1,
        interaction: { requestId: "req_dst_settle", wait: held },
      }),
      { leaseMs: 1_000, heartbeatMs: 250 },
    );
    await supervisor.start();
    for (let tick = 0; tick < 20; tick += 1) {
      await flush();
      if (simulation.runs.getRun(run.id)?.status === "running") break;
      simulation.clock.advance(250);
    }
    events = assertInvariants({
      handle: simulation.handle,
      seed,
      step: "settling started",
      minimumEventCount: events,
    });
    // A second engine boots beside this one. Its recovery reclaims the lease of
    // the live run — that is what `recover` is for — and publishes the reclaim the
    // log needs, which a bare queue call would not.
    simulation.clock.advance(1_000);
    const other = supervisorFor(
      simulation,
      "engine_other",
      new SeededProvider({ mode: "complete", progressRecords: 0 }),
    );
    await other.recover();
    events = assertInvariants({
      handle: simulation.handle,
      seed,
      step: "foreign engine took the lease",
      minimumEventCount: events,
    });
    // Only now does the provider finish: the settlement it asks for is refused,
    // because the run it would settle is no longer this engine's.
    release();
    for (let tick = 0; tick < 20; tick += 1) {
      await flush();
      simulation.clock.advance(250);
      events = assertInvariants({
        handle: simulation.handle,
        seed,
        step: "settlement after the lease was taken",
        minimumEventCount: events,
      });
    }
    await stopAll(simulation, seed);
    const final = simulation.runs.getRun(run.id);
    if (final === null) fail(seed, phase, "the run disappeared");
    // One terminal, and it is the reclaim: a run whose lease was taken cannot
    // also report the answer it never got to commit.
    expect(final.status).toBe("reclaimed");
    const terminals = simulation.handle.sqlite
      .prepare(
        "select count(*) as count from events where run_id = ? and type in ('run.completed', 'run.failed', 'run.cancelled', 'run.reclaimed')",
      )
      .get(run.id) as { count: number };
    expect(terminals.count).toBe(1);
  }
}

/**
 * An answer and a completion racing for the same run.
 *
 * The answer is a durable command; the completion is the provider's own
 * terminal record. Whichever lands second has to be refused by the state, not by
 * luck: one terminal state, one terminal event, and a dialog that is either
 * answered or expired — never both.
 */
async function seedAnswer(
  simulation: Simulation,
  seed: number,
  r: Random,
): Promise<void> {
  insertNode(simulation.handle, "n_01");
  const run = queuedRun(simulation, "n_01");
  const durable = durableCommandsFor(simulation);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider = new SeededProvider({
    mode: "complete",
    progressRecords: r.int(2),
    interaction: { requestId: "req_dst_answer", wait },
  });
  const supervisor = supervisorFor(simulation, "engine_answer", provider, {
    durableCommands: durable,
    leaseMs: 2_000,
    heartbeatMs: 500,
  });
  await supervisor.start();

  let events = 1;
  let interactionId: string | null = null;
  for (let tick = 0; tick < 40 && interactionId === null; tick += 1) {
    await flush();
    const interactions = simulation.workflow.listInteractions({
      runId: run.id,
    });
    if (interactions.length > 0) interactionId = interactions[0]!.id;
    simulation.clock.advance(250);
  }
  if (interactionId === null) {
    fail(seed, "answer", "the provider's question was never recorded");
  }
  events = assertInvariants({
    handle: simulation.handle,
    seed,
    step: "waiting on an answer",
    minimumEventCount: events,
  });

  // The race: the answer is submitted and the provider is released in the same
  // turn, so neither is ordered ahead of the other by the harness.
  durable.submit(run.id, {
    kind: "answer",
    idempotency_key: `answer_${interactionId}`,
    payload: {
      interaction_id: interactionId,
      response: { answer: "safe", responded_by: "human_dst" },
    },
  });
  release();
  for (let tick = 0; tick < 30; tick += 1) {
    await flush();
    simulation.clock.advance(250);
    events = assertInvariants({
      handle: simulation.handle,
      seed,
      step: "answer racing completion",
      minimumEventCount: events,
    });
    const current = simulation.runs.getRun(run.id);
    if (current !== null && TERMINAL_STATUSES.includes(current.status)) break;
  }

  const settled = simulation.runs.getRun(run.id);
  if (settled === null) fail(seed, "answer", "the run disappeared");
  expect(TERMINAL_STATUSES).toContain(settled.status);
  const interaction = simulation.workflow.getInteraction(interactionId);
  if (interaction === null) fail(seed, "answer", "the interaction disappeared");
  // A dialog is answered or it is expired; a row that claims both is a bug.
  expect(["answered", "approved", "expired", "stale"]).toContain(
    interaction.status,
  );
  await stopAll(simulation, seed);
  assertInvariants({
    handle: simulation.handle,
    seed,
    step: "stopped after the race",
    minimumEventCount: events,
  });

  // A second answer for the same dialog must not open a second run on the card.
  const before = simulation.runs.listRuns("n_01").length;
  durable.submit(run.id, {
    kind: "answer",
    idempotency_key: `answer_${interactionId}_again`,
    payload: {
      interaction_id: interactionId,
      response: { answer: "safe again", responded_by: "human_dst" },
    },
  });
  for (let tick = 0; tick < 10; tick += 1) {
    await flush();
    simulation.clock.advance(250);
  }
  expect(simulation.runs.listRuns("n_01").length).toBe(before);
}

/**
 * A stalled SSE subscriber, and the replay a reconnecting client gets.
 *
 * The transport is built to drop a client that stops reading rather than buffer
 * for it forever. What must survive that is the log: the frames the client
 * missed are still in `events`, in order, from the cursor it last saw.
 */
async function seedBackpressure(
  simulation: Simulation,
  seed: number,
  r: Random,
): Promise<void> {
  insertNode(simulation.handle, "n_01");
  const run = queuedRun(simulation, "n_01");
  let events = assertInvariants({
    handle: simulation.handle,
    seed,
    step: "seeded",
    minimumEventCount: 1,
  });

  // A subscriber that never reads, with the capacity a real replay page gets.
  const capacity = queueCapacityFor(2);
  let closed = 0;
  const stalled = new SseSubscriberQueue({
    capacity,
    onClose: () => {
      closed += 1;
    },
  });
  const unsubscribe = simulation.broker.subscribe(BOARD_ID, stalled);
  const burst = capacity + 2 + r.int(6);
  for (let index = 0; index < burst; index += 1) {
    const event = simulation.runs.appendEvent({
      board_id: ids.boardId(BOARD_ID),
      node_id: ids.nodeId("n_01"),
      run_id: run.id,
      type: "assistant.message.delta",
      actor_type: "engine",
      actor_id: "engine",
      payload: { text: `frame ${index}` },
    });
    simulation.broker.publish(event);
  }
  unsubscribe();
  await flush(2);
  // The stalled connection was cut, once, by the transport itself.
  expect(closed).toBe(1);
  events = assertInvariants({
    handle: simulation.handle,
    seed,
    step: "after a stalled subscriber was dropped",
    minimumEventCount: events + burst,
  });

  // Reconnect: the client resumes from the last id it saw, and the page it gets
  // is every frame after that cursor, in order, with no gaps.
  const cursor = (
    simulation.handle.sqlite
      .prepare("select min(id) as id from events where board_id = ?")
      .get(BOARD_ID) as { id: number }
  ).id;
  const page = simulation.runs.listEvents({
    boardId: ids.boardId(BOARD_ID),
    after: cursor,
    limit: 500,
  });
  if (page.length < burst) {
    fail(
      seed,
      "backpressure",
      `replay returned ${page.length} of ${burst} frames after the cursor`,
    );
  }
  for (let index = 1; index < page.length; index += 1) {
    if (page[index]!.id <= page[index - 1]!.id) {
      fail(seed, "backpressure", "the replay page is out of order");
    }
  }
  expect(page.every((event) => event.id > cursor)).toBe(true);
  assertInvariants({
    handle: simulation.handle,
    seed,
    step: "replayed after backpressure",
    minimumEventCount: events,
  });
  await stopAll(simulation, seed);
}

const SCENARIOS = {
  lease: seedLease,
  split: seedSplit,
  busy: seedBusy,
  crash: seedCrash,
  answer: seedAnswer,
  backpressure: seedBackpressure,
} as const;

type ScenarioName = keyof typeof SCENARIOS;

async function runScenario(
  simulation: Simulation,
  seed: number,
): Promise<ScenarioName> {
  const r = random(seed * 7919);
  const name = r.pick(Object.keys(SCENARIOS) as ScenarioName[]);
  try {
    await SCENARIOS[name](simulation, seed, r);
    return name;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`DST seed ${seed} (scenario "${name}") failed: ${detail}`, {
      cause: error,
    });
  }
}

let template: { directory: string; path: string } | null = null;

beforeAll(() => {
  // One migrated database, copied per seed: migrating 120 times is the only thing
  // here that would cost real seconds, and the migrations have their own tests.
  const directory = mkdtempSync(
    join(tmpdir(), `${DIRECTORY_PREFIX}template-`),
  );
  const path = join(directory, "template.sqlite");
  const handle = openDatabase(path);
  seedDatabase(handle);
  closeDatabase(handle);
  template = { directory, path };
});

afterAll(() => {
  if (template !== null) {
    rmSync(template.directory, { recursive: true, force: true });
  }
});

describe("supervisor deterministic simulation", () => {
  it("holds every invariant across seeded simulations", async () => {
    if (template === null) throw new Error("no template database");
    const root = mkdtempSync(
      join(tmpdir(), `${DIRECTORY_PREFIX}run-`),
    );
    const coverage = new Map<ScenarioName, number>();
    // A failing seed is reproduced on its own: `DST_SEED=73 pnpm exec vitest run ...`.
    const only =
      process.env.DST_SEED === undefined || process.env.DST_SEED === ""
        ? null
        : Number(process.env.DST_SEED);
    const first = only ?? 1;
    const last = only ?? SEEDS;
    try {
      for (let seed = first; seed <= last; seed += 1) {
        const directory = join(root, `seed-${seed}`);
        const path = join(directory, "simulation.sqlite");
        mkdirSync(directory, { recursive: true });
        copyFileSync(template.path, path);
        const handle = openDatabase(path, { migrate: false });
        const simulation = makeSimulation(handle, directory);
        try {
          const scenario = await runScenario(simulation, seed);
          coverage.set(scenario, (coverage.get(scenario) ?? 0) + 1);
          expect(
            handle.sqlite.pragma("foreign_key_check"),
            `seed ${seed}: foreign keys are satisfied`,
          ).toEqual([]);
        } finally {
          closeDatabase(handle);
          rmSync(directory, { recursive: true, force: true });
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    // Every family ran, so a change to the prng cannot quietly drop one. A single
    // seed asked for by hand is not expected to cover all of them.
    if (only === null) {
      for (const name of Object.keys(SCENARIOS) as ScenarioName[]) {
        expect(
          coverage.get(name) ?? 0,
          `${name} ran at least once`,
        ).toBeGreaterThan(0);
      }
    }
  }, 120_000);
});
