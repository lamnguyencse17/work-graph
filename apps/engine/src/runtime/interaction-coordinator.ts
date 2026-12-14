import {
  RUN_COMMAND_ANSWER_INVALID_CODE,
  RUN_COMMAND_INTERACTION_MISMATCH_CODE,
  appliedCommandEventPayload,
  interactionSchema,
  type Event,
  type Interaction,
  type JsonRecord,
  type ProviderInteractionPayload,
  type Run,
  type RunCommand,
  type RunCommandFailureCode,
  type WorkNode,
} from "@work-graph/contracts";
import { ZodError } from "zod";
import { SETTLEABLE_RUN_STATUSES } from "../runs/lifecycle";
import {
  InteractionAnswerError,
  interactionResolvedEventType,
  resolveAnswerInteraction,
} from "../runs/interaction-answer";
import type { CommandApplyResult } from "./run-command-delivery";
import {
  ApprovalRulesRepository,
  STANDING_APPROVAL_ACTOR,
} from "./approval-rules";
import { autoApproval, commandFromAskContext } from "./approval-scope";
import {
  applyContinuation,
  continuationAdmission,
} from "./continuation-planner";
import type { ActiveRun, SupervisorContext } from "./supervisor";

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
 * Whether this process may act on the run right now.
 *
 * Ownership is not enough: a lease that has run out no longer authorises a
 * write, because recovery may already have handed the run to another engine.
 * An expired lease held by the same owner is the shape a stalled event loop or
 * a sleeping machine leaves behind, and acting on it is how two supervisors
 * end up answering one dialog.
 */
export function holdsLiveLease(host: SupervisorContext, run: Run): boolean {
  if (run.lease_owner !== host.owner) return false;
  if (run.lease_expires_at === null) return false;
  return run.lease_expires_at > host.clock();
}

/**
 * Persists a dialog the provider is blocked on. Idempotent on the adapter's
 * own request id, recorded in the request context: a replayed provider record
 * cannot create a second interaction, and the run enters a waiting status
 * only when the interaction is new.
 */
