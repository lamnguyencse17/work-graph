import type { Edge, WorkNode } from "@work-graph/contracts";
import { buildAdjacency, topologicalOrder } from "./adjacency";
import { findBlockingCycles } from "./cycle";
import { compareStrings } from "./order";
import { isBlockingEdge } from "./policy";
import type { BlockingCycle, CriticalPath } from "./types";

/** Raised when the blocking graph cannot be ordered. */
export class BlockingCycleError extends Error {
  readonly cycles: readonly BlockingCycle[];

  constructor(cycles: readonly BlockingCycle[]) {
    super(
      `blocking cycles detected: ${cycles
        .map((cycle) => cycle.node_ids.join(" -> "))
        .join("; ")}`,
    );
    this.name = "BlockingCycleError";
    this.cycles = cycles;
  }
}

function validateWeights(
  weights: ReadonlyMap<string, number> | undefined,
): void {
  if (weights === undefined) {
    return;
  }

  for (const [nodeId, weight] of weights) {
    if (!Number.isFinite(weight) || weight < 0) {
      throw new RangeError(
        `weight for node ${nodeId} must be finite and non-negative`,
      );
    }
  }
}

function buildIncoming(
  adjacency: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  const incoming = new Map<string, string[]>();

  for (const nodeId of adjacency.keys()) {
    incoming.set(nodeId, []);
  }

  for (const [source, targets] of adjacency) {
    for (const target of targets) {
      incoming.get(target)?.push(source);
    }
  }

  for (const sources of incoming.values()) {
    sources.sort(compareStrings);
  }

  return incoming;
}

function materializePath(
  nodeId: string,
  parents: ReadonlyMap<string, string | null>,
): string[] {
  const reversed: string[] = [];
  let current: string | null = nodeId;

  while (current !== null) {
    reversed.push(current);
    current = parents.get(current) ?? null;
  }

  return reversed.reverse();
}

type AncestorTable = ReadonlyMap<string, readonly string[]>;

function buildAncestorEntry(
  parent: string | null,
  ancestors: AncestorTable,
): readonly string[] {
  const entry: string[] = [];
  let current = parent;
  let level = 0;

  while (current !== null) {
    entry.push(current);
    current = ancestors.get(current)?.[level] ?? null;
    level += 1;
  }

  return entry;
}

function liftNode(
  nodeId: string,
  distance: number,
  ancestors: AncestorTable,
): string | null {
  let current: string | null = nodeId;
  let level = 0;

  while (current !== null && distance > 0) {
    if (distance % 2 === 1) {
      current = ancestors.get(current)?.[level] ?? null;
    }

    distance = Math.floor(distance / 2);
    level += 1;
  }

  return current;
}

function findLca(
  left: string,
  right: string,
  depths: ReadonlyMap<string, number>,
  ancestors: AncestorTable,
): string | null {
  let leftCurrent = left;
  let rightCurrent = right;
  const leftDepth = depths.get(left) ?? 1;
  const rightDepth = depths.get(right) ?? 1;

  if (leftDepth > rightDepth) {
    const aligned = liftNode(left, leftDepth - rightDepth, ancestors);

    if (aligned === null) {
      return null;
    }

    leftCurrent = aligned;
  } else if (rightDepth > leftDepth) {
    const aligned = liftNode(right, rightDepth - leftDepth, ancestors);

    if (aligned === null) {
      return null;
    }

    rightCurrent = aligned;
  }

  if (leftCurrent === rightCurrent) {
    return leftCurrent;
  }

  const maxLevel = Math.max(
    (ancestors.get(leftCurrent)?.length ?? 0) - 1,
    (ancestors.get(rightCurrent)?.length ?? 0) - 1,
  );

  for (let level = maxLevel; level >= 0; level -= 1) {
    const leftAncestor = ancestors.get(leftCurrent)?.[level];
    const rightAncestor = ancestors.get(rightCurrent)?.[level];

    if (
      leftAncestor !== undefined &&
      rightAncestor !== undefined &&
      leftAncestor !== rightAncestor
    ) {
      leftCurrent = leftAncestor;
      rightCurrent = rightAncestor;
    }
  }

  return ancestors.get(leftCurrent)?.[0] ?? null;
}

function rootNode(nodeId: string, ancestors: AncestorTable): string {
  let current = nodeId;
  const maxLevel = (ancestors.get(nodeId)?.length ?? 0) - 1;

  for (let level = maxLevel; level >= 0; level -= 1) {
    const ancestor = ancestors.get(current)?.[level];

    if (ancestor !== undefined) {
      current = ancestor;
    }
  }

  return current;
}

function childBelow(
  ancestor: string,
  nodeId: string,
  depths: ReadonlyMap<string, number>,
  ancestors: AncestorTable,
): string | null {
  const nodeDepth = depths.get(nodeId) ?? 1;
  const ancestorDepth = depths.get(ancestor) ?? 1;

  if (nodeDepth <= ancestorDepth) {
    return null;
  }

  return liftNode(nodeId, nodeDepth - ancestorDepth - 1, ancestors);
}

