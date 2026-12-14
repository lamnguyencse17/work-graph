import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { acquireOwnerLock, type OwnerLock } from "./owner-lock";
import {
  type Event,
  type JsonRecord,
  type RetryPolicy,
  type Run,
  type WorkNode,
} from "@work-graph/contracts";
import type { CommentRepository } from "../comments/repository";
import type { DatabaseHandle } from "../db/client";
import type { EventBroker } from "../events";
import type { GraphRepository } from "../graph/repository";
import type { RunQueueRepository } from "../runtime/queue";
import { RunCommandService } from "../runs/commands";
import { RunCommandRepository } from "../runs/commands-repository";
import { DurableRunCommandService } from "../runs/commands-service";
import type { RunRepository } from "../runs/repository";
import type { WorkflowMetadataRepository } from "../workflow/repository";
import {
  answerRefusal,
  sweepStaleClaims,
  type CommandSweep,
} from "./interaction-coordinator";
import { settleLateAnswers } from "./continuation-planner";
import type { RunProvider } from "./provider";
import { SimulatedProvider } from "./simulated-provider";
import {
  InvalidQueuedRunError,
  failInvalidQueued,
  prepareQueued,
  startActive,
} from "./run-execution";
import { systemClock } from "./clock";
import {
  addMilliseconds,
  cancelActive,
  cancelQueued,
  defaultSleep,
  drainReclaimed,
  failActive,
  positiveInteger,
} from "./run-settlement";

export interface RunSupervisorOptions {
  database: DatabaseHandle;
  queue: RunQueueRepository;
  runs: RunRepository;
  workflow: WorkflowMetadataRepository;
  graph: GraphRepository;
  runCommands?: RunCommandService;
  durableCommands?: DurableRunCommandService;
  /**
   * Where a run's answer is also written for a person. Absent in a supervisor that
   * has no thread, which is every test that does not care about one.
   */
  comments?: CommentRepository;
  eventBroker: EventBroker;
  workspaceRoot: string;
  /** Where each run's copy of a file is kept, so a version is history. */
  versionsRoot?: string;
  provider?: RunProvider;
  providerFactory?: (input: {
    run: Run;
    node: WorkNode;
  }) => RunProvider | null | Promise<RunProvider | null>;
  owner?: string;
  leaseMs?: number;
  /** Exclusive claim beside the database; without one, foreign leases are not swept. */
  lockPath?: string;
  heartbeatMs?: number;
  maxConcurrency?: number;
  cancelTimeoutMs?: number;
  commandPollMs?: number;
  commandLeaseMs?: number;
  commandDeliveryTimeoutMs?: number;
  clock?: () => string;
  sleep?: (milliseconds: number) => Promise<void>;
  /**
   * How often an idle loop runs its sweep: expired leases, stale commands, and
   * runs whose provider went silent. It is also the supervisor's own heartbeat —
   * `GET /health` reads how long ago the last one ran.
   */
  idleSweepMs?: number;
  /** How long a run may produce nothing before the sweep says it stalled. */
  stallAfterMs?: number;
  onError?: (error: SupervisorError) => void;
  /**
   * Called after a settlement commits, with the card that settled.
   *
   * A finished run is what moves a card and what unblocks the cards behind it,
   * so the dispatcher has to hear about it: without this, a default board waits
   * for a click between every step the flow was supposed to take itself.
   */
  onSettled?: (nodeId: string) => void;
}

/** A claimed run, and the state this engine holds while it executes. */
export interface ActiveRun {
  readonly runId: number;
  readonly node: WorkNode;
  readonly policy: RetryPolicy;
  readonly controller: AbortController;
  cancelReason: "cancel" | "stop" | null;
  leaseLost: boolean;
  phase: "preparing" | "executing" | "settling" | "settled" | "detached";
  task?: Promise<void>;
  stopHeartbeat?: () => void;
  heartbeatTask?: Promise<void>;
}

/**
 * What the collaborators may use.
 *
 * The supervisor owns the loop, the claim and the durable state; a collaborator
 * owns one decision inside it. Handing them a context rather than the instance
 * keeps the surface explicit — the run lifecycle is the only module that can
 * start or stop the loop, and everything else is a step it calls.
 */
