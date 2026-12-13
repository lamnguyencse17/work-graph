import {
  columnSchema,
  edgeSchema,
  interactionSchema,
  workNodeSchema,
  runSchema,
  type Edge,
  type EdgeType,
  type WorkNode,
} from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import { buildAdjacency, topologicalOrder } from "../src/adjacency";
import { buildGraphIndex } from "../src/index";
import { MinHeap, compareIdSequences, compareStrings } from "../src/order";
import {
  isBlockingEdge,
  isInvalidatingEdge,
  isReadinessGateEdge,
} from "../src/policy";
import type { GraphSnapshot } from "../src/types";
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
  type: EdgeType,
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

function makeSnapshot(
  nodes: WorkNode[],
  edges: Edge[],
  overrides: Partial<GraphSnapshot> = {},
): GraphSnapshot {
  return {
    nodes,
    edges,
    columns: [],
    runs: [],
    interactions: [],
    artifacts: [],
    workspaces: [],
    executor_resolutions: new Map(),
    reviewer_resolutions: new Map(),
    can_create_workspace: true,
    ...overrides,
  };
}

function makeColumn(id: string) {
  return columnSchema.parse({
    id,
    board_id: "b_01",
    order: 0,
    name: id,
    guide_markdown: "Guide",
    workflow_state: "todo",
    policy: {},
    retry_policy: {},
    policy_version: 1,
  });
}

function makeRun(id: number, nodeId: string) {
  return runSchema.parse({
    id,
    node_id: nodeId,
    platform: "hermes",
    model: "hermes-large",
    executor_profile_id: "pp_01",
    policy_version: 1,
    role: "worker",
    status: "running",
    attempt: 1,
    retryability: "not_applicable",
    workspace_id: "w_01",
    started_at: CREATED_AT,
    created_at: CREATED_AT,
  });
}

function makeInteraction(id: string, nodeId: string) {
  return interactionSchema.parse({
    id,
    node_id: nodeId,
    run_id: 1,
    type: "question",
    status: "waiting",
    request: {
      title: "Question",
      prompt: "Choose an option",
      options: [],
      context: {},
    },
    created_at: CREATED_AT,
  });
}

const POLICY_CASES: ReadonlyArray<{
  type: EdgeType;
  required: boolean;
  blocking: boolean;
  readiness: boolean;
}> = [
  { type: "blocks", required: true, blocking: true, readiness: true },
  { type: "decomposes", required: true, blocking: true, readiness: false },
  { type: "decomposes", required: false, blocking: false, readiness: false },
  { type: "informs", required: false, blocking: false, readiness: false },
  { type: "follows", required: false, blocking: false, readiness: false },
  { type: "relates", required: false, blocking: false, readiness: false },
];

describe("graph edge policy", () => {
  it.each(POLICY_CASES)(
    "classifies $type edges with required=$required",
    ({ type, required, blocking, readiness }) => {
      const edge = makeEdge("e_1", "n_a", "n_b", type, required);

      expect(isBlockingEdge(edge)).toBe(blocking);
      expect(isReadinessGateEdge(edge)).toBe(readiness);
      expect(isInvalidatingEdge(edge)).toBe(blocking);
    },
  );
});

describe("graph ordering", () => {
  it("compares strings and id sequences by code unit", () => {
    expect(compareStrings("n_10", "n_2")).toBe(-1);
    expect(compareIdSequences(["n_a"], ["n_a", "n_b"])).toBe(-1);
  });

  it("pops heap values in deterministic order", () => {
    const heap = new MinHeap(compareStrings);
    heap.push("n_c");
    heap.push("n_a");

    expect(heap.size).toBe(2);
    expect(heap.pop()).toBe("n_a");

    heap.push("n_b");
    expect(heap.pop()).toBe("n_b");
    expect(heap.pop()).toBe("n_c");
    expect(heap.pop()).toBeUndefined();
  });
});

