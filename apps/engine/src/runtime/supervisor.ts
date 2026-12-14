import { randomUUID } from "node:crypto";
import { join } from "node:path";

import type { RunQueueEntry } from "./queue";
import { acquireOwnerLock, type OwnerLock } from "./owner-lock";
import { ZodError } from "zod";
import {
  nodeIdSchema,
  runIdSchema,
  stageNodeIdSchema,
  RUN_PROGRESS_MESSAGE_LIMIT,
  appliedCommandEventPayload,
  interactionSchema,
  retryPolicySchema,
  type Column,
  type Event,
  type Interaction,
  type JsonRecord,
  type WorkNode,
  type ProviderInteractionPayload,
  type RetryPolicy,
  type Run,
  type JsonValue,
  RUN_COMMAND_ANSWER_INVALID_CODE,
  RUN_COMMAND_CONTINUATION_LIMIT_CODE,
  RUN_COMMAND_INTERACTION_MISMATCH_CODE,
  type RunCommand,
  type RunCommandFailureCode,
} from "@work-graph/contracts";
import {
  approvalRequired,
  classifyRetry,
  isTransitionAllowed,
  type RetryClassification,
} from "@work-graph/workflow";
import { SETTLEABLE_RUN_STATUSES } from "../runs/lifecycle";
import type { CommentRepository } from "../comments/repository";
import type { DatabaseHandle } from "../db/client";
import type { EventBroker } from "../events";
import { registerRunArtifacts } from "./artifacts";
import {
  ApprovalRulesRepository,
  STANDING_APPROVAL_ACTOR,
} from "./approval-rules";
import { autoApproval, commandFromAskContext } from "./approval-scope";
import {
  parseHumanAction,
  stripHumanMarker,
  type HumanActionRequired,
} from "./human-action";
import { foldUsage } from "./usage";
import type { GraphRepository } from "../graph/repository";
import type { RunQueueRepository } from "../runtime/queue";
import { createRunWorkspace, validateRunWorkspace } from "../runtime/workspace";
import { RunCommandError } from "../runs/commands";
import type { RunRepository } from "../runs/repository";
import { planContinuation } from "../runs/continuation";
import { planReviewRun } from "../runs/review";
import {
  interactionResolvedEventType,
  InteractionAnswerError,
  resolveAnswerInteraction,
} from "../runs/interaction-answer";
import { RunCommandService } from "../runs/commands";
import { RunCommandRepository } from "../runs/commands-repository";
import { DurableRunCommandService } from "../runs/commands-service";
import type { WorkflowMetadataRepository } from "../workflow/repository";
import { SimulatedProvider } from "./simulated-provider";
import { ProviderRunError, type RunProvider } from "./provider";
import {
  NO_TERMINAL_RECORD,
  TURN_ENDED,
  classifySettlement,
  type Settlement,
} from "./settlement";
import { deliverRunCommands } from "./run-command-delivery";
import {
  executeProvider,
  type ProviderExecutionInput,
} from "./provider-execution";
import type { CommandApplyResult } from "./run-command-delivery";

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

