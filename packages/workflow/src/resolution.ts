import type {
  Column,
  WorkNode,
  Platform,
  ProviderProfile,
  RunRole,
} from "@work-graph/contracts";

/** Board fields needed to resolve and compile workflow execution. */
export interface WorkflowBoard {
  readonly id: string;
  readonly goal: string;
  readonly default_executor_profile_id: string | null;
}

export type ResolutionIssueCode =
  | "executor_profile_missing"
  | "executor_profile_not_found"
  | "executor_profile_ambiguous"
  | "executor_platform_mismatch"
  | "executor_model_missing"
  | "executor_model_not_declared"
  | "reviewer_profile_missing"
  | "reviewer_profile_not_found"
  | "reviewer_profile_ambiguous"
  | "reviewer_model_missing"
  | "reviewer_model_not_declared"
  | "reviewer_not_separate"
  | "reviewer_not_separate";

/**
 * The level a resolution walked: a node override, a stage default, a board
 * default, or the profile table itself. A screen reuses the level to say where
 * a run stalled without parsing the message.
 */
export type ResolutionLevel = "node" | "stage" | "board" | "profiles";

export interface ResolutionIssue {
  readonly code: ResolutionIssueCode;
  readonly message: string;
  /** Where the issue came from, when the level is known. */
  readonly level?: ResolutionLevel;
  /** A short, screen-ready reason; never the whole message repeated. */
  readonly reason?: string;
}

export interface ExecutorResolutionResult {
  readonly ok: boolean;
  readonly platform: Platform | null;
  readonly profile_id: string | null;
  readonly model: string | null;
  readonly issues: readonly ResolutionIssue[];
}

export interface ReviewerResolutionResult {
  readonly ok: boolean;
  readonly profile_id: string | null;
  readonly platform: Platform | null;
  readonly model: string | null;
  readonly issues: readonly ResolutionIssue[];
}

export interface ResolveExecutorInput {
  readonly node: WorkNode;
  readonly column: Column;
  readonly board: WorkflowBoard;
  readonly profiles: readonly ProviderProfile[];
  readonly role: RunRole;
}

export interface ResolveReviewerInput {
  readonly node: WorkNode;
  readonly column: Column;
  readonly profiles: readonly ProviderProfile[];
  /** Fully resolved executor identity, including board defaults. */
  readonly executorProfileId?: string | null;
  /** The board's own reviewer, used when the stage named none. */
  readonly boardReviewerProfileId?: string | null;
}

function issue(
  code: ResolutionIssueCode,
  message: string,
  level?: ResolutionLevel,
  reason?: string,
): ResolutionIssue {
  return {
    code,
    message,
    ...(level === undefined ? {} : { level }),
    ...(reason === undefined ? {} : { reason }),
  };
}

function findProfile(
  profiles: readonly ProviderProfile[],
  profileId: string,
): { profile: ProviderProfile | null; issue: ResolutionIssue | null } {
  const matches = profiles.filter((profile) => profile.id === profileId);
  if (matches.length === 0) {
    return {
      profile: null,
      issue: issue(
        "executor_profile_not_found",
        "The selected executor profile does not exist.",
      ),
    };
  }

  if (matches.length > 1) {
    return {
      profile: null,
      issue: issue(
        "executor_profile_ambiguous",
        "The selected executor profile has more than one identity.",
      ),
    };
  }

  return { profile: matches[0] ?? null, issue: null };
}

function findReviewerProfile(
  profiles: readonly ProviderProfile[],
  profileId: string,
): { profile: ProviderProfile | null; issue: ResolutionIssue | null } {
  const matches = profiles.filter((profile) => profile.id === profileId);
  if (matches.length === 0) {
    return {
      profile: null,
      issue: issue(
        "reviewer_profile_not_found",
        "The selected reviewer profile does not exist.",
      ),
    };
  }

  if (matches.length > 1) {
    return {
      profile: null,
      issue: issue(
        "reviewer_profile_ambiguous",
        "The selected reviewer profile has more than one identity.",
      ),
    };
  }

  return { profile: matches[0] ?? null, issue: null };
}

