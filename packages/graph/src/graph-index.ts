import type { Column, Edge, Interaction, Run } from "@work-graph/contracts";
import { findBlockingCycles } from "./cycle";
import { compareStrings } from "./order";
import { isReadinessGateEdge } from "./policy";
import type { GraphNode, GraphSnapshot, GraphWorkspace } from "./types";

export interface GraphIndex {
  readonly nodes_by_id: ReadonlyMap<string, GraphNode>;
  readonly columns_by_id: ReadonlyMap<string, Column>;
  readonly workspaces_by_id: ReadonlyMap<string, GraphWorkspace>;
  readonly incoming_gate_edges: ReadonlyMap<string, readonly Edge[]>;
  readonly runs_by_node: ReadonlyMap<string, readonly Run[]>;
  readonly interactions_by_node: ReadonlyMap<string, readonly Interaction[]>;
  readonly cyclic_node_ids: readonly string[];
}

function indexById<T extends { readonly id: string }>(
  items: readonly T[],
): ReadonlyMap<string, T> {
  return new Map(items.map((item) => [item.id, item] as const));
}

function groupByNode<T extends { readonly node_id: string }>(
  items: readonly T[],
  compare: (left: T, right: T) => number,
): ReadonlyMap<string, readonly T[]> {
  const groups = new Map<string, T[]>();

  for (const item of items) {
    const group = groups.get(item.node_id);

    if (group === undefined) {
      groups.set(item.node_id, [item]);
    } else {
      group.push(item);
    }
  }

  for (const group of groups.values()) {
    group.sort(compare);
  }

  return groups;
}

/** Builds deterministic lookup tables and computes blocking cycles once. */
export function buildGraphIndex(snapshot: GraphSnapshot): GraphIndex {
  const allNodes = snapshot.work_nodes ?? snapshot.nodes;
  const nodesById = indexById<GraphNode>(allNodes);
  const incomingGateEdges = new Map<string, Edge[]>();

  for (const node of allNodes) {
    incomingGateEdges.set(node.id, []);
  }

  for (const edge of snapshot.edges) {
    if (!isReadinessGateEdge(edge)) {
      continue;
    }

    const source = nodesById.get(edge.source_node_id);

    // Interstitial work has no stage policy and cannot complete yet, so a gate
    // it sources would otherwise strand the target in unsatisfied_block.
    if (source !== undefined && source.stage_node_id === null) {
      continue;
    }

    incomingGateEdges.get(edge.target_node_id)?.push(edge);
  }

  for (const edges of incomingGateEdges.values()) {
    edges.sort((left, right) => compareStrings(left.id, right.id));
  }

  const cyclicNodeIds = new Set<string>();

  for (const cycle of findBlockingCycles(allNodes, snapshot.edges)) {
    for (const nodeId of cycle.node_ids) {
      cyclicNodeIds.add(nodeId);
    }
  }

  return {
    nodes_by_id: nodesById,
    columns_by_id: indexById(snapshot.columns),
    workspaces_by_id: indexById(snapshot.workspaces),
    incoming_gate_edges: incomingGateEdges,
    runs_by_node: groupByNode(
      snapshot.runs,
      (left, right) => left.id - right.id,
    ),
    interactions_by_node: groupByNode(snapshot.interactions, (left, right) =>
      compareStrings(left.id, right.id),
    ),
    cyclic_node_ids: [...cyclicNodeIds].sort(compareStrings),
  };
}