export interface SupervisorContext {
  readonly database: DatabaseHandle;
  readonly queue: RunQueueRepository;
  readonly runs: RunRepository;
  readonly workflow: WorkflowMetadataRepository;
  readonly graph: GraphRepository;
  readonly comments: CommentRepository | undefined;
  readonly runCommands: RunCommandService;
  readonly durableCommands: DurableRunCommandService;
  readonly eventBroker: EventBroker;
  readonly workspaceRoot: string;
  readonly versionsRoot: string;
  readonly provider: RunProvider;
  readonly providerFactory: RunSupervisorOptions["providerFactory"] | undefined;
  readonly owner: string;
  readonly leaseMs: number;
  readonly heartbeatMs: number;
  readonly commandPollMs: number;
  readonly commandLeaseMs: number;
  readonly commandDeliveryTimeoutMs: number;
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly onSettled: ((nodeId: string) => void) | undefined;
  clock: () => string;
  inTransaction: <T>(callback: () => T) => T;
  publish: (event: Event) => void;
  appendEvent: (
    run: Run,
    node: WorkNode,
    type: Event["type"],
    payload: JsonRecord,
  ) => Event;
  reportError: (operation: string, error: unknown, runId?: number) => void;
  requireNode: (nodeId: string) => WorkNode;
  enqueue: (runId: number) => void;
}

export interface SupervisorError {
  readonly operation: string;
  readonly runId?: number;
  readonly message: string;
}

/** The liveness `GET /health` reads. Everything here is this process's own. */
export interface SupervisorHealth {
  readonly owner: string;
  readonly running: boolean;
  readonly active_runs: number;
  readonly stalled_runs: number;
  readonly last_sweep_at: string | null;
}

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_HEARTBEAT_MS = 5_000;
const DEFAULT_MAX_CONCURRENCY = 4;
const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;
const DEFAULT_COMMAND_POLL_MS = 250;
const RECOVERY_BATCH_SIZE = 100;

/** The interval the loop waits before re-scanning a queue it found nothing in. */
const IDLE_SCAN_MS = 100;

/** The sweep that runs when there is nothing to launch: 15 seconds. */
const DEFAULT_IDLE_SWEEP_MS = 15_000;

/**
 * How long a provider turn may go silent before the engine says so.
 *
 * A turn that is thinking — a long tool call, a large file read — legitimately
 * produces nothing for a while, so this is well past a normal gap. It is not a
 * timeout: the run is not killed, because killing it would throw away work that
 * is probably still happening. It is a fact recorded where a person can see it.
 */
const DEFAULT_STALL_AFTER_MS = 120_000;

/** Owns provider execution while the database remains the durable queue. */
export class RunSupervisor {
  private readonly database: DatabaseHandle;
  private readonly queue: RunQueueRepository;
  private readonly runs: RunRepository;
  private readonly workflow: WorkflowMetadataRepository;
  private readonly graph: GraphRepository;
  private readonly comments: CommentRepository | undefined;
  private readonly runCommands: RunCommandService;
  private readonly durableCommands: DurableRunCommandService;
  private readonly eventBroker: EventBroker;
  private readonly workspaceRoot: string;
  private readonly versionsRoot: string;
  private readonly provider: RunProvider;
  private readonly providerFactory:
    RunSupervisorOptions["providerFactory"] | undefined;
  private readonly owner: string;
  private readonly lockPath: string | null;
  private lock: OwnerLock | null = null;
  private readonly leaseMs: number;
  private readonly heartbeatMs: number;
  private readonly maxConcurrency: number;
  private readonly cancelTimeoutMs: number;
  private readonly commandPollMs: number;
  private readonly commandLeaseMs: number;
  private readonly commandDeliveryTimeoutMs: number;
  private readonly onSettled: ((nodeId: string) => void) | undefined;
  private readonly context: SupervisorContext;
  /**
   * Events raised inside a transaction, held until it commits.
   *
   * A listener that sees `node.transition_accepted` react to a row the
   * transaction then rolls back is reading a change that never happened — and
   * the SSE replay has no way to retract it, because the client already has it.
   * Depth is tracked rather than the events being held per call, because these
   * transactions nest: `writeTerminal` runs inside the settlement's own.
   */
  private transactionDepth = 0;
  private readonly bufferedEvents: Event[] = [];

