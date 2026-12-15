import { describe, expect, it } from "vitest";
import type { Run, StageNode, WorkNode } from "@work-graph/contracts";
import {
  buildStageGraph,
  rowReversed,
  stageHandles,
  stagePosition,
  STAGES_PER_ROW,
} from "../src/lib/stage-graph";
import { summarizeColumn } from "../src/lib/view-model";

const retryPolicy = {
  max_attempts: 2,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
};

const columnPolicy = {
  allowed_from: [],
  allowed_to: [],
  entry_criteria: [],
  exit_criteria: [],
  required_artifacts: [],
  required_checks: [],
  satisfying_states: [],
  approval_policy: "none" as const,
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
};

function stage(input: {
  id: string;
  workflow_state: string;
  order?: number;
  wip_limit?: number | null;
  executor_profile_id?: string | null;
  allowed_from?: string[];
  allowed_to?: string[];
}): StageNode {
  return {
    id: input.id,
    board_id: "b_1",
    kind: "stage",
    type: "stage",
    title: `Stage ${input.id}`,
    body: "",
    workflow_state: input.workflow_state,
    stage_node_id: null,
    parent_node_id: null,
    order: input.order ?? 0,
    stage: {
      description: "",
      guide_markdown: "Guide.",
      color_token: null,
      icon: null,
      policy: {
        ...columnPolicy,
        wip_limit: input.wip_limit ?? null,
        allowed_from: input.allowed_from ?? [],
        allowed_to: input.allowed_to ?? [],
      },
      default_executor_profile_id: input.executor_profile_id ?? null,
      default_reviewer_profile_id: null,
      retry_policy: retryPolicy,
      policy_version: 1,
    },
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  } as StageNode;
}

function work(input: {
  id: string;
  stage_node_id: string | null;
  column_id?: string | null;
}): WorkNode {
  return {
    id: input.id,
    board_id: "b_1",
    kind: "work",
    type: "task",
    title: `Work ${input.id}`,
    body: "",
    workflow_state: "todo",
    column_id: input.column_id ?? input.stage_node_id,
    stage_node_id: input.stage_node_id,
    executor_platform: null,
    executor_profile_id: null,
    model_override: null,
    reviewer_profile_id: null,
    review_required: false,
    allow_decompose_override: null,
    retry_policy: retryPolicy,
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
  } as unknown as WorkNode;
}

function run(input: {
  id: number;
  node_id: string;
  status: Run["status"];
  attempt?: number;
  retry_of_run_id?: number | null;
  retryability?: Run["retryability"];
}): Run {
  return {
    id: input.id,
    node_id: input.node_id,
    status: input.status,
    attempt: input.attempt ?? 1,
    retry_of_run_id: input.retry_of_run_id ?? null,
    retryability: input.retryability ?? "not_applicable",
  } as Run;
}

const profiles = [
  { id: "p_hermes", name: "Hermes One", platform: "hermes" },
  { id: "p_claude", name: "Claude Code", platform: "claude" },
];

