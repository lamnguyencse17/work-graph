import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  Column,
  Edge,
  Interaction,
  WorkNode,
  RetryPolicy,
  Run,
} from "@work-graph/contracts";
import * as graphIndex from "../src/graph-index";
import { evaluateAllReadiness, evaluateReadiness } from "../src/ready";
import type {
  ExecutorResolution,
  GraphSnapshot,
  ReadinessResult,
  ReviewerResolution,
} from "../src/types";
import * as ids from "./support/ids";

const TIMESTAMP = "2026-11-28T10:00:00.000Z";
const COMPLETED_AT = "2026-11-28T11:00:00.000Z";

const RETRY_POLICY: RetryPolicy = {
  max_attempts: 2,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
};

function makeNode(id: string, overrides: Partial<WorkNode> = {}): WorkNode {
  return {
    id: ids.nodeId(id),
    board_id: ids.boardId("b_01"),
    title: `Node ${id}`,
    body: "",
    workflow_state: "todo",
    kind: "work",
    order: 0,
    stage_node_id: ids.stageId("c_todo"),
    executor_platform: null,
    executor_profile_id: null,
    model_override: null,
    reviewer_profile_id: null,
    review_required: false,
    allow_decompose_override: null,
    retry_policy: RETRY_POLICY,
    workspace_id: null,
    priority: 1,
    acceptance_criteria: [],
    result: null,
    metadata: {},
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    completed_at: null,
    parent_node_id: null,
    external_ref: null,
    policy_version: null,
    last_run_id: null,
    ...overrides,
  };
}

function makeWorkNode(id: string, overrides: Partial<WorkNode> = {}): WorkNode {
  // Work with no stage is work the board owns and no lane holds yet.
  return makeNode(id, { stage_node_id: null, ...overrides });
}

function completedNode(
  id: string,
  overrides: Partial<WorkNode> = {},
): WorkNode {
  return makeNode(id, {
    workflow_state: "done",
    result: {
      summary: `${id} completed`,
      outcome: "completed",
      artifact_ids: [],
      metadata: {},
    },
    completed_at: COMPLETED_AT,
    ...overrides,
  });
}

function makeColumn(
  id: string,
  allowedTo: readonly string[],
  satisfyingStates: readonly string[] = [],
  approvalPolicy: Column["policy"]["approval_policy"] = "none",
): Column {
  return {
    id,
    board_id: ids.boardId("b_01"),
    name: id,
    order: 0,
    description: "",
    guide_markdown: "Guide",
    color_token: null,
    icon: null,
    workflow_state: id,
    policy: {
      allowed_from: [],
      allowed_to: [...allowedTo],
      entry_criteria: [],
      exit_criteria: [],
      required_artifacts: [],
      required_checks: [],
      satisfying_states: [...satisfyingStates],
      approval_policy: approvalPolicy,
      approval_condition: null,
      executor_override: null,
      wip_limit: null,
      advance_on_complete: null,
      runtime_controlled: false,
      allow_decompose: false,
      allow_browser: null,
      allow_skills: null,
      allowed_skills: [],
      workspace_mode: "shared",
    },
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    retry_policy: RETRY_POLICY,
    policy_version: 1,
  };
}

function makeEdge(
  id: string,
  sourceNodeId: string,
  targetNodeId: string,
  type: Edge["type"],
  required = true,
): Edge {
  return {
    id,
    board_id: ids.boardId("b_01"),
    source_node_id: ids.nodeId(sourceNodeId),
    target_node_id: ids.nodeId(targetNodeId),
    type,
    required,
    label: null,
    metadata: {},
    created_at: TIMESTAMP,
  };
}

function makeRun(
  id: number,
  nodeId: string,
  status: "running" | "completed",
): Run {
  const isCompleted = status === "completed";

  return {
    id: ids.runId(id),
    node_id: ids.nodeId(nodeId),
    platform: "hermes",
    model: "hermes-large",
    executor_profile_id: "pp_worker",
    policy_version: 1,
    provider_session_id: null,
    role: "worker",
    status,
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    origin_state: null,
    workspace_id: "w_run",
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: TIMESTAMP,
    ended_at: isCompleted ? COMPLETED_AT : null,
    exit_reason: null,
    usage: null,
    error: null,
    created_at: TIMESTAMP,
  };
}

