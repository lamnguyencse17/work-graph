import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  RUN_PROGRESS_MESSAGE_LIMIT,
  type Event,
  type JsonRecord,
  type RetryPolicy,
  type Run,
  type WorkNode,
} from "@work-graph/contracts";
import { classifyRetry, type RetryClassification } from "@work-graph/workflow";
import { ZodError } from "zod";
import { SETTLEABLE_RUN_STATUSES } from "../runs/lifecycle";
import { RunCommandError } from "../runs/commands";
import { registerRunArtifacts } from "./artifacts";
import { captureDiffSummary, isGitWorktree } from "./git-worktree";
import { parseHumanAction, stripHumanMarker } from "./human-action";
import {
  expireOpenInteractions,
  holdsLiveLease,
} from "./interaction-coordinator";
import { ProviderRunError } from "./provider";
import { settleReview } from "./review-coordinator";
import { NO_TERMINAL_RECORD, TURN_ENDED, type Settlement } from "./settlement";
import type { RunQueueEntry } from "./queue";
import {
  advanceOnComplete,
  noteHumanAction,
  recordRunEnded,
  returnToOrigin,
} from "./stage-transitions";
import type { ActiveRun, SupervisorContext } from "./supervisor";
import { foldUsage } from "./usage";

/**
 * The terminal write, and everything that follows a turn: the card move, the
 * thread note, the artifacts, the review, and the retry a failure earns.
 *
 * `classifySettlement` decides *which* state a turn earned; this module is the
 * only place that commits it, so a run cannot reach a terminal row without the
 * lease fence, the dialog expiry, and the usage fold that go with it.
 */

/** A count a caller wrote down: a lease, a batch, an attempt. */
export function positiveInteger(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new RangeError(`${field} must be a positive safe integer.`);
  }
  return value;
}

/** The real wait behind an injected `sleep`: only the default ever uses it. */
export function defaultSleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, milliseconds);
    // A wait that is raced against real work — the cancel deadline is one — must
    // not keep the process alive once the work has won. Every caller that still
    // needs this timer is holding a promise that references it.
    timer.unref();
  });
}