  private publish(event: Event): void {
    if (this.transactionDepth > 0) {
      this.bufferedEvents.push(event);
      return;
    }
    this.eventBroker.publish(event);
  }

  /**
   * Runs `callback` in a transaction, and publishes what it raised only once the
   * transaction has committed. A throw discards the events with the rows: an
   * event is a statement about committed state, so a rolled-back one is a lie.
   */
  private inTransaction<T>(callback: () => T): T {
    // The mark is what a rollback rewinds to: a nested transaction that throws
    // takes back only what it raised, and an outer throw takes back everything.
    const mark = this.bufferedEvents.length;
    this.transactionDepth += 1;
    try {
      return this.database.transaction<T>(callback);
    } catch (error) {
      this.bufferedEvents.length = mark;
      throw error;
    } finally {
      this.transactionDepth -= 1;
      if (this.transactionDepth === 0) {
        const flush = this.bufferedEvents.splice(0);
        for (const event of flush) this.eventBroker.publish(event);
      }
    }
  }

  private readonly clock: () => string;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly idleSweepMs: number;
  private readonly stallAfterMs: number;
  /** When the last idle sweep started, as the engine's clock saw it. */
  private lastSweepAt: string | null = null;
  /** Runs already reported stalled, with the newest event id at that moment. */
  private readonly stalled = new Map<number, number>();
  private readonly onError: (error: SupervisorError) => void;
  private readonly active = new Map<number, ActiveRun>();
  private readonly commandSweep: CommandSweep = { lastSweepMs: 0 };
  private started = false;
  private stopping = false;
  private loopPromise: Promise<void> | null = null;
  private wakeResolver: (() => void) | null = null;
  private wakeRequested = false;

