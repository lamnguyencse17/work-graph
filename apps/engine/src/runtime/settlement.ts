import { ProviderRunError } from "./provider";

/**
 * How a run that reached the end of its provider turn settles.
 *
 * The order is the whole contract, and it is the part that was written as a ladder
 * inside `executeActive`: a cancel wins over everything, a lost lease settles
 * nothing (another owner has the run), a thrown failure wins over a terminal record
 * that arrived just before the throw, and a stream that ended without a terminal
 * record is a failure rather than a success.
 */
export type Settlement =
  | { kind: "cancelled"; leaseLost: boolean }
  | { kind: "lease_lost" }
  | { kind: "failed"; error: unknown }
  | { kind: "completed"; summary: string }
  | { kind: "turn_ended" }
  | { kind: "no_terminal_record" };

export interface SettlementInput {
  /** What asked for the stop, if anything. */
  readonly cancelReason: string | null;
  /** The supervisor aborted this run's controller. */
  readonly aborted: boolean;
  /** Another owner took the lease. */
  readonly leaseLost: boolean;
  /** The provider turn threw. */
  readonly failed: boolean;
  readonly failure: unknown;
  /** The adapter's terminal record, if it produced one. */
  readonly terminal: { readonly summary: string } | null;
  /** The run's status after the turn: a dialog left it waiting. */
  readonly status: string | null;
}

/**
 * The provider asked a question and then ended its turn. No answer can resume that
 * process, so the question expires and the person's answer starts a continuation
 * run. Recording it as a missing result would hide that there is still a question.
 */
export const TURN_ENDED = new ProviderRunError(
  "provider_turn_ended",
  "non_retriable",
  {
    message:
      "The provider ended its turn while waiting for an answer, so the question expired; answering starts a continuation run.",
  },
);

/**
 * A stream that ends without a terminal record is a dead provider, not a finished
 * run. It is retriable because nothing about the work says otherwise.
 */
export const NO_TERMINAL_RECORD = new ProviderRunError(
  "missing_terminal_record",
  "retriable",
  {
    message:
      "The provider's stream ended without a terminal record, so the run has no result to record.",
  },
);

export function classifySettlement(input: SettlementInput): Settlement {
  if (input.cancelReason !== null || input.aborted) {
    return { kind: "cancelled", leaseLost: input.leaseLost };
  }
  if (input.leaseLost) return { kind: "lease_lost" };
  if (input.failed) return { kind: "failed", error: input.failure };
  if (input.terminal !== null) {
    return { kind: "completed", summary: input.terminal.summary };
  }
  if (input.status === "waiting_input" || input.status === "waiting_approval") {
    return { kind: "turn_ended" };
  }
  return { kind: "no_terminal_record" };
}