interface ActiveRun {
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

interface PreparedRun {
  readonly node: WorkNode;
  readonly policy: RetryPolicy;
}

interface TerminalWrite {
  readonly run: Run;
  readonly event: Event;
  /** Dialogs the settle closed: expired in the same transaction as the run. */
  readonly sideEvents: readonly Event[];
}

interface TerminalDetails {
  readonly endedAt: string;
  readonly exitReason: string | null;
  readonly retryability?: Run["retryability"];
  readonly retryReason?: Run["retry_reason"];
  readonly retryActions?: Run["retry_actions"];
  readonly error?: Run["error"];
  readonly payload: JsonRecord;
}

type TerminalCommand = TerminalDetails &
  (
    | { readonly status: "completed"; readonly type: "run.completed" }
    | { readonly status: "failed"; readonly type: "run.failed" }
    | { readonly status: "cancelled"; readonly type: "run.cancelled" }
  );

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
/** The lane a card sits in while a run is executing. */
const RUNNING_STATE = "running";

function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${field} must be a positive safe integer.`);
  }
  return value;
}

function addMilliseconds(timestamp: string, milliseconds: number): string {
  const value = new Date(timestamp).getTime();
  if (!Number.isFinite(value)) {
    throw new TypeError("Supervisor clock must return a valid timestamp.");
  }
  return new Date(value + milliseconds).toISOString();
}

function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

class LeaseLostError extends Error {}

class InvalidQueuedRunError extends Error {
  constructor(
    readonly runId: number,
    message: string,
  ) {
    super(message);
    this.name = "InvalidQueuedRunError";
  }
}

/** Owns provider execution while the database remains the durable queue. */
/**
 * Thrown inside a command transaction to force a rollback.
 *
 * `apply` writes `applied` before the interaction is resolved, so a refusal
 * discovered afterwards cannot simply be returned: the transaction would commit
 * a decided command that nothing decided. The throw undoes the write, and the
 * caller turns it back into the refusal it is.
 */
class CommandRollback extends Error {
  constructor(readonly code: RunCommandFailureCode) {
    super("The command was refused after its row had been applied.");
    this.name = "CommandRollback";
  }
}

/**
 * Thrown inside a settlement transaction when the terminal write is refused.
 *
 * The lane move and the terminal write are one decision: a run that could not be
 * settled — its lease moved to another engine, or its status is no longer
 * settleable — must not leave a card moved into a lane that no recorded run
 * explains. Returning `null` from the transaction would commit the move, so the
 * refusal is thrown and the caller reads it back as "nothing settled".
 */
class SettlementRollback extends Error {
  constructor() {
    super("The terminal write was refused; the settlement rolled back.");
    this.name = "SettlementRollback";
  }
}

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
  private readonly providerFactory?: RunSupervisorOptions["providerFactory"];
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
  private lastCommandSweepMs = 0;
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
      const write = this.writeTerminal(current, node, {
        status: "cancelled",
        type: "run.cancelled",
        endedAt: this.clock(),
        exitReason: "Cancelled.",
        retryability: "non_retriable",
        retryReason: "operator_cancelled",
        retryActions: [
          { action: "stop", enabled: true, disabled_reason: null },
        ],
        error: null,
        payload: {},
      });
      if (write === null) return false;
      this.publish(write.event);
      for (const event of write.sideEvents) this.publish(event);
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
      await this.cancelActive(item);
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
    await this.cancelActive(item);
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
      this.drainReclaimed(() =>
        this.queue.reclaimForeign(
          this.owner,
          this.clock(),
          RECOVERY_BATCH_SIZE,
        ),
      );
    } else {
      this.reportError(
        "reclaim_foreign_skipped",
        new Error(
          "Another engine holds this database; foreign leases were left alone.",
        ),
      );
    }
    this.drainReclaimed(() =>
      this.queue.reclaimExpired(this.clock(), RECOVERY_BATCH_SIZE),
    );
    this.sweepStaleCommands(true);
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

  /**
   * Drains one recovery sweep in batches, publishing what changed.
   *
   * A requeued claim changed state too — the node goes back to the queue — so it gets the
   * same frame a fresh claim would; silence there is a node that moves on the board with
   * no event to explain it.
   */
  private drainReclaimed(sweep: () => RunQueueEntry[]): void {
    for (;;) {
      const drained = this.inTransaction(() => {
        const entries = sweep();
        const events: Event[] = [];
        const ended: { run: Run; node: WorkNode }[] = [];
        for (const entry of entries) {
          const run = this.runs.getRun(entry.id);
          if (run === null) continue;
          const node = this.requireNode(run.node_id);
          if (entry.status === "queued" && run.status === "queued") {
            events.push(
              this.appendEvent(run, node, "run.queued", {
                platform: run.platform,
                model: run.model,
                attempt: run.attempt,
                retry_policy: node.retry_policy,
              }),
            );
            continue;
          }
          if (entry.status !== "reclaimed" || run.status !== "reclaimed") {
            continue;
          }
          events.push(this.appendEvent(run, node, "run.reclaimed", {}));
          ended.push({ run, node });
        }
        return { entries, events, ended };
      });
      for (const event of drained.events) this.publish(event);
      for (const { run, node } of drained.ended) this.recordRunEnded(run, node);
      if (drained.entries.length < RECOVERY_BATCH_SIZE) break;
    }
  }

  /**
   * A run that ended without settling still leaves two things behind: the card it
   * moved into Running, and a thread that stops at the request.
   *
   * The card goes back to the lane the run was started from — the same move a
   * settled run makes, so a Decision card is not left in Running with nothing to
   * act on. The thread gets the engine's own notice, named by the run and its
   * reason, because "no answer" is information the person reading the card needs.
   */
  private recordRunEnded(run: Run, node: WorkNode): void {
    try {
      this.returnToOrigin(run, node, "run_recovery");
      this.comments?.recordRunEnded({
        node_id: run.node_id,
        run_id: run.id,
        reason: run.exit_reason ?? "the run did not settle.",
      });
    } catch (error) {
      this.reportError("record_run_ended", error, run.id);
    }
  }

  /**
   * A claim whose owner stopped reporting cannot be told apart from one still
   * executing, so it becomes a terminal unknown outcome. This supervisor's own
   * claims are excluded: it knows they are in flight, and expiring one would
   * record an unknown outcome for work that did happen. The loop wakes on every
   * signal, so the sweep is rate-limited instead of running per pass.
   */
  private sweepStaleCommands(force = false): void {
    const nowMs = Date.parse(this.clock());
    const intervalMs = Math.max(1, Math.floor(this.commandLeaseMs / 2));
    if (!force && nowMs - this.lastCommandSweepMs < intervalMs) return;
    this.lastCommandSweepMs = nowMs;
    try {
      this.durableCommands.expireStaleClaims(
        new Date(nowMs - this.commandLeaseMs).toISOString(),
        { excludeOwner: this.owner },
      );
    } catch (error) {
      this.reportError("command_expiry", error);
    }
  }

  private async loop(): Promise<void> {
    while (!this.stopping) {
      this.sweepStaleCommands();
      // An answer can arrive for a run that has already ended; it is settled
      // here rather than by an executor that no longer exists.
      this.settleLateAnswers();
      const capacity = this.maxConcurrency - this.active.size;
      if (capacity > 0) {
        let launched = false;
        let progressed = false;
        let candidates: Run[];
        try {
          candidates = this.queue.listQueued(capacity);
        } catch (error) {
          this.reportError("queue_scan", error);
          await defaultSleep(100);
          continue;
        }
        for (const candidate of candidates) {
          if (this.stopping) break;
          try {
            const prepared = this.prepareQueued(candidate);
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
            const task = this.executeActive(item, run)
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
                  await this.failActive(item, error);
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
                this.failInvalidQueued(candidate, error) || progressed;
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

  private failInvalidQueued(run: Run, error: InvalidQueuedRunError): boolean {
    try {
      const now = this.clock();
      const node = this.requireNode(run.node_id);
      const write = this.inTransaction(() => {
        const failed = this.queue.failQueued(run.id, now, {
          endedAt: now,
          exitReason: "invalid_queued_run",
          retryability: "non_retriable",
          retryReason: "invalid_queued_run",
          retryActions: [
            { action: "stop", enabled: true, disabled_reason: null },
          ],
          error: {
            code: "invalid_queued_run",
            message: error.message,
            detail: null,
          },
        });
        if (failed === null) return null;
        return {
          run: failed,
          event: this.appendEvent(failed, node, "run.failed", {
            error: { code: "invalid_queued_run", message: error.message },
          }),
        };
      });
      if (write === null) return false;
      this.publish(write.event);
      return true;
    } catch (failure) {
      this.reportError("fail_invalid_queued_run", failure, run.id);
      return false;
    }
  }

  private prepareQueued(run: Run): PreparedRun {
    const node = this.requireNode(run.node_id);
    const queued = this.runs
      .listRunEvents(run.id, { limit: 500 })
      .find((event) => event.type === "run.queued");
    if (queued === undefined) {
      throw new InvalidQueuedRunError(
        run.id,
        `Run ${run.id} has no queued policy snapshot.`,
      );
    }
    const snapshot = retryPolicySchema.safeParse(queued.payload.retry_policy);
    if (!snapshot.success) {
      throw new InvalidQueuedRunError(
        run.id,
        `Run ${run.id} has an invalid queued policy snapshot.`,
      );
    }
    return { node, policy: snapshot.data };
  }

  private async executeActive(item: ActiveRun, initial: Run): Promise<void> {
    let run = initial;
    let failed = false;
    let failure: unknown;
    // The adapter's terminal record: what says the provider produced an answer. Null
    // means the stream ended without one, which is a dead provider — settling that as
    // completed would report success for a run nobody finished.
    let terminal: { summary: string } | null = null;
    let stopCommands: () => void = () => {};
    const commandsStopped = new Promise<void>((resolve) => {
      stopCommands = resolve;
    });
    let commandTask: Promise<void> | null = null;
    try {
      if (item.controller.signal.aborted) {
        await this.cancelActive(item);
        return;
      }
      const existing = this.workflow
        .listWorkspaces(item.node.board_id)
        .find((workspace) => workspace.node_id === item.node.id);
      if (existing !== undefined) {
        validateRunWorkspace({
          workspaceRoot: this.workspaceRoot,
          boardId: item.node.board_id,
          nodeId: item.node.id,
          path: existing.path,
        });
      }
      const workspace =
        existing ??
        createRunWorkspace({
          workspaceRoot: this.workspaceRoot,
          boardId: item.node.board_id,
          nodeId: item.node.id,
          runId: run.id,
          now: this.clock(),
          store: this.workflow,
        });
      if (item.controller.signal.aborted) {
        await this.cancelActive(item);
        return;
      }

      let startedEvent!: Event;
      let activated: Run | null;
      try {
        activated = this.inTransaction(() => {
          if (!this.queue.ownsStarting(run.id, this.owner, this.clock())) {
            return null;
          }
          startedEvent = this.appendEvent(run, item.node, "run.started", {});
          const running = this.queue.activate(
            run.id,
            this.owner,
            this.clock(),
            workspace.id,
          );
          if (running === null) {
            throw new LeaseLostError("Run lease expired before activation.");
          }
          return running;
        });
      } catch (error) {
        if (!(error instanceof LeaseLostError)) throw error;
        activated = null;
      }
      if (activated === null) {
        item.leaseLost = true;
        item.controller.abort();
        return;
      }
      run = activated;
      item.phase = "executing";
      this.publish(startedEvent);

      const aborted = new Promise<void>((resolve) => {
        if (item.controller.signal.aborted) {
          resolve();
          return;
        }
        item.controller.signal.addEventListener("abort", () => resolve(), {
          once: true,
        });
      });
      let stopHeartbeat!: () => void;
      const heartbeatStopped = new Promise<void>((resolve) => {
        stopHeartbeat = resolve;
      });
      item.stopHeartbeat = stopHeartbeat;
      item.heartbeatTask = this.heartbeat(item, aborted, heartbeatStopped);

      let resolveProvider!: (provider: RunProvider | null) => void;
      const providerResolved = new Promise<RunProvider | null>((resolve) => {
        resolveProvider = resolve;
      });
      const updates = executeProvider({
        ...this.providerExecutionFor(item, run, workspace.path),
        onProviderResolved: (resolved) => {
          // The brief exists by now, so the run was briefed as the lane it was
          // queued in; the card moves into Running before the provider executes.
          this.enterRunning(run, item.node);
          resolveProvider(resolved);
        },
      });
      commandTask = deliverRunCommands(
        {
          commands: this.durableCommands,
          eventBroker: this.eventBroker,
          owner: this.owner,
          pollMs: this.commandPollMs,
          deliveryTimeoutMs: this.commandDeliveryTimeoutMs,
          sleep: this.sleep,
          admitAnswer: (command) => this.answerRefusal(command),
          applyClaimed: (command) =>
            this.applyClaimedOrRefuse(command, item, run),
          onError: (operation, error, runId) =>
            this.reportError(operation, error, runId),
        },
        {
          run,
          node: item.node,
          provider: providerResolved,
          signal: item.controller.signal,
          aborted,
          stopped: commandsStopped,
          shouldContinue: () =>
            !item.controller.signal.aborted && item.phase === "executing",
        },
      ).catch((error: unknown) => {
        // Delivery must never reject into an unobserved promise: an escape
        // here would surface as an unhandledRejection outside settlement.
        this.reportError("command_delivery", error, item.runId);
      });
      for await (const update of updates) {
        if (update.kind === "lease_lost") {
          item.leaseLost = true;
          item.controller.abort();
          break;
        }
        if (update.kind === "interaction_request") {
          this.recordInteractionRequest(item, update.request);
          continue;
        }
        if (update.kind === "completion") {
          terminal = { summary: update.summary };
          continue;
        }
        this.publish(update.event);
      }
    } catch (error) {
      failed = true;
      failure = error;
    } finally {
      stopCommands();
      if (commandTask !== null) await commandTask;
      // Delivery has ended for this run: any claim it still holds is an
      // unknown outcome, never left claimed behind the sweep's owner exclusion.
      try {
        this.durableCommands.expireOwnedClaims(item.runId, this.owner);
      } catch (error) {
        this.reportError("command_expiry_owned", error, item.runId);
      }
      item.stopHeartbeat?.();
      if (item.heartbeatTask !== undefined) {
        await item.heartbeatTask.catch((error: unknown) => {
          this.reportError("heartbeat_stop", error, item.runId);
        });
      }
    }

    await this.settle(
      item,
      classifySettlement({
        cancelReason: item.cancelReason,
        aborted: item.controller.signal.aborted,
        leaseLost: item.leaseLost,
        failed,
        failure,
        terminal,
        status: this.runs.getRun(item.runId)?.status ?? null,
      }),
    );
  }

  /**
   * The one place a finished turn becomes a run state. The decision of *which*
   * state belongs in `classifySettlement`; this only carries it out.
   */
  private async settle(item: ActiveRun, settlement: Settlement): Promise<void> {
    switch (settlement.kind) {
      case "cancelled":
        if (!settlement.leaseLost) await this.cancelActive(item);
        return;
      case "lease_lost":
        return;
      case "failed":
        await this.failActive(item, settlement.error);
        return;
      case "completed":
        await this.completeActive(item, settlement.summary);
        return;
      case "turn_ended":
        await this.failActive(item, TURN_ENDED);
        return;
      case "no_terminal_record":
        await this.failActive(item, NO_TERMINAL_RECORD);
        return;
    }
  }

  private providerExecutionFor(
    item: ActiveRun,
    run: Run,
    workspacePath: string,
  ): ProviderExecutionInput {
    return {
      run,
      node: item.node,
      workspacePath,
      signal: item.controller.signal,
      shouldContinue: () =>
        !item.controller.signal.aborted &&
        !item.leaseLost &&
        item.cancelReason === null &&
        item.phase === "executing",
      fallback: this.provider,
      providerFactory: this.providerFactory,
      persistSnapshot: (snapshot) =>
        this.queue.setProviderSnapshotOwned(
          run.id,
          this.owner,
          this.clock(),
          snapshot,
        ),
      persistSession: (sessionId) =>
        this.queue.setProviderSessionOwned(
          run.id,
          this.owner,
          this.clock(),
          sessionId,
        ),
      clearIdentity: () =>
        this.queue.clearProviderIdentityOwned(run.id, this.owner, this.clock()),
      appendEvent: (type, payload) =>
        this.inTransaction(() => {
          if (!this.queue.touchOwnedRunning(run.id, this.owner, this.clock())) {
            return null;
          }
          return this.appendEvent(run, item.node, type, payload);
        }),
    };
  }

  private async heartbeat(
    item: ActiveRun,
    aborted: Promise<void>,
    stopped: Promise<void>,
  ): Promise<void> {
    try {
      while (!item.controller.signal.aborted) {
        const tick = await Promise.race([
          this.sleep(this.heartbeatMs).then(() => "tick" as const),
          stopped.then(() => "stopped" as const),
          aborted.then(() => "aborted" as const),
        ]);
        if (tick !== "tick" || item.controller.signal.aborted) return;
        const now = this.clock();
        if (
          !this.queue.renew(
            item.runId,
            this.owner,
            now,
            addMilliseconds(now, this.leaseMs),
          )
        ) {
          item.leaseLost = true;
          item.controller.abort();
          return;
        }
      }
    } catch (error) {
      this.reportError("heartbeat", error, item.runId);
      item.leaseLost = true;
      item.controller.abort();
    }
  }

  /**
   * Applies a claimed command and, for an answer, resolves its interaction in
   * the same transaction. Resolution runs after the provider accepted the
   * command because `answered` is terminal: writing it for an answer the
   * provider never received would leave a decided interaction and a run that
   * cannot be asked again.
   */
  /**
   * The delivery seam sees a refusal, not a rollback: a rolled-back transaction
   * leaves the command claimed, and the claim has to be settled as refused so
   * the person sees why their answer did not take.
   */
  private applyClaimedOrRefuse(
    command: RunCommand,
    item: ActiveRun,
    run: Run,
  ): CommandApplyResult {
    try {
      return this.applyClaimedCommand(command, item, run);
    } catch (error) {
      if (error instanceof CommandRollback) {
        return { kind: "refused", code: error.code };
      }
      throw error;
    }
  }

  private applyClaimedCommand(
    command: RunCommand,
    item: ActiveRun,
    run: Run,
  ): CommandApplyResult {
    return this.inTransaction(() => {
      // Admission is read-only, so refusing here leaves nothing written: no
      // rollback, no exception, no half-applied command.
      if (command.kind === "answer") {
        const admission = this.answerRefusal(command);
        if (admission === "continue") return this.applyContinuation(command);
        if (admission !== null) {
          return { kind: "refused" as const, code: admission };
        }
      }

      const applied = this.durableCommands.apply(command.id, this.owner);
      if (applied === null) return { kind: "absent" as const };
      const events: Event[] = [];
      if (applied.kind === "answer") {
        const resolved = this.resolveAnswer(applied);
        if (resolved === null) {
          // Rolling back is the point: the row is already `applied`, and a
          // refusal returned from inside the transaction would commit it.
          throw new CommandRollback(RUN_COMMAND_INTERACTION_MISMATCH_CODE);
        }
        events.push(resolved);
      }
      events.push(
        this.runs.appendEvent({
          board_id: item.node.board_id,
          node_id: item.node.id,
          run_id: run.id,
          type: "run.command.applied",
          actor_type: "engine",
          actor_id: "engine",
          payload: appliedCommandEventPayload(applied),
        }),
      );
      return { kind: "applied" as const, events };
    });
  }

  /**
   * A caller-supplied approver is a claim, not a fact. An approval that names a
   * reviewer run or node is accepted only when that reviewer actually reviewed
   * this run and finished, so "approved by an independent reviewer" cannot be
   * asserted by whoever submits the answer.
   */
  private approverRefusal(
    interaction: Interaction,
    response: JsonRecord,
  ): RunCommandFailureCode | null {
    if (interaction.type !== "approval") return null;
    const kind = response.approver_kind;

    if (kind === "reviewer_run") {
      const approverRunId = response.approver_run_id;
      if (typeof approverRunId !== "number") {
        return RUN_COMMAND_ANSWER_INVALID_CODE;
      }
      const approver = this.runs.getRun(approverRunId);
      if (
        approver === null ||
        approver.role !== "reviewer" ||
        approver.reviewed_run_id !== interaction.run_id ||
        approver.status !== "completed"
      ) {
        return RUN_COMMAND_ANSWER_INVALID_CODE;
      }
      return null;
    }

    if (kind === "reviewer_node") {
      const approverNodeId = response.approver_node_id;
      const review = this.runs.findReviewRun(interaction.run_id);
      if (
        typeof approverNodeId !== "string" ||
        review === null ||
        review.node_id !== approverNodeId ||
        review.status !== "completed"
      ) {
        return RUN_COMMAND_ANSWER_INVALID_CODE;
      }
      return null;
    }

    if (kind !== undefined && kind !== "human") {
      return RUN_COMMAND_ANSWER_INVALID_CODE;
    }
    return null;
  }

  /**
   * Whether an answer to an ended run starts a continuation. Only a worker run
   * that cannot be resumed exactly qualifies, the answer must be a real answer
   * to a dialog that run asked, and the chain decides the rest.
   */
  private continuationAdmission(
    command: Extract<RunCommand, { kind: "answer" }>,
    run: Run,
  ): RunCommandFailureCode {
    if (run.role !== "worker") return RUN_COMMAND_INTERACTION_MISMATCH_CODE;

    const interaction = this.workflow.getInteraction(
      command.payload.interaction_id,
    );
    if (
      interaction === null ||
      interaction.run_id !== run.id ||
      interaction.type === "approval" ||
      interaction.status !== "expired"
    ) {
      return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
    }

    // The answer and its author are written into a durable event, whose payload
    // caps both, so an oversized or missing value is refused here rather than
    // failing the payload parse after the command has already been claimed.
    const answer = command.payload.response.answer;
    if (typeof answer !== "string" || answer.trim() === "") {
      return RUN_COMMAND_ANSWER_INVALID_CODE;
    }
    if (answer.length > 4000) return RUN_COMMAND_ANSWER_INVALID_CODE;
    const respondedBy = command.payload.response.responded_by;
    if (
      respondedBy !== undefined &&
      (typeof respondedBy !== "string" ||
        respondedBy.length === 0 ||
        respondedBy.length > 200)
    ) {
      return RUN_COMMAND_ANSWER_INVALID_CODE;
    }

    const plan = this.continuationPlan(run);
    if (plan.kind === "resume") return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
    if (plan.kind === "refused") return RUN_COMMAND_CONTINUATION_LIMIT_CODE;
    return "continue";
  }

  /**
   * Settles every answer that arrived after its run ended. The command plane
   * accepts them so a human never has to open a follow-up; this claims each one,
   * starts the run that continues the work, and records that the answer was
   * late. A run that cannot continue has its answer refused with a visible code.
   */
  /** The continuation decision for one run: chain depth and existing siblings. */
  private continuationPlan(run: Run) {
    return planContinuation({
      run,
      chain: this.runs.listContinuationAncestors(run.id),
      children: this.runs.listContinuationChildren(run.id),
    });
  }

  private settleLateAnswers(): void {
    let late: RunCommand[];
    try {
      late = this.durableCommands.listAcceptedLateAnswers(16);
    } catch (error) {
      this.reportError("late_answer_scan", error);
      return;
    }
    for (const command of late) {
      try {
        this.settleLateAnswer(command);
      } catch (error) {
        this.reportError("late_answer", error, command.run_id);
      }
    }
  }

  private settleLateAnswer(command: RunCommand): void {
    if (command.kind !== "answer") return;

    // Claim before deciding: a refusal is recorded on a claimed row, so it
    // reaches a terminal state instead of staying pending forever.
    const claimed = this.durableCommands.claimLateAnswer(
      command.id,
      this.owner,
    );
    if (claimed === null || claimed.kind !== "answer") return;

    const admission = this.answerRefusal(claimed);
    if (admission !== "continue") {
      const code = admission ?? RUN_COMMAND_INTERACTION_MISMATCH_CODE;
      if (this.durableCommands.reject(claimed.id, this.owner, code) === null) {
        this.reportError(
          "late_answer_reject",
          new Error("Refusal was not persisted."),
          claimed.run_id,
        );
      }
      return;
    }

    let outcome: CommandApplyResult;
    try {
      // One transaction: the command, the continuation run, and both events
      // either all commit or none do. Applying first and creating afterwards
      // would leave an `applied` command that produced no work.
      outcome = this.inTransaction(() => this.applyContinuation(claimed));
    } catch (error) {
      this.reportError("late_answer", error, claimed.run_id);
      return;
    }

    if (outcome.kind === "applied") {
      for (const event of outcome.events) this.publish(event);
    } else if (outcome.kind === "refused") {
      this.durableCommands.reject(claimed.id, this.owner, outcome.code);
    }
  }

  /**
   * Applies an answer by starting the run that continues it. The new run copies
   * the ended run's snapshot, links back to it, and records the answer that
   * started it in its own timeline.
   */
  private applyContinuation(
    command: Extract<RunCommand, { kind: "answer" }>,
  ): CommandApplyResult {
    const ended = this.runs.getRun(command.run_id);
    if (ended === null) return { kind: "absent" };
    const plan = this.continuationPlan(ended);
    if (plan.kind !== "continue") {
      return {
        kind: "refused",
        code:
          plan.kind === "refused"
            ? RUN_COMMAND_CONTINUATION_LIMIT_CODE
            : RUN_COMMAND_INTERACTION_MISMATCH_CODE,
      };
    }

    const applied = this.durableCommands.apply(command.id, this.owner);
    if (applied === null) return { kind: "absent" };

    const node = this.requireNode(plan.snapshot.node_id);
    const snapshot = plan.snapshot;
    const created = this.runs.createRun({
      node_id: nodeIdSchema.parse(snapshot.node_id),
      platform: snapshot.platform,
      model: snapshot.model,
      executor_profile_id: snapshot.executor_profile_id,
      policy_version: snapshot.policy_version,
      provider_session_id: null,
      ...(snapshot.provider_version === undefined
        ? {}
        : { provider_version: snapshot.provider_version }),
      ...(snapshot.provider_profile === undefined
        ? {}
        : { provider_profile: snapshot.provider_profile }),
      ...(snapshot.provider_name === undefined
        ? {}
        : { provider_name: snapshot.provider_name }),
      ...(snapshot.provider_capabilities === undefined
        ? {}
        : { provider_capabilities: snapshot.provider_capabilities }),
      continuation_of_run_id:
        plan.continuation_of_run_id === null
          ? null
          : runIdSchema.parse(plan.continuation_of_run_id),
      role: "worker",
      status: "queued",
      // The contract counts attempts across every new start of the work, so a
      // continuation is the next attempt rather than a repeat of this one.
      attempt: ended.attempt + 1,
      retryability: "not_applicable",
      retry_reason: null,
      retry_actions: [],
      retry_of_run_id: null,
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

    const response = command.payload.response;
    const respondedBy =
      typeof response.responded_by === "string"
        ? response.responded_by
        : "human";
    return {
      kind: "applied",
      events: [
        this.runs.appendEvent({
          board_id: node.board_id,
          node_id: node.id,
          run_id: created.id,
          type: "run.queued",
          actor_type: "engine",
          actor_id: "engine",
          payload: {
            platform: created.platform,
            model: created.model,
            attempt: created.attempt,
            retry_policy: node.retry_policy,
          },
        }),
        this.runs.appendEvent({
          board_id: node.board_id,
          node_id: node.id,
          run_id: created.id,
          type: "run.continued",
          actor_type: "human",
          actor_id: respondedBy,
          payload: {
            continuation_of_run_id: ended.id,
            interaction_id: command.payload.interaction_id,
            answer:
              typeof response.answer === "string"
                ? response.answer
                : JSON.stringify(response.answer),
            note: typeof response.note === "string" ? response.note : null,
            responded_by: respondedBy,
            late_answer: true,
          },
        }),
      ],
    };
  }

  /**
   * Read-only: why an answer cannot be admitted, or null when it can. The same
   * predicate runs inside the apply transaction, so admission and application
   * cannot disagree on what "still waiting" means.
   */
  /**
   * Whether this process may act on the run right now.
   *
   * Ownership is not enough: a lease that has run out no longer authorises a
   * write, because recovery may already have handed the run to another engine.
   * An expired lease held by the same owner is the shape a stalled event loop or
   * a sleeping machine leaves behind, and acting on it is how two supervisors
   * end up answering one dialog.
   */
  private holdsLiveLease(run: Run): boolean {
    if (run.lease_owner !== this.owner) return false;
    if (run.lease_expires_at === null) return false;
    return run.lease_expires_at > this.clock();
  }

  /**
   * Answers an approval the board has already granted, on the person's behalf.
   *
   * The rule is a standing permission, so the answer is recorded as one: the
   * note names the pattern that covered the command, which is what a reader of
   * the run's history needs to tell an automatic approval from a click. An ask
   * with no command, or a command no rule covers, is left waiting — silence, not
   * a refusal, because only a person can refuse.
   */
  private submitStandingApproval(
    run: Run,
    request: ProviderInteractionPayload,
    interactionId: string,
  ): void {
    if (request.type !== "approval") return;
    const command = commandFromAskContext(request.request.context);
    if (command === null) return;

    const node = this.requireNode(run.node_id);
    const patterns = new ApprovalRulesRepository(this.database).livePatterns(
      node.board_id,
    );
    const decision = autoApproval(patterns, command);
    if (!decision.approved) return;

    this.durableCommands.submit(run.id, {
      kind: "answer",
      // The interaction id is the ask's identity, so a replayed provider record
      // cannot approve the same dialog twice.
      idempotency_key: `standing_approval_${interactionId}`,
      payload: {
        interaction_id: interactionId,
        response: {
          approved: true,
          answer: null,
          note: `Approved automatically by this board's standing rule: ${decision.pattern}`,
          responded_by: STANDING_APPROVAL_ACTOR,
        },
      },
    });
  }

  private answerRefusal(
    command: Extract<RunCommand, { kind: "answer" }>,
  ): RunCommandFailureCode | null {
    const run = this.runs.getRun(command.run_id);
    if (run === null) return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
    if (run.status !== "waiting_input" && run.status !== "waiting_approval") {
      // The run can no longer take the answer. When it cannot be resumed in
      // place, the answer starts the run that continues the work.
      return this.continuationAdmission(command, run);
    }
    if (!this.holdsLiveLease(run)) {
      return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
    }
    const interaction = this.workflow.getInteraction(
      command.payload.interaction_id,
    );
    if (
      interaction === null ||
      interaction.run_id !== run.id ||
      interaction.status !== "waiting"
    ) {
      return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
    }
    const approverRefusal = this.approverRefusal(
      interaction,
      command.payload.response,
    );
    if (approverRefusal !== null) return approverRefusal;
    try {
      resolveAnswerInteraction(
        interaction,
        command.payload.response,
        this.clock(),
      );
    } catch (error) {
      // A response the contract cannot read is the human's answer being
      // malformed, not an engine fault.
      if (
        error instanceof InteractionAnswerError ||
        error instanceof ZodError
      ) {
        return RUN_COMMAND_ANSWER_INVALID_CODE;
      }
      throw error;
    }
    return null;
  }

  /**
   * Resolves the interaction an answer names, first writer wins. Returns null
   * when it is no longer waiting on a run this engine still owns, so the
   * caller rolls the whole apply back and refuses the command.
   */
  private resolveAnswer(
    command: Extract<RunCommand, { kind: "answer" }>,
  ): Event | null {
    const run = this.runs.getRun(command.run_id);
    if (run === null || !this.holdsLiveLease(run)) return null;
    // A dialog is only answerable while the run is blocked on it; an answer to
    // a run that already moved must never be recorded as successful.
    if (run.status !== "waiting_input" && run.status !== "waiting_approval") {
      return null;
    }
    const interaction = this.workflow.getInteraction(
      command.payload.interaction_id,
    );
    if (
      interaction === null ||
      interaction.run_id !== run.id ||
      interaction.status !== "waiting"
    ) {
      return null;
    }
    const resolved = resolveAnswerInteraction(
      interaction,
      command.payload.response,
      this.clock(),
    );
    this.workflow.updateInteraction(resolved);
    const event = this.appendEvent(
      run,
      this.requireNode(run.node_id),
      interactionResolvedEventType(resolved),
      { interaction_id: resolved.id },
    );
    // Leaving the waiting status belongs to the same transaction, so a reader
    // that reacts to the event already sees an executing run.
    this.runs.updateRun({ ...run, status: "running" });
    return event;
  }

  /**
   * Persists a dialog the provider is blocked on. Idempotent on the adapter's
   * own request id, recorded in the request context: a replayed provider record
   * cannot create a second interaction, and the run enters a waiting status
   * only when the interaction is new.
   */
  private recordInteractionRequest(
    item: ActiveRun,
    request: ProviderInteractionPayload,
  ): void {
    // A record that arrives after a cancel, a loss of lease, or the end of this
    // engine's execution window is stale: it must not create a dialog or move
    // the run, and it must not publish.
    if (item.phase !== "executing" || item.cancelReason !== null) return;
    if (item.leaseLost || item.controller.signal.aborted) return;

    // The correlation id is the interaction's identity, so the primary key is
    // the idempotency backstop: a replayed record collides instead of racing a
    // read-then-insert.
    const interactionId = `i_${item.runId}_${request.provider_request_id}`;
    const event = this.inTransaction(() => {
      const current = this.runs.getRun(item.runId);
      if (current === null || !this.holdsLiveLease(current)) return null;
      // A dialog belongs to a run that can still be settled. The schema already
      // refuses a lease on a terminal run, so this is belt-and-braces: it states
      // the invariant where the dialog is created, and it would catch a future
      // status that holds a lease without being answerable.
      if (!SETTLEABLE_RUN_STATUSES.includes(current.status)) return null;
      if (this.workflow.getInteraction(interactionId) !== null) return null;

      this.workflow.createInteraction(
        interactionSchema.parse({
          id: interactionId,
          node_id: current.node_id,
          run_id: current.id,
          type: request.type,
          status: "waiting",
          request: {
            ...request.request,
            context: {
              ...request.request.context,
              provider_request_id: request.provider_request_id,
            },
          },
          created_at: this.clock(),
        }),
      );
      const appended = this.runs.appendEvent({
        board_id: item.node.board_id,
        node_id: item.node.id,
        run_id: current.id,
        type: "interaction.requested",
        actor_type: "engine",
        actor_id: "engine",
        payload: { interaction_id: interactionId },
      });
      this.runs.updateRun({
        ...current,
        status:
          request.type === "approval" ? "waiting_approval" : "waiting_input",
      });
      // A board's standing approval answers for the person. It is submitted in
      // the same transaction as the wait, so the run cannot sit blocked behind a
      // permission the board already granted.
      this.submitStandingApproval(current, request, interactionId);
      return appended;
    });
    // Published only once the transaction committed, like every other event
    // this class emits.
    if (event !== null) this.publish(event);
  }

  /**
   * A run that ends with a dialog still waiting has nobody left to answer it.
   * Expire the interaction and announce it, so attention never shows a pending
   * prompt on a terminal run.
   */
  /**
   * Creates the review run a completed run earns, after the completion is
   * durable.
   *
   * Deliberately outside the terminal transaction: planning parses every node,
   * profile, and edge on the board, and creating a run validates lineage, so a
   * malformed row anywhere would otherwise roll back a finished run and lose
   * its work. A review that cannot be planned or created is reported, and the
   * completed run stands.
   */
  private settleReview(run: Run, node: WorkNode): void {
    try {
      this.inTransaction(() => {
        for (const event of this.planReviewEvents(run, node)) {
          this.publish(event);
        }
      });
    } catch (error) {
      this.reportError("review_plan", error, run.id);
    }
  }

  /**
   * The review a completed run earns, or the reason it earned none. A run that
   * already has a review never earns a second one.
   */
  private planReviewEvents(run: Run, node: WorkNode): Event[] {
    if (run.status !== "completed" || run.role !== "worker") return [];
    if (this.runs.findReviewRun(run.id) !== null) return [];

    const snapshot = this.graph.loadGraphSnapshot(node.board_id);
    const column = snapshot.columns.find(
      (candidate) => candidate.id === node.stage_node_id,
    );
    if (column === undefined) return [];

    const plan = planReviewRun({
      run,
      node,
      column,
      profiles: this.graph.listProviderProfiles(),
      boardReviewerProfileId:
        this.graph.getBoard(node.board_id)?.default_reviewer_profile_id ?? null,
    });

    if (plan.kind === "none") return [];
    if (plan.kind === "refused") {
      return [
        this.appendEvent(run, node, "run.review_refused", {
          code: plan.code,
          issues: [...plan.issues],
        }),
      ];
    }

    const review = this.runs.createRun({
      ...plan.input,
      node_id: nodeIdSchema.parse(plan.input.node_id),
      provider_session_id: null,
      role: "reviewer",
      status: "queued",
      attempt: 1,
      retryability: "not_applicable",
      retry_reason: null,
      retry_actions: [],
      retry_of_run_id: null,
      reviewed_run_id: runIdSchema.parse(plan.input.reviewed_run_id),
      continuation_of_run_id: null,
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
    return [
      this.runs.appendEvent({
        board_id: node.board_id,
        node_id: node.id,
        run_id: review.id,
        type: "run.queued",
        actor_type: "engine",
        actor_id: "engine",
        // The queued payload is the same shape every queued run announces, so a
        // reader learns the platform, model, and retry policy it will run under.
        payload: {
          platform: review.platform,
          model: review.model,
          attempt: review.attempt,
          retry_policy: node.retry_policy,
        },
      }),
    ];
  }

  private expireOpenInteractions(run: Run, node: WorkNode): Event[] {
    const events: Event[] = [];
    for (const interaction of this.workflow.listInteractions({
      runId: run.id,
      status: "waiting",
    })) {
      const expired = this.workflow.updateInteraction(interaction.id, {
        status: "expired",
      });
      events.push(
        this.appendEvent(run, node, "interaction.expired", {
          interaction_id: expired.id,
        }),
      );
    }
    return events;
  }

  private async completeActive(
    item: ActiveRun,
    summary: string | null,
  ): Promise<void> {
    if (!this.beginSettlement(item)) return;
    try {
      const current = this.runs.getRun(item.runId);
      if (current === null) return;
      // A run that reached a step only a person can take ends its turn with a
      // marker naming the step. That is not the deliverable, so the marker is
      // stripped from what the thread quotes, and the card carries the hand-off.
      const handoff = parseHumanAction(summary);
      const answer =
        handoff === null
          ? (summary ?? "Run completed.")
          : stripHumanMarker(summary ?? "") ||
            `Run ${current.id} stopped at a step a person has to take; the card holds the hand-off.`;
      // One transaction, with the fenced terminal write first. The move belongs
      // to the answer, but only a supervisor still holding the lease may record
      // that answer: moving the card before the fence means a lost lease leaves
      // the card where recovery is about to settle a run from another engine.
      let settlement: { write: TerminalWrite; restored: WorkNode } | null =
        null;
      try {
        settlement = this.inTransaction(() => {
          // The fence comes first and covers the move. A transition is recorded
          // against a live run, so the move cannot come after the terminal write;
          // checking the lease here is what keeps a supervisor that lost it from
          // moving a card it may no longer settle.
          const live = this.runs.getRun(item.runId);
          if (live === null || !this.holdsLiveLease(live)) return null;
          // A follow-up first goes back to the lane it was started from, so the
          // move that follows is that lane's rule and not the Running lane's.
          const restored = this.returnToOrigin(live, item.node);
          this.advanceOnComplete(live, restored);
          const terminal = this.writeTerminal(live, item.node, {
            status: "completed",
            type: "run.completed",
            endedAt: this.clock(),
            exitReason: "Completed.",
            error: null,
            payload: { summary: answer },
          });
          // A refused terminal write rolls the moves back rather than committing a
          // card into a lane with no recorded run behind it.
          if (terminal === null) throw new SettlementRollback();
          return { write: terminal, restored };
        });
      } catch (error) {
        if (!(error instanceof SettlementRollback)) throw error;
        settlement = null;
      }
      if (settlement !== null) {
        const { write, restored } = settlement;
        this.publish(write.event);
        for (const event of write.sideEvents) {
          this.publish(event);
        }
        // After the completion is durable: nothing about review planning may
        // roll back a run whose work is already finished.
        if (handoff !== null)
          this.noteHumanAction(write.run, restored, handoff);
        await this.recordArtifacts(item, write.run);
        this.settleReview(write.run, restored);
        // After the commit, so the dispatcher reads the card as it now stands,
        // and only for the two lanes that mean "someone should act": a card the
        // flow handed to Ready, or one that finished and unblocked what it held.
        // A card parked in Review is waiting on a person, and dispatching it
        // would start work nobody asked for.
        const landed = this.graph.getNode(item.node.id)?.workflow_state;
        if (landed === "ready" || landed === "done") {
          this.onSettled?.(item.node.id);
        }
      }
    } finally {
      this.endSettlement(item);
    }
  }

  /**
   * The human hand-off, recorded on the card rather than on the run: it is a
   * fact about what the person does next, and a new run makes it stale by
   * naming a different run id. The event is what tells an open board to redraw;
   * the note is what survives a reload.
   */
  private noteHumanAction(
    run: Run,
    node: WorkNode,
    handoff: HumanActionRequired,
  ): void {
    const note = {
      run_id: run.id,
      kind: handoff.kind,
      url: handoff.url,
      host: handoff.host,
      instruction: handoff.instruction,
    };
    try {
      this.inTransaction(() => {
        this.graph.updateWorkNode(node.id, {
          metadata: { ...(node.metadata ?? {}), human_required: note },
          updated_at: this.clock(),
        });
        const event = this.appendEvent(run, node, "node.human_required", note);
        if (event !== null) this.publish(event);
      });
    } catch (error) {
      // Bookkeeping only: the run's answer is already durable, and a card that
      // could not be annotated is still a finished run.
      this.reportError("human_required", error, run.id);
    }
  }

  /**
   * A follow-up leaves the lane it was decided in while it executes: work is
   * happening, so the card shows in Running rather than in the lane it was
   * approved from. The lane's policy still decides — Decision and Done name
   * Running, and a lane that does not keeps the card where it is.
   *
   * This runs once the brief exists, because the brief is compiled from the lane
   * the run was queued in; moving first would brief the run on the wrong column.
   */
  private enterRunning(run: Run, node: WorkNode): void {
    try {
      if (run.origin_state === null || node.stage_node_id === null) return;
      if (node.workflow_state === RUNNING_STATE) return;
      const current = this.graph.getColumn(node.stage_node_id);
      if (
        current === null ||
        !isTransitionAllowed(current, node.workflow_state, RUNNING_STATE)
      ) {
        return;
      }
      const target = this.graph
        .listColumns(node.board_id)
        .find((column) => column.workflow_state === RUNNING_STATE);
      if (target === undefined || target.id === current.id) return;
      // Starting work is not finishing it: a conditional lane's conditions are
      // about what a run produced, and a run that has not started has produced
      // nothing. Only a lane that asks nobody is entered here.
      if (target.policy.approval_policy !== "none") return;

      this.inTransaction(() => {
        this.runs.recordTransition({
          board_id: node.board_id,
          node_id: node.id,
          run_id: run.id,
          from_state: node.workflow_state,
          to_state: target.workflow_state,
          proposal: {
            node_id: node.id,
            run_id: run.id,
            proposed_state: target.workflow_state,
            summary: `Run ${run.id} is executing, so the card moved to ${target.name}.`,
            evidence: [],
            completed_checks: [],
            unresolved_risks: [],
            approval_request: null,
          },
          validation: { valid: true, issues: [] },
          actor_type: "engine",
          actor_id: "run_lane",
        });
        this.graph.updateWorkNode(node.id, {
          workflow_state: target.workflow_state,
          stage_node_id: stageNodeIdSchema.parse(target.id),
          updated_at: this.clock(),
        });
        const event = this.appendEvent(
          run,
          node,
          "node.transition_accepted",
          {},
        );
        if (event !== null) this.publish(event);
      });
    } catch (error) {
      this.reportError("enter_running", error, run.id);
    }
  }

  /**
   * Puts the card back in the lane the follow-up was started from, so a run that
   * happened on a Decision card does not leave the card in Running. The move out
   * of Running follows Running's own policy, and a lane that does not name the
   * origin keeps the card where it is rather than stranding it.
   *
   * Answers the node as it now stands, because whatever runs next reads its lane.
   */
  private returnToOrigin(
    run: Run,
    node: WorkNode,
    actor: "run_lane" | "run_recovery" = "run_lane",
  ): WorkNode {
    try {
      // The card moved into Running after this snapshot was taken, so the lane it
      // is in now is read from the graph rather than from the claim-time node.
      const live = this.graph.getNode(node.id) ?? node;
      if (run.origin_state === null || live.stage_node_id === null) return live;
      const current = this.graph.getColumn(live.stage_node_id);
      if (current === null || current.workflow_state !== RUNNING_STATE) {
        return live;
      }
      if (!isTransitionAllowed(current, RUNNING_STATE, run.origin_state)) {
        return live;
      }
      const target = this.graph
        .listColumns(live.board_id)
        .find((column) => column.workflow_state === run.origin_state);
      if (target === undefined || target.id === current.id) return live;

      this.inTransaction(() => {
        this.runs.recordTransition({
          board_id: live.board_id,
          node_id: live.id,
          run_id: run.id,
          from_state: RUNNING_STATE,
          to_state: target.workflow_state,
          proposal: {
            node_id: node.id,
            run_id: run.id,
            proposed_state: target.workflow_state,
            summary:
              actor === "run_recovery"
                ? `Run ${run.id} ended without an answer, so the card returned to ${target.name}.`
                : `Run ${run.id} settled, so the card returned to ${target.name}.`,
            evidence: [],
            completed_checks: [],
            unresolved_risks: [],
            approval_request: null,
          },
          validation: { valid: true, issues: [] },
          actor_type: "engine",
          actor_id: actor,
        });
        this.graph.updateWorkNode(live.id, {
          workflow_state: target.workflow_state,
          stage_node_id: stageNodeIdSchema.parse(target.id),
          updated_at: this.clock(),
        });
        const event = this.appendEvent(
          run,
          live,
          "node.transition_accepted",
          {},
        );
        if (event !== null) this.publish(event);
      });
      return (
        this.graph.getNode(live.id) ?? {
          ...live,
          workflow_state: target.workflow_state,
          stage_node_id: stageNodeIdSchema.parse(target.id),
        }
      );
    } catch (error) {
      this.reportError("return_to_origin", error, run.id);
      return node;
    }
  }

  /**
   * A finished card leaves intake. The lane names its successor in policy, so
   * the move is the board's own decision rather than the model's — which is why
   * this runs after the completion is durable and only moves where the lane
   * already allows, never past an approval the target demands.
   */
  /**
   * The engine may move a card on its own only into a lane that asks nobody. A
   * lane that demands approval is entered by a person's proposal.
   *
   * A conditional lane is the one case the engine can settle itself, and only
   * from facts it holds: the checks the run recorded and the artifacts it left.
   * A condition the run cannot satisfy stays a person's decision — the card
   * parks rather than the engine guessing at an approval nobody gave.
   */
  private engineMayEnter(target: Column, run: Run, node: WorkNode): boolean {
    switch (target.policy.approval_policy) {
      case "none":
        return true;
      case "conditional":
        // The lane names a condition as well as requirements, and both have to
        // hold: a run that met every check still waits when the lane's own
        // condition is the thing that asks for a person.
        return (
          this.runSatisfies(target, run, node) &&
          !approvalRequired(target, this.conditionalFacts(node))
        );
      case "human_required":
      case "reviewer_required":
        return false;
    }
  }

  /**
   * What this card can say about itself, in the vocabulary a lane's condition
   * names. These are the same two facts the transition route builds, because a
   * condition has to mean the same thing whether the engine or a person is
   * reading it — two vocabularies would let a card be advanced here and refused
   * there.
   */
  private conditionalFacts(node: WorkNode): Map<string, JsonValue> {
    const facts = new Map<string, JsonValue>();
    const lastRun = node.last_run_id;
    facts.set(
      "review_decision_recorded",
      typeof lastRun === "number" &&
        this.comments?.hasAnswerForRun(lastRun) === true,
    );
    facts.set(
      "completion_evidence_recorded",
      this.workflow
        .listArtifacts({ nodeId: node.id })
        .some((artifact) => artifact.status === "available"),
    );
    return facts;
  }

  /**
   * Whether this run met the conditions the lane names. Every required check
   * must have passed — a skipped check is not a passed one, and a check the run
   * never ran is not evidence of anything — and every required artifact must
   * exist for this run.
   */
  private runSatisfies(target: Column, run: Run, node: WorkNode): boolean {
    const passed = new Set(
      this.workflow
        .listCheckResults(run.id)
        .filter((check) => check.status === "passed")
        .map((check) => check.name),
    );
    if (!target.policy.required_checks.every((name) => passed.has(name))) {
      return false;
    }

    const produced = new Set(
      this.workflow
        .listArtifacts({ nodeId: node.id })
        .filter(
          (artifact) =>
            artifact.run_id === run.id && artifact.status === "available",
        )
        .map((artifact) => artifact.name),
    );
    return target.policy.required_artifacts.every((name) => produced.has(name));
  }

  /**
   * The lane names a next step, and that step asks a person — so the engine stops.
   * A card that reads as stuck is the failure this prevents: the note says which
   * lane is waiting, and the card shows it until the person moves the card.
   */
  private noteAdvancePending(
    run: Run,
    node: WorkNode,
    current: { readonly id: string; readonly name: string },
    target: {
      readonly id: string;
      readonly name: string;
      readonly workflow_state: string;
    },
  ): void {
    try {
      this.graph.updateWorkNode(node.id, {
        metadata: {
          ...(node.metadata ?? {}),
          advance_pending: {
            run_id: run.id,
            from_stage: current.id,
            from_title: current.name,
            to_state: target.workflow_state,
            to_stage: target.id,
            to_title: target.name,
            reason: "approval_required",
          },
        },
        updated_at: this.clock(),
      });
    } catch (error) {
      // Bookkeeping only: a card that could not be annotated must not turn a
      // finished run into a failed one.
      this.reportError("advance_pending", error, run.id);
    }
  }

  private advanceOnComplete(run: Run, node: WorkNode): void {
    try {
      if (node.stage_node_id === null) return;
      const current = this.graph.getColumn(node.stage_node_id);
      const targetState = current?.policy.advance_on_complete ?? null;
      if (current === null || targetState === null) return;
      if (!current.policy.allowed_to.includes(targetState)) return;
      const target = this.graph
        .listColumns(node.board_id)
        .find((column) => column.workflow_state === targetState);
      if (target === undefined || target.id === current.id) return;
      if (!this.engineMayEnter(target, run, node)) {
        this.noteAdvancePending(run, node, current, target);
        return;
      }

      const now = this.clock();
      this.inTransaction(() => {
        this.runs.recordTransition({
          board_id: node.board_id,
          node_id: node.id,
          run_id: run.id,
          from_state: node.workflow_state,
          to_state: target.workflow_state,
          proposal: {
            node_id: node.id,
            run_id: run.id,
            proposed_state: target.workflow_state,
            summary: `Advanced by the ${current.name} column after run ${run.id} completed.`,
            evidence: [],
            completed_checks: [],
            unresolved_risks: [],
            approval_request: null,
          },
          validation: { valid: true, issues: [] },
          actor_type: "engine",
          actor_id: "column_policy",
        });
        this.graph.updateWorkNode(node.id, {
          workflow_state: target.workflow_state,
          stage_node_id: stageNodeIdSchema.parse(target.id),
          updated_at: now,
        });
        const event = this.appendEvent(
          run,
          node,
          "node.transition_accepted",
          {},
        );
        if (event !== null) this.publish(event);
      });
    } catch (error) {
      this.reportError("advance_on_complete", error, run.id);
    }
  }

  /**
   * The files a run left behind become graph artifacts, so the next stage reads
   * them by name instead of the operator copying a path out of a log. Failure is
   * expected here — a run that produced nothing has no directory — and a scan
   * that throws must not turn a finished run into a failed one.
   */
  private async recordArtifacts(item: ActiveRun, run: Run): Promise<void> {
    try {
      const workspace = this.workflow
        .listWorkspaces(item.node.board_id)
        .find((candidate) => candidate.node_id === item.node.id);
      if (workspace === undefined) return;
      await registerRunArtifacts({
        workspacePath: workspace.path,
        versionsRoot: this.versionsRoot,
        boardId: item.node.board_id,
        nodeId: item.node.id,
        runId: run.id,
        workflow: this.workflow,
        now: this.clock(),
        transaction: (write) => this.inTransaction(write),
      });
    } catch (error) {
      this.reportError("artifact_registration", error, item.runId);
    }
  }

  private async cancelActive(item: ActiveRun): Promise<void> {
    if (!this.beginSettlement(item)) return;
    try {
      const current = this.runs.getRun(item.runId);
      if (current === null) return;
      // Canceled is settled too: the card goes back to the lane the follow-up
      // was started from, rather than staying in Running for a run that stopped.
      // The move and the terminal write share one transaction, so a settlement
      // this engine may no longer record leaves the card untouched.
      let write: TerminalWrite | null = null;
      try {
        write = this.inTransaction(() => {
          const restored = this.returnToOrigin(current, item.node);
          const terminal = this.writeTerminal(current, restored, {
            status: "cancelled",
            type: "run.cancelled",
            endedAt: this.clock(),
            exitReason: "Cancelled.",
            retryability: "non_retriable",
            retryReason: "operator_cancelled",
            retryActions: [
              { action: "stop", enabled: true, disabled_reason: null },
            ],
            error: null,
            payload: {},
          });
          if (terminal === null) throw new SettlementRollback();
          return terminal;
        });
      } catch (error) {
        if (!(error instanceof SettlementRollback)) throw error;
        write = null;
      }
      if (write !== null) {
        this.publish(write.event);
        for (const event of write.sideEvents) {
          this.publish(event);
        }
      }
    } finally {
      this.endSettlement(item);
    }
  }

  private async failActive(item: ActiveRun, error: unknown): Promise<void> {
    if (!this.beginSettlement(item)) return;
    try {
      const current = this.runs.getRun(item.runId);
      if (
        current === null ||
        current.lease_owner !== this.owner ||
        // A run blocked on a dialog is still an active run this engine owns: if
        // its provider errors instead of answering, it must settle rather than
        // sit in a waiting status forever.
        !SETTLEABLE_RUN_STATUSES.includes(current.status)
      ) {
        return;
      }
      if (item.cancelReason !== null || item.controller.signal.aborted) {
        await this.cancelActive(item);
        return;
      }
      if (item.leaseLost) return;

      const reason =
        error instanceof ProviderRunError
          ? error.reason
          : error instanceof ZodError
            ? // A contract refusal is not a provider fault: the adapter produced
              // something the schema will not record, and saying so is the
              // difference between "the model failed" and "the output was
              // rejected before anything was stored".
              "provider_output_rejected"
            : "provider_error";
      if (
        error instanceof ProviderRunError &&
        (error.reason === "provider_session_mismatch" ||
          error.reason === "provider_model_mismatch")
      ) {
        this.queue.clearProviderIdentityOwned(
          item.runId,
          this.owner,
          this.clock(),
        );
      }
      const message =
        error instanceof ProviderRunError
          ? error.message
          : error instanceof ZodError
            ? "The provider produced an event the contract refuses, so the run stopped before recording it."
            : "Provider execution failed.";
      const candidate: Run = {
        ...current,
        status: "failed",
        ended_at: this.clock(),
        exit_reason: reason,
        error: {
          code: reason,
          message,
          detail:
            error instanceof ProviderRunError && error.detail !== null
              ? JSON.stringify(error.detail)
              : null,
        },
        lease_owner: null,
        lease_expires_at: null,
        heartbeat_at: null,
      };
      const classificationPolicy =
        error instanceof ProviderRunError &&
        error.retryability === "non_retriable"
          ? {
              ...item.policy,
              non_retriable_reasons: [
                ...new Set([...item.policy.non_retriable_reasons, reason]),
              ],
            }
          : item.policy;
      const classification = classifyRetry({
        run: candidate,
        policy: classificationPolicy,
        platformAllowed: this.platformAllowed(item.policy, candidate),
        modelAllowed: this.modelAllowed(item.policy, candidate),
        checkpointAvailable: false,
        humanApprovalAvailable: false,
        classificationKnown:
          error instanceof ProviderRunError && error.retryability !== "unknown",
      });
      // A failed follow-up settles in the lane it came from, like any other
      // conclusion: a card is not left in Running because a provider fell over.
      // The move and the write share one transaction, so a refused write takes
      // the move with it.
      let write: TerminalWrite | null = null;
      try {
        write = this.inTransaction(() => {
          const restored = this.returnToOrigin(current, item.node);
          const terminal = this.writeTerminal(current, restored, {
            status: "failed",
            type: "run.failed",
            endedAt: candidate.ended_at ?? this.clock(),
            exitReason: candidate.exit_reason,
            error: candidate.error,
            retryability: classification.retryability,
            retryReason: classification.reason,
            retryActions: classification.retry_actions,
            payload: { error: { code: reason, message } },
          });
          if (terminal === null) throw new SettlementRollback();
          return terminal;
        });
      } catch (error) {
        if (!(error instanceof SettlementRollback)) throw error;
        write = null;
      }
      if (write === null) return;
      this.publish(write.event);
      for (const event of write.sideEvents) this.publish(event);
      // A run that failed on its way out may still have written the file it was
      // asked for: run 9 did, and that deliverable sat unregistered.
      await this.recordArtifacts(item, write.run);
      this.scheduleRetry(write.run, item.policy, classification);
    } finally {
      this.endSettlement(item);
    }
  }

  private scheduleRetry(
    failed: Run,
    policy: RetryPolicy,
    classification: RetryClassification,
  ): void {
    const platformAllowed = this.platformAllowed(policy, failed);
    const modelAllowed = this.modelAllowed(policy, failed);
    if (
      !policy.auto_retry ||
      failed.attempt >= policy.max_attempts ||
      classification.retryability !== "retriable" ||
      !platformAllowed ||
      !modelAllowed ||
      policy.requires_human_approval
    ) {
      return;
    }

    try {
      const queued = this.runCommands.retryFailed(
        failed,
        policy,
        classification,
      );
      for (const event of queued.events) this.publish(event);
      this.enqueue(queued.run.id);
    } catch (error) {
      // Resolving the replacement's executor is the last thing that can refuse an
      // automatic retry — a profile that no longer offers the run's model is
      // enough. Letting this escape would mark the whole settlement as failed, so
      // it is recorded on the run instead: the operator sees a retriable run with
      // no successor and now also the sentence explaining why.
      const reason =
        error instanceof RunCommandError
          ? error.message
          : "The replacement run could not be queued.";
      this.reportError("schedule_retry", error, failed.id);
      // Explaining the refusal must not become the failure it explains: this is
      // still a catch handler whose whole purpose is to keep the settlement.
      try {
        const node = this.graph.getNode(failed.node_id);
        if (node !== null) {
          this.publish(
            this.appendEvent(failed, node, "run.progress", {
              message: `Automatic retry not queued: ${reason}`.slice(
                0,
                RUN_PROGRESS_MESSAGE_LIMIT,
              ),
            }),
          );
        }
      } catch (appendError) {
        this.reportError("schedule_retry_event", appendError, failed.id);
      }
    }
  }

  private writeTerminal(
    current: Run,
    node: WorkNode,
    command: TerminalCommand,
  ): TerminalWrite | null {
    const now = this.clock();
    const queuedCancellation =
      command.type === "run.cancelled" && current.status === "queued";
    if (
      // A run waiting on a dialog still terminates from there: cancelled by the
      // human, failed by its provider, or completed after the answer.
      !SETTLEABLE_RUN_STATUSES.includes(current.status) &&
      !queuedCancellation
    ) {
      return null;
    }
    // After the guard, so a refused settlement costs nothing, and before the
    // transaction, so no event scan runs under the write lock. The provider's
    // `usage.recorded` events are durable by now; this is what puts the number on
    // the run, because nothing else ever wrote the column.
    const usage = this.recordedUsage(current.id);
    const update = {
      status: command.status,
      endedAt: command.endedAt,
      exitReason: command.exitReason,
      retryability: command.retryability,
      retryReason: command.retryReason,
      retryActions: command.retryActions,
      error: command.error,
      usage,
    };
    return this.inTransaction(() => {
      const run = queuedCancellation
        ? this.queue.cancelQueued(current.id, now, update)
        : this.queue.finishOwned(current.id, this.owner, now, update);
      if (run === null) return null;
      const event = this.appendEvent(run, node, command.type, command.payload);
      // The answer goes into the thread beside the request that produced it, in the
      // same transaction as the settlement: a screen that reads either sees both.
      this.recordSummaryInThread(run, node, command);
      // Expiry is part of the settlement, not a follow-up: the run row and its
      // dialogs cannot disagree after the transaction commits.
      return {
        run,
        event,
        sideEvents: this.expireOpenInteractions(run, node),
      };
    });
  }

  /** The one usage fold, shared with the question path: see runtime/usage.ts. */
  private recordedUsage(runId: number): Run["usage"] {
    const folded = foldUsage(
      this.runs.listUsageEvents(runId).map((event) => ({
        usage: event.payload.usage as Record<string, unknown> | null,
        ...(typeof event.payload.turn === "number"
          ? { turn: event.payload.turn }
          : {}),
      })),
    );
    return folded === null ? null : folded;
  }

  private beginSettlement(item: ActiveRun): boolean {
    if (item.phase === "settled" || item.phase === "detached") return false;
    item.phase = "settling";
    return true;
  }

  private endSettlement(item: ActiveRun): void {
    if (item.phase !== "detached") item.phase = "settled";
  }

  private reportError(operation: string, error: unknown, runId?: number): void {
    this.onError({
      operation,
      ...(runId === undefined ? {} : { runId }),
      message:
        error instanceof Error ? error.message : "Unknown supervisor error.",
    });
  }

  /**
   * The run's answer, in the card's thread.
   *
   * Only a completion has an answer worth keeping: a failed run says why in its
   * own console, and quoting that into the thread would read as a request. The
   * summary is clipped by the provider before it ever reaches here, and the write
   * is idempotent on the run id.
   */
  private recordSummaryInThread(
    run: Run,
    node: WorkNode,
    command: TerminalCommand,
  ): void {
    if (this.comments === undefined) return;
    if (command.type !== "run.completed") return;
    const summary = command.payload.summary;
    if (typeof summary !== "string" || summary.trim() === "") return;
    this.comments.recordRunSummary({
      node_id: node.id,
      run_id: run.id,
      body: summary.trim(),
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

  private platformAllowed(policy: RetryPolicy, run: Run): boolean {
    return (
      policy.allowed_platforms.length === 0 ||
      policy.allowed_platforms.includes(run.platform)
    );
  }

  private modelAllowed(policy: RetryPolicy, run: Run): boolean {
    return (
      policy.allowed_models.length === 0 ||
      policy.allowed_models.includes(run.model)
    );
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
