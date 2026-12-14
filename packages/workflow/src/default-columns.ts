import { boardIdSchema } from "@work-graph/contracts";
import type {
  ApprovalPolicy,
  Column,
  RetryPolicy,
} from "@work-graph/contracts";

interface DefaultColumnSpec {
  readonly name: string;
  readonly state: string;
  readonly description: string;
  readonly guide: string;
  readonly color: string;
  readonly icon: string;
  readonly allowedFrom: readonly string[];
  readonly allowedTo: readonly string[];
  readonly requiredArtifacts?: readonly string[];
  readonly requiredChecks?: readonly string[];
  readonly exitCriteria?: readonly string[];
  readonly satisfyingStates?: readonly string[];
  readonly approvalPolicy?: ApprovalPolicy;
  readonly wipLimit?: number | null;
  /** The state a completed run moves the card to, when the lane is a step. */
  readonly advanceOnComplete?: string | null;
  readonly runtimeControlled?: boolean;
  /** Grants the pickup run the right to split the card into children. */
  readonly allowDecompose?: boolean;
}

/**
 * The six stages a board starts with, in board order.
 *
 * Membership and order live here, beside the specs they select, because a template that
 * restates them can add a spec and silently not ship it — the failure this list prevents.
 */
export const DEFAULT_BOARD_STATES = [
  "triage",
  "ready",
  "running",
  "review",
  "done",
  "archived",
] as const;

/** States a default board's stages may move work to, restricted to what it creates. */
export function defaultBoardStatesInOrder(): readonly string[] {
  return DEFAULT_BOARD_STATES;
}

const DEFAULT_COLUMN_SPECS: readonly DefaultColumnSpec[] = [
  {
    name: "Triage",
    state: "triage",
    description: "Clarify new work and decide whether it should be planned.",
    guide:
      "Capture the desired outcome, scope, and constraints. Move clear work to Ready, or archive work that will not be done.",
    color: "slate",
    icon: "inbox",
    allowedFrom: ["triage"],
    // Only states this board draws. The template ships six stages, so a move to
    // `todo` or `blocked` had no lane to land in and the first step of the
    // default flow could not be taken at all.
    allowedTo: ["ready", "archived"],
    advanceOnComplete: "ready",
  },
  {
    name: "Todo",
    state: "todo",
    description: "Planned work that has not entered the readiness queue.",
    guide:
      "Break the work into a bounded outcome with acceptance criteria. Move it to Ready when its dependencies and execution scope are clear.",
    color: "blue",
    icon: "list-checks",
    allowedFrom: ["todo"],
    allowedTo: ["ready", "triage", "blocked", "archived"],
  },
  {
    name: "Ready",
    state: "ready",
    description:
      "Work whose graph dependencies and execution inputs are ready.",
    guide:
      "Confirm required parents, artifacts, reviews, and workspace availability. Start execution only while the node still owns a ready run slot.",
    color: "cyan",
    icon: "circle-play",
    allowedFrom: ["ready"],
    allowedTo: ["ready", "running", "todo", "blocked", "archived"],
  },
  {
    name: "Running",
    state: "running",
    description: "Work currently owned by an active execution run.",
    guide:
      "Execute only the assigned node inside its workspace. Stream progress, produce required evidence, and propose Review, Blocked, or Done when appropriate.",
    color: "green",
    icon: "activity",
    allowedFrom: ["running"],
    allowedTo: [
      "waiting_on_input",
      "blocked",
      "review",
      "done",
      "triage",
      "archived",
    ],
    wipLimit: 3,
    runtimeControlled: true,
    // Running is a step, not a destination: a finished run hands the card to
    // independent verification instead of leaving it in the lane it executed in.
    advanceOnComplete: "review",
  },
  {
    name: "Waiting on Input",
    state: "waiting_on_input",
    description: "Work paused until a person supplies a required decision.",
    guide:
      "Record the exact question, context, and available choices. Resume the same run after an answer when the provider supports it; do not guess or silently retry.",
    color: "amber",
    icon: "message-circle-question",
    allowedFrom: ["waiting_on_input"],
    allowedTo: ["running", "review", "blocked", "triage", "archived"],
    runtimeControlled: true,
  },
  {
    name: "Blocked",
    state: "blocked",
    description:
      "Work that cannot continue until a recorded blocker is resolved.",
    guide:
      "Name the blocker, its owner, and the condition that clears it. Return to the recorded implementation state only after that condition changes.",
    color: "red",
    icon: "circle-stop",
    allowedFrom: ["blocked"],
    allowedTo: ["triage", "ready", "running", "review", "archived"],
  },
  {
    name: "Review",
    state: "review",
    description: "Independent verification of implementation evidence.",
    guide:
      "Inspect the diff, verify acceptance criteria, and run the required checks. Return Done or request changes with evidence. Do not modify implementation code or approve your own worker run.",
    color: "violet",
    icon: "shield-check",
    allowedFrom: ["review"],
    allowedTo: ["done", "running", "blocked", "triage", "archived"],
    requiredArtifacts: ["diff_summary", "test_result"],
    requiredChecks: ["unit", "typecheck"],
    exitCriteria: ["review_decision_recorded"],
    approvalPolicy: "reviewer_required",
    wipLimit: 3,
    runtimeControlled: true,
  },
  {
    name: "Done",
    state: "done",
    description: "Completed work with satisfying evidence.",
    guide:
      "Confirm acceptance criteria and required evidence are complete. Record the completion outcome before archiving or explicitly reopening the work.",
    color: "emerald",
    icon: "circle-check",
    allowedFrom: ["done"],
    allowedTo: ["done", "archived", "running", "triage"],
    exitCriteria: ["completion_evidence_recorded"],
    satisfyingStates: ["done"],
    approvalPolicy: "human_required",
  },
  {
    name: "Archived",
    state: "archived",
    description: "Work retained for history but removed from active queues.",
    guide:
      "Keep the record and its evidence intact. Restore work to Triage only through an explicit operator action.",
    color: "zinc",
    icon: "archive",
    allowedFrom: ["archived"],
    allowedTo: ["triage"],
  },
];

