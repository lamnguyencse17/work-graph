import { RUN_STATUS_CLASS, type Edge } from "@work-graph/contracts";
import {
  buildAdjacency,
  topologicalOrder as orderTopologically,
} from "./adjacency";
import { isInvalidatingEdge } from "./policy";
import type { GraphNode, GraphSnapshot, InvalidationPlan } from "./types";

/** Code-unit order, which is stable across platforms and locales. */
function compareStrings(left: string, right: string): number {
  if (left < right) {
    return -1;
  }

  if (left > right) {
    return 1;
  }

  return 0;
}

/**
 * Outgoing adjacency over supplied nodes. Edges with an endpoint outside
 * `nodes` are ignored because traversal only visits real graph nodes.
 */
function buildOutgoing(
  nodes: readonly GraphNode[],
  edges: readonly Edge[],
  requiredOnly: boolean,
): ReadonlyMap<string, readonly string[]> {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const adjacency = new Map<string, string[]>();

  for (const nodeId of nodeIds) {
    adjacency.set(nodeId, []);
  }

  for (const edge of edges) {
    if (requiredOnly && !isInvalidatingEdge(edge)) {
      continue;
    }

    if (
      !nodeIds.has(edge.source_node_id) ||
      !nodeIds.has(edge.target_node_id)
    ) {
      continue;
    }

    const targets = adjacency.get(edge.source_node_id);

    if (targets === undefined) {
      continue;
    }

    targets.push(edge.target_node_id);
  }

  for (const targets of adjacency.values()) {
    targets.sort(compareStrings);
  }

  return adjacency;
}

/**
 * Invalidation follows blocking edges from source to target. Required
 * decomposition runs the other way because a parent depends on its child.
 */
function buildDependencyAdjacency(
  nodes: readonly GraphNode[],
  edges: readonly Edge[],
): ReadonlyMap<string, readonly string[]> {
  const dependencyEdges: Edge[] = [];

  for (const edge of edges) {
    if (!isInvalidatingEdge(edge)) {
      continue;
    }

    dependencyEdges.push(
      edge.type === "decomposes"
        ? {
            ...edge,
            source_node_id: edge.target_node_id,
            target_node_id: edge.source_node_id,
          }
        : edge,
    );
  }

  return buildAdjacency(nodes, dependencyEdges, () => true);
}

/** Every reachable node except the roots themselves. */
function collectDescendants(
  adjacency: ReadonlyMap<string, readonly string[]>,
  rootNodeIds: readonly string[],
): Set<string> {
  const roots = new Set(rootNodeIds);
  const visited = new Set<string>();
  const pending = [...roots];

  while (pending.length > 0) {
    const current = pending.pop();

    if (current === undefined) {
      break;
    }

    for (const target of adjacency.get(current) ?? []) {
      if (roots.has(target) || visited.has(target)) {
        continue;
      }

      visited.add(target);
      pending.push(target);
    }
  }

  return visited;
}

/** Orders only the reachable dependency subgraph, appending cycle leftovers. */
function topologicalOrder(
  adjacency: ReadonlyMap<string, readonly string[]>,
  targets: ReadonlySet<string>,
): string[] {
  const subgraph = new Map<string, readonly string[]>();

  for (const nodeId of targets) {
    subgraph.set(
      nodeId,
      (adjacency.get(nodeId) ?? []).filter((target) => targets.has(target)),
    );
  }

  return orderTopologically(subgraph, { onCycle: "append" });
}

/**
 * Returns every node reachable by following outgoing edges from the roots,
 * excluding the roots, deduplicated and sorted. The root's own cycle back to
 * itself never re-enters the result.
 */
export function findDescendants(
  nodes: readonly GraphNode[],
  edges: readonly Edge[],
  rootNodeIds: readonly string[],
  options: { requiredOnly?: boolean } = {},
): string[] {
  const adjacency = buildOutgoing(nodes, edges, options.requiredOnly === true);

  return [...collectDescendants(adjacency, rootNodeIds)].sort(compareStrings);
}

/**
 * Returns nodes whose work depends on the roots. Required decomposition is
 * followed from child to parent; blocking edges retain source-to-target
 * direction. Roots are excluded, and the result is deduplicated and sorted.
 */
export function findDependents(
  nodes: readonly GraphNode[],
  edges: readonly Edge[],
  rootNodeIds: readonly string[],
): string[] {
  const adjacency = buildDependencyAdjacency(nodes, edges);

  return [...collectDescendants(adjacency, rootNodeIds)].sort(compareStrings);
}

function findArtifactIdsToRevoke(
  snapshot: GraphSnapshot,
  affected: ReadonlySet<string>,
): string[] {
  const lastRunByNode = new Map(
    snapshot.nodes.map((node) => [node.id, node.last_run_id]),
  );
  const artifactIds = new Set<string>();

  for (const artifact of snapshot.artifacts) {
    if (
      artifact.available &&
      affected.has(artifact.node_id) &&
      lastRunByNode.get(artifact.node_id) === artifact.run_id
    ) {
      artifactIds.add(artifact.id);
    }
  }

  return [...artifactIds].sort(compareStrings);
}

/**
 * Plans the invalidation of a reopened node: the root first, then its
 * dependents in deterministic topological order, plus active runs, stale
 * reviews, and current artifacts owned by affected nodes. An unknown root
 * invalidates only itself and produces no actions.
 */
export function planInvalidation(
  snapshot: GraphSnapshot,
  rootNodeId: string,
  reason: string,
): InvalidationPlan {
  const rootExists = snapshot.nodes.some((node) => node.id === rootNodeId);

  if (!rootExists) {
    return {
      root_node_id: rootNodeId,
      reason,
      node_ids: [rootNodeId],
      active_run_ids: [],
      artifact_ids_to_revoke: [],
    };
  }

  const adjacency = buildDependencyAdjacency(snapshot.nodes, snapshot.edges);
  const dependents = new Set(
    findDependents(snapshot.nodes, snapshot.edges, [rootNodeId]),
  );
  const nodeIds = [rootNodeId, ...topologicalOrder(adjacency, dependents)];
  const affected = new Set(nodeIds);
  const activeRunIds = new Set<number>();

  for (const run of snapshot.runs) {
    if (
      affected.has(run.node_id) &&
      RUN_STATUS_CLASS[run.status] === "active"
    ) {
      activeRunIds.add(run.id);
    }
  }

  return {
    root_node_id: rootNodeId,
    reason,
    node_ids: nodeIds,
    active_run_ids: [...activeRunIds].sort((left, right) => left - right),
    artifact_ids_to_revoke: findArtifactIdsToRevoke(snapshot, affected),
  };
}