function compareNodePaths(
  left: string,
  right: string,
  depths: ReadonlyMap<string, number>,
  ancestors: AncestorTable,
): number {
  if (left === right) {
    return 0;
  }

  const lca = findLca(left, right, depths, ancestors);

  if (lca === null) {
    return compareStrings(
      rootNode(left, ancestors),
      rootNode(right, ancestors),
    );
  }

  if (lca === left) {
    return -1;
  }

  if (lca === right) {
    return 1;
  }

  return compareStrings(
    childBelow(lca, left, depths, ancestors) ?? "",
    childBelow(lca, right, depths, ancestors) ?? "",
  );
}

/** Compares parent paths after appending the same node, without copying them. */
function comparePathsThroughNode(
  leftParent: string | null,
  rightParent: string | null,
  nodeId: string,
  depths: ReadonlyMap<string, number>,
  ancestors: AncestorTable,
): number {
  if (leftParent === rightParent) {
    return 0;
  }

  if (leftParent === null) {
    if (rightParent === null) {
      return 0;
    }

    return compareStrings(nodeId, rootNode(rightParent, ancestors));
  }

  if (rightParent === null) {
    return compareStrings(rootNode(leftParent, ancestors), nodeId);
  }

  const lca = findLca(leftParent, rightParent, depths, ancestors);

  if (lca === null) {
    return compareStrings(
      rootNode(leftParent, ancestors),
      rootNode(rightParent, ancestors),
    );
  }

  if (lca === leftParent) {
    return compareStrings(
      nodeId,
      childBelow(lca, rightParent, depths, ancestors) ?? "",
    );
  }

  if (lca === rightParent) {
    return compareStrings(
      childBelow(lca, leftParent, depths, ancestors) ?? "",
      nodeId,
    );
  }

  return compareStrings(
    childBelow(lca, leftParent, depths, ancestors) ?? "",
    childBelow(lca, rightParent, depths, ancestors) ?? "",
  );
}

/**
 * Returns the heaviest path through the blocking graph. Node weights default
 * to one, and equal totals use the lexicographically smallest node-id sequence.
 */
export function computeCriticalPath(
  nodes: readonly WorkNode[],
  edges: readonly Edge[],
  weights?: ReadonlyMap<string, number>,
): CriticalPath {
  validateWeights(weights);

  if (nodes.length === 0) {
    return { node_ids: [], total_weight: 0 };
  }

  const cycles = findBlockingCycles(nodes, edges);

  if (cycles.length > 0) {
    throw new BlockingCycleError(cycles);
  }

  const adjacency = buildAdjacency(nodes, edges, isBlockingEdge);
  const ordered = topologicalOrder(adjacency, { onCycle: "throw" });
  const incoming = buildIncoming(adjacency);
  const bestWeights = new Map<string, number>();
  const parents = new Map<string, string | null>();
  const depths = new Map<string, number>();
  const ancestors = new Map<string, readonly string[]>();

  for (const nodeId of ordered) {
    const nodeWeight = weights?.get(nodeId) ?? 1;
    let bestWeight = nodeWeight;
    let bestParent: string | null = null;

    for (const source of incoming.get(nodeId) ?? []) {
      const candidateWeight = (bestWeights.get(source) ?? 0) + nodeWeight;

      if (candidateWeight > bestWeight) {
        bestWeight = candidateWeight;
        bestParent = source;
        continue;
      }

      if (candidateWeight === bestWeight) {
        if (
          comparePathsThroughNode(
            source,
            bestParent,
            nodeId,
            depths,
            ancestors,
          ) < 0
        ) {
          bestParent = source;
        }
      }
    }

    bestWeights.set(nodeId, bestWeight);
    parents.set(nodeId, bestParent);
    depths.set(
      nodeId,
      bestParent === null ? 1 : (depths.get(bestParent) ?? 0) + 1,
    );
    ancestors.set(nodeId, buildAncestorEntry(bestParent, ancestors));
  }

  let bestNodeId: string | null = null;
  let totalWeight = 0;

  for (const nodeId of ordered) {
    const weight = bestWeights.get(nodeId) ?? 0;

    if (bestNodeId === null) {
      bestNodeId = nodeId;
      totalWeight = weight;
      continue;
    }

    if (
      weight > totalWeight ||
      (weight === totalWeight &&
        compareNodePaths(nodeId, bestNodeId, depths, ancestors) < 0)
    ) {
      bestNodeId = nodeId;
      totalWeight = weight;
    }
  }

  return {
    node_ids: bestNodeId === null ? [] : materializePath(bestNodeId, parents),
    total_weight: totalWeight,
  };
}
