import {
  edgeSchema,
  workNodeSchema,
  type Edge,
  type EdgeType,
  type WorkNode,
} from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import { BlockingCycleError, computeCriticalPath } from "../src/critical-path";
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

function captureBlockingCycleError(run: () => void): BlockingCycleError {
  try {
    run();
  } catch (error) {
    if (error instanceof BlockingCycleError) {
      return error;
    }

    throw error;
  }

  throw new Error("expected BlockingCycleError");
}

describe("computeCriticalPath", () => {
  it("returns an empty path for an empty graph", () => {
    expect(computeCriticalPath([], [])).toEqual({
      node_ids: [],
      total_weight: 0,
    });
  });

  it("returns a lone node with its default weight", () => {
    expect(computeCriticalPath([makeNode("n_a")], [])).toEqual({
      node_ids: ["n_a"],
      total_weight: 1,
    });
  });

  it("sums default weights along the longest chain", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];

    expect(computeCriticalPath(nodes, edges)).toEqual({
      node_ids: ["n_a", "n_b", "n_c"],
      total_weight: 3,
    });
  });

  it("uses supplied node weights and defaults missing ones to one", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];
    const weights = new Map([
      ["n_a", 5],
      ["n_b", 10],
    ]);

    expect(computeCriticalPath(nodes, edges, weights)).toEqual({
      node_ids: ["n_a", "n_b", "n_c"],
      total_weight: 16,
    });
  });

  it("selects the longest path across disconnected components", () => {
    const nodes = [
      makeNode("n_a"),
      makeNode("n_b"),
      makeNode("n_c"),
      makeNode("n_d"),
      makeNode("n_e"),
    ];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_cd", "n_c", "n_d"),
      makeEdge("e_de", "n_d", "n_e"),
    ];

    expect(computeCriticalPath(nodes, edges)).toEqual({
      node_ids: ["n_c", "n_d", "n_e"],
      total_weight: 3,
    });
  });

  it("breaks equal-weight ties lexicographically by node-id sequence", () => {
    const nodes = [
      makeNode("n_d"),
      makeNode("n_c"),
      makeNode("n_b"),
      makeNode("n_a"),
    ];
    const edges = [
      makeEdge("e_cd", "n_c", "n_d"),
      makeEdge("e_ab", "n_a", "n_b"),
    ];

    expect(computeCriticalPath(nodes, edges)).toEqual({
      node_ids: ["n_a", "n_b"],
      total_weight: 2,
    });
  });

  it("selects the higher-weight predecessor at a fan-in", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ac", "n_a", "n_c"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];
    const weights = new Map([
      ["n_a", 5],
      ["n_b", 1],
      ["n_c", 2],
    ]);

    expect(computeCriticalPath(nodes, edges, weights)).toEqual({
      node_ids: ["n_a", "n_c"],
      total_weight: 7,
    });
  });

  it("ignores non-blocking edges", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_bc", "n_b", "n_c", "follows", false),
    ];

    expect(computeCriticalPath(nodes, edges)).toEqual({
      node_ids: ["n_a", "n_b"],
      total_weight: 2,
    });
  });

  it("includes every blocking edge type in the path", () => {
    const nodes = [
      makeNode("n_a"),
      makeNode("n_b"),
      makeNode("n_c"),
      makeNode("n_d"),
    ];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "blocks"),
      makeEdge("e_bc", "n_b", "n_c", "decomposes"),
      makeEdge("e_cd", "n_c", "n_d", "decomposes"),
    ];

    expect(computeCriticalPath(nodes, edges)).toEqual({
      node_ids: ["n_a", "n_b", "n_c", "n_d"],
      total_weight: 4,
    });
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects invalid node weight %s",
    (weight) => {
      expect(() =>
        computeCriticalPath([makeNode("n_a")], [], new Map([["n_a", weight]])),
      ).toThrow(RangeError);
    },
  );

  it("uses the full predecessor path to break a fan-in tie", () => {
    const nodes = [
      makeNode("n_a"),
      makeNode("n_b"),
      makeNode("n_c"),
      makeNode("n_d"),
      makeNode("n_z"),
    ];
    const edges = [
      makeEdge("e_az", "n_a", "n_z", "blocks"),
      makeEdge("e_zd", "n_z", "n_d", "blocks"),
      makeEdge("e_ab", "n_a", "n_b", "blocks"),
      makeEdge("e_bc", "n_b", "n_c", "decomposes"),
      makeEdge("e_cd", "n_c", "n_d", "decomposes"),
    ];
    const weights = new Map([
      ["n_a", 0],
      ["n_b", 0],
      ["n_c", 0],
      ["n_d", 1],
      ["n_z", 0],
    ]);

    expect(computeCriticalPath(nodes, edges, weights)).toEqual({
      node_ids: ["n_a", "n_b", "n_c", "n_d"],
      total_weight: 1,
    });
  });

  it("compares appended node ids when one predecessor path is a prefix", () => {
    const nodes = [
      makeNode("n_a"),
      makeNode("n_b"),
      makeNode("n_c"),
      makeNode("n_z"),
    ];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "blocks"),
      makeEdge("e_bz", "n_b", "n_z", "blocks"),
      makeEdge("e_bc", "n_b", "n_c", "blocks"),
      makeEdge("e_cz", "n_c", "n_z", "decomposes"),
    ];
    const weights = new Map([
      ["n_a", 0],
      ["n_b", 0],
      ["n_c", 0],
      ["n_z", 1],
    ]);

    expect(computeCriticalPath(nodes, edges, weights)).toEqual({
      node_ids: ["n_a", "n_b", "n_c", "n_z"],
      total_weight: 1,
    });
  });

  it("prefers a predecessor path when the appended node sorts first", () => {
    const nodes = [
      makeNode("n_a"),
      makeNode("n_b"),
      makeNode("n_c"),
      makeNode("n_az"),
    ];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_baz", "n_b", "n_az"),
      makeEdge("e_bc", "n_b", "n_c"),
      makeEdge("e_caz", "n_c", "n_az"),
    ];
    const weights = new Map([
      ["n_a", 0],
      ["n_b", 0],
      ["n_c", 0],
      ["n_az", 1],
    ]);

    expect(computeCriticalPath(nodes, edges, weights)).toEqual({
      node_ids: ["n_a", "n_b", "n_az"],
      total_weight: 1,
    });
  });

  it("prefers the shorter path when equal-weight node paths are prefixes", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];
    const weights = new Map([
      ["n_a", 1],
      ["n_b", 1],
      ["n_c", 0],
    ]);

    expect(computeCriticalPath(nodes, edges, weights)).toEqual({
      node_ids: ["n_a", "n_b"],
      total_weight: 2,
    });
  });

  it("uses the root id to break ties between deep disconnected paths", () => {
    const leftIds = ["n_a", "n_z1", "n_z2", "n_z3", "n_z4"];
    const rightIds = ["n_z", "n_b1", "n_b2", "n_b3", "n_b4"];
    const nodes = [...leftIds, ...rightIds].map(makeNode);
    const edges: Edge[] = [];

    for (const ids of [leftIds, rightIds]) {
      for (let index = 1; index < ids.length; index += 1) {
        edges.push(
          makeEdge(
            `e_${ids[index - 1]}_${ids[index]}`,
            ids[index - 1] as string,
            ids[index] as string,
          ),
        );
      }
    }

    expect(computeCriticalPath(nodes, edges)).toEqual({
      node_ids: leftIds,
      total_weight: leftIds.length,
    });
  });

  it("keeps the lexical winner across long parallel chains and repeated fan-in ties", () => {
    const prefixLength = 512;
    const chainLength = 1024;
    const sharedIds = Array.from(
      { length: prefixLength },
      (_, index) => `shared_${index.toString().padStart(4, "0")}`,
    );
    const leftIds = Array.from(
      { length: chainLength },
      (_, index) => `left_${index.toString().padStart(4, "0")}`,
    );
    const rightIds = Array.from(
      { length: chainLength },
      (_, index) => `right_${index.toString().padStart(4, "0")}`,
    );
    const joinIds = Array.from(
      { length: chainLength },
      (_, index) => `join_${index.toString().padStart(4, "0")}`,
    );
    const nodes = [...sharedIds, ...leftIds, ...rightIds, ...joinIds].map(
      makeNode,
    );
    const edges: Edge[] = [];

    for (let index = 1; index < sharedIds.length; index += 1) {
      edges.push(
        makeEdge(
          `e_shared_${index}`,
          sharedIds[index - 1] as string,
          sharedIds[index] as string,
        ),
      );
    }

    const sharedLast = sharedIds[sharedIds.length - 1] as string;
    edges.push(makeEdge("e_left_0", sharedLast, leftIds[0] as string));
    edges.push(makeEdge("e_right_0", sharedLast, rightIds[0] as string));

    for (let index = 1; index < chainLength; index += 1) {
      edges.push(
        makeEdge(
          `e_left_${index}`,
          leftIds[index - 1] as string,
          leftIds[index] as string,
        ),
        makeEdge(
          `e_right_${index}`,
          rightIds[index - 1] as string,
          rightIds[index] as string,
        ),
      );
    }

    for (let index = 0; index < chainLength; index += 1) {
      edges.push(
        makeEdge(
          `e_left_join_${index}`,
          leftIds[index] as string,
          joinIds[index] as string,
        ),
        makeEdge(
          `e_right_join_${index}`,
          rightIds[index] as string,
          joinIds[index] as string,
        ),
      );
    }

    expect(computeCriticalPath(nodes.reverse(), edges.reverse())).toEqual({
      node_ids: [...sharedIds, ...leftIds, joinIds[chainLength - 1]],
      total_weight: prefixLength + chainLength + 1,
    });
  });

  it("throws BlockingCycleError for a blocking cycle", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_ba", "n_b", "n_a"),
    ];

    const error = captureBlockingCycleError(() =>
      computeCriticalPath(nodes, edges),
    );

    expect(error.name).toBe("BlockingCycleError");
    expect(error.cycles).toEqual([
      { node_ids: ["n_a", "n_b"], edge_ids: ["e_ab", "e_ba"] },
    ]);
  });

  it("throws BlockingCycleError for a self-loop", () => {
    const error = captureBlockingCycleError(() =>
      computeCriticalPath([makeNode("n_a")], [makeSelfLoop("e_loop", "n_a")]),
    );

    expect(error.cycles).toEqual([{ node_ids: ["n_a"], edge_ids: ["e_loop"] }]);
  });
});
