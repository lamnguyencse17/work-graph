import { RUN_STATUS_CLASS } from "@work-graph/contracts";
import type { Edge } from "@work-graph/contracts";
import { buildGraphIndex } from "./graph-index";
import type { GraphIndex } from "./graph-index";
import type {
  GraphNode,
  GraphSnapshot,
  ReadinessReason,
  ReadinessReasonCode,
  ReadinessResult,
} from "./types";

/**
 * Canonical reporting order. It mirrors the ReadinessReasonCode declaration so
 * the same graph state always produces the same reason sequence.
 */
const REASON_CODE_RANK: Record<ReadinessReasonCode, number> = {
  node_not_found: 0,
  workflow_policy_disallows_entry: 1,
  blocking_cycle: 2,
  unsatisfied_block: 3,
  unsatisfied_parent: 4,
  active_run: 7,
  unresolved_interaction: 8,
  executor_unresolved: 9,
  executor_unavailable: 10,
  executor_mismatch: 11,
  reviewer_unresolved: 12,
  reviewer_unavailable: 13,
  reviewer_not_separate: 14,
  workspace_unavailable: 15,
};

/**
 * One node kind means one default: work is satisfying when the workflow reaches
 * `done`. A stage may still name its own list in `policy.satisfying_states`.
 */
const DEFAULT_SATISFYING_STATE = "done";

interface ReadinessContext {
  readonly snapshot: GraphSnapshot;
  readonly index: GraphIndex;
  readonly cyclicNodeIds: ReadonlySet<string>;
  readonly decomposesByNode: ReadonlyMap<string, readonly Edge[]>;
  readonly hasAvailablePoolWorkspace: boolean;
  readonly satisfactionByNode: Map<string, boolean>;
}

function reason(
  code: ReadinessReasonCode,
  message: string,
  relatedId: ReadinessReason["related_id"],
): ReadinessReason {
  return { code, message, related_id: relatedId };
}

/**
 * Order related ids deterministically across the three allowed shapes: null
 * first, then numbers ascending, then strings ascending by code unit.
 */
function compareRelatedIds(
  left: ReadinessReason["related_id"],
  right: ReadinessReason["related_id"],
): number {
  if (left === right) return 0;
  if (left === null) return -1;
  if (right === null) return 1;
  if (typeof left === "number" && typeof right === "number") {
    return left - right;
  }
  if (typeof left === "number") return -1;
  if (typeof right === "number") return 1;
  return left < right ? -1 : 1;
}

function canonicalReasons(
  reasons: readonly ReadinessReason[],
): readonly ReadinessReason[] {
  return [...reasons].sort((left, right) => {
    const rank = REASON_CODE_RANK[left.code] - REASON_CODE_RANK[right.code];

    if (rank !== 0) {
      return rank;
    }

    return compareRelatedIds(left.related_id, right.related_id);
  });
}

function groupBy<T>(
  items: readonly T[],
  keyFor: (item: T) => string,
): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();

  for (const item of items) {
    const key = keyFor(item);
    const group = groups.get(key);

    if (group === undefined) {
      groups.set(key, [item]);
    } else {
      group.push(item);
    }
  }

  return groups;
}