describe("buildStageGraph", () => {
  it("orders stage nodes by their order field", () => {
    const graph = buildStageGraph({
      stageNodes: [
        stage({ id: "s_last", workflow_state: "review", order: 2 }),
        stage({ id: "s_first", workflow_state: "todo", order: 0 }),
        stage({ id: "s_mid", workflow_state: "doing", order: 1 }),
      ],
      workNodes: [],
      runs: [],
      profiles: [],
    });

    expect(graph.nodes.map((node) => node.id)).toEqual([
      "s_first",
      "s_mid",
      "s_last",
    ]);
  });

  it("reads the WIP limit and executor from the stage node itself", () => {
    const graph = buildStageGraph({
      stageNodes: [
        stage({
          id: "s_todo",
          workflow_state: "todo",
          wip_limit: 3,
          executor_profile_id: "p_claude",
        }),
      ],
      workNodes: [],
      runs: [],
      profiles,
    });

    expect(graph.nodes[0]?.wip_limit).toBe(3);
    expect(graph.nodes[0]?.executor_name).toBe("Claude Code");
  });

  it("joins work by the stage link, not the migration alias", () => {
    const graph = buildStageGraph({
      stageNodes: [stage({ id: "s_todo", workflow_state: "todo", order: 0 })],
      workNodes: [
        work({
          id: "w_placed",
          stage_node_id: "s_todo",
          column_id: "c_legacy",
        }),
        // A row carrying only the legacy column id is not placed in a stage,
        // which is how the board treats it too.
        work({ id: "w_legacy", stage_node_id: null, column_id: "c_legacy" }),
      ],
      runs: [],
      profiles: [],
    });

    expect(graph.nodes[0]?.summary.total).toBe(1);
  });

  it("counts a waiting run as waiting, not as active", () => {
    const graph = buildStageGraph({
      stageNodes: [
        stage({ id: "s_wait", workflow_state: "waiting", order: 0 }),
      ],
      workNodes: [work({ id: "w_1", stage_node_id: "s_wait" })],
      runs: [run({ id: 1, node_id: "w_1", status: "waiting_approval" })],
      profiles: [],
    });

    // The same split the board lane shows: waiting is its own count.
    expect(graph.nodes[0]?.summary).toMatchObject({ active: 0, waiting: 1 });
  });

  it("counts a cancelled run as failed, as the lane does", () => {
    const graph = buildStageGraph({
      stageNodes: [stage({ id: "s_done", workflow_state: "done", order: 0 })],
      workNodes: [work({ id: "w_1", stage_node_id: "s_done" })],
      runs: [run({ id: 1, node_id: "w_1", status: "cancelled" })],
      profiles: [],
    });

    expect(graph.nodes[0]?.summary.failed).toBe(1);
  });

  it("emits one flow edge between consecutive stages and none for a lone stage", () => {
    const single = buildStageGraph({
      stageNodes: [stage({ id: "s_only", workflow_state: "todo", order: 0 })],
      workNodes: [],
      runs: [],
      profiles: [],
    });
    const pair = buildStageGraph({
      stageNodes: [
        stage({ id: "s_a", workflow_state: "todo", order: 0 }),
        stage({ id: "s_b", workflow_state: "done", order: 1 }),
      ],
      workNodes: [],
      runs: [],
      profiles: [],
    });

    expect(single.edges).toEqual([]);
    expect(pair.edges).toEqual([
      {
        id: "flow_s_a_s_b",
        source: "s_a",
        target: "s_b",
        source_handle: "out-right",
        target_handle: "in-left",
        label: "next",
        direction: "step",
      },
    ]);
  });

  it("never produces an edge between work nodes", () => {
    const graph = buildStageGraph({
      stageNodes: [
        stage({ id: "s_todo", workflow_state: "todo", order: 0 }),
        stage({ id: "s_review", workflow_state: "review", order: 1 }),
      ],
      workNodes: [
        work({ id: "w_a", stage_node_id: "s_todo" }),
        work({ id: "w_b", stage_node_id: "s_todo" }),
      ],
      runs: [],
      profiles: [],
    });

    expect(graph.edges).toHaveLength(graph.nodes.length - 1);
    for (const edge of graph.edges) {
      expect(edge.label).toBe("next");
      expect(edge.id).toBe(`flow_${edge.source}_${edge.target}`);
      expect(["w_a", "w_b"]).not.toContain(edge.source);
      expect(["w_a", "w_b"]).not.toContain(edge.target);
    }
  });

  it("leaves the executor name null when the named profile is missing", () => {
    const graph = buildStageGraph({
      stageNodes: [
        stage({
          id: "s_todo",
          workflow_state: "todo",
          executor_profile_id: "p_missing",
        }),
      ],
      workNodes: [],
      runs: [],
      profiles,
    });

    expect(graph.nodes[0]?.executor_name).toBeNull();
  });
});

describe("stage counts", () => {
  it("counts exactly as the board lane counts", () => {
    const stages = [stage({ id: "s_1", workflow_state: "todo", order: 0 })];
    const nodes = [
      work({ id: "w_1", stage_node_id: "s_1" }),
      work({ id: "w_2", stage_node_id: "s_1" }),
    ];
    const runs = [
      run({
        id: 1,
        node_id: "w_1",
        status: "cancelled",
        retryability: "retriable",
      }),
      run({ id: 2, node_id: "w_2", status: "waiting_input" }),
    ];

    const graph = buildStageGraph({
      stageNodes: stages,
      workNodes: nodes,
      runs,
      profiles,
    });

    // The card renders the lane's own function over the lane's own nodes, so the
    // two surfaces cannot answer the same question differently.
    expect(graph.nodes[0]?.summary).toEqual(summarizeColumn(nodes, runs));
    expect(graph.nodes[0]?.summary).toEqual({
      total: 2,
      active: 0,
      waiting: 1,
      failed: 1,
      retries: 1,
    });
  });
});