  constructor(options: RunSupervisorOptions) {
    this.database = options.database;
    this.queue = options.queue;
    this.runs = options.runs;
    this.workflow = options.workflow;
    this.graph = options.graph;
    this.comments = options.comments;
    this.runCommands =
      options.runCommands ??
      new RunCommandService({
        database: this.database,
        runs: this.runs,
        graph: this.graph,
        ...(options.clock === undefined ? {} : { clock: options.clock }),
      });
    this.durableCommands =
      options.durableCommands ??
      new DurableRunCommandService({
        commands: new RunCommandRepository(this.database),
        runs: this.runs,
        ...(options.clock === undefined ? {} : { clock: options.clock }),
      });
    // A stored command is work: a late answer would otherwise sit until some
    // unrelated event woke the loop.
    this.durableCommands.onSubmit = () => this.signalWork();
    this.eventBroker = options.eventBroker;
    this.workspaceRoot = options.workspaceRoot;
    // Beside the workspaces, not inside one: the artifact scan reads a workspace
    // tree, and a copy stored under it would be filed as a new deliverable.
    this.versionsRoot =
      options.versionsRoot ??
      join(options.workspaceRoot, "..", "artifact-versions");
    this.provider = options.provider ?? new SimulatedProvider();
    this.providerFactory = options.providerFactory;
    this.owner = options.owner ?? `engine_${randomUUID()}`;
    this.lockPath = options.lockPath ?? null;
    this.leaseMs = positiveInteger(
      options.leaseMs ?? DEFAULT_LEASE_MS,
      "leaseMs",
    );
    this.heartbeatMs = positiveInteger(
      options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS,
      "heartbeatMs",
    );
    if (this.heartbeatMs >= this.leaseMs) {
      throw new RangeError("heartbeatMs must be less than leaseMs.");
    }
    this.maxConcurrency = positiveInteger(
      options.maxConcurrency ?? DEFAULT_MAX_CONCURRENCY,
      "maxConcurrency",
    );
    this.cancelTimeoutMs = positiveInteger(
      options.cancelTimeoutMs ?? DEFAULT_CANCEL_TIMEOUT_MS,
      "cancelTimeoutMs",
    );
    this.commandPollMs = positiveInteger(
      options.commandPollMs ?? DEFAULT_COMMAND_POLL_MS,
      "commandPollMs",
    );
    this.commandLeaseMs = positiveInteger(
      options.commandLeaseMs ?? this.leaseMs,
      "commandLeaseMs",
    );
    this.commandDeliveryTimeoutMs = positiveInteger(
      options.commandDeliveryTimeoutMs ??
        Math.min(this.cancelTimeoutMs, Math.floor(this.commandLeaseMs / 2)),
      "commandDeliveryTimeoutMs",
    );
    if (this.commandDeliveryTimeoutMs >= this.commandLeaseMs) {
      throw new RangeError(
        "commandDeliveryTimeoutMs must be less than commandLeaseMs.",
      );
    }
    this.onSettled = options.onSettled;
    this.clock = options.clock ?? systemClock;
    this.sleep = options.sleep ?? defaultSleep;
    this.idleSweepMs = positiveInteger(
      options.idleSweepMs ?? DEFAULT_IDLE_SWEEP_MS,
      "idleSweepMs",
    );
    this.stallAfterMs = positiveInteger(
      options.stallAfterMs ?? DEFAULT_STALL_AFTER_MS,
      "stallAfterMs",
    );
    this.onError = options.onError ?? (() => {});
    this.context = {
      database: this.database,
      queue: this.queue,
      runs: this.runs,
      workflow: this.workflow,
      graph: this.graph,
      comments: this.comments,
      runCommands: this.runCommands,
      durableCommands: this.durableCommands,
      eventBroker: this.eventBroker,
      workspaceRoot: this.workspaceRoot,
      versionsRoot: this.versionsRoot,
      provider: this.provider,
      providerFactory: this.providerFactory,
      owner: this.owner,
      leaseMs: this.leaseMs,
      heartbeatMs: this.heartbeatMs,
      commandPollMs: this.commandPollMs,
      commandLeaseMs: this.commandLeaseMs,
      commandDeliveryTimeoutMs: this.commandDeliveryTimeoutMs,
      sleep: this.sleep,
      onSettled: this.onSettled,
      clock: () => this.clock(),
      inTransaction: (callback) => this.inTransaction(callback),
      publish: (event) => this.publish(event),
      appendEvent: (run, node, type, payload) =>
        this.appendEvent(run, node, type, payload),
      reportError: (operation, error, runId) => {
        this.reportError(operation, error, runId);
      },
      requireNode: (nodeId) => this.requireNode(nodeId),
      enqueue: (runId) => this.enqueue(runId),
    };
  }

  /**
   * True when this engine holds the claim on the database.
   *
   * A launch that lost the claim still runs — it must not reclaim another
   * engine's leases — but it must not write the boot-time repairs either, and
   * those repairs are only safe once the answer is known.
   */
  get ownsDatabase(): boolean {
    return this.lockPath === null || this.lock?.held === true;
  }

  async start(): Promise<void> {
    if (this.started && !this.stopping) return;
    this.started = true;
    this.stopping = false;
    if (this.lockPath !== null && this.lock === null) {
      this.lock = acquireOwnerLock(this.lockPath, this.owner);
    }
    try {
      await this.recover();
    } catch (error) {
      // A boot that could not repair the queue — a busy database is the usual
      // one — never entered the loop. Leaving `started` set would make the
      // caller's retry a no-op on an engine that is not running, which is the
      // worst of both: it looks started and it does nothing.
      this.started = false;
      throw error;
    }
    if (this.stopping) return;
    // The first sweep's deadline is now: a health check that read "no sweep ever
    // happened" would call a freshly booted engine wedged.
    if (this.lastSweepAt === null) this.lastSweepAt = this.clock();
    this.loopPromise = this.loop();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.signalWork();
    for (const item of [...this.active.values()]) {
      item.cancelReason = "stop";
      item.controller.abort();
    }
    const pending = [
      ...(this.loopPromise === null
        ? []
        : [{ operation: "loop_stop", promise: this.loopPromise }]),
      ...[...this.active.values()].map((item) => ({
        operation: "stop_settle",
        runId: item.runId,
        promise: this.cancelAndSettle(item, "stop"),
      })),
    ];
    try {
      const results = await Promise.allSettled(
        pending.map((entry) => entry.promise),
      );
      results.forEach((result, index) => {
        if (result.status !== "rejected") return;
        const entry = pending[index]!;
        this.reportError(
          entry.operation,
          result.reason,
          "runId" in entry ? entry.runId : undefined,
        );
      });
    } finally {
      // The claim is released only once nothing this engine owns is still being
      // written: another engine taking the database mid-settlement is exactly the
      // two-writer case the lock exists to prevent.
      this.lock?.release();
      this.lock = null;
      this.started = false;
      this.loopPromise = null;
    }
  }

