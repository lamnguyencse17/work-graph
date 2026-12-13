import type {
  NodeId,
  RunId,
  Column,
  FilesystemScope,
  Interaction,
  WorkNode,
  Run,
} from "@work-graph/contracts";
import {
  containsCredentialValue,
  isEnvironmentReferenceKey,
  isEnvironmentVariableName,
  isSecretLikeKey,
} from "@work-graph/contracts";
import type { GraphArtifact, GraphSnapshot } from "@work-graph/graph";
import type {
  ExecutorResolutionResult,
  ResolutionIssue,
  ReviewerResolutionResult,
  WorkflowBoard,
} from "./resolution";

const REDACTED = "[REDACTED]";
const MAX_JSON_DEPTH = 32;

export interface WorkflowBriefWorkspaceScope {
  readonly workspace_id?: string | null;
  readonly id?: string | null;
  readonly node_id?: string | null;
  readonly root_path?: string | null;
  readonly available?: boolean;
  readonly filesystem_scope?: FilesystemScope;
  readonly network_access?: boolean;
}

/** One operator request, as the brief quotes it. */
export interface WorkflowBriefRequest {
  readonly id: string;
  readonly author: string;
  readonly created_at: string;
  readonly body: string;
}

export interface WorkflowBriefInputArtifact {
  readonly id: string;
  readonly node_id: NodeId;
  readonly run_id: RunId;
  readonly available: boolean;
}

export interface CompileWorkflowBriefInput {
  readonly board: WorkflowBoard;
  readonly node: WorkNode;
  readonly column: Column;
  readonly executor: ExecutorResolutionResult;
  readonly reviewer: ReviewerResolutionResult | null;
  readonly graph_snapshot: GraphSnapshot;
  readonly prior_run: Run | null;
  /**
   * What the prior run concluded, when it completed. A provider switch is the
   * case this exists for: the next adapter inherits the finding, not only the
   * fact that an attempt happened.
   */
  readonly prior_run_summary?: string | null;
  readonly workspace_scope: WorkflowBriefWorkspaceScope;
  readonly available_tools: readonly string[];
  readonly prohibited_actions: readonly string[];
  readonly input_artifacts?: readonly WorkflowBriefInputArtifact[];
  /**
   * Requests written after the card was scoped, and not yet read by a run. They
   * are the card's newest instruction, so they sit next to the goal rather than
   * buried under policy.
   */
  readonly requests?: readonly WorkflowBriefRequest[];
  readonly prior_decisions?: readonly (
    string | Readonly<Record<string, unknown>>
  )[];
  /**
   * Present when this run picked the card up from triage. The specifier needs the
   * two facts a worker does not: that routing is its whole job, and whether the
   * card may be split.
   */
  readonly pickup?: {
    readonly allow_decompose: boolean;
    readonly allowed_to: readonly string[];
  } | null;
  readonly approval_boundaries?: readonly string[];
  /**
   * The resolved grant reaches a page on this run. It changes one sentence of the
   * hand-off — that a named page is opened in the browser the run used — because a
   * run that cannot open one should not promise that.
   */
  readonly browser_access?: boolean;
}

export interface CompiledWorkflowBrief {
  readonly text: string;
  readonly policy_version: number;
  readonly node_id: string;
}

export type WorkflowBriefInput = CompileWorkflowBriefInput;

function safe(value: string): string {
  return containsCredentialValue(value) ? REDACTED : value;
}

