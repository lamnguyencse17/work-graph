import { describe, expect, it } from "vitest";
import type { Edge, Run, StageNode, WorkNode } from "@work-graph/contracts";
import {
  buildDependencyGraph,
  dependencyInput,
  edgeStrokeClass,
} from "../src/lib/dependency-graph";

function stage(id: string, order: number): StageNode {
  return { id, title: `Stage ${order + 1}`, order } as unknown as StageNode;
}

function task(id: string, stageId: string | null, order = 0): WorkNode {
  return {
    id,
    title: `Task ${id}`,
    stage_node_id: stageId,
    order,
    workflow_state: "todo",
  } as unknown as WorkNode;
}

function edge(
  id: string,
  source: string,
  target: string,
  extra: Partial<Edge> = {},
): Edge {
  return {
    id,
    source_node_id: source,
    target_node_id: target,
    type: "blocks",
    label: null,
    ...extra,
  } as unknown as Edge;
}

describe("buildDependencyGraph", () => {
  it("draws a task edge between two tasks and keeps the stage transition out", () => {
    const drawn = buildDependencyGraph({
      stageNodes: [stage("s_1", 0), stage("s_2", 1)],
      workNodes: [task("a", "s_1"), task("b", "s_2")],
      edges: [edge("e_1", "a", "b"), edge("e_2", "s_1", "s_2")],
    });

    // A stage transition has stage endpoints, so the dependency layer holds only
    // the task edge; drawing the other would claim that a task depends on a task.
    expect(drawn.edges.map((item) => item.id)).toEqual(["e_1"]);
    expect(drawn.edges[0]).toMatchObject({ source: "a", target: "b" });
  });

  it("places tasks in their stage's column, unscheduled tasks last", () => {
    const drawn = buildDependencyGraph({
      stageNodes: [stage("s_1", 0), stage("s_2", 1)],
      workNodes: [
        task("loose", null),
        task("second", "s_2"),
        task("first", "s_1"),
      ],
      edges: [],
    });

    expect(drawn.nodes.map((node) => node.id)).toEqual([
      "first",
      "second",
      "loose",
    ]);
    expect(drawn.nodes.map((node) => node.column)).toEqual([0, 1, 2]);
    expect(drawn.nodes[2]?.stage_title).toBe("Unscheduled");
    // Distinct positions: two tasks sharing a point would stack invisibly.
    expect(new Set(drawn.nodes.map((node) => `${node.x},${node.y}`)).size).toBe(
      drawn.nodes.length,
    );
  });
});

describe("dependencyInput", () => {
  it("builds the inspector's payload from a drawn connection", () => {
    expect(
      dependencyInput("b_1", { source: "a", target: "b" }, "informs"),
    ).toEqual({
      board_id: "b_1",
      source_node_id: "a",
      target_node_id: "b",
      type: "informs",
      required: true,
    });
  });

  it("refuses a connection that names no end or names the same task twice", () => {
    expect(
      dependencyInput("b_1", { source: "a", target: null }, "blocks"),
    ).toBeNull();
    expect(
      dependencyInput("b_1", { source: "a", target: "a" }, "blocks"),
    ).toBeNull();
    expect(
      dependencyInput(null, { source: "a", target: "b" }, "blocks"),
    ).toBeNull();
  });
});

describe("what the dependency layer says about its cards", () => {
  it("badges a card with its newest run, not its first", () => {
    const drawn = buildDependencyGraph({
      stageNodes: [stage("s_1", 0)],
      workNodes: [task("a", "s_1"), task("b", "s_1")],
      edges: [],
      runs: [
        { id: 4, node_id: "a", status: "failed" },
        { id: 5, node_id: "a", status: "running" },
        { id: 6, node_id: "b", status: "waiting_input" },
      ] as unknown as Run[],
    });

    expect(drawn.nodes.map((node) => node.badge)).toEqual([
      "active",
      "waiting",
    ]);
  });

  it("says nothing about a card that never ran", () => {
    const drawn = buildDependencyGraph({
      stageNodes: [stage("s_1", 0)],
      workNodes: [task("a", "s_1")],
      edges: [],
      runs: [],
    });

    expect(drawn.nodes[0]?.badge).toBeNull();
  });

  it("keeps each edge's type, so the stroke can say what the relation is", () => {
    const drawn = buildDependencyGraph({
      stageNodes: [stage("s_1", 0)],
      workNodes: [task("a", "s_1"), task("b", "s_1")],
      edges: [
        edge("e_1", "a", "b", { type: "blocks" }),
        edge("e_2", "b", "a", { type: "informs" }),
      ],
    });

    expect(drawn.edges.map((item) => item.type)).toEqual(["blocks", "informs"]);
    expect(edgeStrokeClass("blocks")).toBe(
      "dependency-edge dependency-edge-required",
    );
    expect(edgeStrokeClass("informs")).toBe(
      "dependency-edge dependency-edge-informs",
    );
  });
});
