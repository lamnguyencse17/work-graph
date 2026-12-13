import {
  edgeSchema,
  workNodeSchema,
  runSchema,
  type Edge,
  type EdgeType,
  type WorkNode,
  type Run,
  type RunStatus,
} from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import {
  findDependents,
  findDescendants,
  planInvalidation,
} from "../src/descendants";
import type { GraphArtifact, GraphSnapshot } from "../src/types";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-28T10:00:00.000Z";

function makeNode(id: string, lastRunId: number | null = null): WorkNode {
  return workNodeSchema.parse({
    id,
    board_id: "b_01",
    title: id,
    workflow_state: "todo",
    kind: "work",
    stage_node_id: "c_01",
    retry_policy: {},
    priority: 1,
    last_run_id: lastRunId,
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

function makeRun(id: number, nodeId: string, status: RunStatus): Run {
  return runSchema.parse({
    id,
    node_id: nodeId,
    platform: "hermes",
    model: "hermes-large",
    executor_profile_id: "pp_01",
    policy_version: 1,
    role: "worker",
    status,
    attempt: 1,
    retryability: "not_applicable",
    workspace_id: status === "queued" ? null : "w_01",
    started_at: status === "queued" ? null : CREATED_AT,
    ended_at: status === "completed" ? CREATED_AT : null,
    created_at: CREATED_AT,
  });
}

function makeArtifact(
  id: string,
  nodeId: string,
  runId: number,
  available = true,
): GraphArtifact {
  return {
    id,
    node_id: ids.nodeId(nodeId),
    run_id: ids.runId(runId),
    available,
  };
}

function makeSnapshot(
  nodes: readonly WorkNode[],
  edges: readonly Edge[],
  runs: readonly Run[],
  overrides: Partial<GraphSnapshot> = {},
): GraphSnapshot {
  return {
    nodes,
    edges,
    columns: [],
    runs,
    interactions: [],
    artifacts: [],
    workspaces: [],
    executor_resolutions: new Map(),
    reviewer_resolutions: new Map(),
    can_create_workspace: true,
    ...overrides,
  };
}

describe("findDescendants", () => {
  it("returns sorted, deduplicated transitive descendants", () => {
    const nodes = [
      makeNode("n_a"),
      makeNode("n_b"),
      makeNode("n_c"),
      makeNode("n_d"),
    ];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_ac", "n_a", "n_c"),
      makeEdge("e_bd", "n_b", "n_d"),
      makeEdge("e_cd", "n_c", "n_d"),
    ];

    expect(findDescendants(nodes, edges, ["n_a"])).toEqual([
      "n_b",
      "n_c",
      "n_d",
    ]);
  });

  it("excludes every supplied root", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];

    expect(findDescendants(nodes, edges, ["n_a", "n_b"])).toEqual(["n_c"]);
  });

  it("traverses non-required edges by default", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "decomposes", false),
      makeEdge("e_bc", "n_b", "n_c", "relates", false),
    ];

    expect(findDescendants(nodes, edges, ["n_a"])).toEqual(["n_b", "n_c"]);
  });

  it("restricts traversal to required edges when requiredOnly is true", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "decomposes", true),
      makeEdge("e_bc", "n_b", "n_c", "decomposes", false),
    ];

    expect(
      findDescendants(nodes, edges, ["n_a"], { requiredOnly: true }),
    ).toEqual(["n_b"]);
  });

  it("ignores informational edges even in a raw invalid required snapshot", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "blocks"),
      { ...makeEdge("e_bc", "n_b", "n_c", "relates", false), required: true },
    ];

    expect(
      findDescendants(nodes, edges, ["n_a"], { requiredOnly: true }),
    ).toEqual(["n_b"]);
  });

  it("terminates on a cycle without returning the root", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_ba", "n_b", "n_a"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];

    expect(findDescendants(nodes, edges, ["n_a"])).toEqual(["n_b", "n_c"]);
  });

  it("returns an empty list for an unknown root", () => {
    const nodes = [makeNode("n_b")];
    const edges = [makeEdge("e_xb", "n_missing", "n_b")];

    expect(findDescendants(nodes, edges, ["n_missing"])).toEqual([]);
  });
});

