import { describe, expect, it } from "vitest";
import type { Column, Run, StageNode, WorkNode } from "@work-graph/contracts";
import {
  groupNodesByColumn,
  groupWorkNodesByStage,
  summarizeColumn,
} from "../src/lib/view-model";
import * as ids from "./support/ids";

const column = (id: string, position: number, state: string): Column => ({
  id,
  board_id: ids.boardId("b_1"),
  name: state,
  description: "",
  guide_markdown: "",
  order: position,
  color_token: null,
  icon: null,
  workflow_state: state,
  policy: {
    allowed_from: [],
    allowed_to: [],
    entry_criteria: [],
    exit_criteria: [],
    required_artifacts: [],
    required_checks: [],
    satisfying_states: [],
    approval_policy: "none",
    approval_condition: null,
    executor_override: null,
    wip_limit: null,
    runtime_controlled: false,
    allow_decompose: false,
    advance_on_complete: null,
    allow_browser: null,
    allow_skills: null,
    allowed_skills: [],
    workspace_mode: "shared",
  },
  default_executor_profile_id: null,
  default_reviewer_profile_id: null,
  retry_policy: {
    max_attempts: 2,
    auto_retry: false,
    prefer_checkpoint_resume: false,
    requires_human_approval: false,
    allowed_platforms: [],
    allowed_models: [],
    non_retriable_reasons: [],
  },
  policy_version: 1,
});

const node = (id: string, state: string): WorkNode => ({
  id: ids.nodeId(id),
  board_id: ids.boardId("b_1"),
  kind: "work",
  title: id,
  body: "",
  workflow_state: state,
  stage_node_id: ids.stageId(`c_${state}`),
  order: 0,
  executor_platform: null,
  executor_profile_id: null,
  model_override: null,
  reviewer_profile_id: null,
  review_required: false,
  allow_decompose_override: null,
  retry_policy: column("c", 0, state).retry_policy,
  workspace_id: null,
  priority: 0,
  acceptance_criteria: [],
  result: null,
  metadata: {},
  parent_node_id: null,
  external_ref: null,
  last_run_id: null,
  policy_version: 1,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  completed_at: null,
});

const workNode = (id: string, stageNodeId: string | null): WorkNode => ({
  ...node(id, stageNodeId ?? "interstitial"),
  stage_node_id: stageNodeId === null ? null : ids.stageId(stageNodeId),
});

const stageNode = (id: string, position: number): StageNode => {
  const projected = column(id, position, id);
  return {
    id,
    board_id: "b_1",
    kind: "stage",
    title: id,
    body: projected.description,
    workflow_state: projected.workflow_state,
    stage_node_id: null,
    parent_node_id: null,
    order: position,
    stage: {
      description: projected.description,
      guide_markdown: projected.guide_markdown,
      color_token: projected.color_token,
      icon: projected.icon,
      policy: projected.policy,
      default_executor_profile_id: projected.default_executor_profile_id,
      default_reviewer_profile_id: projected.default_reviewer_profile_id,
      retry_policy: projected.retry_policy,
      policy_version: projected.policy_version,
    },
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  };
};

describe("groupWorkNodesByStage", () => {
  it("orders stages and separates null-stage work into an interstitial group", () => {
    const result = groupWorkNodesByStage(
      [stageNode("s_done", 1), stageNode("s_todo", 0)],
      [
        workNode("n_between", null),
        workNode("n_done", "s_done"),
        workNode("n_todo", "s_todo"),
      ],
    );

    expect(result.map((item) => item.stage?.id ?? null)).toEqual([
      "s_todo",
      "s_done",
      null,
    ]);
    expect(result[0]?.nodes.map((item) => item.id)).toEqual(["n_todo"]);
    expect(result[1]?.nodes.map((item) => item.id)).toEqual(["n_done"]);
    expect(result[2]?.nodes.map((item) => item.id)).toEqual(["n_between"]);
  });
});

describe("groupNodesByColumn", () => {
  it("orders columns by order and nodes by title", () => {
    const result = groupNodesByColumn(
      [column("c_done", 1, "done"), column("c_todo", 0, "todo")],
      [node("n_b", "todo"), node("n_a", "todo"), node("n_done", "done")],
    );

    expect(result.map((item) => item.column?.id)).toEqual(["c_todo", "c_done"]);
    expect(result[0]?.nodes.map((item) => item.id)).toEqual(["n_a", "n_b"]);
  });

  it("keeps nodes whose column is missing visible in an unmatched bucket", () => {
    const result = groupNodesByColumn(
      [column("c_todo", 0, "todo")],
      [node("n_orphan", "review")],
    );

    expect(result[0]?.nodes).toEqual([]);
    expect(result[1]?.column).toBeNull();
    expect(result[1]?.nodes[0]?.id).toBe("n_orphan");
  });
});

describe("summarizeColumn", () => {
  it("counts active, waiting, failed, and retry states without hiding nodes", () => {
    const runs: Run[] = [
      { id: 1, node_id: "n_1", status: "running" },
      { id: 2, node_id: "n_2", status: "waiting_input" },
      { id: 3, node_id: "n_3", status: "failed", retryability: "retriable" },
    ] as Run[];

    expect(
      summarizeColumn(
        [node("n_1", "todo"), node("n_2", "todo"), node("n_3", "todo")],
        runs,
      ),
    ).toEqual({ total: 3, active: 1, waiting: 1, failed: 1, retries: 1 });
  });

  it("counts a card's latest run, not every attempt it ever had", () => {
    const runs: Run[] = [
      { id: 1, node_id: "n_1", status: "failed", retryability: "retriable" },
      { id: 2, node_id: "n_1", status: "failed", retryability: "retriable" },
      {
        id: 3,
        node_id: "n_1",
        status: "completed",
        retryability: "not_applicable",
      },
    ] as Run[];

    // A lane whose card finished is not a failed lane; the attempts stay visible
    // as history, which is a different number.
    expect(summarizeColumn([node("n_1", "todo")], runs)).toEqual({
      total: 1,
      active: 0,
      waiting: 0,
      failed: 0,
      retries: 2,
    });
  });
});
