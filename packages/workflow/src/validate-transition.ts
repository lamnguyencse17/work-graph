import {
  jsonValueSchema,
  RUN_STATUS_CLASS,
  transitionProposalSchema,
  type Column,
  type JsonValue,
  type WorkNode,
  type ProviderProfile,
  type Run,
  type TransitionProposal,
} from "@work-graph/contracts";
import { evaluateReadiness, type GraphSnapshot } from "@work-graph/graph";
import {
  approvalRequired,
  evaluateCriteria,
  isTransitionAllowed,
  isWipLimitReached,
} from "./column-policy";
import {
  resolveExecutor,
  resolveReviewer,
  type ExecutorResolutionResult,
  type ResolutionIssueCode,
  type ReviewerResolutionResult,
  type WorkflowBoard,
} from "./resolution";

/** A durable artifact reduced to the facts transition validation needs. */
export interface TransitionArtifact {
  readonly id: string;
  readonly name: string;
  readonly node_id: string;
  readonly run_id: number;
  readonly available: boolean;
}

/** A durable check result bound to the run that produced it. */
export interface TransitionCheck {
  readonly name: string;
  readonly status: "passed" | "failed" | "skipped";
  readonly node_id: string;
  readonly run_id: number;
}

/** Complete, snapshot-local input for one deterministic validation pass. */
export interface ValidateTransitionInput {
  /** Untrusted proposal data; the schema gate validates it before use. */
  readonly proposal: unknown;
  readonly node: WorkNode;
  readonly run: Run;
  readonly currentColumn: Column;
  readonly targetColumn: Column;
  readonly graph: GraphSnapshot;
  readonly board: WorkflowBoard;
  readonly profiles: readonly ProviderProfile[];
  /** Criteria names and conditional-approval facts supplied by durable state. */
  readonly facts: ReadonlyMap<string, JsonValue>;
  /** Nodes already in the target column, excluding the node being moved. */
  readonly targetWipCount: number;
  readonly artifacts: readonly TransitionArtifact[];
  readonly checks: readonly TransitionCheck[];
  /**
   * Who is proposing the move. A run's proposal is only valid while that run is
   * active; a person moving a card whose run has settled is not proposing on the
   * run's behalf, and the lane policy alone decides whether the move is allowed.
   */
  readonly actor?: "run" | "human";
}

interface ValidatedTransitionInput extends Omit<
  ValidateTransitionInput,
  "proposal"
> {
  readonly proposal: TransitionProposal;
}

export type TransitionValidationIssueCode =
  | "schema_invalid"
  | "run_ownership_mismatch"
  | "current_state_mismatch"
  | "transition_not_allowed"
  | ResolutionIssueCode
  | "graph_not_ready"
  | "exit_criterion_unmet"
  | "entry_criterion_unmet"
  | "required_artifact_missing"
  | "artifact_not_found"
  | "artifact_unavailable"
  | "artifact_ownership_mismatch"
  | "required_check_missing"
  | "required_check_not_passed"
  | "approval_required"
  | "approval_request_mismatch"
  | "approval_condition_fact_missing"
  | "approval_condition_invalid"
  | "self_approval_not_allowed"
  | "target_wip_limit_reached";

export interface TransitionValidationIssue {
  readonly code: TransitionValidationIssueCode;
  readonly message: string;
  readonly path: (string | number)[];
}

export interface TransitionValidationResult {
  readonly valid: boolean;
  readonly issues: TransitionValidationIssue[];
}

interface ResolutionContext {
  readonly executor: ExecutorResolutionResult;
  readonly reviewer: ReviewerResolutionResult | null;
}

function issue(
  code: TransitionValidationIssueCode,
  message: string,
  path: (string | number)[],
): TransitionValidationIssue {
  return { code, message, path };
}

function reject(
  issues: readonly TransitionValidationIssue[],
): TransitionValidationResult | null {
  return issues.length === 0 ? null : { valid: false, issues: [...issues] };
}

