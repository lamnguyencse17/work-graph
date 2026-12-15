import {
  interactionSchema,
  type Interaction,
  type JsonRecord,
} from "@work-graph/contracts";
import { STANDING_APPROVAL_ACTOR } from "../runtime/approval-rules";

/**
 * An answer that cannot be read as a resolution of its interaction. Distinct
 * from a race: a race is a mismatch against the current status, this is a
 * malformed response for the kind of interaction being answered.
 */
export class InteractionAnswerError extends Error {
  constructor(readonly reason: "answer_invalid") {
    super(reason);
    this.name = "InteractionAnswerError";
  }
}

/**
 * Turns a command's free-form response into the resolved interaction.
 *
 * A question is answered; an approval is approved or rejected by its explicit
 * verdict, so the two cannot be inferred from each other and a missing verdict
 * fails rather than defaulting to approval. Everything the durable contract
 * requires - responder, timestamps, the verdict slot - is written here, and the
 * result is re-parsed by `interactionSchema` so an invalid resolution never
 * reaches the repository.
 */
export function resolveAnswerInteraction(
  interaction: Interaction,
  response: JsonRecord,
  now: string,
): Interaction {
  if (interaction.type === "approval") {
    const approved = response.approved;
    if (typeof approved !== "boolean") {
      throw new InteractionAnswerError("answer_invalid");
    }
    // The responder names who decided. The interaction contract owns what each
    // kind may point at, so a reviewer run may not approve its own run and a
    // reviewer node may not approve itself: those fail the re-parse below
    // instead of being rejected by a second, drifting copy of the rule.
    const approverKind = response.approver_kind ?? "human";
    return interactionSchema.parse({
      ...interaction,
      status: approved ? "approved" : "rejected",
      approver_kind: approverKind,
      approver_run_id:
        typeof response.approver_run_id === "number"
          ? response.approver_run_id
          : null,
      approver_node_id:
        typeof response.approver_node_id === "string"
          ? response.approver_node_id
          : null,
      response: {
        note: typeof response.note === "string" ? response.note : null,
        responded_by: response.responded_by,
        answer: typeof response.answer === "string" ? response.answer : null,
        approved,
      },
      answered_at: now,
    });
  }

  const answer = response.answer;
  if (typeof answer !== "string" || answer.trim().length === 0) {
    throw new InteractionAnswerError("answer_invalid");
  }
  return interactionSchema.parse({
    ...interaction,
    status: "answered",
    response: {
      note: typeof response.note === "string" ? response.note : null,
      responded_by: response.responded_by,
      answer,
      approved: null,
    },
    answered_at: now,
  });
}

/**
 * The event that announces a resolved interaction, keyed by its new status.
 *
 * An approval a standing rule gave is announced as its own event rather than as
 * a person's: the run's history is the record of who decided what, and an
 * automatic approval recorded as `interaction.approved` would read as a click
 * nobody made.
 */
export function interactionResolvedEventType(
  interaction: Interaction,
):
  | "interaction.answered"
  | "interaction.approved"
  | "interaction.auto_approved"
  | "interaction.rejected" {
  switch (interaction.status) {
    case "approved":
      return interaction.response?.responded_by === STANDING_APPROVAL_ACTOR
        ? "interaction.auto_approved"
        : "interaction.approved";
    case "rejected":
      return "interaction.rejected";
    case "answered":
      return "interaction.answered";
    // Every remaining status means there is no answer to announce. Naming them
    // rather than writing `default` is what makes a new status a compile error
    // here instead of an event nobody emits.
    case "waiting":
    case "expired":
    case "cancelled":
    case "stale":
      throw new InteractionAnswerError("answer_invalid");
  }
}