function compareStrings(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function sortedUnique(values: readonly string[]): string[] {
  return [...new Set(values)].sort(compareStrings);
}

function list(values: readonly string[]): string {
  if (values.length === 0) {
    return "None.";
  }

  return values.map((value) => `- ${safe(value)}`).join("\n");
}

function inlineList(values: readonly string[]): string {
  return values.length === 0 ? "none" : values.map(safe).join(", ");
}

/** Canonical JSON with credential-bearing leaves and secret-like keys removed. */
function sanitizeJson(
  value: unknown,
  depth = 0,
  ancestors = new WeakSet<object>(),
): unknown {
  if (depth > MAX_JSON_DEPTH) {
    return "[OMITTED]";
  }

  if (value === null || typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    return safe(value);
  }

  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }

  if (typeof value !== "object") {
    return null;
  }

  if (ancestors.has(value)) {
    return "[OMITTED]";
  }

  ancestors.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((entry) => sanitizeJson(entry, depth + 1, ancestors));
    }

    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value).sort(compareStrings)) {
      if (containsCredentialValue(key) || isSecretLikeKey(key)) {
        continue;
      }

      const entry = (value as Readonly<Record<string, unknown>>)[key];
      if (
        isEnvironmentReferenceKey(key) &&
        (typeof entry !== "string" || !isEnvironmentVariableName(entry))
      ) {
        continue;
      }

      result[key] = sanitizeJson(entry, depth + 1, ancestors);
    }
    return result;
  } finally {
    ancestors.delete(value);
  }
}

function json(value: unknown): string {
  return JSON.stringify(sanitizeJson(value), null, 2) ?? "null";
}

function issueList(issues: readonly ResolutionIssue[]): string {
  if (issues.length === 0) {
    return "None.";
  }

  return issues
    .map((issue) => `${issue.code}: ${issue.message}`)
    .sort(compareStrings)
    .map((issue) => `- ${safe(issue)}`)
    .join("\n");
}

function executorSection(executor: ExecutorResolutionResult): string {
  const lines = [
    "## Executor",
    `Status: ${executor.ok ? "resolved" : "unresolved"}`,
    `Profile: ${executor.profile_id === null ? "unassigned" : safe(executor.profile_id)}`,
    `Platform: ${executor.platform === null ? "unassigned" : safe(executor.platform)}`,
    `Model: ${executor.model === null ? "unassigned" : safe(executor.model)}`,
    "Issues:",
    issueList(executor.issues),
  ];

  return lines.join("\n");
}

function reviewerSection(
  node: WorkNode,
  column: Column,
  reviewer: ReviewerResolutionResult | null,
): string {
  const reviewRequired =
    node.review_required ||
    column.policy.approval_policy === "reviewer_required";
  const hasReviewerIdentity = reviewer !== null && reviewer.profile_id !== null;

  if (!reviewRequired && !hasReviewerIdentity) {
    return "## Reviewer\nStatus: not required";
  }

  if (reviewer === null) {
    return [
      "## Reviewer",
      "Status: unresolved",
      "Issues:",
      "- No reviewer resolution was supplied.",
    ].join("\n");
  }

  const lines = [
    "## Reviewer",
    `Status: ${reviewer.ok ? "resolved" : "unresolved"}`,
    `Profile: ${reviewer.profile_id === null ? "unassigned" : safe(reviewer.profile_id)}`,
    `Platform: ${reviewer.platform === null ? "unassigned" : safe(reviewer.platform)}`,
    `Model: ${reviewer.model === null ? "unassigned" : safe(reviewer.model)}`,
    "Issues:",
    issueList(reviewer.issues),
  ];

  return lines.join("\n");
}

function graphSection(node: WorkNode, graph: GraphSnapshot): string {
  const nodesById = new Map(
    graph.nodes.map((candidate) => [candidate.id, candidate]),
  );
  const neighbors = graph.edges
    .filter(
      (edge) =>
        edge.source_node_id === node.id || edge.target_node_id === node.id,
    )
    .map((edge) => {
      const isSource = edge.source_node_id === node.id;
      const isTarget = edge.target_node_id === node.id;
      const neighborId = isSource ? edge.target_node_id : edge.source_node_id;
      const direction =
        isSource && isTarget ? "self" : isSource ? "outgoing" : "incoming";
      const neighbor = nodesById.get(neighborId);
      const title = neighbor?.title ?? "missing node";
      const state = neighbor?.workflow_state ?? "unknown";
      const requirement = edge.required ? "required" : "optional";
      const line = `- ${direction} ${edge.type} (${requirement}): ${neighborId} "${title}" [state=${state}] (edge ${edge.id})`;
      return { neighborId, edgeId: edge.id, line: safe(line) };
    })
    .sort(
      (left, right) =>
        compareStrings(left.neighborId, right.neighborId) ||
        compareStrings(left.edgeId, right.edgeId),
    );

  return [
    "## Graph neighbors and states",
    `Current state: ${safe(node.workflow_state)}`,
    neighbors.length === 0
      ? "None."
      : neighbors.map((neighbor) => neighbor.line).join("\n"),
  ].join("\n");
}

