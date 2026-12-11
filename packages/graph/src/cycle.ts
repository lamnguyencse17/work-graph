import type { Edge } from "@work-graph/contracts";
import { buildAdjacency } from "./adjacency";
import { compareIdSequences, compareStrings } from "./order";
import { isBlockingEdge } from "./policy";
import type { BlockingCycle } from "./types";

interface VisitFrame {
  readonly nodeId: string;
  nextTargetIndex: number;
}

function buildReverseAdjacency(
  adjacency: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, readonly string[]> {
  const reverse = new Map<string, string[]>();

  for (const nodeId of adjacency.keys()) {
    reverse.set(nodeId, []);
  }

  for (const [source, targets] of adjacency) {
    for (const target of targets) {
      reverse.get(target)?.push(source);
    }
  }

  for (const sources of reverse.values()) {
    sources.sort(compareStrings);
  }

  return reverse;
}

/** Iterative Kosaraju traversal, safe for chains deeper than the call stack. */
function findComponents(
  adjacency: ReadonlyMap<string, readonly string[]>,
): string[][] {
  const visited = new Set<string>();
  const finished: string[] = [];

  for (const start of [...adjacency.keys()].sort(compareStrings)) {
    if (visited.has(start)) {
      continue;
    }

    visited.add(start);
    const stack: VisitFrame[] = [{ nodeId: start, nextTargetIndex: 0 }];

    while (stack.length > 0) {
      const frame = stack[stack.length - 1];

      if (frame === undefined) {
        break;
      }

      const target = (adjacency.get(frame.nodeId) ?? [])[frame.nextTargetIndex];

      if (target === undefined) {
        finished.push(frame.nodeId);
        stack.pop();
        continue;
      }

      frame.nextTargetIndex += 1;

      if (!visited.has(target)) {
        visited.add(target);
        stack.push({ nodeId: target, nextTargetIndex: 0 });
      }
    }
  }

  const reverse = buildReverseAdjacency(adjacency);
  const assigned = new Set<string>();
  const components: string[][] = [];

  for (let index = finished.length - 1; index >= 0; index -= 1) {
    const start = finished[index];

    if (start === undefined || assigned.has(start)) {
      continue;
    }

    assigned.add(start);
    const pending = [start];
    const component: string[] = [];

    while (pending.length > 0) {
      const current = pending.pop();

      if (current === undefined) {
        break;
      }

      component.push(current);

      for (const source of reverse.get(current) ?? []) {
        if (!assigned.has(source)) {
          assigned.add(source);
          pending.push(source);
        }
      }
    }

    components.push(component);
  }

  return components;
}

/**
 * Returns every blocking cycle once. Strongly connected components are
 * reported with sorted node and internal edge ids, then ordered by node ids.
 */
export function findBlockingCycles(
  nodes: readonly { id: string }[],
  edges: readonly Edge[],
): BlockingCycle[] {
  const adjacency = buildAdjacency(nodes, edges, isBlockingEdge);
  const blockingEdges = edges.filter(isBlockingEdge);
  const components = findComponents(adjacency);
  const componentByNode = new Map<string, number>();

  for (const [index, component] of components.entries()) {
    for (const nodeId of component) {
      componentByNode.set(nodeId, index);
    }
  }

  const edgeIdsByComponent = new Map<number, string[]>();

  for (const edge of blockingEdges) {
    const sourceComponent = componentByNode.get(edge.source_node_id);

    if (
      sourceComponent === undefined ||
      sourceComponent !== componentByNode.get(edge.target_node_id)
    ) {
      continue;
    }

    let edgeIds = edgeIdsByComponent.get(sourceComponent);

    if (edgeIds === undefined) {
      edgeIds = [];
      edgeIdsByComponent.set(sourceComponent, edgeIds);
    }

    edgeIds.push(edge.id);
  }

  const cycles: BlockingCycle[] = [];

  for (const [index, component] of components.entries()) {
    const edgeIds = edgeIdsByComponent.get(index) ?? [];

    // A one-node component is cyclic only when it has an internal self-loop.
    if (component.length === 1 && edgeIds.length === 0) {
      continue;
    }

    cycles.push({
      node_ids: [...component].sort(compareStrings),
      edge_ids: edgeIds.sort(compareStrings),
    });
  }

  return cycles.sort(
    (left, right) =>
      compareIdSequences(left.node_ids, right.node_ids) ||
      compareIdSequences(left.edge_ids, right.edge_ids),
  );
}