describe("findDependents", () => {
  it("reverses required decomposition so a reopened child invalidates its parent", () => {
    const nodes = [
      makeNode("n_child"),
      makeNode("n_parent"),
      makeNode("n_other"),
    ];
    const edges = [
      makeEdge("e_parent_child", "n_parent", "n_child", "decomposes"),
      makeEdge("e_other_child", "n_other", "n_child", "decomposes", false),
    ];

    expect(findDependents(nodes, edges, ["n_child"])).toEqual(["n_parent"]);
  });

  it("follows blocking edges and returns sorted unique non-root dependents", () => {
    const nodes = [
      makeNode("n_root"),
      makeNode("n_a"),
      makeNode("n_b"),
      makeNode("n_c"),
      makeNode("n_d"),
    ];
    const edges = [
      makeEdge("e_root_b", "n_root", "n_b", "blocks"),
      makeEdge("e_root_c", "n_root", "n_c", "blocks"),
      makeEdge("e_b_d", "n_b", "n_d", "blocks"),
      makeEdge("e_root_a", "n_root", "n_a", "blocks"),
      makeEdge("e_a_d", "n_a", "n_d", "blocks"),
      makeEdge("e_root_b_duplicate", "n_root", "n_b", "blocks"),
      makeEdge("e_root_ignored", "n_root", "n_d", "relates", false),
    ];

    expect(findDependents(nodes, edges, ["n_root", "n_a"])).toEqual([
      "n_b",
      "n_c",
      "n_d",
    ]);
  });

  it("returns no dependents for an unknown root", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b")];
    const edges = [makeEdge("e_ab", "n_a", "n_b")];

    expect(findDependents(nodes, edges, ["n_missing"])).toEqual([]);
  });
});

