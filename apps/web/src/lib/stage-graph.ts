import type { Run, StageNode, WorkNode } from "@work-graph/contracts";
import { summarizeColumn, type ColumnSummary } from "./view-model";

export interface StageGraphNode {
  id: string;
  title: string;
  workflow_state: string;
  order: number;
  /** The same counts the board lane renders, from the same function. */
  summary: ColumnSummary;
  wip_limit: number | null;
  executor_name: string | null;
}

export interface StageGraphEdge {
  id: string;
  source: string;
  target: string;
  source_handle: string;
  target_handle: string;
  label: string;
  /**
   * Which way the move runs against the sequence. `step` is the next lane,
   * `forward` skips over lanes, `back` returns up the sequence — the three read
   * differently on the canvas because a board spends most of its traffic on
   * `step` and a return is a different event.
   */
  direction: "step" | "forward" | "back";
}

export interface StageGraph {
  nodes: StageGraphNode[];
  edges: StageGraphEdge[];
}

export const STAGE_COLUMN_WIDTH = 280;
export const STAGE_ROW_HEIGHT = 220;
/** A row holds as many stages as stay readable at fit zoom; the sequence
 *  continues on the next row rather than shrinking every card to a blank box. */
export const STAGES_PER_ROW = 5;
/** Up to this many stages share one row, so every step is a short horizontal
 *  line and every return can arc above the row without crossing a card. */
export const SINGLE_ROW_LIMIT = 8;

/**
 * A row runs left to right, and the row below it runs right to left, so the
 * sequence reads as one line instead of returning across the whole canvas at
 * every row boundary. Reversed rows are laid out from the right edge even when
 * the row is short, which keeps the wrap from one row to the next vertical.
 */
export function rowReversed(row: number): boolean {
  return row % 2 === 1;
}

/**
 * Deterministic stage layout. A board of up to `SINGLE_ROW_LIMIT` stages is one
 * row, which is what keeps the return moves readable: a step is a short line
 * between neighbours, a skip arcs under the row, and a return arcs over it, so
 * no two of them are ever drawn on top of each other. Longer boards keep the
 * serpentine so the whole sequence still fits on the canvas.
 */
export function stagePosition(
  index: number,
  total: number = SINGLE_ROW_LIMIT + 1,
): { x: number; y: number } {
  if (total <= SINGLE_ROW_LIMIT) return { x: index * STAGE_COLUMN_WIDTH, y: 0 };
  const row = Math.floor(index / STAGES_PER_ROW);
  const column = index % STAGES_PER_ROW;
  return {
    x:
      (rowReversed(row) ? STAGES_PER_ROW - 1 - column : column) *
      STAGE_COLUMN_WIDTH,
    y: row * STAGE_ROW_HEIGHT,
  };
}

/**
 * Handles for one move, chosen by where its two lanes sit rather than by their
 * index, so the line is drawn on the side that has room for it.
 *
 * On one row: neighbours join side to side, a skip drops under the row and comes
 * back up, and a return goes over the row — three separate lanes of travel, which
 * is what stops a return from being drawn through the cards it passes.
 */
export function stageHandles(
  fromIndex: number,
  toIndex: number = fromIndex + 1,
  total: number = SINGLE_ROW_LIMIT + 1,
): { source: string; target: string; direction: "step" | "forward" | "back" } {
  if (total <= SINGLE_ROW_LIMIT) {
    if (toIndex === fromIndex + 1) {
      return { source: "out-right", target: "in-left", direction: "step" };
    }
    if (toIndex > fromIndex) {
      return {
        source: "out-bottom",
        target: "in-bottom",
        direction: "forward",
      };
    }
    return { source: "out-top", target: "in-top", direction: "back" };
  }
  const row = Math.floor(fromIndex / STAGES_PER_ROW);
  const wraps = row !== Math.floor(toIndex / STAGES_PER_ROW);
  if (toIndex === fromIndex + 1) {
    if (wraps) {
      return { source: "out-bottom", target: "in-top", direction: "step" };
    }
    return rowReversed(row)
      ? { source: "out-left", target: "in-right", direction: "step" }
      : { source: "out-right", target: "in-left", direction: "step" };
  }
  if (toIndex > fromIndex) {
    return { source: "out-bottom", target: "in-top", direction: "forward" };
  }
  return { source: "out-top", target: "in-top", direction: "back" };
}