function makeWaitingInteraction(id: string, nodeId: string): Interaction {
  return {
    id: ids.interactionId(id),
    node_id: ids.nodeId(nodeId),
    run_id: 1,
    type: "question",
    status: "waiting",
    request: {
      title: "Question",
      prompt: "Which option?",
      options: [],
      context: {},
    },
    created_at: TIMESTAMP,
    response: null,
    answered_at: null,
    approver_kind: null,
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
  };
}

function makeExpiredInteraction(id: string, nodeId: string): Interaction {
  return {
    id: ids.interactionId(id),
    node_id: ids.nodeId(nodeId),
    run_id: 1,
    type: "question",
    status: "expired",
    request: {
      title: "Question",
      prompt: "Which option?",
      options: [],
      context: {},
    },
    created_at: TIMESTAMP,
    response: null,
    answered_at: null,
    approver_kind: null,
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
  };
}

function makeExecutorResolution(
  overrides: Partial<ExecutorResolution> = {},
): ExecutorResolution {
  return {
    platform: "hermes",
    profile_id: "pp_worker",
    model: "hermes-large",
    available: true,
    ...overrides,
  };
}

function makeReviewerResolution(
  overrides: Partial<ReviewerResolution> = {},
): ReviewerResolution {
  return {
    profile_id: "pp_reviewer",
    available: true,
    separate: true,
    ...overrides,
  };
}

function makeSnapshot(overrides: Partial<GraphSnapshot> = {}): GraphSnapshot {
  const nodes = overrides.nodes ?? [];
  const base: GraphSnapshot = {
    nodes,
    edges: [],
    columns: [makeColumn("c_todo", ["ready"])],
    runs: [],
    interactions: [],
    artifacts: [],
    workspaces: [],
    executor_resolutions: new Map(nodes.map((node) => [node.id, null])),
    reviewer_resolutions: new Map(),
    can_create_workspace: true,
  };

  return { ...base, ...overrides };
}

afterEach(() => {
  vi.restoreAllMocks();
});

function codes(result: ReadinessResult): string[] {
  return result.reasons.map((reason) => reason.code);
}

function relatedIds(result: ReadinessResult): (string | number | null)[] {
  return result.reasons.map((reason) => reason.related_id);
}

