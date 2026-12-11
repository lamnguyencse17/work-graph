import type { Edge } from "@work-graph/contracts";

export interface EdgePartition {
  readonly outgoing: Edge[];
  readonly incoming: Edge[];
}

/**
 * One node's edges, split by the direction they leave it in. The header count,
 * the two group headings, and each row's own direction all read this, so a graph
 * that gains an edge type or a self-loop cannot make them disagree.
 */
export function partitionEdges(
  nodeId: string,
  edges: readonly Edge[],
): EdgePartition {
  return {
    outgoing: edges.filter((edge) => edge.source_node_id === nodeId),
    incoming: edges.filter((edge) => edge.target_node_id === nodeId),
  };
}

/**
 * '2 outgoing · 1 incoming', or null when there is nothing to count. A
 * dependency is part of what a node is, so the header counts it without opening
 * the tab — counting direction rather than claiming every edge blocks, which
 * only one of the seven types does.
 */
export function dependencyCountLine(
  outgoing: number,
  incoming: number,
): string | null {
  if (outgoing === 0 && incoming === 0) return null;
  return [
    outgoing === 0 ? null : `${outgoing} outgoing`,
    incoming === 0 ? null : `${incoming} incoming`,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");
}
