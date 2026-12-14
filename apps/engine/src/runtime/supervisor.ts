import { randomUUID } from "node:crypto";
import { join } from "node:path";

import { acquireOwnerLock, type OwnerLock } from "./owner-lock";
import {
  type Event,
  type JsonRecord,
  type Platform,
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
  /**
   * One adapter's own concurrency ceiling. A provider saturated at its cap must
   * not consume the engine's whole capacity, or its queue starves every other
   * provider's runs; the composition root reads this from the registry.
   */
  platformConcurrency?: (platform: Platform) => number;
  cancelTimeoutMs?: number;
  commandPollMs?: number;
  commandLeaseMs?: number;
  commandDeliveryTimeoutMs?: number;
  clock?: () => string;
  sleep?: (milliseconds: number) => Promise<void>;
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
  /**
   * The platform this run executes on. Counted against the adapter's own
   * concurrency ceiling, which is a different budget from the engine's total.
   */
  readonly platform: Platform;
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

const DEFAULT_LEASE_MS = 30_000;
const DEFAULT_HEARTBEAT_MS = 5_000;
const DEFAULT_MAX_CONCURRENCY = 4;
const DEFAULT_CANCEL_TIMEOUT_MS = 5_000;
const DEFAULT_COMMAND_POLL_MS = 250;
const RECOVERY_BATCH_SIZE = 100;

/** The interval the loop waits before re-scanning a queue it found nothing in. */
const IDLE_SCAN_MS = 100;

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
  private readonly platformConcurrency: ((platform: Platform) => number) | null;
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
    this.platformConcurrency = options.platformConcurrency ?? null;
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
    this.clock = options.clock ?? (() => new Date().toISOString());
    this.sleep = options.sleep ?? defaultSleep;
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
    await this.recover();
    if (this.stopping) return;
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
    let timer: NodeJS.Timeout | undefined;
    const timedOut = await Promise.race([
      item.task.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), this.cancelTimeoutMs);
      }),
    ]);
    if (timer !== undefined) clearTimeout(timer);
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
          candidates = this.queue.listQueued(capacity, {
            excludePlatforms: this.saturatedPlatforms(),
          });
        } catch (error) {
          this.reportError("queue_scan", error);
          await defaultSleep(IDLE_SCAN_MS);
          continue;
        }
        for (const candidate of candidates) {
          if (this.stopping) break;
          if (this.platformIsSaturated(candidate.platform)) continue;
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
              platform: run.platform,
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
      await this.waitForWork();
    }
  }

  /**
   * The platforms whose own ceiling is already reached.
   *
   * The engine's capacity is shared, but a provider's is not: a queue holding
   * four runs of one saturated adapter and one run of another must start the
   * second adapter's run instead of leaving the slot empty or filling it with a
   * fifth run of the first.
   */
  private saturatedPlatforms(): Platform[] {
    if (this.platformConcurrency === null) return [];
    const activeByPlatform = new Map<Platform, number>();
    for (const item of this.active.values()) {
      activeByPlatform.set(
        item.platform,
        (activeByPlatform.get(item.platform) ?? 0) + 1,
      );
    }
    const saturated: Platform[] = [];
    for (const [platform, count] of activeByPlatform) {
      if (count >= this.platformCeiling(platform)) saturated.push(platform);
    }
    return saturated;
  }

  private platformCeiling(platform: Platform): number {
    const ceiling = this.platformConcurrency;
    if (ceiling === null) return this.maxConcurrency;
    return Math.min(ceiling(platform), this.maxConcurrency);
  }

  /**
   * Whether this platform has no room left right now.
   *
   * The check runs per candidate, not only before the batch is read: two runs of
   * one provider can both be in a batch selected while the provider was idle, and
   * launching both would exceed its ceiling before the next scan observes it.
   */
  private platformIsSaturated(platform: Platform): boolean {
    if (this.platformConcurrency === null) return false;
    let active = 0;
    for (const item of this.active.values()) {
      if (item.platform === platform) active += 1;
    }
    return active >= this.platformCeiling(platform);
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

  private async waitForWork(): Promise<void> {
    if (this.wakeRequested) {
      this.wakeRequested = false;
      return;
    }
    await new Promise<void>((resolve) => {
      this.wakeResolver = () => {
        this.wakeRequested = false;
        resolve();
      };
      if (this.wakeRequested) {
        this.wakeResolver = null;
        this.wakeRequested = false;
        resolve();
      }
    });
  }
}