function ownershipIssues(
  input: ValidatedTransitionInput,
): TransitionValidationIssue[] {
  const issues: TransitionValidationIssue[] = [];

  if (input.proposal.node_id !== input.node.id) {
    issues.push(
      issue(
        "run_ownership_mismatch",
        "proposal node_id must match the validated node",
        ["proposal", "node_id"],
      ),
    );
  }

  if (input.proposal.run_id !== input.run.id) {
    issues.push(
      issue(
        "run_ownership_mismatch",
        "proposal run_id must match the validated run",
        ["proposal", "run_id"],
      ),
    );
  }

  if (input.run.node_id !== input.node.id) {
    issues.push(
      issue("run_ownership_mismatch", "run must belong to the validated node", [
        "run",
        "node_id",
      ]),
    );
  }

  if (
    RUN_STATUS_CLASS[input.run.status] !== "active" &&
    (input.actor ?? "run") === "run"
  ) {
    issues.push(
      issue("run_ownership_mismatch", "run must have an active status", [
        "run",
        "status",
      ]),
    );
  }

  if (input.node.last_run_id !== input.run.id) {
    issues.push(
      issue(
        "run_ownership_mismatch",
        "node last_run_id must match the validated run",
        ["node", "last_run_id"],
      ),
    );
  }

  if (input.node.board_id !== input.board.id) {
    issues.push(
      issue(
        "run_ownership_mismatch",
        "node must belong to the validated board",
        ["node", "board_id"],
      ),
    );
  }

  if (input.currentColumn.board_id !== input.board.id) {
    issues.push(
      issue(
        "run_ownership_mismatch",
        "current column must belong to the validated board",
        ["currentColumn", "board_id"],
      ),
    );
  }

  if (input.targetColumn.board_id !== input.board.id) {
    issues.push(
      issue(
        "run_ownership_mismatch",
        "target column must belong to the validated board",
        ["targetColumn", "board_id"],
      ),
    );
  }

  return issues;
}

function currentStateIssues(
  input: ValidatedTransitionInput,
): TransitionValidationIssue[] {
  const issues: TransitionValidationIssue[] = [];

  if (input.node.workflow_state !== input.currentColumn.workflow_state) {
    issues.push(
      issue(
        "current_state_mismatch",
        "node workflow_state must match the current column",
        ["node", "workflow_state"],
      ),
    );
  }

  if (input.node.stage_node_id !== input.currentColumn.id) {
    issues.push(
      issue(
        "current_state_mismatch",
        "the node's stage must match the current column",
        ["node", "stage_node_id"],
      ),
    );
  }

  const snapshotNode = input.graph.nodes.find(
    (node) => node.id === input.node.id,
  );
  if (
    snapshotNode === undefined ||
    snapshotNode.workflow_state !== input.node.workflow_state ||
    snapshotNode.stage_node_id !== input.node.stage_node_id ||
    snapshotNode.board_id !== input.node.board_id
  ) {
    issues.push(
      issue(
        "current_state_mismatch",
        "graph snapshot must contain the node in its current state",
        ["graph", "nodes"],
      ),
    );
  }

  const snapshotColumn = input.graph.columns.find(
    (column) => column.id === input.currentColumn.id,
  );
  if (
    snapshotColumn === undefined ||
    snapshotColumn.workflow_state !== input.currentColumn.workflow_state
  ) {
    issues.push(
      issue(
        "current_state_mismatch",
        "graph snapshot must contain the current column in its current state",
        ["graph", "columns"],
      ),
    );
  }

  return issues;
}