/**
 * The canvas draws stages, not work items: one node per stage node, joined by
 * the stage sequence. Dependency edges are never part of this graph — the
 * function takes none as input and emits only consecutive flow steps.
 *
 * Every fact is read from the stage node itself. The columns table is a mirror
 * of the same stages, so reading it here would be a second source that can
 * disagree with the inspector.
 */
export function buildStageGraph(input: {
  stageNodes: readonly StageNode[];
  workNodes: readonly WorkNode[];
  runs: readonly Run[];
  profiles: readonly { id: string; name: string; platform: string }[];
}): StageGraph {
  const stages = [...input.stageNodes].sort(
    (left, right) => left.order - right.order,
  );
  const profilesById = new Map(
    input.profiles.map((profile) => [profile.id, profile]),
  );

  const nodes: StageGraphNode[] = stages.map((stage) => {
    // A stage holds the work that names it; work that names no stage is off the
    // board and never appears in a lane.
    const work = input.workNodes.filter(
      (workNode) => workNode.stage_node_id === stage.id,
    );
    const executorId = stage.stage.default_executor_profile_id;
    return {
      id: stage.id,
      title: stage.title,
      workflow_state: stage.workflow_state,
      order: stage.order,
      summary: summarizeColumn(work, input.runs),
      wip_limit: stage.stage.policy.wip_limit,
      executor_name:
        executorId === null
          ? null
          : (profilesById.get(executorId)?.name ?? null),
    };
  });

  const indexById = new Map(nodes.map((node, index) => [node.id, index]));
  const stateById = new Map(
    stages.map((stage) => [stage.id, stage.stage.policy]),
  );
  const idByState = new Map(
    nodes.map((node) => [node.workflow_state, node.id]),
  );

  // Every move the lanes allow, in both directions: a lane that names a state it
  // may be entered from and a lane that names a state it may leave are saying the
  // same thing, and the canvas draws it once.
  const pairs = new Map<string, { source: string; target: string }>();
  const addPair = (sourceId: string, targetId: string) => {
    if (sourceId === targetId) return;
    pairs.set(`${sourceId}->${targetId}`, {
      source: sourceId,
      target: targetId,
    });
  };
  for (const stage of stages) {
    const policy = stateById.get(stage.id);
    if (policy === undefined) continue;
    for (const state of policy.allowed_from) {
      const sourceId = idByState.get(state);
      if (sourceId !== undefined) addPair(sourceId, stage.id);
    }
    for (const state of policy.allowed_to) {
      const targetId = idByState.get(state);
      if (targetId !== undefined) addPair(stage.id, targetId);
    }
  }

  const edgeBetween = (
    source: StageGraphNode,
    target: StageGraphNode,
  ): StageGraphEdge => {
    const fromIndex = indexById.get(source.id) ?? 0;
    const toIndex = indexById.get(target.id) ?? 0;
    const handles = stageHandles(fromIndex, toIndex, nodes.length);
    return {
      id: `flow_${source.id}_${target.id}`,
      source: source.id,
      target: target.id,
      source_handle: handles.source,
      target_handle: handles.target,
      label: handles.direction === "step" ? "next" : "",
      direction: handles.direction,
    };
  };

  if (pairs.size === 0) {
    // A board whose lanes declare no transitions still gets its sequence drawn:
    // the order is the only thing it has said.
    const sequence: StageGraphEdge[] = [];
    for (let index = 1; index < nodes.length; index += 1) {
      const source = nodes[index - 1];
      const target = nodes[index];
      if (source === undefined || target === undefined) continue;
      sequence.push(edgeBetween(source, target));
    }
    return { nodes, edges: sequence };
  }

  const edges: StageGraphEdge[] = [];
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const pair of pairs.values()) {
    const source = byId.get(pair.source);
    const target = byId.get(pair.target);
    if (source === undefined || target === undefined) continue;
    edges.push(edgeBetween(source, target));
  }
  return { nodes, edges };
}
