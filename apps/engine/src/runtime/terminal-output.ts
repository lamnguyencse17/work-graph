import type { RunProviderOutput } from "@work-graph/contracts";

/**
 * The answer a provider left behind: the last terminal record that actually said
 * something. A stream that ends without one answered nothing, which is a failure
 * and not an empty success — one rule, shared by a run's settlement and a
 * question's.
 */
export function terminalSummary(
  outputs: readonly RunProviderOutput[],
): string | null {
  for (let index = outputs.length - 1; index >= 0; index -= 1) {
    const output = outputs[index];
    if (output?.type !== "completion") continue;
    const summary = (output.payload as { summary?: unknown }).summary;
    if (typeof summary === "string" && summary.trim() !== "") return summary;
  }
  return null;
}

/** Why a question failed when its stream carried no answer. */
export const NO_TERMINAL_SUMMARY = {
  code: "QUESTION_FAILED",
  message: "The model ended without an answer.",
} as const;