export function recordInteractionRequest(
  host: SupervisorContext,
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
  const event = host.inTransaction(() => {
    const current = host.runs.getRun(item.runId);
    if (current === null || !holdsLiveLease(host, current)) return null;
    // A dialog belongs to a run that can still be settled. The schema already
    // refuses a lease on a terminal run, so this is belt-and-braces: it states
    // the invariant where the dialog is created, and it would catch a future
    // status that holds a lease without being answerable.
    if (!SETTLEABLE_RUN_STATUSES.includes(current.status)) return null;
    if (host.workflow.getInteraction(interactionId) !== null) return null;

    host.workflow.createInteraction(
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
        created_at: host.clock(),
      }),
    );
    const appended = host.runs.appendEvent({
      board_id: item.node.board_id,
      node_id: item.node.id,
      run_id: current.id,
      type: "interaction.requested",
      actor_type: "engine",
      actor_id: "engine",
      payload: { interaction_id: interactionId },
    });
    host.runs.updateRun({
      ...current,
      status:
        request.type === "approval" ? "waiting_approval" : "waiting_input",
    });
    // A board's standing approval answers for the person. It is submitted in
    // the same transaction as the wait, so the run cannot sit blocked behind a
    // permission the board already granted.
    submitStandingApproval(host, current, request, interactionId);
    return appended;
  });
  // Published only once the transaction committed, like every other event
  // this module emits.
  if (event !== null) host.publish(event);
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
function submitStandingApproval(
  host: SupervisorContext,
  run: Run,
  request: ProviderInteractionPayload,
  interactionId: string,
): void {
  if (request.type !== "approval") return;
  const command = commandFromAskContext(request.request.context);
  if (command === null) return;

  const node = host.requireNode(run.node_id);
  const patterns = new ApprovalRulesRepository(host.database).livePatterns(
    node.board_id,
  );
  const decision = autoApproval(patterns, command);
  if (!decision.approved) return;

  host.durableCommands.submit(run.id, {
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

/**
 * A caller-supplied approver is a claim, not a fact. An approval that names a
 * reviewer run or node is accepted only when that reviewer actually reviewed
 * this run and finished, so "approved by an independent reviewer" cannot be
 * asserted by whoever submits the answer.
 */
function approverRefusal(
  host: SupervisorContext,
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
    const approver = host.runs.getRun(approverRunId);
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
    const review = host.runs.findReviewRun(interaction.run_id);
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
 * Read-only: why an answer cannot be admitted, or null when it can. The same
 * predicate runs inside the apply transaction, so admission and application
 * cannot disagree on what "still waiting" means.
 */
export function answerRefusal(
  host: SupervisorContext,
  command: Extract<RunCommand, { kind: "answer" }>,
): RunCommandFailureCode | null {
  const run = host.runs.getRun(command.run_id);
  if (run === null) return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
  if (run.status !== "waiting_input" && run.status !== "waiting_approval") {
    // The run can no longer take the answer. When it cannot be resumed in
    // place, the answer starts the run that continues the work.
    return continuationAdmission(host, command, run);
  }
  if (!holdsLiveLease(host, run)) {
    return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
  }
  const interaction = host.workflow.getInteraction(
    command.payload.interaction_id,
  );
  if (
    interaction === null ||
    interaction.run_id !== run.id ||
    interaction.status !== "waiting"
  ) {
    return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
  }
  const refusal = approverRefusal(host, interaction, command.payload.response);
  if (refusal !== null) return refusal;
  try {
    resolveAnswerInteraction(
      interaction,
      command.payload.response,
      host.clock(),
    );
  } catch (error) {
    // A response the contract cannot read is the human's answer being
    // malformed, not an engine fault.
    if (error instanceof InteractionAnswerError || error instanceof ZodError) {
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
function resolveAnswer(
  host: SupervisorContext,
  command: Extract<RunCommand, { kind: "answer" }>,
): Event | null {
  const run = host.runs.getRun(command.run_id);
  if (run === null || !holdsLiveLease(host, run)) return null;
  // A dialog is only answerable while the run is blocked on it; an answer to
  // a run that already moved must never be recorded as successful.
  if (run.status !== "waiting_input" && run.status !== "waiting_approval") {
    return null;
  }
  const interaction = host.workflow.getInteraction(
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
    host.clock(),
  );
  host.workflow.updateInteraction(resolved);
  const event = host.appendEvent(
    run,
    host.requireNode(run.node_id),
    interactionResolvedEventType(resolved),
    { interaction_id: resolved.id },
  );
  // Leaving the waiting status belongs to the same transaction, so a reader
  // that reacts to the event already sees an executing run.
  host.runs.updateRun({ ...run, status: "running" });
  return event;
}

/**
 * A run that ends with a dialog still waiting has nobody left to answer it.
 * Expire the interaction and announce it, so attention never shows a pending
 * prompt on a terminal run.
 */
export function expireOpenInteractions(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
): Event[] {
  const events: Event[] = [];
  for (const interaction of host.workflow.listInteractions({
    runId: run.id,
    status: "waiting",
  })) {
    const expired = host.workflow.updateInteraction(interaction.id, {
      status: "expired",
    });
    events.push(
      host.appendEvent(run, node, "interaction.expired", {
        interaction_id: expired.id,
      }),
    );
  }
  return events;
}

/**
 * The delivery seam sees a refusal, not a rollback: a rolled-back transaction
 * leaves the command claimed, and the claim has to be settled as refused so
 * the person sees why their answer did not take.
 */
export function applyClaimedOrRefuse(
  host: SupervisorContext,
  command: RunCommand,
  item: ActiveRun,
  run: Run,
): CommandApplyResult {
  try {
    return applyClaimedCommand(host, command, item, run);
  } catch (error) {
    if (error instanceof CommandRollback) {
      return { kind: "refused", code: error.code };
    }
    throw error;
  }
}

/**
 * Applies a claimed command and, for an answer, resolves its interaction in
 * the same transaction. Resolution runs after the provider accepted the
 * command because `answered` is terminal: writing it for an answer the
 * provider never received would leave a decided interaction and a run that
 * cannot be asked again.
 */
function applyClaimedCommand(
  host: SupervisorContext,
  command: RunCommand,
  item: ActiveRun,
  run: Run,
): CommandApplyResult {
  return host.inTransaction(() => {
    // Admission is read-only, so refusing here leaves nothing written: no
    // rollback, no exception, no half-applied command.
    if (command.kind === "answer") {
      const admission = answerRefusal(host, command);
      if (admission === "continue") {
        return applyContinuation(host, command);
      }
      if (admission !== null) {
        return { kind: "refused" as const, code: admission };
      }
    }

    const applied = host.durableCommands.apply(command.id, host.owner);
    if (applied === null) return { kind: "absent" as const };
    const events: Event[] = [];
    if (applied.kind === "answer") {
      const resolved = resolveAnswer(host, applied);
      if (resolved === null) {
        // Rolling back is the point: the row is already `applied`, and a
        // refusal returned from inside the transaction would commit it.
        throw new CommandRollback(RUN_COMMAND_INTERACTION_MISMATCH_CODE);
      }
      events.push(resolved);
    }
    events.push(
      host.runs.appendEvent({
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

/** Where the loop remembers when it last expired other engines' claims. */
export interface CommandSweep {
  lastSweepMs: number;
}

/**
 * A claim whose owner stopped reporting cannot be told apart from one still
 * executing, so it becomes a terminal unknown outcome. This supervisor's own
 * claims are excluded: it knows they are in flight, and expiring one would
 * record an unknown outcome for work that did happen. The loop wakes on every
 * signal, so the sweep is rate-limited instead of running per pass.
 */
export function sweepStaleClaims(
  host: SupervisorContext,
  sweep: CommandSweep,
  force = false,
): void {
  const nowMs = Date.parse(host.clock());
  const intervalMs = Math.max(1, Math.floor(host.commandLeaseMs / 2));
  if (!force && nowMs - sweep.lastSweepMs < intervalMs) return;
  sweep.lastSweepMs = nowMs;
  try {
    host.durableCommands.expireStaleClaims(
      new Date(nowMs - host.commandLeaseMs).toISOString(),
      { excludeOwner: host.owner },
    );
  } catch (error) {
    host.reportError("command_expiry", error);
  }
}