export function addMilliseconds(
  timestamp: string,
  milliseconds: number,
): string {
  const value = new Date(timestamp).getTime();
  if (!Number.isFinite(value)) {
    throw new TypeError("Supervisor clock must return a valid timestamp.");
  }
  return new Date(value + milliseconds).toISOString();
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

/**
 * Cancels a run that never started. A queued run holds no lease and has no
 * workspace, so its cancellation is the terminal write alone — and the write is
 * still fenced by the queue, because another engine may have picked it up
 * between the read and the write.
 */
export function cancelQueued(
  host: SupervisorContext,
  current: Run,
  node: WorkNode,
): boolean {
  const write = writeTerminal(host, current, node, {
    status: "cancelled",
    type: "run.cancelled",
    endedAt: host.clock(),
    exitReason: "Cancelled.",
    retryability: "non_retriable",
    retryReason: "operator_cancelled",
    retryActions: [{ action: "stop", enabled: true, disabled_reason: null }],
    error: null,
    payload: {},
  });
  if (write === null) return false;
  host.publish(write.event);
  for (const event of write.sideEvents) host.publish(event);
  return true;
}

/**
 * The one place a finished turn becomes a run state. The decision of *which*
 * state belongs in `classifySettlement`; this only carries it out.
 */
export async function settleRun(
  host: SupervisorContext,
  item: ActiveRun,
  settlement: Settlement,
): Promise<void> {
  switch (settlement.kind) {
    case "cancelled":
      if (!settlement.leaseLost) await cancelActive(host, item);
      return;
    case "lease_lost":
      return;
    case "failed":
      await failActive(host, item, settlement.error);
      return;
    case "completed":
      await completeActive(host, item, settlement.summary);
      return;
    case "turn_ended":
      await failActive(host, item, TURN_ENDED);
      return;
    case "no_terminal_record":
      await failActive(host, item, NO_TERMINAL_RECORD);
      return;
  }
}

async function completeActive(
  host: SupervisorContext,
  item: ActiveRun,
  summary: string | null,
): Promise<void> {
  if (!beginSettlement(item)) return;
  try {
    const current = host.runs.getRun(item.runId);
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
    let settlement: { write: TerminalWrite; restored: WorkNode } | null = null;
    try {
      settlement = host.inTransaction(() => {
        // The fence comes first and covers the move. A transition is recorded
        // against a live run, so the move cannot come after the terminal write;
        // checking the lease here is what keeps a supervisor that lost it from
        // moving a card it may no longer settle.
        const live = host.runs.getRun(item.runId);
        if (live === null || !holdsLiveLease(host, live)) return null;
        // A follow-up first goes back to the lane it was started from, so the
        // move that follows is that lane's rule and not the Running lane's.
        const restored = returnToOrigin(host, live, item.node);
        advanceOnComplete(host, live, restored);
        const terminal = writeTerminal(host, live, item.node, {
          status: "completed",
          type: "run.completed",
          endedAt: host.clock(),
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
      host.publish(write.event);
      for (const event of write.sideEvents) {
        host.publish(event);
      }
      // After the completion is durable: nothing about review planning may
      // roll back a run whose work is already finished.
      if (handoff !== null) noteHumanAction(host, write.run, restored, handoff);
      await recordArtifacts(host, item, write.run);
      settleReview(host, write.run, restored);
      // After the commit, so the dispatcher reads the card as it now stands,
      // and only for the two lanes that mean "someone should act": a card the
      // flow handed to Ready, or one that finished and unblocked what it held.
      // A card parked in Review is waiting on a person, and dispatching it
      // would start work nobody asked for.
      const landed = host.graph.getNode(item.node.id)?.workflow_state;
      if (landed === "ready" || landed === "done") {
        host.onSettled?.(item.node.id);
      }
    }
  } finally {
    endSettlement(item);
  }
}

export async function cancelActive(
  host: SupervisorContext,
  item: ActiveRun,
): Promise<void> {
  if (!beginSettlement(item)) return;
  try {
    const current = host.runs.getRun(item.runId);
    if (current === null) return;
    // Canceled is settled too: the card goes back to the lane the follow-up
    // was started from, rather than staying in Running for a run that stopped.
    // The move and the terminal write share one transaction, so a settlement
    // this engine may no longer record leaves the card untouched.
    let write: TerminalWrite | null = null;
    try {
      write = host.inTransaction(() => {
        const restored = returnToOrigin(host, current, item.node);
        const terminal = writeTerminal(host, current, restored, {
          status: "cancelled",
          type: "run.cancelled",
          endedAt: host.clock(),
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
      host.publish(write.event);
      for (const event of write.sideEvents) {
        host.publish(event);
      }
    }
  } finally {
    endSettlement(item);
  }
}

export async function failActive(
  host: SupervisorContext,
  item: ActiveRun,
  error: unknown,
): Promise<void> {
  if (!beginSettlement(item)) return;
  try {
    const current = host.runs.getRun(item.runId);
    if (
      current === null ||
      current.lease_owner !== host.owner ||
      // A run blocked on a dialog is still an active run this engine owns: if
      // its provider errors instead of answering, it must settle rather than
      // sit in a waiting status forever.
      !SETTLEABLE_RUN_STATUSES.includes(current.status)
    ) {
      return;
    }
    if (item.cancelReason !== null || item.controller.signal.aborted) {
      await cancelActive(host, item);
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
      host.queue.clearProviderIdentityOwned(
        item.runId,
        host.owner,
        host.clock(),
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
      ended_at: host.clock(),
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
      platformAllowed: platformAllowed(item.policy, candidate),
      modelAllowed: modelAllowed(item.policy, candidate),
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
      write = host.inTransaction(() => {
        const restored = returnToOrigin(host, current, item.node);
        const terminal = writeTerminal(host, current, restored, {
          status: "failed",
          type: "run.failed",
          endedAt: candidate.ended_at ?? host.clock(),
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
    host.publish(write.event);
    for (const event of write.sideEvents) host.publish(event);
    // A run that failed on its way out may still have written the file it was
    // asked for: run 9 did, and that deliverable sat unregistered.
    await recordArtifacts(host, item, write.run);
    scheduleRetry(host, write.run, item.policy, classification);
  } finally {
    endSettlement(item);
  }
}

function scheduleRetry(
  host: SupervisorContext,
  failed: Run,
  policy: RetryPolicy,
  classification: RetryClassification,
): void {
  const platformOk = platformAllowed(policy, failed);
  const modelOk = modelAllowed(policy, failed);
  if (
    !policy.auto_retry ||
    failed.attempt >= policy.max_attempts ||
    classification.retryability !== "retriable" ||
    !platformOk ||
    !modelOk ||
    policy.requires_human_approval
  ) {
    return;
  }

  try {
    const queued = host.runCommands.retryFailed(failed, policy, classification);
    for (const event of queued.events) host.publish(event);
    host.enqueue(queued.run.id);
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
    host.reportError("schedule_retry", error, failed.id);
    // Explaining the refusal must not become the failure it explains: this is
    // still a catch handler whose whole purpose is to keep the settlement.
    try {
      const node = host.graph.getNode(failed.node_id);
      if (node !== null) {
        host.publish(
          host.appendEvent(failed, node, "run.progress", {
            message: `Automatic retry not queued: ${reason}`.slice(
              0,
              RUN_PROGRESS_MESSAGE_LIMIT,
            ),
          }),
        );
      }
    } catch (appendError) {
      host.reportError("schedule_retry_event", appendError, failed.id);
    }
  }
}

/**
 * The fenced terminal write. Exported because it is the last-line guard against
 * a second settlement — the surface a white-box test needs to exercise, since
 * no public entry point can settle one run twice.
 */
export function writeTerminal(
  host: SupervisorContext,
  current: Run,
  node: WorkNode,
  command: TerminalCommand,
): TerminalWrite | null {
  const now = host.clock();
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
  const usage = recordedUsage(host, current.id);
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
  return host.inTransaction(() => {
    const run = queuedCancellation
      ? host.queue.cancelQueued(current.id, now, update)
      : host.queue.finishOwned(current.id, host.owner, now, update);
    if (run === null) return null;
    const event = host.appendEvent(run, node, command.type, command.payload);
    // The answer goes into the thread beside the request that produced it, in the
    // same transaction as the settlement: a screen that reads either sees both.
    recordSummaryInThread(host, run, node, command);
    // Expiry is part of the settlement, not a follow-up: the run row and its
    // dialogs cannot disagree after the transaction commits.
    return {
      run,
      event,
      sideEvents: expireOpenInteractions(host, run, node),
    };
  });
}

/** The one usage fold, shared with the question path: see runtime/usage.ts. */
function recordedUsage(host: SupervisorContext, runId: number): Run["usage"] {
  const folded = foldUsage(
    host.runs.listUsageEvents(runId).map((event) => ({
      usage: event.payload.usage as Record<string, unknown> | null,
      ...(typeof event.payload.turn === "number"
        ? { turn: event.payload.turn }
        : {}),
    })),
  );
  return folded === null ? null : folded;
}

/**
 * The run's answer, in the card's thread.
 *
 * Only a completion has an answer worth keeping: a failed run says why in its
 * own console, and quoting that into the thread would read as a request. The
 * summary is clipped by the provider before it ever reaches here, and the write
 * is idempotent on the run id.
 */
function recordSummaryInThread(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
  command: TerminalCommand,
): void {
  if (host.comments === undefined) return;
  if (command.type !== "run.completed") return;
  const summary = command.payload.summary;
  if (typeof summary !== "string" || summary.trim() === "") return;
  host.comments.recordRunSummary({
    node_id: node.id,
    run_id: run.id,
    body: summary.trim(),
  });
}

/**
 * The files a run left behind become graph artifacts, so the next stage reads
 * them by name instead of the operator copying a path out of a log. Failure is
 * expected here — a run that produced nothing has no directory — and a scan
 * that throws must not turn a finished run into a failed one.
 */
async function recordArtifacts(
  host: SupervisorContext,
  item: ActiveRun,
  run: Run,
): Promise<void> {
  try {
    const workspace = host.workflow
      .listWorkspaces(item.node.board_id)
      .find((candidate) => candidate.node_id === item.node.id);
    if (workspace === undefined) return;
    // A worktree workspace is isolated per node on purpose, so the change it
    // produced is part of what the run owes: it is written into the run's own
    // `artifacts/` before the scan, which is how it becomes a graph artifact
    // instead of a fact only the branch remembers.
    if (isGitWorktree(workspace.path)) {
      await recordDiffSummary(host, workspace.path, run.id);
    }
    await registerRunArtifacts({
      workspacePath: workspace.path,
      versionsRoot: host.versionsRoot,
      boardId: item.node.board_id,
      nodeId: item.node.id,
      runId: run.id,
      workflow: host.workflow,
      now: host.clock(),
      transaction: (write) => host.inTransaction(write),
    });
  } catch (error) {
    host.reportError("artifact_registration", error, item.runId);
  }
}

/**
 * Writes the run's diff summary where the artifact scan will find it.
 *
 * Failure is reported, never thrown: a run whose provider produced an answer did
 * not fail because `git` refused to summarize it, and settlement must not be
 * turned into a provider error by an artifact. The scan that follows registers
 * whatever landed, so a summary that could not be written leaves no row that
 * points at nothing.
 */
async function recordDiffSummary(
  host: SupervisorContext,
  workspacePath: string,
  runId: number,
): Promise<void> {
  try {
    const summary = captureDiffSummary({ worktreePath: workspacePath });
    const directory = join(workspacePath, "artifacts");
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(join(directory, "diff_summary.md"), summary.text, "utf8");
  } catch (error) {
    host.reportError("diff_summary_capture", error, runId);
  }
}

function beginSettlement(item: ActiveRun): boolean {
  if (item.phase === "settled" || item.phase === "detached") return false;
  item.phase = "settling";
  return true;
}

function endSettlement(item: ActiveRun): void {
  if (item.phase !== "detached") item.phase = "settled";
}

function platformAllowed(policy: RetryPolicy, run: Run): boolean {
  return (
    policy.allowed_platforms.length === 0 ||
    policy.allowed_platforms.includes(run.platform)
  );
}

function modelAllowed(policy: RetryPolicy, run: Run): boolean {
  return (
    policy.allowed_models.length === 0 ||
    policy.allowed_models.includes(run.model)
  );
}

/**
 * Drains one recovery sweep in batches, publishing what changed.
 *
 * A requeued claim changed state too — the node goes back to the queue — so it
 * gets the same frame a fresh claim would; silence there is a node that moves
 * on the board with no event to explain it.
 */
export function drainReclaimed(
  host: SupervisorContext,
  sweep: () => RunQueueEntry[],
  batchSize: number,
): void {
  for (;;) {
    const drained = host.inTransaction(() => {
      const entries = sweep();
      const events: Event[] = [];
      const ended: { run: Run; node: WorkNode }[] = [];
      for (const entry of entries) {
        const run = host.runs.getRun(entry.id);
        if (run === null) continue;
        const node = host.requireNode(run.node_id);
        if (entry.status === "queued" && run.status === "queued") {
          events.push(
            host.appendEvent(run, node, "run.queued", {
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
        events.push(host.appendEvent(run, node, "run.reclaimed", {}));
        ended.push({ run, node });
      }
      return { entries, events, ended };
    });
    for (const event of drained.events) host.publish(event);
    for (const { run, node } of drained.ended) {
      recordRunEnded(host, run, node);
    }
    if (drained.entries.length < batchSize) break;
  }
}
