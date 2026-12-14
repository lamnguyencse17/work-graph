import {
  RUN_COMMAND_ANSWER_INVALID_CODE,
  RUN_COMMAND_CONTINUATION_LIMIT_CODE,
  RUN_COMMAND_INTERACTION_MISMATCH_CODE,
  nodeIdSchema,
  runIdSchema,
  type Run,
  type RunCommand,
  type RunCommandFailureCode,
} from "@work-graph/contracts";
import type { CommandApplyResult } from "./run-command-delivery";
import { planContinuation } from "../runs/continuation";
import type { SupervisorContext } from "./supervisor";

/**
 * Answers that arrive after their run ended, and the run that continues the
 * work they name.
 *
 * The command plane accepts a late answer so a person never has to open a
 * follow-up; this decides whether the answer can start a continuation, creates
 * that run, and records both in one transaction.
 */

/**
 * Whether an answer to an ended run starts a continuation. Only a worker run
 * that cannot be resumed exactly qualifies, the answer must be a real answer
 * to a dialog that run asked, and the chain decides the rest.
 */
export function continuationAdmission(
  host: SupervisorContext,
  command: Extract<RunCommand, { kind: "answer" }>,
  run: Run,
): RunCommandFailureCode {
  if (run.role !== "worker") return RUN_COMMAND_INTERACTION_MISMATCH_CODE;

  const interaction = host.workflow.getInteraction(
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

  const plan = continuationPlan(host, run);
  if (plan.kind === "resume") return RUN_COMMAND_INTERACTION_MISMATCH_CODE;
  if (plan.kind === "refused") return RUN_COMMAND_CONTINUATION_LIMIT_CODE;
  return "continue";
}

/** The continuation decision for one run: chain depth and existing siblings. */
function continuationPlan(host: SupervisorContext, run: Run) {
  return planContinuation({
    run,
    chain: host.runs.listContinuationAncestors(run.id),
    children: host.runs.listContinuationChildren(run.id),
  });
}

/**
 * Settles every answer that arrived after its run ended. The command plane
 * accepts them so a human never has to open a follow-up; this claims each one,
 * starts the run that continues the work, and records that the answer was
 * late. A run that cannot continue has its answer refused with a visible code.
 */
export function settleLateAnswers(
  host: SupervisorContext,
  admissionFor: (
    command: Extract<RunCommand, { kind: "answer" }>,
  ) => RunCommandFailureCode | null,
): void {
  let late: RunCommand[];
  try {
    late = host.durableCommands.listAcceptedLateAnswers(16);
  } catch (error) {
    host.reportError("late_answer_scan", error);
    return;
  }
  for (const command of late) {
    try {
      settleLateAnswer(host, command, admissionFor);
    } catch (error) {
      host.reportError("late_answer", error, command.run_id);
    }
  }
}

function settleLateAnswer(
  host: SupervisorContext,
  command: RunCommand,
  admissionFor: (
    command: Extract<RunCommand, { kind: "answer" }>,
  ) => RunCommandFailureCode | null,
): void {
  if (command.kind !== "answer") return;

  // Claim before deciding: a refusal is recorded on a claimed row, so it
  // reaches a terminal state instead of staying pending forever.
  const claimed = host.durableCommands.claimLateAnswer(command.id, host.owner);
  if (claimed === null || claimed.kind !== "answer") return;

  const admission = admissionFor(claimed);
  if (admission !== "continue") {
    const code = admission ?? RUN_COMMAND_INTERACTION_MISMATCH_CODE;
    if (host.durableCommands.reject(claimed.id, host.owner, code) === null) {
      host.reportError(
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
    outcome = host.inTransaction(() => applyContinuation(host, claimed));
  } catch (error) {
    host.reportError("late_answer", error, claimed.run_id);
    return;
  }

  if (outcome.kind === "applied") {
    for (const event of outcome.events) host.publish(event);
  } else if (outcome.kind === "refused") {
    host.durableCommands.reject(claimed.id, host.owner, outcome.code);
  }
}

/**
 * Applies an answer by starting the run that continues it. The new run copies
 * the ended run's snapshot, links back to it, and records the answer that
 * started it in its own timeline.
 */
export function applyContinuation(
  host: SupervisorContext,
  command: Extract<RunCommand, { kind: "answer" }>,
): CommandApplyResult {
  const ended = host.runs.getRun(command.run_id);
  if (ended === null) return { kind: "absent" };
  const plan = continuationPlan(host, ended);
  if (plan.kind !== "continue") {
    return {
      kind: "refused",
      code:
        plan.kind === "refused"
          ? RUN_COMMAND_CONTINUATION_LIMIT_CODE
          : RUN_COMMAND_INTERACTION_MISMATCH_CODE,
    };
  }

  const applied = host.durableCommands.apply(command.id, host.owner);
  if (applied === null) return { kind: "absent" };

  const node = host.requireNode(plan.snapshot.node_id);
  const snapshot = plan.snapshot;
  const created = host.runs.createRun({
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
    typeof response.responded_by === "string" ? response.responded_by : "human";
  return {
    kind: "applied",
    events: [
      host.runs.appendEvent({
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
      host.runs.appendEvent({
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