function allowedTransitionIssues(
  input: ValidatedTransitionInput,
): TransitionValidationIssue[] {
  const { proposal, currentColumn, targetColumn } = input;

  if (targetColumn.workflow_state !== proposal.proposed_state) {
    return [
      issue(
        "transition_not_allowed",
        "target column workflow_state must match proposed_state",
        ["targetColumn", "workflow_state"],
      ),
    ];
  }

  if (
    !isTransitionAllowed(
      currentColumn,
      input.node.workflow_state,
      proposal.proposed_state,
    )
  ) {
    const field = currentColumn.policy.allowed_to.includes(
      proposal.proposed_state,
    )
      ? "allowed_from"
      : "allowed_to";
    return [
      issue(
        "transition_not_allowed",
        `transition from ${input.node.workflow_state} to ${proposal.proposed_state} is not allowed`,
        ["currentColumn", "policy", field],
      ),
    ];
  }

  return [];
}

function reviewerIsRequired(input: ValidatedTransitionInput): boolean {
  return (
    input.node.review_required ||
    input.currentColumn.policy.approval_policy === "reviewer_required" ||
    input.targetColumn.policy.approval_policy === "reviewer_required" ||
    input.proposal.approval_request?.approver === "reviewer"
  );
}

function resolveForTransition(input: ValidatedTransitionInput): {
  readonly context: ResolutionContext;
  readonly issues: TransitionValidationIssue[];
} {
  const executor = resolveExecutor({
    node: input.node,
    column: input.targetColumn,
    board: input.board,
    profiles: input.profiles,
    role: input.run.role,
  });
  // Executor resolution reports one entry per empty level (node, stage, board,
  // profiles). A transition gates on "does it resolve", not on how many levels
  // were empty, so report the first entry per distinct failure code and keep
  // the single-issue shape a transition rejection has always had.
  const seenExecutorCodes = new Set<string>();
  const executorIssues = executor.issues
    .filter((entry) => {
      if (seenExecutorCodes.has(entry.code)) return false;
      seenExecutorCodes.add(entry.code);
      return true;
    })
    .map((entry) =>
      issue(entry.code, entry.message, ["resolution", "executor"]),
    );

  if (executorIssues.length > 0) {
    return { context: { executor, reviewer: null }, issues: executorIssues };
  }

  if (!reviewerIsRequired(input)) {
    return { context: { executor, reviewer: null }, issues: [] };
  }

  const reviewer = resolveReviewer({
    node: input.node,
    column: input.targetColumn,
    profiles: input.profiles,
    executorProfileId: executor.profile_id,
  });
  const issues = reviewer.issues.map((entry) =>
    issue(entry.code, entry.message, ["resolution", "reviewer"]),
  );

  if (
    issues.length === 0 &&
    reviewer.profile_id !== null &&
    executor.profile_id !== null &&
    reviewer.profile_id === executor.profile_id
  ) {
    issues.push(
      issue(
        "reviewer_not_separate",
        "The reviewer profile must differ from the resolved executor profile.",
        ["resolution", "reviewer"],
      ),
    );
  }

  if (
    issues.length === 0 &&
    reviewer.profile_id !== null &&
    reviewer.profile_id === input.run.executor_profile_id
  ) {
    issues.push(
      issue(
        "reviewer_not_separate",
        "The reviewer profile must differ from the proposing run's executor profile.",
        ["resolution", "reviewer"],
      ),
    );
  }

  return { context: { executor, reviewer }, issues };
}

function readinessIssues(
  input: ValidatedTransitionInput,
): TransitionValidationIssue[] {
  if (input.targetColumn.workflow_state !== "ready") {
    return [];
  }

  const readiness = evaluateReadiness(input.graph, input.node.id);
  if (readiness.ready) {
    return [];
  }

  return readiness.reasons.map((reason) =>
    issue("graph_not_ready", reason.message, ["graph", "readiness"]),
  );
}

function criteriaIssues(
  input: ValidatedTransitionInput,
): TransitionValidationIssue[] {
  const issues: TransitionValidationIssue[] = [];
  const exit = evaluateCriteria(
    input.currentColumn.policy.exit_criteria,
    input.facts,
  );
  const entry = evaluateCriteria(
    input.targetColumn.policy.entry_criteria,
    input.facts,
  );

  for (const criterion of exit.missing) {
    issues.push(
      issue(
        "exit_criterion_unmet",
        `exit criterion "${criterion}" is not satisfied`,
        ["facts", criterion],
      ),
    );
  }

  for (const criterion of entry.missing) {
    issues.push(
      issue(
        "entry_criterion_unmet",
        `entry criterion "${criterion}" is not satisfied`,
        ["facts", criterion],
      ),
    );
  }

  return issues;
}