  enqueue(runId: number): void {
    positiveInteger(runId, "runId");
    this.signalWork();
  }

  async cancel(runId: number): Promise<boolean> {
    positiveInteger(runId, "runId");
    const current = this.runs.getRun(runId);
    if (current === null) return false;
    if (current.status === "queued") {
      if (
        current.lease_owner !== null ||
        current.lease_expires_at !== null ||
        current.heartbeat_at !== null
      ) {
        return false;
      }
      const node = this.requireNode(current.node_id);
      // A queued run never executed, so its cancellation is a terminal write
      // with nothing to settle behind it.
      if (!cancelQueued(this.context, current, node)) return false;
      this.signalWork();
      return true;
    }

    const item = this.active.get(runId);
    if (item === undefined || current.lease_owner !== this.owner) return false;
    item.cancelReason = "cancel";
    await this.cancelAndSettle(item, "cancel");
    return this.runs.getRun(runId)?.status === "cancelled";
  }

  private async cancelAndSettle(
    item: ActiveRun,
    reason: "cancel" | "stop",
  ): Promise<void> {
    item.cancelReason = reason;
    item.controller.abort();
    if (item.task === undefined) {
      await cancelActive(this.context, item);
      return;
    }
    // The deadline is the injected sleep, not a real timer: a simulation can
    // advance it, and a production engine still gets a real bound through the
    // default sleep. A provider that settles on abort leaves the sleep pending,
    // which costs nothing — the default timer is unref'd for exactly that reason.
    const timedOut = await Promise.race([
      item.task.then(() => false),
      this.sleep(this.cancelTimeoutMs).then(() => true),
    ]);
    if (!timedOut) return;
    item.leaseLost = true;
    item.stopHeartbeat?.();
    if (this.active.get(item.runId) === item) {
      this.active.delete(item.runId);
      this.signalWork();
    }
    await cancelActive(this.context, item);
    item.phase = "detached";
    this.reportError(
      "provider_cancel_timeout",
      new Error("Provider did not settle after cancellation."),
      item.runId,
    );
    if (item.heartbeatTask !== undefined) {
      await item.heartbeatTask.catch((error: unknown) => {
        this.reportError("heartbeat_stop", error, item.runId);
      });
    }
  }

  async recover(): Promise<void> {
    // Owner before clock, and the claim before either: a lease held by another owner is
    // dead only if this process is the engine for this database. Without the claim a
    // second engine — a dev server beside the app — would revoke a live run's lease, so
    // the sweep is skipped rather than assumed safe.
    if (this.claimHeld()) {
      drainReclaimed(
        this.context,
        () =>
          this.queue.reclaimForeign(
            this.owner,
            this.clock(),
            RECOVERY_BATCH_SIZE,
          ),
        RECOVERY_BATCH_SIZE,
      );
    } else {
      this.reportError(
        "reclaim_foreign_skipped",
        new Error(
          "Another engine holds this database; foreign leases were left alone.",
        ),
      );
    }
    drainReclaimed(
      this.context,
      () => this.queue.reclaimExpired(this.clock(), RECOVERY_BATCH_SIZE),
      RECOVERY_BATCH_SIZE,
    );
    sweepStaleClaims(this.context, this.commandSweep, true);
    this.signalWork();
  }

