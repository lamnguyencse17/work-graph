import type { Run } from "@work-graph/contracts";

/**
 * How many continuations one task may chain. A continuation starts a fresh
 * session for work that could not be resumed in place, so the bound exists to
 * stop an adapter that can never resume from chaining forever.
 */
export const CONTINUATION_LIMIT = 2;

/** The run fields a continuation copies: a snapshot, never a live session. */
export interface ContinuationSnapshot {
  readonly node_id: string;
  readonly platform: Run["platform"];
  readonly model: string;
  readonly executor_profile_id: string;
  readonly policy_version: number;
  readonly provider_session_id: string | null;
  readonly provider_version: string | undefined;
  readonly provider_profile: string | undefined;
  readonly provider_name: string | undefined;
  /** Absent rather than null: the run contract types it as optional. */
  readonly provider_capabilities: Run["provider_capabilities"];
}

export type ContinuationPlan =
  | { readonly kind: "resume" }
  | {
      readonly kind: "continue";
      readonly continuation_of_run_id: number;
      readonly chain_length: number;
      readonly snapshot: ContinuationSnapshot;
    }
  | {
      readonly kind: "refused";
      readonly code:
        "CONTINUATION_LIMIT_REACHED" | "CONTINUATION_ALREADY_STARTED";
    };

/**
 * Decides what happens to an answer that arrives when the run can no longer
 * take it.
 *
 * Resuming in place is preferred whenever the adapter can do it exactly: it
 * keeps the session, the context, and the run the human was looking at. A run
 * with no live session, or an adapter that reports `exact_resume: false`,
 * continues in a new run that copies the snapshot and links back, and the chain
 * is walked from those links rather than guessed from timestamps or attempts.
 */
export function planContinuation(input: {
  readonly run: Run;
  /** Runs already continuing this one, walked from `continuation_of` links. */
  readonly chain: readonly Run[];
  /** Runs that already continue this one. A run continues at most once. */
  readonly children?: readonly Run[];
}): ContinuationPlan {
  const { run, chain, children = [] } = input;

  // Exact resume needs the identity the session was recorded under as well as
  // the id: an adapter refuses to resume a session whose profile, provider, or
  // version it cannot compare. Planning a resume from the id alone spends the
  // one chance this run has on a call that can only fail.
  const canResumeExactly =
    run.provider_session_id !== null &&
    run.provider_profile !== undefined &&
    run.provider_name !== undefined &&
    run.provider_version !== undefined &&
    run.provider_capabilities?.exact_resume === true;

  if (canResumeExactly) return { kind: "resume" };

  // The bound applies to depth and to fan-out. Counting ancestors alone would
  // let one expired dialog start several runs that each see an empty chain,
  // which is two workers on one node rather than a longer chain.
  if (children.length > 0) {
    return { kind: "refused", code: "CONTINUATION_ALREADY_STARTED" };
  }

  if (chain.length >= CONTINUATION_LIMIT) {
    return { kind: "refused", code: "CONTINUATION_LIMIT_REACHED" };
  }

  return {
    kind: "continue",
    continuation_of_run_id: run.id,
    chain_length: chain.length + 1,
    snapshot: {
      node_id: run.node_id,
      platform: run.platform,
      model: run.model,
      executor_profile_id: run.executor_profile_id,
      policy_version: run.policy_version,
      // The new run starts with no session of its own, and keeps the identity
      // of the adapter it will run under so a reader can tell what produced it.
      provider_session_id: null,
      provider_version: run.provider_version,
      provider_profile: run.provider_profile,
      provider_name: run.provider_name,
      provider_capabilities: run.provider_capabilities,
    },
  };
}
