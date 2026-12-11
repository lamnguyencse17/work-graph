import type { Edge, StageNode, WorkNode } from "@work-graph/contracts";
import type { CreateEdgeInput } from "./types";

export interface DependencyGraphNode {
  id: string;
  title: string;
  workflow_state: string;
  /** The stage the task sits in, or "Unscheduled" when it sits in none. */
  stage_title: string;
  /** Column index in the layout: one column per stage, in board order. */
  column: number;
  x: number;
  y: number;
}

export interface DependencyGraphEdge {
  id: string;
  source: string;
  target: string;
  source_handle: string;
  target_handle: string;
  label: string;
}

export interface DependencyGraph {
  nodes: DependencyGraphNode[];
  edges: DependencyGraphEdge[];
}

export const DEPENDENCY_COLUMN_WIDTH = 240;
export const DEPENDENCY_ROW_HEIGHT = 96;
const UNSCHEDULED = "Unscheduled";

/**
 * Tasks are columns of their stage, stages in board order, and tasks without a
 * stage last, so the canvas reads left to right the way the board does. The
 * layout is deterministic: the same graph always draws the same picture.
 */
export function dependencyPosition(
  row: number,
  column: number,
): { x: number; y: number } {
  return {
    x: column * DEPENDENCY_COLUMN_WIDTH,
    y: row * DEPENDENCY_ROW_HEIGHT,
  };
}

function columnOf(
  node: WorkNode,
  stageNodes: readonly StageNode[],
): { column: number; title: string } {
  const index = stageNodes.findIndex(
    (stage) => stage.id === node.stage_node_id,
  );
  if (index === -1) return { column: stageNodes.length, title: UNSCHEDULED };
  return { column: index, title: stageNodes[index]?.title ?? UNSCHEDULED };
}

/**
 * The dependency layer of the canvas: work nodes only, and only the edges whose
 * two ends are work nodes. A stage transition belongs to the stage sequence and
 * stays there — drawing it here would claim that a task depends on another task.
 */
export function buildDependencyGraph({
  stageNodes,
  workNodes,
  edges,
}: {
  stageNodes: readonly StageNode[];
  workNodes: readonly WorkNode[];
  edges: readonly Edge[];
}): DependencyGraph {
  const ordered = [...stageNodes].sort(
    (left, right) => left.order - right.order,
  );

  const placed = workNodes.map((node) => ({
    node,
    ...columnOf(node, ordered),
  }));
  placed.sort((left, right) => {
    if (left.column !== right.column) return left.column - right.column;
    return left.node.order - right.node.order;
  });

  const nextRow = new Map<number, number>();
  const nodes = placed.map(({ node, column, title }) => {
    const row = nextRow.get(column) ?? 0;
    nextRow.set(column, row + 1);
    const position = dependencyPosition(row, column);
    return {
      id: node.id,
      title: node.title,
      workflow_state: node.workflow_state,
      stage_title: title,
      column,
      x: position.x,
      y: position.y,
    };
  });

  const known = new Set(nodes.map((node) => node.id));
  const drawn = edges
    .filter(
      (edge) =>
        known.has(edge.source_node_id) && known.has(edge.target_node_id),
    )
    .map((edge) => ({
      id: edge.id,
      source: edge.source_node_id,
      target: edge.target_node_id,
      source_handle: "out-right",
      target_handle: "in-left",
      label: edge.label ?? edge.type,
    }));

  return { nodes, edges: drawn };
}

/**
 * The inspector's payload, built from a connection the canvas reported. A
 * connection that names no end, or names the same node twice, yields nothing:
 * the engine would refuse it, and a self-dependency is not a thing to draw.
 */
export function dependencyInput(
  boardId: string | null,
  connection: { source?: string | null; target?: string | null },
  type: CreateEdgeInput["type"],
): CreateEdgeInput | null {
  const source = connection.source ?? null;
  const target = connection.target ?? null;
  if (boardId === null) return null;
  if (source === null || target === null) return null;
  if (source === target) return null;
  return {
    board_id: boardId,
    source_node_id: source,
    target_node_id: target,
    type,
    required: true,
  };
}