function compareStrings(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Builds every lookup used by one public readiness evaluation pass. */
function createReadinessContext(snapshot: GraphSnapshot): ReadinessContext {
  const index = buildGraphIndex(snapshot);
  const requiredDecomposes = snapshot.edges
    .filter((edge) => edge.required && edge.type === "decomposes")
    .sort((left, right) => compareStrings(left.id, right.id));
  const decomposesByNode = groupBy(
    requiredDecomposes,
    (edge) => edge.source_node_id,
  );

  return {
    snapshot,
    index,
    cyclicNodeIds: new Set(index.cyclic_node_ids),
    decomposesByNode,
    hasAvailablePoolWorkspace: snapshot.workspaces.some(
      (workspace) => workspace.node_id === null && workspace.available,
    ),
    satisfactionByNode: new Map(),
  };
}

function policyAllowsReady(
  node: GraphNode,
  context: ReadinessContext,
): boolean {
  if (node.workflow_state === "archived") {
    // Archiving is bookkeeping: the node is off the board, so it is not a candidate.
    return false;
  }

  const column =
    node.stage_node_id === null
      ? undefined
      : context.index.columns_by_id.get(node.stage_node_id);

  return column !== undefined && column.policy.allowed_to.includes("ready");
}

function hasSatisfyingSourceState(
  node: GraphNode,
  context: ReadinessContext,
): boolean {
  if (
    node.result === null ||
    node.result.outcome !== "completed" ||
    node.completed_at === null
  ) {
    return false;
  }

  if (node.workflow_state === "archived") {
    // The work finished; the archive is why the node left the board. Reading its state
    // literally would block every dependent forever, with no way to repair it.
    return true;
  }

  const column =
    node.stage_node_id === null
      ? undefined
      : context.index.columns_by_id.get(node.stage_node_id);

  if (column === undefined) {
    return false;
  }

  const satisfyingStates =
    column.policy.satisfying_states.length > 0
      ? column.policy.satisfying_states
      : [DEFAULT_SATISFYING_STATE];

  return satisfyingStates.includes(node.workflow_state);
}

/**
 * Resolves node-local satisfaction. One node kind means a source is satisfied by
 * its own state: there is no milestone whose satisfaction defers to children.
 */
function resolveSourceState(
  context: ReadinessContext,
  nodeId: string,
): boolean {
  const cached = context.satisfactionByNode.get(nodeId);

  if (cached !== undefined) {
    return cached;
  }

  const node = context.index.nodes_by_id.get(nodeId);

  if (
    node === undefined ||
    context.cyclicNodeIds.has(nodeId) ||
    !hasSatisfyingSourceState(node, context)
  ) {
    context.satisfactionByNode.set(nodeId, false);
    return false;
  }

  context.satisfactionByNode.set(nodeId, true);
  return true;
}

function isSourceSatisfied(context: ReadinessContext, nodeId: string): boolean {
  return resolveSourceState(context, nodeId);
}

function blockerReasons(
  node: GraphNode,
  context: ReadinessContext,
): ReadinessReason[] {
  const reasons: ReadinessReason[] = [];
  const edges = context.index.incoming_gate_edges.get(node.id) ?? [];

  for (const edge of edges) {
    const source = context.index.nodes_by_id.get(edge.source_node_id);

    switch (edge.type) {
      case "blocks": {
        const sourceStateSatisfied =
          source !== undefined && hasSatisfyingSourceState(source, context);
        const satisfied =
          sourceStateSatisfied &&
          isSourceSatisfied(context, edge.source_node_id);

        if (!sourceStateSatisfied) {
          reasons.push(
            reason(
              "unsatisfied_block",
              `required blocks edge ${edge.id} is not satisfied`,
              edge.id,
            ),
          );
        } else if (!satisfied) {
          reasons.push(
            reason(
              "unsatisfied_parent",
              `required blocks edge ${edge.id} has an unsatisfied milestone parent ${edge.source_node_id}`,
              edge.id,
            ),
          );
        }
        break;
      }

      case "decomposes":
      case "informs":
      case "follows":
      case "relates":
        break;
    }
  }

  return reasons;
}

function activeRunReasons(
  node: GraphNode,
  context: ReadinessContext,
): ReadinessReason[] {
  return (context.index.runs_by_node.get(node.id) ?? [])
    .filter((run) => RUN_STATUS_CLASS[run.status] === "active")
    .map((run) =>
      reason(
        "active_run",
        `run ${run.id} is active for node ${node.id}`,
        run.id,
      ),
    );
}

function unresolvedInteractionReasons(
  node: GraphNode,
  context: ReadinessContext,
): ReadinessReason[] {
  return (context.index.interactions_by_node.get(node.id) ?? [])
    .filter((interaction) => interaction.status === "waiting")
    .map((interaction) =>
      reason(
        "unresolved_interaction",
        `interaction ${interaction.id} is waiting for a response`,
        interaction.id,
      ),
    );
}

function unresolvedExecutorReason(node: GraphNode): ReadinessReason {
  return reason(
    "executor_unresolved",
    `executor for node ${node.id} is not resolved`,
    node.executor_profile_id ?? node.id,
  );
}

function executorReasons(
  node: GraphNode,
  context: ReadinessContext,
): ReadinessReason[] {
  const resolutions = context.snapshot.executor_resolutions;

  if (!resolutions.has(node.id)) {
    return [unresolvedExecutorReason(node)];
  }

  const resolution = resolutions.get(node.id);

  if (resolution === undefined) {
    return [unresolvedExecutorReason(node)];
  }

  if (resolution === null) {
    const explicitlyUnassigned =
      node.executor_platform === null &&
      node.executor_profile_id === null &&
      node.model_override === null;

    return explicitlyUnassigned ? [] : [unresolvedExecutorReason(node)];
  }

  const reasons: ReadinessReason[] = [];

  if (!resolution.available) {
    reasons.push(
      reason(
        "executor_unavailable",
        `executor profile ${resolution.profile_id} is unavailable`,
        resolution.profile_id,
      ),
    );
  }

  const mismatches: string[] = [];

  if (
    node.executor_platform !== null &&
    resolution.platform !== node.executor_platform
  ) {
    mismatches.push("platform");
  }

  if (
    node.executor_profile_id !== null &&
    resolution.profile_id !== node.executor_profile_id
  ) {
    mismatches.push("profile");
  }

  if (
    node.model_override !== null &&
    resolution.model !== node.model_override
  ) {
    mismatches.push("model");
  }

  if (mismatches.length > 0) {
    reasons.push(
      reason(
        "executor_mismatch",
        `executor for node ${node.id} does not match explicit ${mismatches.join(", ")}`,
        node.executor_profile_id ?? resolution.profile_id,
      ),
    );
  }

  return reasons;
}

function unresolvedReviewerReason(node: GraphNode): ReadinessReason {
  return reason(
    "reviewer_unresolved",
    `reviewer for node ${node.id} is not resolved`,
    node.reviewer_profile_id ?? node.id,
  );
}

function reviewerReasons(
  node: GraphNode,
  context: ReadinessContext,
): ReadinessReason[] {
  const column =
    node.stage_node_id === null
      ? undefined
      : context.index.columns_by_id.get(node.stage_node_id);
  const reviewRequired =
    node.review_required ||
    column?.policy.approval_policy === "reviewer_required";

  if (!reviewRequired) {
    return [];
  }

  const resolutions = context.snapshot.reviewer_resolutions;

  if (!resolutions.has(node.id)) {
    return [unresolvedReviewerReason(node)];
  }

  const resolution = resolutions.get(node.id);

  if (
    resolution === undefined ||
    resolution === null ||
    resolution.profile_id === null ||
    (node.reviewer_profile_id !== null &&
      resolution.profile_id !== node.reviewer_profile_id)
  ) {
    return [unresolvedReviewerReason(node)];
  }

  const relatedId =
    resolution.profile_id ?? node.reviewer_profile_id ?? node.id;
  const reasons: ReadinessReason[] = [];

  if (!resolution.available) {
    reasons.push(
      reason(
        "reviewer_unavailable",
        `reviewer ${relatedId} is unavailable`,
        relatedId,
      ),
    );
  }

  const sharesExecutorProfile =
    node.executor_profile_id !== null &&
    resolution.profile_id === node.executor_profile_id;
  const executorResolution = context.snapshot.executor_resolutions.get(node.id);
  const sharesResolvedExecutorProfile =
    executorResolution !== undefined &&
    executorResolution !== null &&
    resolution.profile_id === executorResolution.profile_id;

  if (
    !resolution.separate ||
    sharesExecutorProfile ||
    sharesResolvedExecutorProfile
  ) {
    reasons.push(
      reason(
        "reviewer_not_separate",
        `reviewer ${relatedId} is not separate from the executor`,
        relatedId,
      ),
    );
  }

  return reasons;
}

function workspaceReasons(
  node: GraphNode,
  context: ReadinessContext,
): ReadinessReason[] {
  if (node.workspace_id !== null) {
    const workspace = context.index.workspaces_by_id.get(node.workspace_id);
    const ownedByNodeOrPool =
      workspace?.node_id === node.id || workspace?.node_id === null;

    if (workspace === undefined || !workspace.available || !ownedByNodeOrPool) {
      return [
        reason(
          "workspace_unavailable",
          `workspace ${node.workspace_id} is unavailable or assigned to another node`,
          node.workspace_id,
        ),
      ];
    }

    return [];
  }

  if (context.snapshot.can_create_workspace) {
    return [];
  }

  if (context.hasAvailablePoolWorkspace) {
    return [];
  }

  return [
    reason(
      "workspace_unavailable",
      "no workspace is available and workspace creation is disabled",
      null,
    ),
  ];
}

function evaluateNode(
  node: GraphNode,
  context: ReadinessContext,
): ReadinessResult {
  const reasons: ReadinessReason[] = [];

  if (!policyAllowsReady(node, context)) {
    reasons.push(
      reason(
        "workflow_policy_disallows_entry",
        `stage ${node.stage_node_id} does not allow entry to ready`,
        node.stage_node_id,
      ),
    );
  }

  if (context.cyclicNodeIds.has(node.id)) {
    reasons.push(
      reason(
        "blocking_cycle",
        `node ${node.id} is part of a required blocking cycle`,
        node.id,
      ),
    );
  }

  reasons.push(...blockerReasons(node, context));
  reasons.push(...activeRunReasons(node, context));
  reasons.push(...unresolvedInteractionReasons(node, context));
  reasons.push(...executorReasons(node, context));
  reasons.push(...reviewerReasons(node, context));
  reasons.push(...workspaceReasons(node, context));

  const ordered = canonicalReasons(reasons);

  return {
    node_id: node.id,
    ready: ordered.length === 0,
    reasons: ordered,
  };
}

/**
 * Evaluates whether one node may enter the ready state using only the supplied
 * snapshot. Unknown nodes fail closed with node_not_found.
 */
export function evaluateReadiness(
  snapshot: GraphSnapshot,
  nodeId: string,
): ReadinessResult {
  const context = createReadinessContext(snapshot);
  const node = context.index.nodes_by_id.get(nodeId);

  if (node === undefined) {
    return {
      node_id: nodeId,
      ready: false,
      reasons: [
        reason("node_not_found", `node ${nodeId} does not exist`, nodeId),
      ],
    };
  }

  return evaluateNode(node, context);
}

/**
 * Evaluates every node in the snapshot and returns the results sorted by node
 * id so callers receive a stable readiness listing.
 */
export function evaluateAllReadiness(
  snapshot: GraphSnapshot,
): ReadinessResult[] {
  const context = createReadinessContext(snapshot);

  return [...context.index.nodes_by_id.values()]
    .sort((left, right) => compareStrings(left.id, right.id))
    .map((node) => evaluateNode(node, context));
}
