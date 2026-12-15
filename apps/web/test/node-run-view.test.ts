import { describe, expect, it } from "vitest";
import type { Run, StageNode, WorkNode } from "@work-graph/contracts";
import { deriveNodePolicyView } from "../src/lib/node-run-view";
import type { ProviderProfileSummary } from "../src/lib/types";

const retryPolicy = {
  max_attempts: 2,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [] as ("hermes" | "claude")[],
  allowed_models: [] as string[],
  non_retriable_reasons: [] as string[],
};

function work(overrides: Partial<WorkNode> = {}): WorkNode {
  return {
    id: "w_1",
    board_id: "b_1",
    kind: "work",
    title: "Ship release",
    body: "",
    workflow_state: "todo",
    stage_node_id: "s_1",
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
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
    completed_at: null,
    policy_version: 1,
    ...overrides,
  } as WorkNode;
}

function stage(defaultProfileId: string | null): StageNode {
  return {
    id: "s_1",
    board_id: "b_1",
    kind: "stage",
    title: "Todo",
    body: "",
    workflow_state: "todo",
    stage_node_id: null,
    parent_node_id: null,
    order: 0,
    stage: {
      description: "",
      guide_markdown: "Guide.",
      color_token: null,
      icon: null,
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
      default_executor_profile_id: defaultProfileId,
      default_reviewer_profile_id: null,
      retry_policy: retryPolicy,
      policy_version: 1,
    },
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  } as StageNode;
}

function profile(
  id: string,
  platform: "hermes" | "claude",
  models: string[],
): ProviderProfileSummary {
  return {
    id,
    platform,
    name: id,
    models: models.map((model) => ({
      id: model,
      effort: null,
      provider: null,
    })),
    capabilities: {},
    role_defaults: { worker: null, orchestrator: null, reviewer: null },
    role_efforts: { worker: null, orchestrator: null, reviewer: null },
    effort: null,
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
  };
}

function run(
  id: number,
  status: Run["status"],
  overrides: Partial<Run> = {},
): Run {
  return {
    id,
    node_id: "w_1",
    platform: "hermes",
    executor_profile_id: "p_hermes",
    model: "model-a",
    status,
    attempt: 1,
    ...overrides,
  } as Run;
}

describe("deriveNodeRunView", () => {
  it("falls back to the board's default when the stage names none", () => {
    const view = deriveNodePolicyView({
      node: work(),
      stage: stage(null),
      runs: [],
      profiles: [
        profile("p_hermes", "hermes", ["model-a"]),
        profile("p_board", "claude", ["model-c"]),
      ],
      boardDefaults: { executorProfileId: "p_board", reviewerProfileId: null },
    });

    expect(view.inherited.profile).toEqual(
      expect.objectContaining({ id: "p_board" }),
    );
    expect(view.effective.platform).toBe("claude");
  });

  it("keeps the stage's default ahead of the board's", () => {
    const view = deriveNodePolicyView({
      node: work(),
      stage: stage("p_stage"),
      runs: [],
      profiles: [
        profile("p_stage", "hermes", ["model-a"]),
        profile("p_board", "claude", ["model-c"]),
      ],
      boardDefaults: { executorProfileId: "p_board", reviewerProfileId: null },
    });

    expect(view.inherited.profile).toEqual(
      expect.objectContaining({ id: "p_stage" }),
    );
  });

  it("offers a replacement when the latest run is settled on another executor", () => {
    const view = deriveNodePolicyView({
      node: work({
        executor_platform: "claude",
        executor_profile_id: "p_claude",
      }),
      stage: stage(null),
      runs: [run(7, "failed")],
      profiles: [
        profile("p_hermes", "hermes", ["model-a"]),
        profile("p_claude", "claude", ["model-c"]),
      ],
    });

    expect(view.retryOffer).toEqual({
      run: expect.objectContaining({ id: 7 }),
      platform: "claude",
      profileId: "p_claude",
    });
  });

  it("withholds the offer when the node's policy excludes the platform", () => {
    const view = deriveNodePolicyView({
      node: work({
        executor_platform: "claude",
        executor_profile_id: "p_claude",
        retry_policy: { ...retryPolicy, allowed_platforms: ["hermes"] },
      }),
      stage: stage(null),
      runs: [run(7, "failed")],
      profiles: [profile("p_claude", "claude", ["model-c"])],
    });

    // The engine refuses this pair, so the control must not offer the call.
    expect(view.retryOffer).toBeNull();
  });

  it("withholds the offer when the profile offers no model", () => {
    const view = deriveNodePolicyView({
      node: work({
        executor_platform: "claude",
        executor_profile_id: "p_claude",
      }),
      stage: stage(null),
      runs: [run(7, "failed")],
      profiles: [profile("p_claude", "claude", [])],
    });

    expect(view.retryOffer).toBeNull();
  });

  it("withholds the offer while the latest run still holds its provider", () => {
    const view = deriveNodePolicyView({
      node: work({
        executor_platform: "claude",
        executor_profile_id: "p_claude",
      }),
      stage: stage(null),
      runs: [run(7, "waiting_input")],
      profiles: [profile("p_claude", "claude", ["model-c"])],
    });

    expect(view.retryOffer).toBeNull();
    expect(view.executorSplit).toMatchObject({ runId: 7 });
  });

  it("says which executor a live run kept, and names its profile", () => {
    const view = deriveNodePolicyView({
      node: work({
        executor_platform: "claude",
        executor_profile_id: "p_claude",
      }),
      stage: stage(null),
      runs: [run(4, "running")],
      profiles: [
        profile("p_hermes", "hermes", ["model-a"]),
        profile("p_claude", "claude", ["model-c"]),
      ],
    });

    expect(view.executorSplit).toMatchObject({ runId: 4 });
    // The split carries the facts; the panel is what words them.
    expect(view.executorSplit).toMatchObject({
      platform: "hermes",
      profileName: "p_hermes",
    });
  });

  it("falls back to the stage's executor when the node records none", () => {
    const view = deriveNodePolicyView({
      node: work({ retry_policy: { ...retryPolicy, allowed_platforms: [] } }),
      stage: stage("p_claude"),
      runs: [run(7, "failed")],
      profiles: [profile("p_claude", "claude", ["model-c"])],
    });

    expect(view.inherited.profile?.platform).toBe("claude");
    expect(view.effective.profile?.id).toBe("p_claude");
    expect(view.effective.platform).toBe("claude");
    expect(view.retryOffer?.platform).toBe("claude");
  });
  it("reports a node as overridden only when it departs from its stage", () => {
    const inheriting = deriveNodePolicyView({
      node: work(),
      stage: stage("p_claude"),
      runs: [],
      profiles: [profile("p_claude", "claude", ["model-c"])],
    });
    const departing = deriveNodePolicyView({
      node: work({ model_override: "model-c" }),
      stage: stage("p_claude"),
      runs: [],
      profiles: [profile("p_claude", "claude", ["model-c"])],
    });

    expect(inheriting.overridden).toBe(false);
    expect(departing.overridden).toBe(true);
  });

  it("offers the newest run by attempt, not the largest id", () => {
    const view = deriveNodePolicyView({
      node: work({
        executor_platform: "claude",
        executor_profile_id: "p_claude",
      }),
      stage: stage(null),
      runs: [
        run(9, "failed", { attempt: 1 }),
        run(3, "failed", { attempt: 2 }),
      ],
      profiles: [profile("p_claude", "claude", ["model-c"])],
    });

    // The retried attempt is the run whose executor this node would replace.
    expect(view.retryOffer?.run.id).toBe(3);
  });
});