describe("evaluateReadiness", () => {
  it("returns node_not_found for an unknown node", () => {
    const result = evaluateReadiness(makeSnapshot(), "n_missing");

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["node_not_found"]);
    expect(relatedIds(result)).toEqual(["n_missing"]);
  });

  it("ignores a gate edge sourced by interstitial work", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        work_nodes: [
          makeWorkNode("n_interstitial", {
            workflow_state: "done",
            result: {
              summary: "Interstitial finished",
              outcome: "completed",
              artifact_ids: [],
              metadata: {},
            },
            completed_at: COMPLETED_AT,
          }),
          makeWorkNode("n_01", { stage_node_id: ids.stageId("c_todo") }),
        ],
        edges: [makeEdge("e_block", "n_interstitial", "n_01", "blocks")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("returns ready when the column policy allows entry to ready", () => {
    const result = evaluateReadiness(
      makeSnapshot({ nodes: [makeNode("n_01")] }),
      "n_01",
    );

    expect(result).toEqual({ node_id: "n_01", ready: true, reasons: [] });
  });

  it("returns workflow_policy_disallows_entry when the column omits ready", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        columns: [makeColumn("c_todo", ["done"])],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["workflow_policy_disallows_entry"]);
    expect(relatedIds(result)).toEqual(["c_todo"]);
  });

  it("returns workflow_policy_disallows_entry when the column is absent", () => {
    const result = evaluateReadiness(
      makeSnapshot({ nodes: [makeNode("n_01")], columns: [] }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["workflow_policy_disallows_entry"]);
    expect(relatedIds(result)).toEqual(["c_todo"]);
  });

  it("returns blocking_cycle and unsatisfied_parent on a required blocks cycle", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [completedNode("n_01"), completedNode("n_02")],
        edges: [
          makeEdge("e_01", "n_01", "n_02", "blocks"),
          makeEdge("e_02", "n_02", "n_01", "blocks"),
        ],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["blocking_cycle", "unsatisfied_parent"]);
    expect(relatedIds(result)).toEqual(["n_01", "e_02"]);
  });

  it("does not flag a node that blocks into a cycle without joining it", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [
          completedNode("n_01"),
          completedNode("n_02"),
          completedNode("n_03"),
        ],
        edges: [
          makeEdge("e_01", "n_01", "n_02", "blocks"),
          makeEdge("e_02", "n_02", "n_03", "blocks"),
          makeEdge("e_03", "n_03", "n_02", "blocks"),
        ],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("returns unsatisfied_block when the blocks source has no result", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), makeNode("n_02")],
        edges: [makeEdge("e_block", "n_02", "n_01", "blocks")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["unsatisfied_block"]);
    expect(relatedIds(result)).toEqual(["e_block"]);
  });

  it("returns unsatisfied_block when the completed source has no completed_at", () => {
    const source = makeNode("n_02", {
      result: {
        summary: "Completed without a stamp",
        outcome: "completed",
        artifact_ids: [],
        metadata: {},
      },
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), source],
        edges: [makeEdge("e_block", "n_02", "n_01", "blocks")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["unsatisfied_block"]);
    expect(relatedIds(result)).toEqual(["e_block"]);
  });

  it("accepts a required blocks edge whose source completed at a stated time", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), completedNode("n_02")],
        edges: [makeEdge("e_block", "n_02", "n_01", "blocks")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("treats an archived completed source as satisfied, so its dependents stay free", () => {
    const source = completedNode("n_02", { workflow_state: "archived" });
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), source],
        edges: [makeEdge("e_block", "n_02", "n_01", "blocks")],
      }),
      "n_01",
    );

    // Archiving is how a finished task leaves the board. Reading its state literally
    // would block this node forever: there is no unarchive path to repair it with.
    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("never reports an archived node as ready itself", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [
          {
            ...completedNode("n_02", { workflow_state: "archived" }),
            result: null,
            completed_at: null,
          },
        ],
      }),
      "n_02",
    );

    expect(result.ready).toBe(false);
  });

  it("accepts a custom satisfying state from the source column policy", () => {
    const source = completedNode("n_02", {
      workflow_state: "shipped",
      kind: "work",
      stage_node_id: ids.stageId("c_custom"),
    });
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), source],
        columns: [
          makeColumn("c_todo", ["ready"]),
          makeColumn("c_custom", ["ready"], ["shipped"]),
        ],
        edges: [makeEdge("e_block", "n_02", "n_01", "blocks")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("rejects a default satisfying state excluded by custom column policy", () => {
    const source = completedNode("n_02", {
      stage_node_id: ids.stageId("c_custom"),
    });
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), source],
        columns: [
          makeColumn("c_todo", ["ready"]),
          makeColumn("c_custom", ["ready"], ["shipped"]),
        ],
        edges: [makeEdge("e_block", "n_02", "n_01", "blocks")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["unsatisfied_block"]);
    expect(relatedIds(result)).toEqual(["e_block"]);
  });

  it("uses done as the default satisfying state", () => {
    const source = completedNode("n_02", { workflow_state: "done" });
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), source],
        edges: [makeEdge("e_block", "n_02", "n_01", "blocks")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("rejects any other state as satisfying without a column policy", () => {
    const source = completedNode("n_02", { workflow_state: "resolved" });
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), source],
        edges: [makeEdge("e_block", "n_02", "n_01", "blocks")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["unsatisfied_block"]);
    expect(relatedIds(result)).toEqual(["e_block"]);
  });

  it("returns active_run when the node has an active run", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        runs: [makeRun(7, "n_01", "running")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["active_run"]);
    expect(relatedIds(result)).toEqual([7]);
  });

  it("ignores a terminal run for the node", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        runs: [makeRun(7, "n_01", "completed")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("returns unresolved_interaction when the node has a waiting interaction", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        interactions: [makeWaitingInteraction("i_01", "n_01")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["unresolved_interaction"]);
    expect(relatedIds(result)).toEqual(["i_01"]);
  });

  it("ignores an interaction that is no longer waiting", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        interactions: [makeExpiredInteraction("i_01", "n_01")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("allows an intentionally unassigned executor with a null resolution entry", () => {
    const result = evaluateReadiness(
      makeSnapshot({ nodes: [makeNode("n_01")] }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("requires an executor resolution entry for an unassigned node", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        executor_resolutions: new Map(),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["executor_unresolved"]);
    expect(relatedIds(result)).toEqual(["n_01"]);
  });

  it("accepts an available default resolution for an unassigned node", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        executor_resolutions: new Map([["n_01", makeExecutorResolution()]]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("returns executor_unresolved when an assigned node has no resolution entry", () => {
    const node = makeNode("n_01", {
      executor_platform: "hermes",
      executor_profile_id: "pp_worker",
    });

    const result = evaluateReadiness(
      makeSnapshot({ nodes: [node], executor_resolutions: new Map() }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["executor_unresolved"]);
    expect(relatedIds(result)).toEqual(["pp_worker"]);
  });

  it("returns executor_unresolved when the resolution entry is null", () => {
    const node = makeNode("n_01", {
      executor_platform: "hermes",
      executor_profile_id: "pp_worker",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        executor_resolutions: new Map([["n_01", null]]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["executor_unresolved"]);
    expect(relatedIds(result)).toEqual(["pp_worker"]);
  });

  it("returns executor_unresolved when only a model override is explicit", () => {
    const node = makeNode("n_01", { model_override: "hermes-large" });

    const result = evaluateReadiness(makeSnapshot({ nodes: [node] }), "n_01");

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["executor_unresolved"]);
    expect(relatedIds(result)).toEqual(["n_01"]);
  });

  it("returns executor_unavailable when the resolution is unavailable", () => {
    const node = makeNode("n_01", {
      executor_platform: "hermes",
      executor_profile_id: "pp_worker",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        executor_resolutions: new Map([
          ["n_01", makeExecutorResolution({ available: false })],
        ]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["executor_unavailable"]);
    expect(relatedIds(result)).toEqual(["pp_worker"]);
  });

  it("accepts an available executor resolution", () => {
    const node = makeNode("n_01", {
      executor_platform: "hermes",
      executor_profile_id: "pp_worker",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        executor_resolutions: new Map([["n_01", makeExecutorResolution()]]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it.each([
    { field: "platform", resolution: { platform: "claude" } },
    { field: "profile", resolution: { profile_id: "pp_other" } },
    { field: "model", resolution: { model: "other-model" } },
  ] as const)(
    "returns executor_mismatch when the resolved $field differs",
    ({ resolution }) => {
      const node = makeNode("n_01", {
        executor_platform: "hermes",
        executor_profile_id: "pp_worker",
        model_override: "hermes-large",
      });

      const result = evaluateReadiness(
        makeSnapshot({
          nodes: [node],
          executor_resolutions: new Map([
            ["n_01", makeExecutorResolution(resolution)],
          ]),
        }),
        "n_01",
      );

      expect(result.ready).toBe(false);
      expect(codes(result)).toEqual(["executor_mismatch"]);
      expect(relatedIds(result)).toEqual(["pp_worker"]);
    },
  );

  it("accepts an executor resolution matching an explicit model override", () => {
    const node = makeNode("n_01", {
      executor_platform: "hermes",
      executor_profile_id: "pp_worker",
      model_override: "hermes-large",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        executor_resolutions: new Map([["n_01", makeExecutorResolution()]]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("returns reviewer_unresolved when review is required without a resolution", () => {
    const node = makeNode("n_01", {
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
    });

    const result = evaluateReadiness(makeSnapshot({ nodes: [node] }), "n_01");

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_unresolved"]);
    expect(relatedIds(result)).toEqual(["pp_reviewer"]);
  });

  it("returns reviewer_unresolved when the reviewer resolution entry is null", () => {
    const node = makeNode("n_01", {
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        reviewer_resolutions: new Map([["n_01", null]]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_unresolved"]);
    expect(relatedIds(result)).toEqual(["pp_reviewer"]);
  });

  it("returns reviewer_unresolved when the reviewer profile is null", () => {
    const node = makeNode("n_01", {
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        reviewer_resolutions: new Map([
          ["n_01", makeReviewerResolution({ profile_id: null })],
        ]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_unresolved"]);
    expect(relatedIds(result)).toEqual(["pp_reviewer"]);
  });

  it("returns reviewer_unresolved when the resolved profile mismatches the explicit reviewer", () => {
    const node = makeNode("n_01", {
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        reviewer_resolutions: new Map([
          ["n_01", makeReviewerResolution({ profile_id: "pp_other" })],
        ]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_unresolved"]);
    expect(relatedIds(result)).toEqual(["pp_reviewer"]);
  });

  it("returns reviewer_unavailable when the reviewer resolution is unavailable", () => {
    const node = makeNode("n_01", {
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        reviewer_resolutions: new Map([
          ["n_01", makeReviewerResolution({ available: false })],
        ]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_unavailable"]);
    expect(relatedIds(result)).toEqual(["pp_reviewer"]);
  });

  it("returns reviewer_not_separate when the reviewer is not separate", () => {
    const node = makeNode("n_01", {
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        reviewer_resolutions: new Map([
          ["n_01", makeReviewerResolution({ separate: false })],
        ]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_not_separate"]);
    expect(relatedIds(result)).toEqual(["pp_reviewer"]);
  });

  it("rejects a reviewer profile equal to the executor profile", () => {
    const node = makeNode("n_01", {
      executor_platform: "hermes",
      executor_profile_id: "pp_worker",
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_worker",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        executor_resolutions: new Map([["n_01", makeExecutorResolution()]]),
        reviewer_resolutions: new Map([
          [
            "n_01",
            makeReviewerResolution({ profile_id: "pp_worker", separate: true }),
          ],
        ]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_not_separate"]);
    expect(relatedIds(result)).toEqual(["pp_worker"]);
  });

  it("rejects a reviewer profile equal to the resolved default executor profile", () => {
    const node = makeNode("n_01", {
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_worker",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        executor_resolutions: new Map([["n_01", makeExecutorResolution()]]),
        reviewer_resolutions: new Map([
          [
            "n_01",
            makeReviewerResolution({ profile_id: "pp_worker", separate: true }),
          ],
        ]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_not_separate"]);
    expect(relatedIds(result)).toEqual(["pp_worker"]);
  });

  it("accepts an available separate reviewer resolution", () => {
    const node = makeNode("n_01", {
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        reviewer_resolutions: new Map([["n_01", makeReviewerResolution()]]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("requires a reviewer when the current column policy is reviewer_required", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        columns: [makeColumn("c_todo", ["ready"], [], "reviewer_required")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["reviewer_unresolved"]);
    expect(relatedIds(result)).toEqual(["n_01"]);
  });

  it("accepts a separate reviewer for a reviewer_required column", () => {
    const node = makeNode("n_01", { executor_profile_id: "pp_worker" });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        columns: [makeColumn("c_todo", ["ready"], [], "reviewer_required")],
        executor_resolutions: new Map([["n_01", makeExecutorResolution()]]),
        reviewer_resolutions: new Map([["n_01", makeReviewerResolution()]]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("ignores reviewer resolution when review is not required", () => {
    const result = evaluateReadiness(
      makeSnapshot({ nodes: [makeNode("n_01")] }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("returns workspace_unavailable when the assigned workspace is missing", () => {
    const node = makeNode("n_01", { workspace_id: "w_01" });

    const result = evaluateReadiness(makeSnapshot({ nodes: [node] }), "n_01");

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["workspace_unavailable"]);
    expect(relatedIds(result)).toEqual(["w_01"]);
  });

  it("returns workspace_unavailable when the assigned workspace is unavailable", () => {
    const node = makeNode("n_01", { workspace_id: "w_01" });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        workspaces: [
          { id: "w_01", node_id: ids.nodeId("n_01"), available: false },
        ],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["workspace_unavailable"]);
    expect(relatedIds(result)).toEqual(["w_01"]);
  });

  it("rejects an available assigned workspace owned by another node", () => {
    const node = makeNode("n_01", { workspace_id: "w_01" });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        workspaces: [
          { id: "w_01", node_id: ids.nodeId("n_other"), available: true },
        ],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["workspace_unavailable"]);
    expect(relatedIds(result)).toEqual(["w_01"]);
  });

  it("accepts an assigned available workspace owned by the node", () => {
    const node = makeNode("n_01", { workspace_id: "w_01" });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        workspaces: [
          { id: "w_01", node_id: ids.nodeId("n_01"), available: true },
        ],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("accepts an assigned available workspace from the unassigned pool", () => {
    const node = makeNode("n_01", { workspace_id: "w_pool" });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node],
        workspaces: [{ id: "w_pool", node_id: null, available: true }],
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("rejects an unassigned node when creation is disabled and no pool workspace exists", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        can_create_workspace: false,
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual(["workspace_unavailable"]);
    expect(relatedIds(result)).toEqual([null]);
  });

  it("accepts an unassigned node when an available unassigned workspace exists", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01")],
        workspaces: [{ id: "w_pool", node_id: null, available: true }],
        can_create_workspace: false,
      }),
      "n_01",
    );

    expect(result.ready).toBe(true);
    expect(result.reasons).toEqual([]);
  });

  it("orders every reason by the fixed reason-code order", () => {
    const node = makeNode("n_01", {
      executor_platform: "hermes",
      executor_profile_id: "pp_worker",
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
      workspace_id: "w_01",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [node, makeNode("n_src")],
        columns: [makeColumn("c_todo", ["done"])],
        edges: [makeEdge("e_block", "n_src", "n_01", "blocks")],
        runs: [makeRun(7, "n_01", "running")],
        interactions: [makeWaitingInteraction("i_01", "n_01")],
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual([
      "workflow_policy_disallows_entry",
      "unsatisfied_block",
      "active_run",
      "unresolved_interaction",
      "executor_unresolved",
      "reviewer_unresolved",
      "workspace_unavailable",
    ]);
    expect(relatedIds(result)).toEqual([
      "c_todo",
      "e_block",
      7,
      "i_01",
      "pp_worker",
      "pp_reviewer",
      "w_01",
    ]);
  });

  it("ranks gate, executor and workspace reasons deterministically", () => {
    const node = makeNode("n_01", {
      executor_platform: "hermes",
      executor_profile_id: "pp_worker",
      model_override: "hermes-large",
      workspace_id: "w_missing",
    });

    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [
          node,
          makeNode("n_task"),
          completedNode("n_parent"),
          makeNode("n_child"),
        ],
        edges: [
          makeEdge("e_block", "n_task", "n_01", "blocks"),
          makeEdge("e_parent", "n_parent", "n_01", "blocks"),
          makeEdge("e_child", "n_parent", "n_child", "decomposes"),
        ],
        executor_resolutions: new Map([
          [
            "n_01",
            makeExecutorResolution({
              platform: "claude",
              profile_id: "pp_other",
              model: "other-model",
              available: false,
            }),
          ],
        ]),
      }),
      "n_01",
    );

    expect(result.ready).toBe(false);
    expect(codes(result)).toEqual([
      "unsatisfied_block",
      "executor_unavailable",
      "executor_mismatch",
      "workspace_unavailable",
    ]);
    expect(relatedIds(result)).toEqual([
      "e_block",
      "pp_other",
      "pp_worker",
      "w_missing",
    ]);
  });

  it("sorts repeated reason codes by related id", () => {
    const result = evaluateReadiness(
      makeSnapshot({
        nodes: [makeNode("n_01"), makeNode("n_03"), makeNode("n_09")],
        edges: [
          makeEdge("e_09", "n_09", "n_01", "blocks"),
          makeEdge("e_03", "n_03", "n_01", "blocks"),
        ],
      }),
      "n_01",
    );

    expect(codes(result)).toEqual(["unsatisfied_block", "unsatisfied_block"]);
    expect(relatedIds(result)).toEqual(["e_03", "e_09"]);
  });
});

describe("evaluateAllReadiness", () => {
  it("builds exactly one graph index for a single-node evaluation", () => {
    const buildIndex = vi.spyOn(graphIndex, "buildGraphIndex");
    const snapshot = makeSnapshot({ nodes: [makeNode("n_01")] });

    expect(evaluateReadiness(snapshot, "n_01").ready).toBe(true);
    expect(buildIndex).toHaveBeenCalledTimes(1);
    expect(buildIndex.mock.calls[0]?.[0]).toBe(snapshot);
  });

  it("builds one index and avoids per-node edge scans on a large snapshot", () => {
    const nodes = Array.from({ length: 1_000 }, (_, index) =>
      makeNode(`n_${index.toString().padStart(4, "0")}`),
    );
    let edgeIterations = 0;
    const edges = new Proxy<Edge[]>([], {
      get(target, property, receiver) {
        if (property === Symbol.iterator) {
          edgeIterations += 1;
        }

        return Reflect.get(target, property, receiver);
      },
    });
    const snapshot = makeSnapshot({ nodes, edges });
    const buildIndex = vi.spyOn(graphIndex, "buildGraphIndex");

    const results = evaluateAllReadiness(snapshot);

    expect(buildIndex).toHaveBeenCalledTimes(1);
    expect(edgeIterations).toBeLessThan(10);
    expect(results).toHaveLength(nodes.length);
    expect(results.every((result) => result.ready)).toBe(true);
    expect(results.map((result) => result.node_id)).toEqual(
      nodes.map((node) => node.id),
    );
  });

  it("returns one result per node sorted by node id", () => {
    const results = evaluateAllReadiness(
      makeSnapshot({
        nodes: [makeNode("n_02"), makeNode("n_01")],
      }),
    );

    expect(results.map((result) => result.node_id)).toEqual(["n_01", "n_02"]);
    expect(results.map((result) => result.ready)).toEqual([true, true]);
  });

  it("returns an empty list for an empty graph", () => {
    expect(evaluateAllReadiness(makeSnapshot())).toEqual([]);
  });
});
