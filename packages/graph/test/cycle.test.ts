import {
  edgeSchema,
  workNodeSchema,
  type Edge,
  type EdgeType,
  type WorkNode,
} from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import { findBlockingCycles } from "../src/cycle";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-28T10:00:00.000Z";

function makeNode(id: string): WorkNode {
  return workNodeSchema.parse({
    id,
    board_id: "b_01",
    title: id,
    workflow_state: "todo",
    kind: "work",
    stage_node_id: "c_01",
    retry_policy: {},
    priority: 1,
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  });
}

function makeEdge(
  id: string,
  source: string,
  target: string,
  type: EdgeType = "blocks",
  required = true,
): Edge {
  return edgeSchema.parse({
    id,
    board_id: "b_01",
    source_node_id: source,
    target_node_id: target,
    type,
    required,
    created_at: CREATED_AT,
  });
}

function makeSelfLoop(id: string, nodeId: string): Edge {
  const placeholder = makeEdge(id, nodeId, "n_placeholder");
  return { ...placeholder, target_node_id: ids.nodeId(nodeId) };
}

describe("findBlockingCycles", () => {
  it("returns no cycles for an acyclic graph", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([]);
  });

  it("reports a two-node cycle with sorted node and edge ids", () => {
    const nodes = [makeNode("n_b"), makeNode("n_a")];
    const edges = [
      makeEdge("e_b", "n_b", "n_a"),
      makeEdge("e_a", "n_a", "n_b"),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([
      { node_ids: ["n_a", "n_b"], edge_ids: ["e_a", "e_b"] },
    ]);
  });

  it("reports a self-loop", () => {
    const nodes = [makeNode("n_a")];

    expect(findBlockingCycles(nodes, [makeSelfLoop("e_loop", "n_a")])).toEqual([
      { node_ids: ["n_a"], edge_ids: ["e_loop"] },
    ]);
  });

  it("ignores cycles made of non-blocking edge types", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "informs", false),
      makeEdge("e_ba", "n_b", "n_a", "informs", false),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([]);
  });

  it("detects a required decomposes cycle", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "decomposes"),
      makeEdge("e_ba", "n_b", "n_a", "decomposes"),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([
      { node_ids: ["n_a", "n_b"], edge_ids: ["e_ab", "e_ba"] },
    ]);
  });

  it("ignores optional decomposes cycles", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "decomposes", false),
      makeEdge("e_ba", "n_b", "n_a", "decomposes", false),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([]);
  });

  it("retains parallel blocking edge ids inside a cycle", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b")];
    const edges = [
      makeEdge("e_z", "n_a", "n_b", "blocks"),
      makeEdge("e_a", "n_a", "n_b", "blocks"),
      makeEdge("e_b", "n_b", "n_a", "blocks"),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([
      {
        node_ids: ["n_a", "n_b"],
        edge_ids: ["e_a", "e_b", "e_z"],
      },
    ]);
  });

  it("handles a deep acyclic chain without recursive stack overflow", () => {
    const nodes = Array.from({ length: 10_000 }, (_, index) =>
      makeNode(`n_${index.toString().padStart(5, "0")}`),
    );
    const edges = nodes
      .slice(1)
      .map((node, index) =>
        makeEdge(
          `e_${index.toString().padStart(5, "0")}`,
          nodes[index]?.id ?? "",
          node.id,
        ),
      );

    expect(findBlockingCycles(nodes, edges)).toEqual([]);
  });

  it("keeps edge collection linear for a long acyclic graph with singleton components", () => {
    const chainLength = 3_000;
    const isolatedNodeCount = 1_000;
    const nodes = Array.from(
      { length: chainLength + isolatedNodeCount },
      (_, index) => makeNode(`n_${index.toString().padStart(5, "0")}`),
    );
    let sourceNodeReads = 0;
    const edges = nodes.slice(1, chainLength).map((node, index) => {
      const edge = makeEdge(
        `e_${index.toString().padStart(5, "0")}`,
        nodes[index]?.id ?? "",
        node.id,
      );
      const sourceNodeId = edge.source_node_id;

      Object.defineProperty(edge, "source_node_id", {
        get() {
          sourceNodeReads += 1;
          return sourceNodeId;
        },
      });

      return edge;
    });

    expect(findBlockingCycles(nodes, edges)).toEqual([]);
    // Adjacency construction reads each source once; collection may read it once more.
    expect(sourceNodeReads).toBeLessThanOrEqual(edges.length * 2);
  });

  it("collapses a strongly connected component into one cycle", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_ba", "n_b", "n_a"),
      makeEdge("e_bc", "n_b", "n_c"),
      makeEdge("e_cb", "n_c", "n_b"),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([
      {
        node_ids: ["n_a", "n_b", "n_c"],
        edge_ids: ["e_ab", "e_ba", "e_bc", "e_cb"],
      },
    ]);
  });

  it("excludes required edges that leave the cycle", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_ba", "n_b", "n_a"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([
      { node_ids: ["n_a", "n_b"], edge_ids: ["e_ab", "e_ba"] },
    ]);
  });

  it("sorts multiple cycles lexicographically by node-id sequence", () => {
    const nodes = [
      makeNode("n_d"),
      makeNode("n_c"),
      makeNode("n_b"),
      makeNode("n_a"),
    ];
    const edges = [
      makeEdge("e_cd", "n_c", "n_d"),
      makeEdge("e_dc", "n_d", "n_c"),
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_ba", "n_b", "n_a"),
    ];

    expect(findBlockingCycles(nodes, edges)).toEqual([
      { node_ids: ["n_a", "n_b"], edge_ids: ["e_ab", "e_ba"] },
      { node_ids: ["n_c", "n_d"], edge_ids: ["e_cd", "e_dc"] },
    ]);
  });
});
