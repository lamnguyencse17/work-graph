import type { Edge, Run, StageNode, WorkNode } from "@work-graph/contracts";
import type { CreateEdgeInput } from "./types";

/**
 * How a task's latest run reads, in the same three buckets a board lane counts.
 * `idle` is a task with no run, or one that finished.
 */
export type TaskStatus = "active" | "waiting" | "failed" | "idle";

/** The runs that count as work in flight, stated once for the canvas and lanes. */
const ACTIVE_RUN_STATUSES: ReadonlySet<Run["status"]> = new Set([
  "queued",
  "starting",
  "running",
  "paused",
  "review",
  "completing",
]);
const WAITING_RUN_STATUSES: ReadonlySet<Run["status"]> = new Set([
  "waiting_input",
  "waiting_approval",
]);
const FAILED_RUN_STATUSES: ReadonlySet<Run["status"]> = new Set([
  "failed",
  "cancelled",
  "reclaimed",
]);

/**
 * A task's latest run, by node. A card's state is its newest attempt, not every
 * attempt it ever had, so a task that failed and then completed is not failed.
 */
export function latestRunsByNode(runs: readonly Run[]): Map<string, Run> {
  const latest = new Map<string, Run>();
  for (const run of runs) {
    const current = latest.get(run.node_id);
    if (current === undefined || run.id > current.id)
      latest.set(run.node_id, run);
  }
  return latest;
}

/** The bucket a task's latest run falls in; a task that never ran is `idle`. */
export function taskStatusOf(run: Pick<Run, "status"> | undefined): TaskStatus {
  if (run === undefined) return "idle";
  if (ACTIVE_RUN_STATUSES.has(run.status)) return "active";
  if (WAITING_RUN_STATUSES.has(run.status)) return "waiting";
  if (FAILED_RUN_STATUSES.has(run.status)) return "failed";
  return "idle";
}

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
  /**
   * What the card's latest run is doing, or null when there is nothing to say:
   * a task that never ran draws no badge, because "idle" beside every card is
   * noise that makes the two cards that need looking at harder to see.
   */
  badge: Exclude<TaskStatus, "idle"> | null;
}

export interface DependencyGraphEdge {
  id: string;
  source: string;
  target: string;
  source_handle: string;
  target_handle: string;
  label: string;
  /** The edge's own type, which is what the stroke style reads. */
  type: Edge["type"];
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
  runs = [],
}: {
  stageNodes: readonly StageNode[];
  workNodes: readonly WorkNode[];
  edges: readonly Edge[];
  runs?: readonly Run[];
}): DependencyGraph {
  const ordered = [...stageNodes].sort(
    (left, right) => left.order - right.order,
  );
  const latest = latestRunsByNode(runs);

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
    const status = taskStatusOf(latest.get(node.id));
    return {
      id: node.id,
      title: node.title,
      workflow_state: node.workflow_state,
      stage_title: title,
      column,
      x: position.x,
      y: position.y,
      badge: status === "idle" ? null : status,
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
      type: edge.type,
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

/**
 * Which edge types are drawn dashed. A blocking relation holds work back and is
 * drawn solid; an informational one only tells, and reads as the lighter line.
 */
const DASHED_EDGE_TYPES: ReadonlySet<Edge["type"]> = new Set([
  "informs",
  "relates",
]);

export function edgeStrokeClass(type: Edge["type"]): string {
  return DASHED_EDGE_TYPES.has(type)
    ? "dependency-edge dependency-edge-informs"
    : "dependency-edge dependency-edge-required";
}