function inputArtifactsSection(
  node: WorkNode,
  graph: GraphSnapshot,
  supplied: readonly WorkflowBriefInputArtifact[],
): string {
  const artifacts = new Map<string, GraphArtifact>();
  for (const artifact of graph.artifacts) {
    if (artifact.node_id === node.id) {
      artifacts.set(artifact.id, artifact);
    }
  }
  for (const artifact of supplied) {
    artifacts.set(artifact.id, artifact);
  }

  const lines = [...artifacts.values()]
    .sort((left, right) => compareStrings(left.id, right.id))
    .map((artifact) =>
      safe(
        `- ${artifact.id} from ${artifact.node_id} (run ${artifact.run_id}, ${artifact.available ? "available" : "unavailable"})`,
      ),
    );

  return [
    "## Input artifacts",
    lines.length === 0 ? "None." : lines.join("\n"),
  ].join("\n");
}

function interactionDecision(interaction: Interaction): string {
  const parts = [
    `- ${interaction.id} ${interaction.type} ${interaction.status}: "${interaction.request.title}"`,
  ];
  const response = interaction.response;

  if (response !== null) {
    if ("answer" in response && typeof response.answer === "string") {
      parts.push(`answer: ${response.answer}`);
    }
    if ("note" in response && typeof response.note === "string") {
      parts.push(`note: ${response.note}`);
    }
    if ("approved" in response && typeof response.approved === "boolean") {
      parts.push(`approved: ${String(response.approved)}`);
    }
  }

  parts.push(`approver: ${interaction.approver_kind ?? "none"}`);
  return safe(parts.join(" | "));
}

/**
 * The cards whose decisions are context for this one: the card itself and the
 * cards its edges touch.
 *
 * A decision on a card three edges away is not context — and an unbounded read
 * means a board of any age puts every decision it has ever recorded in front of
 * the model on every run, which is both a token cost and a relevance cost.
 */
function decisionNodeIds(node: WorkNode, graph: GraphSnapshot): Set<string> {
  const ids = new Set<string>([node.id]);
  for (const edge of graph.edges) {
    if (edge.source_node_id === node.id) ids.add(edge.target_node_id);
    if (edge.target_node_id === node.id) ids.add(edge.source_node_id);
  }
  return ids;
}

function priorDecisionsSection(
  node: WorkNode,
  graph: GraphSnapshot,
  supplied: readonly (string | Readonly<Record<string, unknown>>)[],
): string {
  const lines: string[] = [];
  const relevant = decisionNodeIds(node, graph);

  for (const interaction of [...graph.interactions]
    .filter((candidate) => relevant.has(candidate.node_id))
    .sort((left, right) => compareStrings(left.id, right.id))) {
    lines.push(interactionDecision(interaction));
  }

  for (const decision of supplied) {
    lines.push(
      typeof decision === "string"
        ? `- ${safe(decision)}`
        : `- ${json(decision).replace(/\n/g, " ")}`,
    );
  }

  return [
    "## Prior decisions",
    lines.length === 0 ? "None." : lines.join("\n"),
  ].join("\n");
}

