import type {
  ExecutorResolution,
  ExecutorResolutionIssue,
  ExecutorResolutionLevel,
} from "./api";
import type { ProviderProfileSummary } from "./types";
import { platformLabel } from "./view-model";

export interface RunReadiness {
  readonly ready: boolean;
  /** "Profile · model" when the engine resolved both; null otherwise. */
  readonly executorLabel: string | null;
  /** The engine's issue list, restated as one sentence; null when ready. */
  readonly reason: string | null;
  /** What a person can do next; null when ready. */
  readonly nextAction: string | null;
}

const LEVEL_TEXT: Record<ExecutorResolutionLevel, string> = {
  node: "this task",
  stage: "the stage",
  board: "the board",
  profiles: "the profile list",
};

const ADD_PROFILE = "Add a provider profile in Settings so work can run.";

/**
 * One issue as a clause a person reads. The engine names the level and gives a
 * short reason; this only joins the two. "no executor profile" is the one
 * phraseless reason, so it becomes a sentence per level instead of reading
 * "the stage: no executor profile".
 */
function issueClause(issue: ExecutorResolutionIssue): string {
  const reason = issue.reason ?? issue.message;
  const level = issue.level;
  if (reason === "no executor profile" && level !== undefined) {
    switch (level) {
      case "node":
        return "this task names no executor profile";
      case "stage":
        return "the stage names no executor profile";
      case "board":
        return "the board names no default executor profile";
      case "profiles":
        return "no provider profiles exist";
    }
  }
  return level === undefined ? reason : `${LEVEL_TEXT[level]}: ${reason}`;
}

function nextActionFor(
  profile: ProviderProfileSummary | null,
  issues: readonly ExecutorResolutionIssue[],
): string {
  if (profile === null && issues.some((issue) => issue.level === "profiles")) {
    return ADD_PROFILE;
  }
  if (profile !== null) {
    // The engine named a profile but refused the model it would run. Point at
    // that profile rather than telling the reader to add another one.
    if (
      issues.some(
        (issue) =>
          issue.code === "executor_model_missing" ||
          issue.code === "executor_model_not_declared",
      )
    ) {
      return `Give “${profile.name}” a worker model in Settings, or choose another profile for this task.`;
    }
    return "Choose a profile that matches this task in Settings, or clear the override that points at another one.";
  }
  return "Add a provider profile in Settings, then choose it on this task, its stage, or the board default.";
}

/**
 * The engine decides whether a task resolves to an executor. This function only
 * words that verdict: which level the engine named, and what the reader can do.
 * No platform or model rule lives here — a second copy of the walk drifted from
 * the engine once already and enabled Run on work the engine then refused.
 */
export function describeRunReadiness(
  resolution: ExecutorResolution | null,
  profiles: readonly ProviderProfileSummary[],
): RunReadiness {
  if (resolution === null) {
    // In flight or the check failed: never report ready on an assumption.
    return {
      ready: false,
      executorLabel: null,
      reason: null,
      nextAction: null,
    };
  }

  const profile =
    resolution.profile_id === null
      ? null
      : (profiles.find((candidate) => candidate.id === resolution.profile_id) ??
        null);

  if (resolution.ok) {
    const executor =
      profile?.name ??
      (resolution.platform === null
        ? "An executor"
        : platformLabel(resolution.platform));
    return {
      ready: true,
      executorLabel:
        resolution.model === null
          ? executor
          : `${executor} · ${resolution.model}`,
      reason: null,
      nextAction: null,
    };
  }

  const detail =
    resolution.issues.length === 0
      ? "the engine named no reason"
      : resolution.issues.map(issueClause).join("; ");

  return {
    ready: false,
    executorLabel: null,
    reason: `No executor resolves for this task: ${detail}.`,
    nextAction: nextActionFor(profile, resolution.issues),
  };
}