describe("a board's own transitions", () => {
  const board = () =>
    buildStageGraph({
      stageNodes: [
        stage({
          id: "s_triage",
          workflow_state: "triage",
          order: 0,
          allowed_to: ["ready"],
        }),
        stage({
          id: "s_ready",
          workflow_state: "ready",
          order: 1,
          allowed_from: ["triage"],
          allowed_to: ["running"],
        }),
        stage({
          id: "s_running",
          workflow_state: "running",
          order: 2,
          allowed_from: ["running", "review"],
          allowed_to: ["review", "done"],
        }),
        stage({
          id: "s_review",
          workflow_state: "review",
          order: 3,
          allowed_from: ["running"],
          allowed_to: ["running", "done"],
        }),
        stage({
          id: "s_done",
          workflow_state: "done",
          order: 4,
          allowed_from: ["running", "review"],
        }),
      ],
      workNodes: [],
      runs: [],
      profiles: [],
    });

  it("draws the moves the lanes allow, not only the sequence", () => {
    // The board returns a card to Running from Review. A chart that only draws
    // the sequence hides the busiest return trip on the board.
    const edges = board().edges;
    expect(edges.map((edge) => `${edge.source}->${edge.target}`)).toContain(
      "s_review->s_running",
    );
  });

  it("draws a move both lanes declare once", () => {
    // Running says it may be entered from Review and Review says it may return
    // to Running; that is one line, not two on top of each other.
    const edges = board().edges;
    const back = edges.filter(
      (edge) => edge.source === "s_review" && edge.target === "s_running",
    );
    expect(back).toHaveLength(1);
  });

  it("never draws a move of a lane into itself", () => {
    // Running accepts more work while it is running; that is not a transition.
    const edges = board().edges;
    expect(edges.every((edge) => edge.source !== edge.target)).toBe(true);
  });

  it("sends a return over the row and a skip under it", () => {
    const edges = board().edges;
    const back = edges.find(
      (edge) => edge.source === "s_review" && edge.target === "s_running",
    );
    const skip = edges.find(
      (edge) => edge.source === "s_running" && edge.target === "s_done",
    );
    const step = edges.find(
      (edge) => edge.source === "s_ready" && edge.target === "s_running",
    );

    expect(back).toMatchObject({
      direction: "back",
      source_handle: "out-top",
      target_handle: "in-top",
    });
    expect(skip).toMatchObject({
      direction: "forward",
      source_handle: "out-bottom",
      target_handle: "in-bottom",
    });
    expect(step).toMatchObject({
      direction: "step",
      source_handle: "out-right",
      target_handle: "in-left",
    });
  });

  it("draws the sequence when no lane declares a transition", () => {
    const graph = buildStageGraph({
      stageNodes: [
        stage({ id: "s_a", workflow_state: "todo", order: 0 }),
        stage({ id: "s_b", workflow_state: "done", order: 1 }),
      ],
      workNodes: [],
      runs: [],
      profiles: [],
    });

    expect(graph.edges.map((edge) => edge.label)).toEqual(["next"]);
  });
});

describe("stage layout", () => {
  it("lays a short board out as one row, where a return has room to arc", () => {
    // Five stages on one row: every step is a short line between neighbours and
    // the returns travel above the cards instead of through them.
    expect(stagePosition(0, 5)).toEqual({ x: 0, y: 0 });
    expect(stagePosition(4, 5)).toEqual({ x: 1120, y: 0 });
  });

  it("wraps to the next row after five stages", () => {
    expect(stagePosition(0)).toEqual({ x: 0, y: 0 });
    expect(stagePosition(STAGES_PER_ROW - 1)).toEqual({ x: 1120, y: 0 });
    expect(stagePosition(STAGES_PER_ROW)).toEqual({ x: 1120, y: 220 });
  });

  it("reads the second row right to left, so the line does not return", () => {
    // The row below starts under the card the first row ended on and runs back
    // the other way, which is what keeps the sequence readable as one line.
    expect(rowReversed(0)).toBe(false);
    expect(rowReversed(1)).toBe(true);
    expect(stagePosition(STAGES_PER_ROW + 1)).toEqual({ x: 840, y: 220 });
  });

  it("lays a short reversed row out from the right edge", () => {
    // Seven stages: the second row holds two, positioned under stages 5 and 4,
    // so the wrap from row one to row two is a straight vertical drop.
    expect(stagePosition(5)).toEqual(stagePosition(STAGES_PER_ROW));
    expect(stagePosition(6).x).toBeLessThan(stagePosition(5).x);
  });

  it("runs the handles along each row and drops at the boundary", () => {
    // Across a forward row the flow runs left to right and enters from the left;
    // across a reversed row it runs right to left; at a boundary it leaves the
    // bottom of the last card and enters the top of the next row's first card.
    expect(stageHandles(0)).toEqual({
      source: "out-right",
      target: "in-left",
      direction: "step",
    });
    expect(stageHandles(STAGES_PER_ROW)).toEqual({
      source: "out-left",
      target: "in-right",
      direction: "step",
    });
    expect(stageHandles(STAGES_PER_ROW - 1)).toEqual({
      source: "out-bottom",
      target: "in-top",
      direction: "step",
    });
  });
});