function priorRunSection(
  node: WorkNode,
  priorRun: Run | null,
  priorRunSummary: string | null,
): string {
  const lines = ["## Prior run"];

  if (priorRun === null) {
    lines.push("Prior run: none.");
  } else {
    // One line per fact a run needs to know about its predecessor. The same
    // fields used to be one per line, which is a third of the section's bytes
    // spent on newlines and labels the reader does not need twice.
    lines.push(
      `Run ${priorRun.id} (${priorRun.role}): ${priorRun.status}, attempt ${priorRun.attempt}` +
        `, retry of ${priorRun.retry_of_run_id ?? "none"}, continuation of ${priorRun.continuation_of_run_id ?? "none"}`,
      `Executor: ${safe(priorRun.platform)}/${safe(priorRun.model)} on profile ${safe(priorRun.executor_profile_id)}, policy version ${priorRun.policy_version}`,
      `Started ${priorRun.started_at ?? "none"}; ended ${priorRun.ended_at ?? "none"}`,
      `Exit reason: ${priorRun.exit_reason === null ? "none" : safe(priorRun.exit_reason)}`,
      `Retryability: ${priorRun.retryability}; reason: ${priorRun.retry_reason === null ? "none" : safe(priorRun.retry_reason)}`,
    );

    lines.push(
      priorRunSummary === null
        ? "Conclusion: none recorded."
        : `Conclusion: ${safe(priorRunSummary)}`,
    );

    if (priorRun.error === null) {
      lines.push("Error: none.");
    } else {
      const detail = [priorRun.error.message, priorRun.error.detail]
        .filter((value): value is string => value !== null)
        .map(safe)
        .join(" ");
      lines.push(`Error: ${safe(priorRun.error.code)}: ${detail}`);
    }

    // Only the actions a run can take. A disabled action is the engine saying
    // no; listing it invites the model to reason about a move it does not have.
    const retryActions = priorRun.retry_actions
      .filter((action) => action.enabled)
      .map((action) => action.action)
      .sort(compareStrings);
    lines.push(
      `Retry actions available: ${retryActions.length === 0 ? "none" : retryActions.join(", ")}`,
    );
  }

  if (node.result === null) {
    lines.push("Prior node result: none.");
  } else {
    lines.push(
      `Prior node result: ${node.result.outcome} - ${safe(node.result.summary)}`,
      `Prior result artifacts: ${inlineList(node.result.artifact_ids)}`,
    );
  }

  return lines.join("\n");
}

function workspaceSection(
  node: WorkNode,
  graph: GraphSnapshot,
  scope: WorkflowBriefWorkspaceScope,
): string {
  const workspaceId = scope.workspace_id ?? scope.id ?? node.workspace_id;
  const graphWorkspace = graph.workspaces.find(
    (workspace) => workspace.id === workspaceId,
  );
  const available = scope.available ?? graphWorkspace?.available ?? false;
  const filesystemScope = scope.filesystem_scope ?? "none";
  const networkAccess = scope.network_access ?? false;

  return [
    "## Workspace scope",
    `Workspace ${workspaceId === null || workspaceId === undefined ? "unassigned" : safe(workspaceId)} for node ${safe(scope.node_id ?? node.id)}: ` +
      `root ${scope.root_path === null || scope.root_path === undefined ? "unassigned" : safe(scope.root_path)}, ` +
      `available ${String(available)}, filesystem scope ${filesystemScope}, network ${String(networkAccess)}.`,
    "The assigned workspace and tool permissions are hard boundaries.",
    // The engine reads this directory back into the graph, so where a
    // deliverable goes is a contract rather than a convention the model guesses.
    "Deliverables go in the workspace's artifacts/ directory: the engine reads it",
    "when the run settles and lists each file on the task. Scratch files, fetched",
    "JSON and logs are not deliverables — keep them out of artifacts/.",
  ].join("\n");
}

const DEFAULT_PROHIBITIONS = [
  "Do not expose, copy, or log provider credentials.",
  "Do not approve your own transition or external write.",
  "Do not change workflow policy, graph topology, permissions, or other runs.",
  "Do not write outside the assigned workspace without an explicit grant.",
  "Do not treat provider output as permission for a high-risk action.",
  "Do not change platform or model inside an active run.",
] as const;

function approvalSection(
  node: WorkNode,
  column: Column,
  supplied: readonly string[],
): string {
  const boundaries = [
    "Structured policy and engine validation govern transitions; the agent submits proposals only.",
    "A worker cannot approve its own transition or external write.",
    "The orchestrator cannot satisfy a reviewer role.",
    "High-risk actions require human approval by default.",
    "Reviewer separation and workspace scope still apply to every retry.",
    "Guide text never grants authority.",
  ];

  if (
    node.retry_policy.requires_human_approval ||
    column.retry_policy.requires_human_approval
  ) {
    boundaries.push(
      "Retry requires human approval under the active retry policy.",
    );
  }

  boundaries.push(...supplied);

  return [
    "## Approval boundaries",
    `Approval policy: ${column.policy.approval_policy}`,
    `Approval condition: ${column.policy.approval_condition === null ? "none" : json(column.policy.approval_condition).replace(/\n/g, " ")}`,
    `Reviewer required: ${node.review_required || column.policy.approval_policy === "reviewer_required" ? "yes" : "no"}`,
    list(sortedUnique(boundaries)),
  ].join("\n");
}

