import type { BoardDefaults } from "./board-defaults";
import type {
  RetryPolicy,
  Run,
  StageNode,
  WorkNode,
} from "@work-graph/contracts";
import type { ProviderProfileSummary } from "./types";
import {
  isActiveRun,
  isTerminalRunStatus,
  latestRunByNode,
} from "./view-model";

export interface RetryOffer {
  readonly run: Run;
  readonly platform: ProviderProfileSummary["platform"];
  readonly profileId: string;
}

/** The stage's policy, as this node would inherit it. */
export interface InheritedPolicy {
  /** The stage's executor, looked up once; the platform is its platform. */
  readonly profile: ProviderProfileSummary | null;
  readonly reviewer: ProviderProfileSummary | null;
  readonly retryPolicy: RetryPolicy;
}

/**
 * Where the node actually runs. The platform and the profile are one lookup, so
 * the pair cannot disagree: a node naming a profile that no longer exists keeps
 * its platform and resolves to that platform's first profile, exactly as the
 * retry control does.
 */
export interface EffectiveExecutor {
  readonly platform: ProviderProfileSummary["platform"] | null;
  readonly profile: ProviderProfileSummary | null;
}

/** A live run holding a different executor than the node now names. */
export interface ExecutorSplit {
  readonly runId: number;
  readonly platform: ProviderProfileSummary["platform"];
  readonly profileName: string | null;
}

export interface NodePolicyView {
  readonly inherited: InheritedPolicy;
  /** Where this node actually runs: its own choice, else the stage's. */
  readonly effective: EffectiveExecutor;
  /** True when the node departs from the stage in any policy dimension. */
  readonly overridden: boolean;
  /** A settled latest run the operator can replace on the node's executor. */
  readonly retryOffer: RetryOffer | null;
  /** Set when the run in flight holds an executor the node no longer names. */
  readonly executorSplit: ExecutorSplit | null;
}

/** Elementwise: a separator join would call two different lists equal. */
function sameList(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((value, index) => value === right[index])
  );
}

function sameRetryPolicy(left: RetryPolicy, right: RetryPolicy): boolean {
  return (
    left.max_attempts === right.max_attempts &&
    left.auto_retry === right.auto_retry &&
    left.prefer_checkpoint_resume === right.prefer_checkpoint_resume &&
    left.requires_human_approval === right.requires_human_approval &&
    sameList(left.allowed_platforms, right.allowed_platforms) &&
    sameList(left.allowed_models, right.allowed_models) &&
    sameList(left.non_retriable_reasons, right.non_retriable_reasons)
  );
}

/**
 * Everything the inspector decides about a node's policy and its runs, derived
 * once. The panel renders these answers; it must not re-derive the fallback
 * chain, because a second copy of "which executor is this node on" is how the
 * override form and the retry control start disagreeing about the same node.
 * The retry control reads the node's saved executor, never the unsaved draft:
 * switching a run to a platform the node has not saved would leave the next run
 * starting where the last one did.
 */
