import { describe, expect, it } from "vitest";
import { stageConfigSchema, stageNodeSchema } from "../src/stage";
import { workflowNodeSchema } from "../src/node";

const createdAt = "2026-11-30T00:00:00.000Z";

function validStageNode(): Record<string, unknown> {
  return {
    id: "s_ready",
    board_id: "b_01",
    kind: "stage",
    title: "Ready",
    body: "Work is ready to start.",
    workflow_state: "ready",
    stage_node_id: null,
    parent_node_id: null,
    stage: {
      description: "Ready for execution.",
      guide_markdown: "Confirm the brief and start the run.",
      color_token: "blue",
      icon: "circle",
      policy: {},
      default_executor_profile_id: "pp_hermes_worker",
      default_reviewer_profile_id: null,
      retry_policy: {},
      policy_version: 1,
    },
    created_at: createdAt,
    updated_at: createdAt,
  };
}

function validWorkNode(): Record<string, unknown> {
  return {
    id: "n_01",
    board_id: "b_01",
    kind: "work",
    title: "Implement readiness",
    body: "",
    workflow_state: "ready",
    stage_node_id: null,
    parent_node_id: null,
    executor_platform: null,
    executor_profile_id: null,
    model_override: null,
    reviewer_profile_id: null,
    review_required: false,
    allow_decompose_override: null,
    retry_policy: {},
    workspace_id: null,
    priority: 0,
    acceptance_criteria: [],
    result: null,
    metadata: {},
    created_at: createdAt,
    updated_at: createdAt,
    completed_at: null,
    external_ref: null,
    policy_version: null,
    last_run_id: null,
  };
}

function issues(payload: unknown, schema: typeof stageNodeSchema) {
  const parsed = schema.safeParse(payload);
  if (parsed.success) {
    return [];
  }
  return parsed.error.issues.map((issue) => ({
    path: issue.path.join("."),
    message: issue.message,
  }));
}

describe("stageConfigSchema", () => {
  it("applies the same structured policy defaults as a column", () => {
    const parsed = stageConfigSchema.parse({
      guide_markdown: "Guide",
      policy: {},
      retry_policy: {},
      policy_version: 1,
    });

    expect(parsed.policy.approval_policy).toBe("none");
    expect(parsed.policy.wip_limit).toBeNull();
    expect(parsed.default_executor_profile_id).toBeNull();
  });

  it("rejects reviewer self-approval", () => {
    const parsed = stageConfigSchema.safeParse({
      guide_markdown: "Guide",
      retry_policy: {},
      policy_version: 1,
      policy: { approval_policy: "reviewer_required" },
      default_executor_profile_id: "pp_same",
      default_reviewer_profile_id: "pp_same",
    });

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(parsed.error.issues.map((issue) => issue.path)).toContainEqual([
        "default_reviewer_profile_id",
      ]);
    }
  });
});

describe("stageNodeSchema", () => {
  it("accepts a stage node as the column projection source", () => {
    const parsed = stageNodeSchema.parse(validStageNode());

    expect(parsed.kind).toBe("stage");
    expect(parsed.stage.policy.approval_policy).toBe("none");
    expect(parsed.stage_node_id).toBeNull();
  });

  it("rejects a stage node without stage configuration", () => {
    const payload = validStageNode();
    delete payload.stage;

    expect(issues(payload, stageNodeSchema)).toEqual([
      expect.objectContaining({ path: "stage" }),
    ]);
  });

  it("rejects a stage node that belongs to another stage", () => {
    const payload = { ...validStageNode(), stage_node_id: "s_parent" };

    expect(issues(payload, stageNodeSchema)).toEqual([
      expect.objectContaining({ path: "stage_node_id" }),
    ]);
  });
});

describe("workflowNodeSchema", () => {
  it("accepts an interstitial work node without a stage", () => {
    const parsed = workflowNodeSchema.parse(validWorkNode());

    expect(parsed).toMatchObject({
      kind: "work",
      stage_node_id: null,
    });
  });

  it("rejects stage configuration on a work node", () => {
    const payload = {
      ...validWorkNode(),
      stage: validStageNode().stage,
    };

    // A work node has no stage configuration of its own: the field is not in its
    // shape, so a payload carrying one is refused and the refusal names the key.
    const parsed = workflowNodeSchema.safeParse(payload);

    expect(parsed.success).toBe(false);
    if (!parsed.success) {
      expect(
        parsed.error.issues.flatMap((issue) =>
          issue.code === "unrecognized_keys" ? issue.keys : [],
        ),
      ).toContain("stage");
    }
  });

  it("accepts a placed work node during the compatibility window", () => {
    const payload = {
      ...validWorkNode(),
      stage_node_id: "s_ready",
    };

    const parsed = workflowNodeSchema.parse(payload);

    expect(parsed).toMatchObject({
      kind: "work",
      stage_node_id: "s_ready",
    });
  });
});
