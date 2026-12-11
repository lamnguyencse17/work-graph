import { describe, expect, it } from "vitest";
import type { Edge } from "@work-graph/contracts";
import { dependencyCountLine, partitionEdges } from "../src/lib/edge-summary";

function edge(
  id: string,
  source: string,
  target: string,
  type: Edge["type"] = "blocks",
): Edge {
  return {
    id,
    board_id: "b_1",
    source_node_id: source,
    target_node_id: target,
    type,
    required: true,
    created_at: "2026-01-01T00:00:00.000Z",
  } as Edge;
}

const edges = [
  edge("e_1", "w_1", "w_2"),
  edge("e_2", "w_3", "w_1", "informs"),
  edge("e_3", "w_2", "w_3"),
];

describe("partitionEdges", () => {
  it("splits one node's edges by the direction they leave it in", () => {
    const { outgoing, incoming } = partitionEdges("w_1", edges);

    expect(outgoing.map((item) => item.id)).toEqual(["e_1"]);
    expect(incoming.map((item) => item.id)).toEqual(["e_2"]);
  });

  it("keeps a node out of edges it has nothing to do with", () => {
    const { outgoing, incoming } = partitionEdges("w_9", edges);

    expect(outgoing).toEqual([]);
    expect(incoming).toEqual([]);
  });
});

describe("dependencyCountLine", () => {
  it("counts each direction the node has, and stays silent when it has none", () => {
    expect(dependencyCountLine(2, 1)).toBe("2 outgoing · 1 incoming");
    expect(dependencyCountLine(1, 0)).toBe("1 outgoing");
    expect(dependencyCountLine(0, 0)).toBeNull();
  });
});