/** Resolve executor profile, platform, and model without mutating inputs. */
export function resolveExecutor({
  node,
  column,
  board,
  profiles,
  role,
}: ResolveExecutorInput): ExecutorResolutionResult {
  const nodeProfileId = node.executor_profile_id;
  const stageProfileId = column.default_executor_profile_id;
  const boardProfileId = board.default_executor_profile_id;
  const profileId = nodeProfileId ?? stageProfileId ?? boardProfileId;
  const profileLevel: ResolutionLevel | null =
    nodeProfileId !== null
      ? "node"
      : stageProfileId !== null
        ? "stage"
        : boardProfileId !== null
          ? "board"
          : null;
  const explicitPlatform =
    node.executor_platform ?? column.policy.executor_override?.platform ?? null;
  const explicitModel =
    node.model_override ?? column.policy.executor_override?.model ?? null;

  if (profileId === null) {
    // One issue per level that could have supplied a profile, so a screen can
    // say exactly where the walk stopped instead of guessing. The first entry
    // keeps the legacy message transition validation has always reported.
    const issues: ResolutionIssue[] = [
      issue(
        "executor_profile_missing",
        "No executor profile is assigned by the node, column, or board.",
        "node",
        "no executor profile",
      ),
      issue(
        "executor_profile_missing",
        "No executor profile is assigned by the stage.",
        "stage",
        "no executor profile",
      ),
      issue(
        "executor_profile_missing",
        "No executor profile is assigned by the board.",
        "board",
        "no executor profile",
      ),
    ];
    if (profiles.length === 0) {
      issues.push(
        issue(
          "executor_profile_missing",
          "No provider profiles are configured.",
          "profiles",
          "no provider profiles",
        ),
      );
    }

    return {
      ok: false,
      platform: explicitPlatform,
      profile_id: null,
      model: explicitModel,
      issues,
    };
  }

  const match = findProfile(profiles, profileId);
  if (match.profile === null) {
    const notFound =
      match.issue ??
      issue("executor_profile_not_found", "Executor profile not found.");
    return {
      ok: false,
      platform: explicitPlatform,
      profile_id: profileId,
      model: explicitModel,
      issues: [
        {
          ...notFound,
          ...(profileLevel === null ? {} : { level: profileLevel }),
          reason: "profile not found",
        },
      ],
    };
  }

  const profile = match.profile;
  const platform = explicitPlatform ?? profile.platform;
  const model = explicitModel ?? profile.role_defaults[role];
  const issues: ResolutionIssue[] = [];

  if (platform !== profile.platform) {
    issues.push(
      issue(
        "executor_platform_mismatch",
        "The selected executor platform is not supported by the profile.",
        profileLevel ?? undefined,
        "platform mismatch",
      ),
    );
  }

  if (model === null) {
    issues.push(
      issue(
        "executor_model_missing",
        "The selected executor profile has no model for this role.",
        profileLevel ?? undefined,
        "no model for role",
      ),
    );
  } else if (!profile.models.some((candidate) => candidate.id === model)) {
    issues.push(
      issue(
        "executor_model_not_declared",
        "The selected executor model is not declared by the profile.",
        profileLevel ?? undefined,
        "model not declared",
      ),
    );
  }

  return {
    ok: issues.length === 0,
    platform,
    profile_id: profileId,
    model,
    issues,
  };
}

/**
 * Resolve a separate reviewer: the node's own profile, then the stage's, then the
 * board's. There is no review node to select any more, so no edge participates.
 */
export function resolveReviewer({
  node,
  profiles,
  executorProfileId,
  boardReviewerProfileId,
  column,
}: ResolveReviewerInput): ReviewerResolutionResult {
  let profileId = node.reviewer_profile_id;

  // Stage before board: a stage that names its reviewer keeps it, and a board-wide
  // reviewer is what every other stage inherits.
  profileId ??=
    column.default_reviewer_profile_id ?? boardReviewerProfileId ?? null;

  if (profileId === null) {
    return {
      ok: false,
      profile_id: null,
      platform: null,
      model: null,
      issues: [
        issue(
          "reviewer_profile_missing",
          "No reviewer profile is assigned by the node, stage, or board.",
        ),
      ],
    };
  }

  const match = findReviewerProfile(profiles, profileId);
  if (match.profile === null) {
    return {
      ok: false,
      profile_id: profileId,
      platform: null,
      model: null,
      issues: [
        match.issue ??
          issue("reviewer_profile_not_found", "Reviewer profile not found."),
      ],
    };
  }

  const profile = match.profile;
  const model = profile.role_defaults.reviewer;
  const issues: ResolutionIssue[] = [];
  const resolvedExecutorProfileId =
    executorProfileId !== undefined
      ? executorProfileId
      : (node.executor_profile_id ?? column.default_executor_profile_id);

  if (
    resolvedExecutorProfileId !== null &&
    profileId === resolvedExecutorProfileId
  ) {
    issues.push(
      issue(
        "reviewer_not_separate",
        "The reviewer profile must differ from the executor profile.",
      ),
    );
  }

  if (model === null) {
    issues.push(
      issue(
        "reviewer_model_missing",
        "The selected reviewer profile has no reviewer role default.",
      ),
    );
  } else if (!profile.models.some((candidate) => candidate.id === model)) {
    issues.push(
      issue(
        "reviewer_model_not_declared",
        "The selected reviewer model is not declared by the profile.",
      ),
    );
  }

  return {
    ok: issues.length === 0,
    profile_id: profileId,
    platform: profile.platform,
    model,
    issues,
  };
}