function createRetryPolicy(): RetryPolicy {
  return {
    // Two attempts, both visible on the run: the first retry is queued for a
    // retriable transport or rate-limit failure and resumes the provider's
    // checkpoint when it has one. The cap is the boundary, not a hidden loop.
    max_attempts: 2,
    auto_retry: true,
    prefer_checkpoint_resume: true,
    requires_human_approval: false,
    allowed_platforms: [],
    allowed_models: [],
    non_retriable_reasons: [],
  };
}

/** Build a fresh, deterministic board template without sharing mutable policy arrays. */
export function createDefaultColumns(
  boardId: string,
  policyVersion = 1,
): Column[] {
  return DEFAULT_COLUMN_SPECS.map((spec, order) => ({
    id: `c_${boardId}_${spec.state}`,
    board_id: boardIdSchema.parse(boardId),
    name: spec.name,
    description: spec.description,
    guide_markdown: spec.guide,
    order,
    color_token: spec.color,
    icon: spec.icon,
    workflow_state: spec.state,
    policy: {
      allowed_from: [...spec.allowedFrom],
      allowed_to: [...spec.allowedTo],
      entry_criteria: [],
      exit_criteria: [...(spec.exitCriteria ?? [])],
      required_artifacts: [...(spec.requiredArtifacts ?? [])],
      required_checks: [...(spec.requiredChecks ?? [])],
      satisfying_states: [...(spec.satisfyingStates ?? [])],
      approval_policy: spec.approvalPolicy ?? "none",
      approval_condition: null,
      executor_override: null,
      wip_limit: spec.wipLimit ?? null,
      advance_on_complete: spec.advanceOnComplete ?? null,
      runtime_controlled: spec.runtimeControlled ?? false,
      // A new board starts with decomposition off on every column: a card earns
      // the right to fan out, and the tick is the grant.
      allow_decompose: spec.allowDecompose ?? null,
      // Browser and skill access start at the executor profile's own answer; a
      // lane grants them when its work needs them.
      allow_browser: null,
      allow_skills: null,
      allowed_skills: [],
      // A new board's lanes share the node workspace. Isolation is a grant a
      // person makes per lane, never a default a template imposes.
      workspace_mode: "shared",
    },
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    retry_policy: createRetryPolicy(),
    policy_version: policyVersion,
  }));
}