describe("graph adjacency", () => {
  it("sorts and deduplicates targets while ignoring missing endpoints", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_1", "n_a", "n_c", "blocks"),
      makeEdge("e_2", "n_a", "n_b", "blocks"),
      makeEdge("e_3", "n_a", "n_b", "blocks"),
      makeEdge("e_4", "n_missing", "n_b", "blocks"),
    ];

    const adjacency = buildAdjacency(nodes, edges, isBlockingEdge);

    expect(adjacency.get("n_a")).toEqual(["n_b", "n_c"]);
    expect(adjacency.has("n_missing")).toBe(false);
  });

  it("orders topologically and appends cycle leftovers deterministically", () => {
    const adjacency = new Map<string, readonly string[]>([
      ["n_a", ["n_b"]],
      ["n_b", ["n_a"]],
      ["n_c", []],
    ]);

    expect(topologicalOrder(adjacency, { onCycle: "append" })).toEqual([
      "n_c",
      "n_a",
      "n_b",
    ]);
    expect(() => topologicalOrder(adjacency, { onCycle: "throw" })).toThrow(
      /cycle/i,
    );
  });

  it("chooses the smallest available node during topological ordering", () => {
    const adjacency = new Map<string, readonly string[]>([
      ["n_c", []],
      ["n_a", ["n_c"]],
      ["n_b", []],
    ]);

    expect(topologicalOrder(adjacency, { onCycle: "throw" })).toEqual([
      "n_a",
      "n_b",
      "n_c",
    ]);
  });
});

describe("graph index", () => {
  it("indexes nodes and computes cyclic node ids once", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "blocks"),
      makeEdge("e_ba", "n_b", "n_a", "blocks"),
      makeEdge("e_bc", "n_b", "n_c", "blocks"),
    ];

    const index = buildGraphIndex(makeSnapshot(nodes, edges));

    expect(index.nodes_by_id.get("n_a")?.id).toBe("n_a");
    expect(
      index.incoming_gate_edges.get("n_c")?.map((edge) => edge.id),
    ).toEqual(["e_bc"]);
    expect([...index.cyclic_node_ids]).toEqual(["n_a", "n_b"]);
  });

  it("indexes snapshot lookups and includes only incoming readiness gates", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b")];
    const edges = [
      makeEdge("e_reviews", "n_b", "n_a", "blocks"),
      makeEdge("e_decomposes", "n_b", "n_a", "decomposes"),
      makeEdge("e_optional", "n_b", "n_a", "decomposes", false),
      makeEdge("e_blocks", "n_b", "n_a", "blocks"),
      makeEdge("e_external", "n_missing", "n_a", "decomposes"),
      makeEdge("e_dangling", "n_a", "n_missing", "blocks"),
    ];
    const snapshot = makeSnapshot(nodes, edges, {
      columns: [makeColumn("c_02"), makeColumn("c_01")],
      runs: [makeRun(9, "n_a"), makeRun(2, "n_a")],
      interactions: [
        makeInteraction("i_09", "n_a"),
        makeInteraction("i_02", "n_a"),
      ],
      workspaces: [
        { id: "w_02", node_id: ids.nodeId("n_b"), available: true },
        { id: "w_01", node_id: ids.nodeId("n_a"), available: false },
      ],
    });

    const index = buildGraphIndex(snapshot);

    expect(index.columns_by_id.get("c_01")?.id).toBe("c_01");
    expect(index.workspaces_by_id.get("w_02")?.available).toBe(true);
    expect(index.runs_by_node.get("n_a")?.map((run) => run.id)).toEqual([2, 9]);
    expect(
      index.interactions_by_node
        .get("n_a")
        ?.map((interaction) => interaction.id),
    ).toEqual(["i_02", "i_09"]);
    expect(
      index.incoming_gate_edges.get("n_a")?.map((edge) => edge.id),
    ).toEqual(["e_blocks", "e_reviews"]);
    expect(index.incoming_gate_edges.get("n_b")).toEqual([]);
    expect(index.incoming_gate_edges.has("n_missing")).toBe(false);
    expect(index.cyclic_node_ids).toEqual([]);
  });
});