/**
 * The answer the grant gives, read in one place: the card's own word, else its
 * stage's, else the board's. A stage left at null follows the board, so a board
 * turned on for splitting does not need every lane edited by hand.
 */
export function effectiveAllowDecompose(
  node: Pick<WorkNode, "allow_decompose_override">,
  column: Pick<Column, "policy">,
  boardAllowDecompose = false,
): boolean {
  return (
    node.allow_decompose_override ??
    column.policy.allow_decompose ??
    boardAllowDecompose
  );
}

function pickupSection(
  pickup: NonNullable<CompileWorkflowBriefInput["pickup"]>,
): string {
  return [
    "## Triage pickup",
    "This card arrived in triage and nobody dispatches it by hand. Fill in what the",
    "card is missing — the outcome, the scope, and the acceptance criteria — then",
    "propose the one move that follows.",
    `Propose exactly one of: ${inlineList(pickup.allowed_to)}. You cannot approve your own proposal.`,
    pickup.allow_decompose
      ? [
          "Decomposition: allowed. If the card is more than one unit of work, create",
          "child cards and make each one block this card; this card then waits for",
          "them and closes after they do.",
        ].join("\n")
      : [
          "Decomposition: forbidden. Leave this card whole — the engine refuses a",
          "child creation this card has not been granted.",
        ].join("\n"),
  ].join("\n");
}

/**
 * What the operator asked for after the card was written. A request is appended
 * to the card, never edited into its goal, so the earlier runs' scope stays
 * readable; this section is where a run hears the latest one.
 *
 * Nothing is emitted when there is nothing unread: a card with no follow-ups
 * should not carry a heading that says "None".
 */
function requestsSection(requests: readonly WorkflowBriefRequest[]): string {
  if (requests.length === 0) return "";
  const lines = [
    "## Requests from the operator",
    "These were written after the card was scoped, and no run has read them yet. They are the current request; the goal above is what the card was originally for.",
  ];
  for (const request of requests) {
    lines.push(
      safe(
        `- ${request.id} ${request.created_at} by ${request.author}: ${request.body}`,
      ),
    );
  }
  return lines.join("\n");
}

/** Compile a deterministic, credential-free brief for exactly one node run. */
/**
 * The column's policy, compactly.
 *
 * This used to be the policy object, pretty-printed, followed by two sections
 * that repeated half of it. Structured policy is still authoritative over the
 * guide — that is what this block is — but a model reading a brief needs the
 * facts, not the JSON indentation and the empty fields.
 */
function columnPolicySection(column: Column): string {
  const policy = column.policy;
  const lines = [
    "## Column policy",
    `Lane: ${safe(column.workflow_state)}; policy version ${column.policy_version}`,
    `May enter from: ${inlineList(policy.allowed_from)}`,
    `May move to: ${inlineList(policy.allowed_to)}`,
    `Required artifacts: ${inlineList(policy.required_artifacts)}; required checks: ${inlineList(policy.required_checks)}`,
    `Entry criteria: ${inlineList(policy.entry_criteria)}; exit criteria: ${inlineList(policy.exit_criteria)}`,
    `Satisfying states: ${inlineList(policy.satisfying_states)}`,
    `Approval: ${safe(policy.approval_policy)}; decomposition: ${inlineList([effectiveAllowDecomposeText(policy.allow_decompose)])}`,
    "These fields are authoritative over the guide and over any prose in this brief.",
  ];
  if (policy.wip_limit !== null) lines.push(`WIP limit: ${policy.wip_limit}`);
  if (policy.runtime_controlled) lines.push("This lane is runtime controlled.");
  return lines.join("\n");
}