describe("planInvalidation", () => {
  it("includes the root and descendants in topological order", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];
    const snapshot = makeSnapshot(nodes, edges, []);

    expect(planInvalidation(snapshot, "n_a", "reopened")).toEqual({
      root_node_id: "n_a",
      reason: "reopened",
      node_ids: ["n_a", "n_b", "n_c"],
      active_run_ids: [],
      artifact_ids_to_revoke: [],
    });
  });

  it("breaks topological ties lexicographically", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ac", "n_a", "n_c"),
      makeEdge("e_ab", "n_a", "n_b"),
    ];
    const snapshot = makeSnapshot(nodes, edges, []);

    expect(planInvalidation(snapshot, "n_a", "reopened").node_ids).toEqual([
      "n_a",
      "n_b",
      "n_c",
    ]);
  });

  it("does not invalidate a required child when its parent is reopened", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b", "decomposes", true),
      makeEdge("e_bc", "n_b", "n_c", "decomposes", false),
    ];
    const snapshot = makeSnapshot(nodes, edges, []);

    expect(planInvalidation(snapshot, "n_a", "reopened").node_ids).toEqual([
      "n_a",
    ]);
  });

  it("includes active run ids for affected nodes only", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b"), makeNode("n_c")];
    const edges = [
      makeEdge("e_ab", "n_a", "n_b"),
      makeEdge("e_bc", "n_b", "n_c"),
    ];
    const runs = [
      makeRun(1, "n_b", "running"),
      makeRun(2, "n_c", "waiting_approval"),
      makeRun(3, "n_b", "completed"),
      makeRun(4, "n_a", "queued"),
      makeRun(5, "n_other", "running"),
    ];
    const snapshot = makeSnapshot(nodes, edges, runs);

    expect(
      planInvalidation(snapshot, "n_a", "reopened").active_run_ids,
    ).toEqual([1, 2]);
  });

  it("returns only the unknown root with no active runs", () => {
    const nodes = [makeNode("n_a")];
    const snapshot = makeSnapshot(
      nodes,
      [],
      [makeRun(9, "n_missing", "running")],
    );

    expect(planInvalidation(snapshot, "n_missing", "reopened")).toEqual({
      root_node_id: "n_missing",
      reason: "reopened",
      node_ids: ["n_missing"],
      active_run_ids: [],
      artifact_ids_to_revoke: [],
    });
  });

  it("invalidates the parent when a required child is reopened", () => {
    const nodes = [makeNode("n_child"), makeNode("n_parent")];
    const edges = [
      makeEdge("e_parent_child", "n_parent", "n_child", "decomposes"),
    ];
    const snapshot = makeSnapshot(nodes, edges, []);

    expect(planInvalidation(snapshot, "n_child", "reopened")).toEqual({
      root_node_id: "n_child",
      reason: "reopened",
      node_ids: ["n_child", "n_parent"],
      active_run_ids: [],
      artifact_ids_to_revoke: [],
    });
  });

  it("does not propagate along a raw invalid required informational edge", () => {
    const nodes = [makeNode("n_a"), makeNode("n_b")];
    const edges = [
      { ...makeEdge("e_ab", "n_a", "n_b", "informs", false), required: true },
    ];
    const snapshot = makeSnapshot(nodes, edges, []);

    expect(planInvalidation(snapshot, "n_a", "reopened").node_ids).toEqual([
      "n_a",
    ]);
  });

  it("revokes sorted unique available artifacts from each affected last run", () => {
    const nodes = [
      makeNode("n_child", 10),
      makeNode("n_parent", 20),
      makeNode("n_other", 30),
    ];
    const edges = [
      makeEdge("e_parent_child", "n_parent", "n_child", "decomposes"),
    ];
    const artifacts = [
      makeArtifact("art_z_parent", "n_parent", 20),
      makeArtifact("art_a_parent_old", "n_parent", 19),
      makeArtifact("art_b_parent_unavailable", "n_parent", 20, false),
      makeArtifact("art_c_other", "n_other", 30),
      makeArtifact("art_y_parent", "n_parent", 20),
      makeArtifact("art_y_parent", "n_parent", 20),
      makeArtifact("art_root", "n_child", 10),
    ];
    const snapshot = makeSnapshot(nodes, edges, [], { artifacts });

    expect(
      planInvalidation(snapshot, "n_child", "reopened").artifact_ids_to_revoke,
    ).toEqual(["art_root", "art_y_parent", "art_z_parent"]);
  });

  it("includes an active run owned by an affected parent", () => {
    const nodes = [
      makeNode("n_child"),
      makeNode("n_parent"),
      makeNode("n_other"),
    ];
    const edges = [
      makeEdge("e_parent_child", "n_parent", "n_child", "decomposes"),
    ];
    const runs = [
      makeRun(9, "n_parent", "running"),
      makeRun(3, "n_parent", "completed"),
      makeRun(1, "n_other", "running"),
      makeRun(4, "n_child", "queued"),
    ];
    const snapshot = makeSnapshot(nodes, edges, runs);

    expect(
      planInvalidation(snapshot, "n_child", "reopened").active_run_ids,
    ).toEqual([9]);
  });

  it("orders the direction-aware graph deterministically with the root first", () => {
    const nodes = [
      makeNode("n_alpha"),
      makeNode("n_reviewer"),
      makeNode("n_root"),
      makeNode("n_producer"),
      makeNode("n_parent"),
      makeNode("n_beta"),
    ];
    const edges = [
      makeEdge("e_reviewer_alpha", "n_reviewer", "n_alpha", "blocks"),
      makeEdge("e_parent_root", "n_parent", "n_root", "decomposes"),
      makeEdge("e_parent_beta", "n_parent", "n_beta", "blocks"),
      makeEdge("e_producer_reviewer", "n_producer", "n_reviewer", "blocks"),
      makeEdge("e_parent_producer", "n_parent", "n_producer", "blocks"),
    ];
    const snapshot = makeSnapshot(nodes, edges, []);

    expect(planInvalidation(snapshot, "n_root", "reopened").node_ids).toEqual([
      "n_root",
      "n_parent",
      "n_beta",
      "n_producer",
      "n_reviewer",
      "n_alpha",
    ]);
  });
});
