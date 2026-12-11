import type { Interaction, Run } from "@work-graph/contracts";

/**
 * The dialog a human can still answer for this run.
 *
 * A waiting dialog comes first. An expired one is still answerable, because the
 * engine settles a late answer by continuing the run in a new attempt rather
 * than refusing it - the human should not have to open a follow-up to finish a
 * thought the run asked for.
 */
export function answerableDialog(
  interactions: readonly Interaction[],
  run: Run | null,
): Interaction | null {
  if (run === null) return null;
  const forRun = interactions.filter(
    (interaction) => interaction.run_id === run.id,
  );
  return (
    forRun.find((interaction) => interaction.status === "waiting") ??
    forRun.find((interaction) => interaction.status === "expired") ??
    null
  );
}

/** Whether answering this dialog starts a new attempt instead of resuming. */
export function isLateAnswer(interaction: Interaction): boolean {
  return interaction.status === "expired";
}

/**
 * Why the dialog cannot be answered right now, or null when it can. The reason
 * comes from what the run's manifest declared, so a disabled control says
 * something true about the provider that produced the dialog.
 */
export function dialogCapabilityReason(
  run: Run | null,
  interaction: Interaction | null,
): string | null {
  if (interaction === null) return null;
  if (run === null) return "Start a run to answer this.";

  if (run.status === "cancelled" || run.status === "reclaimed") {
    return "The run is no longer active.";
  }

  const capabilities = run.provider_capabilities;
  switch (interaction.type) {
    case "approval":
      return capabilities?.permission_prompts === true
        ? null
        : "This provider does not accept approval prompts.";
    case "question":
      return capabilities?.question_prompts === true
        ? null
        : "This provider does not accept questions.";
    case "steer":
      // Steering is a command, not a dialog answer; the console owns it.
      return "Steering is sent from the run console, not as a dialog answer.";
  }
}

/**
 * The response body an answer command carries. An approval is a decision and an
 * answer is text; both name who responded, and the engine records that. An
 * approval's free-form field is `note`, so a refusal's reason travels there
 * rather than in `answer`, which the contract leaves null for approvals.
 */
export function answerResponse(
  interaction: Interaction,
  input: {
    readonly answer: string;
    readonly respondedBy: string;
    /** Only read for an approval; omitted means the human approved. */
    readonly approved?: boolean;
  },
): Record<string, unknown> {
  const text = input.answer.trim();
  if (interaction.type === "approval") {
    return {
      approved: input.approved ?? true,
      note: text.length === 0 ? null : text,
      responded_by: input.respondedBy,
    };
  }
  return { answer: text, responded_by: input.respondedBy };
}

/**
 * How much of the tool's arguments the panel shows. Enough for a shell command
 * or a patch header; longer arguments are cut here as well as at the adapter, so
 * the panel cannot grow a wall of text without a visible marker.
 */
export const DIALOG_DETAILS_LIMIT = 4_000;

export interface DialogDetails {
  /** The tool the ask is about, when the adapter named one. */
  readonly toolName: string | null;
  /** The tool's arguments, pretty-printed for reading; null when none arrived. */
  readonly toolInput: string | null;
  /** True when the arguments existed but could not be carried or shown. */
  readonly truncated: boolean;
}

/**
 * The part of a dialog's context a person needs in order to decide. The adapter
 * carries the tool's arguments precisely so the decision is about the action
 * rather than the provider's sentence about it; this reads them back.
 */
export function dialogDetails(interaction: Interaction): DialogDetails {
  const context = interaction.request.context;
  const toolName =
    typeof context.tool_name === "string" ? context.tool_name : null;
  const truncated = context.tool_input_truncated === true;
  const raw = context.tool_input;
  if (raw === undefined || raw === null) {
    return { toolName, toolInput: null, truncated };
  }
  let text: string;
  try {
    text = JSON.stringify(raw, null, 2);
  } catch {
    return { toolName, toolInput: null, truncated: true };
  }
  const shown =
    text.length > DIALOG_DETAILS_LIMIT
      ? `${text.slice(0, DIALOG_DETAILS_LIMIT)}\n…`
      : text;
  return { toolName, toolInput: shown, truncated };
}

/**
 * One key per dialog, so a double submit is the same command rather than two
 * answers racing to resolve the same interaction.
 */
export function answerIdempotencyKey(interaction: Interaction): string {
  return `answer_${interaction.id}`;
}