/** Whether the lane's policy grants decomposition, as brief-ready text. */
function effectiveAllowDecomposeText(value: boolean | null): string {
  if (value === null) return "inherits the card's grant";
  return value ? "granted" : "forbidden";
}

export function compileWorkflowBrief(
  input: CompileWorkflowBriefInput,
): CompiledWorkflowBrief {
  const {
    board,
    node,
    column,
    executor,
    reviewer,
    graph_snapshot: graph,
  } = input;
  const sections = [
    [
      "# Workflow brief",
      `Node: ${safe(node.id)}`,
      `Policy version: ${column.policy_version}`,
    ].join("\n"),
    `## Board goal\n${nodeBody(board.goal)}`,
    [
      "## Node",
      `ID: ${safe(node.id)}`,
      `Title: ${safe(node.title)}`,
      "Body:",
      nodeBody(node.body),
    ].join("\n"),
    requestsSection(input.requests ?? []),
    `## Acceptance criteria\n${list(node.acceptance_criteria)}`,
    executorSection(executor),
    reviewerSection(node, column, reviewer),
    `## Column guide\n${nodeBody(column.guide_markdown)}`,
    columnPolicySection(column),
    graphSection(node, graph),
    inputArtifactsSection(node, graph, input.input_artifacts ?? []),
    priorDecisionsSection(node, graph, input.prior_decisions ?? []),
    priorRunSection(node, input.prior_run, input.prior_run_summary ?? null),
    workspaceSection(node, graph, input.workspace_scope),
    input.pickup === undefined || input.pickup === null
      ? []
      : pickupSection(input.pickup),
    `## Available tools\n${list(sortedUnique(input.available_tools))}`,
    `## Prohibited actions\n${list(sortedUnique([...DEFAULT_PROHIBITIONS, ...input.prohibited_actions]))}`,
    input.browser_access === true ? humanHandoffSection() : "",
    approvalSection(node, column, input.approval_boundaries ?? []),
  ];

  const rendered = sections
    .filter((section) => section !== "")
    .join("\n\n")
    .split("\n")
    .map((line) => safe(line))
    .join("\n")
    .concat("\n");

  if (containsCredentialValue(rendered)) {
    return {
      text: [
        "# Workflow brief",
        `Node: ${safe(node.id)}`,
        `Policy version: ${column.policy_version}`,
        "",
        REDACTED,
        "",
      ].join("\n"),
      policy_version: column.policy_version,
      node_id: node.id,
    };
  }

  return {
    text: rendered,
    policy_version: column.policy_version,
    node_id: node.id,
  };
}

/**
 * The brief for a run that resumes a session it already sent a brief to.
 *
 * A resumed session holds the full brief in its own context, so re-sending it
 * pays for the same words on every attempt — and the longer the brief, the more
 * of the window it takes from the work. What a resume needs is the delta: where
 * the card stands, what the operator has asked since, and the one thing the
 * engine parses back. The safety rules are not repeated but they are not
 * dropped either: the session is told the full brief still governs it.
 */