interface ResolvedArtifactEvidence {
  readonly evidence: Extract<
    TransitionProposal["evidence"][number],
    { type: "artifact" }
  >;
  readonly evidenceIndex: number;
  readonly artifact: TransitionArtifact;
  readonly artifactIndex: number;
}

function artifactOwnershipField(
  artifact: TransitionArtifact,
  nodeId: string,
  runId: number,
): "node_id" | "run_id" | null {
  if (artifact.node_id !== nodeId) {
    return "node_id";
  }

  return artifact.run_id === runId ? null : "run_id";
}

function requiredArtifactIssues(
  input: ValidatedTransitionInput,
): TransitionValidationIssue[] {
  const issues: TransitionValidationIssue[] = [];
  const resolved: ResolvedArtifactEvidence[] = [];

  input.proposal.evidence.forEach((evidence, evidenceIndex) => {
    if (evidence.type !== "artifact") {
      return;
    }

    const artifactIndex = input.artifacts.findIndex(
      (artifact) => artifact.id === evidence.id,
    );
    const artifact = input.artifacts[artifactIndex];
    if (artifact === undefined) {
      issues.push(
        issue(
          "artifact_not_found",
          `artifact evidence "${evidence.id}" does not resolve to a durable artifact`,
          ["proposal", "evidence", evidenceIndex, "id"],
        ),
      );
      return;
    }

    resolved.push({ evidence, evidenceIndex, artifact, artifactIndex });
  });

  if (issues.length > 0) {
    return issues;
  }

  const usedEvidenceIndexes = new Set<number>();
  const reportedEvidenceIndexes = new Set<number>();
  const requiredArtifacts = [
    ...new Set([
      ...input.currentColumn.policy.required_artifacts,
      ...input.targetColumn.policy.required_artifacts,
    ]),
  ];

  for (const requiredName of requiredArtifacts) {
    const candidates = resolved.filter(
      (candidate) => candidate.artifact.name === requiredName,
    );
    const satisfied = candidates.find(
      (candidate) =>
        candidate.artifact.available &&
        artifactOwnershipField(
          candidate.artifact,
          input.node.id,
          input.run.id,
        ) === null,
    );

    if (satisfied !== undefined) {
      usedEvidenceIndexes.add(satisfied.evidenceIndex);
      continue;
    }

    const candidate = candidates[0];
    if (candidate === undefined) {
      issues.push(
        issue(
          "required_artifact_missing",
          `required artifact "${requiredName}" is missing`,
          ["proposal", "evidence"],
        ),
      );
      continue;
    }

    const ownershipField = artifactOwnershipField(
      candidate.artifact,
      input.node.id,
      input.run.id,
    );
    if (ownershipField !== null) {
      reportedEvidenceIndexes.add(candidate.evidenceIndex);
      issues.push(
        issue(
          "artifact_ownership_mismatch",
          `required artifact "${requiredName}" must belong to the current node and run`,
          ["artifacts", candidate.artifactIndex, ownershipField],
        ),
      );
      continue;
    }

    reportedEvidenceIndexes.add(candidate.evidenceIndex);
    issues.push(
      issue(
        "artifact_unavailable",
        `required artifact "${requiredName}" is unavailable`,
        ["artifacts", candidate.artifactIndex, "available"],
      ),
    );
  }

  for (const candidate of resolved) {
    if (
      usedEvidenceIndexes.has(candidate.evidenceIndex) ||
      reportedEvidenceIndexes.has(candidate.evidenceIndex)
    ) {
      continue;
    }

    const ownershipField = artifactOwnershipField(
      candidate.artifact,
      input.node.id,
      input.run.id,
    );
    if (ownershipField !== null) {
      issues.push(
        issue(
          "artifact_ownership_mismatch",
          `artifact evidence "${candidate.evidence.id}" must belong to the current node and run`,
          ["artifacts", candidate.artifactIndex, ownershipField],
        ),
      );
    } else if (!candidate.artifact.available) {
      issues.push(
        issue(
          "artifact_unavailable",
          `artifact evidence "${candidate.evidence.id}" is unavailable`,
          ["artifacts", candidate.artifactIndex, "available"],
        ),
      );
    }
  }

  return issues;
}

