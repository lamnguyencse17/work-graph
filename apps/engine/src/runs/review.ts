import type {
  Column,
  ProviderProfile,
  Run,
  WorkNode,
} from "@work-graph/contracts";
import { resolveReviewer } from "@work-graph/workflow";

/** A review run the settled run earned, with the refusal it earned instead. */
export type ReviewRunPlan =
  | { readonly kind: "review"; readonly input: ReviewRunInput }
  | { readonly kind: "none" }
  | {
      readonly kind: "refused";
      readonly code: "REVIEWER_NOT_SEPARATE" | "REVIEWER_UNRESOLVED";
      readonly issues: readonly string[];
    };

/** The run fields a review run carries from its subject, never from a client. */
export interface ReviewRunInput {
  readonly node_id: string;
  readonly platform: Run["platform"];
  readonly model: string;
  readonly executor_profile_id: string;
  readonly policy_version: number;
  readonly reviewed_run_id: number;
  /** The lane the review was planned in; the card enters Running from there. */
  readonly origin_state: string;
}

/**
 * Plans the review run a settled run earns.
 *
 * Review is work, not a label: the reviewer is resolved from the node, the
 * review edges, the column default, then the board default, and a reviewer that resolves to the
 * executor's own profile or model is refused rather than created. A node with
 * no reviewer configured is not a failure - it simply has nobody to review it.
 */
export function planReviewRun(input: {
  readonly run: Run;
  readonly node: WorkNode;
  readonly column: Column;
  readonly profiles: readonly ProviderProfile[];
  /** The board's reviewer, inherited by a stage that names none. */
  readonly boardReviewerProfileId?: string | null;
}): ReviewRunPlan {
  const { run, node, column, profiles, boardReviewerProfileId } = input;

  // Only a finished worker run has something to review, and a run never
  // reviews a review.
  if (run.status !== "completed" || run.role !== "worker") {
    return { kind: "none" };
  }

  const reviewer = resolveReviewer({
    node,
    column,
    profiles,
    executorProfileId: run.executor_profile_id,
    boardReviewerProfileId: boardReviewerProfileId ?? null,
  });

  if (!reviewer.ok) {
    const codes = reviewer.issues.map((issue) => issue.code);
    if (codes.length === 1 && codes[0] === "reviewer_profile_missing") {
      return { kind: "none" };
    }
    return {
      kind: "refused",
      code: codes.includes("reviewer_not_separate")
        ? "REVIEWER_NOT_SEPARATE"
        : "REVIEWER_UNRESOLVED",
      issues: codes,
    };
  }

  if (
    reviewer.profile_id === null ||
    reviewer.platform === null ||
    reviewer.model === null
  ) {
    return { kind: "refused", code: "REVIEWER_UNRESOLVED", issues: [] };
  }

  // Independence is the point of the role: the same identity reviewing its own
  // output is not a review, whatever the profile ids say.
  if (
    reviewer.profile_id === run.executor_profile_id ||
    (reviewer.platform === run.platform && reviewer.model === run.model)
  ) {
    return { kind: "refused", code: "REVIEWER_NOT_SEPARATE", issues: [] };
  }

  return {
    kind: "review",
    input: {
      node_id: node.id,
      platform: reviewer.platform,
      model: reviewer.model,
      executor_profile_id: reviewer.profile_id,
      // The policy the reviewed run executed under, not the column's current
      // one: a review must record what it actually read.
      policy_version: run.policy_version,
      reviewed_run_id: run.id,
      // Review is work in the lane it was planned in: without an origin the card
      // never enters Running, and a reader cannot tell a review that is executing
      // from a decision that is waiting.
      origin_state: column.workflow_state,
    },
  };
}