export function deriveNodePolicyView(input: {
  readonly node: WorkNode;
  readonly stage: StageNode | undefined;
  /**
   * The board's own defaults. The engine resolves a node's executor to the node,
   * then the stage, then the board; a derivation that stopped at the stage would
   * say "unassigned" for a node the engine runs on the board's profile.
   */
  readonly boardDefaults?: BoardDefaults | null | undefined;
  readonly runs: readonly Run[];
  readonly profiles: readonly ProviderProfileSummary[];
}): NodePolicyView {
  const { node, stage, runs, profiles } = input;
  const stageExecutorId =
    stage?.stage.default_executor_profile_id ??
    input.boardDefaults?.executorProfileId ??
    null;
  const stageReviewerId =
    stage?.stage.default_reviewer_profile_id ??
    input.boardDefaults?.reviewerProfileId ??
    null;
  const inheritedProfile =
    profiles.find((profile) => profile.id === stageExecutorId) ?? null;
  const inherited: InheritedPolicy = {
    profile: inheritedProfile,
    reviewer:
      profiles.find((profile) => profile.id === stageReviewerId) ?? null,
    retryPolicy: stage?.stage.retry_policy ?? node.retry_policy,
  };
  const platform = node.executor_platform ?? inheritedProfile?.platform ?? null;
  // The same fallback the retry control uses: the profile the node names, else
  // the platform's first one. A node whose profile was deleted therefore resolves
  // to a profile that exists instead of a dead id in a select.
  const effectiveProfile =
    platform === null
      ? null
      : (profiles.find(
          (profile) =>
            profile.id === (node.executor_profile_id ?? inheritedProfile?.id) &&
            profile.platform === platform,
        ) ??
        profiles.find((profile) => profile.platform === platform) ??
        null);
  const effective: EffectiveExecutor = { platform, profile: effectiveProfile };
  const overridden =
    (node.executor_platform !== null &&
      node.executor_platform !== inheritedProfile?.platform) ||
    (node.executor_profile_id !== null &&
      node.executor_profile_id !== inheritedProfile?.id) ||
    node.model_override !== null ||
    (node.reviewer_profile_id !== null &&
      node.reviewer_profile_id !== inherited.reviewer?.id) ||
    node.review_required ||
    !sameRetryPolicy(node.retry_policy, inherited.retryPolicy);

  // Newest wins by attempt then id, the rule the board's own badges use. Both
  // questions are asked of this node's runs only, so the cost stays flat while
  // the panel re-renders on every keystroke.
  const nodeRuns = runs.filter((run) => run.node_id === node.id);
  const newest = (candidates: readonly Run[]): Run | null =>
    latestRunByNode(candidates).get(node.id) ?? null;
  // A run is live in every non-terminal status, including the two waiting
  // states, where the run still holds its provider.
  const activeRun = newest(nodeRuns.filter(isActiveRun));
  const latestRun = newest(nodeRuns);

  // A run snapshots its platform, model, and profile when it starts, so a node
  // and its live run may disagree for exactly one run. The panel words that; the
  // decision stays here.
  const executorSplit: ExecutorSplit | null =
    activeRun !== null &&
    effective.platform !== null &&
    (activeRun.platform !== effective.platform ||
      (effective.profile !== null &&
        activeRun.executor_profile_id !== effective.profile.id))
      ? {
          runId: activeRun.id,
          platform: activeRun.platform,
          profileName:
            profiles.find(
              (profile) => profile.id === activeRun.executor_profile_id,
            )?.name ?? null,
        }
      : null;

  // The retry posts a platform and a profile the engine validates as a pair, so
  // the profile comes from the same platform-filtered list the override form
  // offers. A platform with no profile has no valid pair to post, and no button.
  const savedProfile = effective.profile;
  // Only the node's newest run is offered for replacement: once a switch has
  // queued the next attempt, the note explains that attempt and a second button
  // would start a third run nobody asked for. A live run — waiting states
  // included — still holds its provider, so it is never replaced. The engine
  // refuses a platform the node's policy excludes and a profile that offers no
  // model, so the control asks the same two questions instead of offering a call
  // that will 409.
  const platformAllowed =
    effective.platform !== null &&
    (node.retry_policy.allowed_platforms.length === 0 ||
      node.retry_policy.allowed_platforms.includes(effective.platform));
  const retryOffer =
    latestRun !== null &&
    isTerminalRunStatus(latestRun.status) &&
    savedProfile !== null &&
    savedProfile.models.length > 0 &&
    platformAllowed &&
    (latestRun.platform !== effective.platform ||
      latestRun.executor_profile_id !== savedProfile.id)
      ? {
          run: latestRun,
          platform: savedProfile.platform,
          profileId: savedProfile.id,
        }
      : null;

  return { inherited, effective, overridden, retryOffer, executorSplit };
}