function requiredCheckIssues(
  input: ValidatedTransitionInput,
): TransitionValidationIssue[] {
  const issues: TransitionValidationIssue[] = [];

  const requiredChecks = [
    ...new Set([
      ...input.currentColumn.policy.required_checks,
      ...input.targetColumn.policy.required_checks,
    ]),
  ];

  for (const requiredName of requiredChecks) {
    if (!input.proposal.completed_checks.includes(requiredName)) {
      issues.push(
        issue(
          "required_check_missing",
          `required check "${requiredName}" is missing from completed_checks`,
          ["proposal", "completed_checks"],
        ),
      );
      continue;
    }

    const candidates = input.checks
      .map((check, index) => ({ check, index }))
      .filter((candidate) => candidate.check.name === requiredName);
    const passed = candidates.find(
      (candidate) =>
        candidate.check.node_id === input.node.id &&
        candidate.check.run_id === input.run.id &&
        candidate.check.status === "passed",
    );

    if (passed !== undefined) {
      continue;
    }

    const candidate = candidates[0];
    if (candidate === undefined) {
      issues.push(
        issue(
          "required_check_missing",
          `required check "${requiredName}" has no durable result`,
          ["checks"],
        ),
      );
      continue;
    }

    const ownershipField =
      candidate.check.node_id === input.node.id
        ? candidate.check.run_id === input.run.id
          ? null
          : "run_id"
        : "node_id";
    issues.push(
      issue(
        "required_check_not_passed",
        `required check "${requiredName}" must pass for the current node and run`,
        ["checks", candidate.index, ownershipField ?? "status"],
      ),
    );
  }

  return issues;
}

function conditionalFactIssue(
  input: ValidatedTransitionInput,
): TransitionValidationIssue | null {
  for (const column of [input.currentColumn, input.targetColumn]) {
    const policy = column.policy;
    if (policy.approval_policy !== "conditional") {
      continue;
    }

    const condition = policy.approval_condition;
    if (condition === null) {
      continue;
    }

    if (!input.facts.has(condition.fact)) {
      return issue(
        "approval_condition_fact_missing",
        `approval condition fact "${condition.fact}" is missing`,
        ["facts", condition.fact],
      );
    }

    const actual = input.facts.get(condition.fact);
    if (actual === undefined || !jsonValueSchema.safeParse(actual).success) {
      return issue(
        "approval_condition_invalid",
        `approval condition fact "${condition.fact}" must be a bounded JSON value`,
        ["facts", condition.fact],
      );
    }
  }

  return null;
}