  /**
   * Whether this process may reclaim another owner's leases.
   *
   * Without a claim path there is nothing to arbitrate — a test or an embedded engine owns
   * its database by construction. With one, the claim is taken on first need so a direct
   * `recover()` call cannot outrun `start()` and sweep without authority.
   */
  private claimHeld(): boolean {
    if (this.lockPath === null) return true;
    if (this.lock === null) {
      this.lock = acquireOwnerLock(this.lockPath, this.owner);
    }
    return this.lock.held;
  }

  private async loop(): Promise<void> {
    while (!this.stopping) {
      sweepStaleClaims(this.context, this.commandSweep);
      // An answer can arrive for a run that has already ended; it is settled
      // here rather than by an executor that no longer exists.
      settleLateAnswers(this.context, (command) =>
        answerRefusal(this.context, command),
      );
      const capacity = this.maxConcurrency - this.active.size;
      if (capacity > 0) {
        let launched = false;
        let progressed = false;
        let candidates: Run[];
        try {
          candidates = this.queue.listQueued(capacity);
        } catch (error) {
          this.reportError("queue_scan", error);
          await this.sleep(IDLE_SCAN_MS);
          continue;
        }
        for (const candidate of candidates) {
          if (this.stopping) break;
          try {
            const prepared = prepareQueued(this.context, candidate);
            const now = this.clock();
            const claim = this.queue.claim(
              candidate.id,
              this.owner,
              now,
              addMilliseconds(now, this.leaseMs),
            );
            if (claim === null) continue;
            const run = this.runs.getRun(candidate.id);
            if (run === null || run.lease_owner !== this.owner) continue;
            const item: ActiveRun = {
              runId: run.id,
              node: prepared.node,
              policy: prepared.policy,
              controller: new AbortController(),
              cancelReason: null,
              leaseLost: false,
              phase: "preparing",
            };
            this.active.set(run.id, item);
            const task = startActive(this.context, item, run)
              .catch(async (error: unknown) => {
                if (item.phase !== "detached") {
                  this.reportError(
                    item.phase === "settled" ? "settle_run" : "execute_run",
                    error,
                    item.runId,
                  );
                }
                if (item.phase === "settled" || item.phase === "detached") {
                  return;
                }
                try {
                  await failActive(this.context, item, error);
                } catch (settlementError) {
                  this.reportError("settle_run", settlementError, item.runId);
                }
              })
              .finally(() => {
                if (item.phase !== "detached") item.phase = "settled";
                if (this.active.get(item.runId) === item) {
                  this.active.delete(item.runId);
                }
                this.signalWork();
              });
            item.task = task;
            launched = true;
          } catch (error) {
            if (error instanceof InvalidQueuedRunError) {
              progressed =
                failInvalidQueued(this.context, candidate, error) || progressed;
              continue;
            }
            this.reportError("prepare_run", error, candidate.id);
          }
        }
        if (launched || progressed) continue;
      }
      // A wake is work to do; the timeout is the sweep. Both are the same wait,
      // because a loop that only ever woke on a write would never notice a lease
      // that stopped being renewed.
      if ((await this.waitForWork()) === "sweep" && !this.stopping) {
        this.sweepIdle();
      }
    }
  }

  private reportError(operation: string, error: unknown, runId?: number): void {
    this.onError({
      operation,
      ...(runId === undefined ? {} : { runId }),
      message:
        error instanceof Error ? error.message : "Unknown supervisor error.",
    });
  }

  private appendEvent(
    run: Run,
    node: WorkNode,
    type: Event["type"],
    payload: JsonRecord,
  ): Event {
    return this.runs.appendEvent({
      board_id: node.board_id,
      node_id: node.id,
      run_id: run.id,
      type,
      actor_type: "engine",
      actor_id: "engine",
      payload: {
        ...payload,
        platform: run.platform,
        model: run.model,
        attempt: run.attempt,
      },
    });
  }

