import type { Edge } from "@work-graph/contracts";

/** Edges whose dependencies can block ordering, completion, or invalidation. */
export function isBlockingEdge(edge: Edge): boolean {
  switch (edge.type) {
    case "blocks":
      return true;
    case "decomposes":
      return edge.required;
    case "informs":
    case "follows":
    case "relates":
      return false;
  }
}

/** Required incoming edges that participate in readiness evaluation. */
export function isReadinessGateEdge(edge: Edge): boolean {
  if (!edge.required) {
    return false;
  }

  return edge.type === "blocks";
}

/** Reopening a source invalidates work along every blocking dependency. */
export function isInvalidatingEdge(edge: Edge): boolean {
  return isBlockingEdge(edge);
}