function approvalRequestIssues(
  input: ValidatedTransitionInput,
  resolution: ResolutionContext,
): TransitionValidationIssue[] {
  const factIssue = conditionalFactIssue(input);
  if (factIssue !== null) {
    return [factIssue];
  }

  const requiredColumns = [input.currentColumn, input.targetColumn].filter(
    (column) => approvalRequired(column, input.facts),
  );
  const request = input.proposal.approval_request;

  if (request === null) {
    if (requiredColumns.length === 0) {
      return [];
    }

    const policy = requiredColumns[0]?.policy.approval_policy ?? "none";
    const message =
      policy === "human_required"
        ? "human approval is required"
        : policy === "reviewer_required"
          ? "reviewer approval is required"
          : "conditional approval is required";
    return [
      issue("approval_required", message, ["proposal", "approval_request"]),
    ];
  }

  for (const column of requiredColumns) {
    const policy = column.policy.approval_policy;
    const mismatched =
      (policy === "human_required" && request.approver !== "human") ||
      (policy === "reviewer_required" && request.approver !== "reviewer");

    if (mismatched) {
      return [
        issue(
          "approval_request_mismatch",
          `${policy} policy requires a ${policy === "human_required" ? "human" : "reviewer"} approval request`,
          ["proposal", "approval_request", "approver"],
        ),
      ];
    }
  }

  if (request?.approver !== "reviewer") {
    return [];
  }

  if (
    input.run.role === "reviewer" &&
    (input.run.reviewed_run_id === null ||
      input.run.reviewed_run_id === input.run.id)
  ) {
    return [
      issue(
        "self_approval_not_allowed",
        "a reviewer run cannot approve its own run",
        ["run", "reviewed_run_id"],
      ),
    ];
  }

  const reviewer = resolution.reviewer;
  if (reviewer === null) {
    return [
      issue(
        "reviewer_profile_missing",
        "No reviewer profile is assigned by the node, review edge, or column.",
        ["resolution", "reviewer"],
      ),
    ];
  }

  if (!reviewer.ok) {
    return reviewer.issues.map((entry) =>
      issue(entry.code, entry.message, ["resolution", "reviewer"]),
    );
  }

  if (
    reviewer.profile_id !== null &&
    reviewer.profile_id === input.run.executor_profile_id
  ) {
    return [
      issue(
        "self_approval_not_allowed",
        "a reviewer cannot approve a run using the same executor profile",
        ["proposal", "approval_request"],
      ),
    ];
  }

  return [];
}

/**
 * Validates a proposal without mutating it or any supplied graph state. Gates
 * fail closed in workflow-contract order; issues within one gate retain the
 * policy/context order that produced them.
 */
export function validateTransition(
  input: ValidateTransitionInput,
): TransitionValidationResult {
  const parsed = transitionProposalSchema.safeParse(input.proposal);
  if (!parsed.success) {
    return {
      valid: false,
      issues: parsed.error.issues.map((entry) =>
        issue("schema_invalid", entry.message, [
          "proposal",
          ...entry.path.map((segment) =>
            typeof segment === "number" ? segment : String(segment),
          ),
        ]),
      ),
    };
  }

  const validatedInput: ValidatedTransitionInput = {
    ...input,
    proposal: parsed.data,
  };

  const ownership = reject(ownershipIssues(validatedInput));
  if (ownership !== null) {
    return ownership;
  }

  const currentState = reject(currentStateIssues(validatedInput));
  if (currentState !== null) {
    return currentState;
  }

  const allowed = reject(allowedTransitionIssues(validatedInput));
  if (allowed !== null) {
    return allowed;
  }

  const resolved = resolveForTransition(validatedInput);
  const resolutionFailure = reject(resolved.issues);
  if (resolutionFailure !== null) {
    return resolutionFailure;
  }

  const readiness = reject(readinessIssues(validatedInput));
  if (readiness !== null) {
    return readiness;
  }

  const criteria = reject(criteriaIssues(validatedInput));
  if (criteria !== null) {
    return criteria;
  }

  const artifacts = reject(requiredArtifactIssues(validatedInput));
  if (artifacts !== null) {
    return artifacts;
  }

  const checks = reject(requiredCheckIssues(validatedInput));
  if (checks !== null) {
    return checks;
  }

  const approval = reject(
    approvalRequestIssues(validatedInput, resolved.context),
  );
  if (approval !== null) {
    return approval;
  }

  if (
    isWipLimitReached(
      validatedInput.targetColumn,
      validatedInput.targetWipCount,
    )
  ) {
    return {
      valid: false,
      issues: [
        issue(
          "target_wip_limit_reached",
          `target WIP limit reached: ${validatedInput.targetColumn.policy.wip_limit}`,
          ["targetColumn", "policy", "wip_limit"],
        ),
      ],
    };
  }

  return { valid: true, issues: [] };
}