  private requireNode(nodeId: string): WorkNode {
    const node = this.graph.getNode(nodeId);
    if (node === null) throw new Error(`Node ${nodeId} not found.`);
    return node;
  }

  private signalWork(): void {
    this.wakeRequested = true;
    this.wakeResolver?.();
    this.wakeResolver = null;
  }

  /** Waits for a write that needs the loop, or for the sweep's deadline. */
  private async waitForWork(): Promise<"work" | "sweep"> {
    if (this.wakeRequested) {
      this.wakeRequested = false;
      return "work";
    }
    return Promise.race([
      new Promise<"work">((resolve) => {
        this.wakeResolver = () => {
          this.wakeRequested = false;
          resolve("work");
        };
        if (this.wakeRequested) {
          this.wakeResolver = null;
          this.wakeRequested = false;
          resolve("work");
        }
      }),
      this.sleep(this.idleSweepMs).then(() => "sweep" as const),
    ]);
  }

  /**
   * The loop with nothing to launch: repair what a dead or wedged turn left.
   *
   * Three jobs, all of them things that only matter when nobody is pressing
   * anything. Expired leases are reclaimed, because a lease nobody renews is a
   * run nobody is working on. Stale command claims are released, because the
   * answer a person gave must not sit behind a claim from a turn that ended.
   * And a run that has produced nothing for a long time is written down, because
   * a silent card and a working card look identical otherwise.
   */
  private sweepIdle(): void {
    this.lastSweepAt = this.clock();
    try {
      drainReclaimed(
        this.context,
        () => this.queue.reclaimExpired(this.clock(), RECOVERY_BATCH_SIZE),
        RECOVERY_BATCH_SIZE,
      );
    } catch (error) {
      this.reportError("idle_sweep_leases", error);
    }
    try {
      sweepStaleClaims(this.context, this.commandSweep);
    } catch (error) {
      this.reportError("idle_sweep_commands", error);
    }
    this.reportStalls();
  }

  /** Writes `run.stalled` once per silent stretch, never once per sweep. */
  private reportStalls(): void {
    const nowMs = Date.parse(this.clock());
    for (const runId of [...this.stalled.keys()]) {
      if (!this.active.has(runId)) this.stalled.delete(runId);
    }
    if (!Number.isFinite(nowMs)) return;

    for (const item of [...this.active.values()]) {
      if (item.phase !== "preparing" && item.phase !== "executing") continue;
      try {
        const run = this.runs.getRun(item.runId);
        if (run === null) continue;
        const row = this.database.sqlite
          .prepare(
            "select max(id) as id, max(created_at) as at from events where run_id = ?",
          )
          .get(item.runId) as { id: number | null; at: string | null };
        const lastEventId = row.id ?? 0;
        const reported = this.stalled.get(item.runId);
        // Output since the last report: the turn is alive again, and a later
        // silence is a new fact worth writing down.
        if (reported !== undefined) {
          if (lastEventId > reported) this.stalled.delete(item.runId);
          continue;
        }
        // No event at all means nothing has happened for this run since it was
        // created, which is the case a stall report is for.
        const lastMs = row.at === null ? Number.NaN : Date.parse(row.at);
        if (!Number.isFinite(lastMs)) continue;
        const silentForMs = nowMs - lastMs;
        if (silentForMs < this.stallAfterMs) continue;
        const event = this.appendEvent(run, item.node, "run.stalled", {
          silent_for_ms: silentForMs,
          phase: item.phase,
        });
        this.stalled.set(item.runId, event.id);
        this.publish(event);
      } catch (error) {
        this.reportError("idle_sweep_stall", error, item.runId);
      }
    }
  }

  /**
   * What `GET /health` reports about this engine.
   *
   * The sweep is the heartbeat: a supervisor whose loop is wedged stops sweeping,
   * and `last_sweep_at` going stale is how a watchdog tells "idle" from "stuck".
   */
  get health(): SupervisorHealth {
    return {
      owner: this.owner,
      running: this.started && !this.stopping,
      active_runs: this.active.size,
      stalled_runs: this.stalled.size,
      last_sweep_at: this.lastSweepAt,
    };
  }
}