export function compileWorkflowBriefDelta(
  input: CompileWorkflowBriefInput,
): CompiledWorkflowBrief {
  const { node, column, graph_snapshot: graph } = input;
  const requests = input.requests ?? [];
  // A decision is anything already resolved: an answered question or steer, and
  // an approval, whose resolved status is `approved` or `rejected` rather than
  // `answered`. Filtering on `answered` alone dropped every approval from the
  // continuation — the verdict this run was resumed for was the one thing missing.
  const decisions = [...graph.interactions]
    .filter(
      (interaction) =>
        interaction.node_id === node.id && interaction.response !== null,
    )
    .sort((left, right) => compareStrings(left.id, right.id));

  const sections: string[] = [
    [
      "# Workflow brief (continuation)",
      `Node: ${safe(node.id)}; lane: ${safe(column.workflow_state)}; policy version ${column.policy_version}`,
    ].join("\n"),
    "The full brief for this card still applies in every part: prohibitions, approval boundaries, workspace limits, tool restrictions, and the rule that the guide never grants authority. Only what changed follows.",
  ];

  if (requests.length > 0) {
    sections.push(
      [
        "## Requests from the operator",
        ...requests.map(
          (request) =>
            `- ${safe(request.author)} at ${safe(request.created_at)}: ${nodeBody(request.body)}`,
        ),
      ].join("\n"),
    );
  }

  if (decisions.length > 0) {
    sections.push(
      ["## Decisions recorded", ...decisions.map(decisionLine)].join("\n"),
    );
  }

  const addedArtifacts = input.input_artifacts ?? [];
  if (addedArtifacts.length > 0) {
    sections.push(
      [
        "## New artifacts",
        ...[...addedArtifacts]
          .sort((left, right) => compareStrings(left.id, right.id))
          .map((artifact) =>
            safe(
              `- ${artifact.id} from ${artifact.node_id} (run ${artifact.run_id}, ${artifact.available ? "available" : "unavailable"})`,
            ),
          ),
      ].join("\n"),
    );
  }

  sections.push(
    [
      "## Evidence this lane wants",
      `Artifacts: ${inlineList(column.policy.required_artifacts)}; checks: ${inlineList(column.policy.required_checks)}; exit criteria: ${inlineList(column.policy.exit_criteria)}`,
    ].join("\n"),
    "Report a human step on the last line of your answer, exactly: `HUMAN_REQUIRED <kind> <url|-> — <what the person must do>`",
  );

  const rendered = sections
    .filter((section) => section !== "")
    .join("\n\n")
    .split("\n")
    .map((line) => safe(line))
    .join("\n")
    .concat("\n");

  if (containsCredentialValue(rendered)) {
    return {
      text: [
        `# Workflow brief (continuation)`,
        `Node: ${safe(node.id)}`,
        "",
        REDACTED,
        "",
      ].join("\n"),
      policy_version: column.policy_version,
      node_id: node.id,
    };
  }

  return {
    text: rendered,
    policy_version: column.policy_version,
    node_id: node.id,
  };
}

/**
 * One decided interaction, in the shortest form that still carries the decision.
 *
 * The continuation is appended to a session that already read the full request
 * text, so the id, type, status and approver are restated facts; what the run
 * needs is the verdict and the sentence that came with it.
 */
function decisionLine(interaction: Interaction): string {
  const verdict =
    interaction.status === "approved" || interaction.status === "rejected"
      ? `${interaction.status} by ${interaction.approver_kind ?? "none"}`
      : (interaction.response?.answer ?? "");
  const note = interaction.response?.note ?? null;
  return safe(
    `- "${interaction.request.title}": ${verdict}${note === null ? "" : ` — ${note}`}`,
  );
}

/**
 * The human hand-off. A run meets steps only a person can take — a sign-in, a
 * one-time code, a CAPTCHA, a payment confirmation, a file picker — and the one
 * thing it must not do is try to be that person: a typed password or a solved
 * challenge is a credential or a policy breach in a transcript. The marker is the
 * whole protocol; the engine reads the last line of the answer and puts the step
 * on the card, where the person takes it and runs again.
 */
function humanHandoffSection(): string {
  // The rule and the marker are the protocol. Every prohibition the long form
  // stated is still here; what went is the essay that restated them. Only a run
  // that can reach a browser is given this section: without one there is no page
  // to open, so the marker names a step nobody could take.
  return [
    "## Human hand-offs",
    "A sign-in, a one-time code, a CAPTCHA, a consent or permission prompt on",
    "someone else's behalf, a payment or card confirmation, a file picker: never",
    "take one yourself. Never type, invent or guess a password, code, card number",
    "or signature, never solve or bypass a CAPTCHA, and never accept a payment or",
    "consent the card did not put in your scope. Stop, and make the last line of",
    "your answer exactly:",
    "```",
    "HUMAN_REQUIRED <kind> <url|-> — <what the person must do>",
    "```",
    "kind is login, mfa, captcha, consent, payment, upload, or other; url is - when",
    "there is no page; the sentence after the dash is one line. Use it only for a",
    "human step — it is not the shape of any other blocker.",
    "Name the page: it is opened for them in the browser you used, and the next run finds the step done.",
  ].join("\n");
}

function nodeBody(value: string): string {
  return value.length === 0 ? "None." : safe(value);
}
