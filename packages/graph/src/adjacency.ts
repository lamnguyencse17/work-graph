import type { Edge } from "@work-graph/contracts";
import { MinHeap, compareStrings } from "./order";

export interface TopologicalOrderOptions {
  onCycle: "throw" | "append";
}

/**
 * Builds outgoing adjacency over supplied nodes. Missing endpoints are
 * ignored, and each source receives a sorted, deduplicated target list.
 */
export function buildAdjacency(
  nodes: readonly { id: string }[],
  edges: readonly Edge[],
  predicate: (edge: Edge) => boolean,
): ReadonlyMap<string, readonly string[]> {
  const targetsByNode = new Map<string, Set<string>>();

  for (const node of nodes) {
    targetsByNode.set(node.id, new Set());
  }

  for (const edge of edges) {
    if (!predicate(edge)) {
      continue;
    }

    const targets = targetsByNode.get(edge.source_node_id);

    if (targets === undefined || !targetsByNode.has(edge.target_node_id)) {
      continue;
    }

    targets.add(edge.target_node_id);
  }

  const adjacency = new Map<string, readonly string[]>();

  for (const [nodeId, targets] of targetsByNode) {
    adjacency.set(nodeId, [...targets].sort(compareStrings));
  }

  return adjacency;
}

/**
 * Deterministic Kahn ordering. The smallest available node is emitted first.
 * Invalid graphs either throw or append all unplaced nodes in lexical order.
 */
export function topologicalOrder(
  adjacency: ReadonlyMap<string, readonly string[]>,
  options: TopologicalOrderOptions,
): string[] {
  const indegree = new Map<string, number>();

  for (const nodeId of adjacency.keys()) {
    indegree.set(nodeId, 0);
  }

  for (const targets of adjacency.values()) {
    for (const target of targets) {
      if (!indegree.has(target)) {
        continue;
      }

      indegree.set(target, (indegree.get(target) ?? 0) + 1);
    }
  }

  const ready = new MinHeap(compareStrings);

  for (const [nodeId, degree] of indegree) {
    if (degree === 0) {
      ready.push(nodeId);
    }
  }

  const ordered: string[] = [];

  while (ready.size > 0) {
    const current = ready.pop();

    if (current === undefined) {
      break;
    }

    ordered.push(current);

    for (const target of adjacency.get(current) ?? []) {
      if (!indegree.has(target)) {
        continue;
      }

      const remaining = (indegree.get(target) ?? 0) - 1;
      indegree.set(target, remaining);

      if (remaining === 0) {
        ready.push(target);
      }
    }
  }

  if (ordered.length === indegree.size) {
    return ordered;
  }

  if (options.onCycle === "throw") {
    throw new Error("graph contains a cycle");
  }

  const placed = new Set(ordered);

  for (const nodeId of [...indegree.keys()].sort(compareStrings)) {
    if (!placed.has(nodeId)) {
      ordered.push(nodeId);
    }
  }

  return ordered;
}
