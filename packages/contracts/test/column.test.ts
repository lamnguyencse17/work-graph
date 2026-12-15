import { describe, expect, it } from "vitest";
import { columnSchema } from "../src/column";

function validColumn(): Record<string, unknown> {
  return {
    id: "c_review",
    board_id: "b_01",
    name: "Review",
    description: "Verification gate before done.",
    guide_markdown:
      "Inspect the diff, verify acceptance criteria, run required checks, and return evidence.",
    order: 6,
    color_token: "amber",
    icon: "shield-check",
    workflow_state: "review",
    policy: {
      allowed_from: ["running"],
      allowed_to: ["done", "running", "blocked"],
      entry_criteria: ["Implementation run completed."],
      exit_criteria: ["Reviewer evidence recorded."],
      required_artifacts: ["diff_summary", "test_result"],
      required_checks: ["unit", "typecheck"],
      approval_policy: "reviewer_required",
      approval_condition: null,
      executor_override: null,
      wip_limit: 3,
      runtime_controlled: true,
    },
    default_executor_profile_id: "pp_hermes_reviewer",
    default_reviewer_profile_id: "pp_claude_reviewer",
    retry_policy: {
      max_attempts: 1,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: true,
      allowed_platforms: ["hermes", "claude"],
      allowed_models: [],
      non_retriable_reasons: ["self_approval"],
    },
    policy_version: 3,
  };
}

function policyWith(
  overrides: Record<string, unknown>,
): Record<string, unknown> {
  const policy = validColumn().policy as Record<string, unknown>;
  return { ...policy, ...overrides };
}

describe("columnSchema", () => {
  it("accepts a column with guide markdown and structured policy", () => {
    const column = columnSchema.parse(validColumn());

    expect(column.guide_markdown).toContain("Inspect the diff");
    expect(column.policy.approval_policy).toBe("reviewer_required");
  });

  it("names where a completed run sends the card, when the lane allows it", () => {
    const withSuccessor = policyWith({
      allowed_to: ["done", "review"],
      advance_on_complete: "review",
    });
    expect(
      columnSchema.parse({ ...validColumn(), policy: withSuccessor }).policy
        .advance_on_complete,
    ).toBe("review");

    // A lane cannot name a successor it is not allowed to move to: the policy
    // would describe a move the transition rules refuse.
    const unreachable = policyWith({
      allowed_to: ["done"],
      advance_on_complete: "review",
    });
    expect(
      columnSchema.safeParse({ ...validColumn(), policy: unreachable }).success,
    ).toBe(false);
  });

  it("leaves decomposition to the board unless the column decides", () => {
    const column = columnSchema.parse({ ...validColumn(), policy: {} });

    // Null is the stage's "ask the board", so a lane added to a board that
    // allows splitting does not silently forbid it.
    expect(column.policy.allow_decompose).toBeNull();
  });

  it("carries a column that grants decomposition", () => {
    const column = columnSchema.parse({
      ...validColumn(),
      policy: policyWith({ allow_decompose: true }),
    });

    expect(column.policy.allow_decompose).toBe(true);
  });

  it("leaves browser and skill access to the executor profile unless the lane decides", () => {
    const column = columnSchema.parse({ ...validColumn(), policy: {} });

    // Null is "the profile decides", the same word a lane uses for splitting;
    // an empty skill list means every skill the install has, not none.
    expect(column.policy.allow_browser).toBeNull();
    expect(column.policy.allow_skills).toBeNull();
    expect(column.policy.allowed_skills).toEqual([]);
  });

  it("carries the browser, skill and skill-selection a lane grants", () => {
    const column = columnSchema.parse({
      ...validColumn(),
      policy: policyWith({
        allow_browser: true,
        allow_skills: true,
        allowed_skills: ["humanizer", "code-review"],
      }),
    });

    expect(column.policy.allow_browser).toBe(true);
    expect(column.policy.allow_skills).toBe(true);
    expect(column.policy.allowed_skills).toEqual(["humanizer", "code-review"]);
  });

  it("refuses a skill selection beside a lane that withholds skills", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      allow_skills: false,
      allowed_skills: ["humanizer"],
    });

    const result = columnSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path);
      expect(paths).toContainEqual(["policy", "allowed_skills"]);
    }
  });

  it("applies structured policy defaults", () => {
    const column = columnSchema.parse({ ...validColumn(), policy: {} });

    expect(column.policy.approval_policy).toBe("none");
    expect(column.policy.wip_limit).toBeNull();
    expect(column.policy.required_checks).toEqual([]);
    expect(column.policy.satisfying_states).toEqual([]);
  });

  it("accepts explicit satisfying states for a custom workflow", () => {
    const column = columnSchema.parse({
      ...validColumn(),
      policy: policyWith({ satisfying_states: ["shipped", "verified"] }),
    });

    expect(column.policy.satisfying_states).toEqual(["shipped", "verified"]);
  });

  it("rejects a column without guide markdown", () => {
    const payload = validColumn();
    delete payload.guide_markdown;

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown approval policy", () => {
    const payload = validColumn();
    payload.policy = { approval_policy: "auto_approve" };

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a column without a policy version", () => {
    const payload = validColumn();
    delete payload.policy_version;

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a negative wip limit", () => {
    const payload = validColumn();
    payload.policy = { wip_limit: -1 };

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("defaults executor override and approval condition to null", () => {
    const column = columnSchema.parse({ ...validColumn(), policy: {} });

    expect(column.policy.executor_override).toBeNull();
    expect(column.policy.approval_condition).toBeNull();
  });

  it("accepts an executor override with an explicit model", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      executor_override: { platform: "claude", model: "claude-opus-4" },
    });

    const column = columnSchema.parse(payload);

    expect(column.policy.executor_override).toEqual({
      platform: "claude",
      model: "claude-opus-4",
    });
  });

  it("defaults the executor override model to null", () => {
    const payload = validColumn();
    payload.policy = policyWith({ executor_override: { platform: "hermes" } });

    const column = columnSchema.parse(payload);

    expect(column.policy.executor_override).toEqual({
      platform: "hermes",
      model: null,
    });
  });

  it("rejects an executor override without a platform", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      executor_override: { model: "hermes-large" },
    });

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an executor override with an empty model", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      executor_override: { platform: "hermes", model: "" },
    });

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an executor override on a platform no adapter declares", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      executor_override: { platform: "cursor", model: null },
    });

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("accepts a conditional approval policy with an approval condition", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      approval_policy: "conditional",
      approval_condition: {
        fact: "risk_level",
        operator: "in",
        value: ["high", "critical"],
      },
    });

    const column = columnSchema.parse(payload);

    expect(column.policy.approval_condition).toEqual({
      fact: "risk_level",
      operator: "in",
      value: ["high", "critical"],
    });
  });

  it("rejects a conditional approval policy without an approval condition", () => {
    const payload = validColumn();
    payload.policy = policyWith({ approval_policy: "conditional" });

    const result = columnSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path);
      expect(paths).toContainEqual(["policy", "approval_condition"]);
    }
  });

  it("rejects an approval condition on a non-conditional policy", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      approval_policy: "human_required",
      approval_condition: { fact: "risk_level", operator: "eq", value: "high" },
    });

    const result = columnSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path);
      expect(paths).toContainEqual(["policy", "approval_condition"]);
    }
  });

  it("rejects an approval condition with an unknown operator", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      approval_policy: "conditional",
      approval_condition: {
        fact: "risk_level",
        operator: "contains",
        value: "high",
      },
    });

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an approval condition with an empty fact", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      approval_policy: "conditional",
      approval_condition: { fact: "", operator: "eq", value: "high" },
    });

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an approval condition without a value", () => {
    const payload = validColumn();
    payload.policy = policyWith({
      approval_policy: "conditional",
      approval_condition: { fact: "risk_level", operator: "eq" },
    });

    expect(columnSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects equal default executor and reviewer profiles when reviewer approval is required", () => {
    const payload = validColumn();
    payload.default_executor_profile_id = "pp_shared_reviewer";
    payload.default_reviewer_profile_id = "pp_shared_reviewer";

    const result = columnSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (!result.success) {
      const paths = result.error.issues.map((issue) => issue.path);
      expect(paths).toContainEqual(["default_reviewer_profile_id"]);
    }
  });

  it("accepts equal default executor and reviewer profiles when reviewer approval is not required", () => {
    const payload = validColumn();
    payload.policy = policyWith({ approval_policy: "none" });
    payload.default_executor_profile_id = "pp_shared_reviewer";
    payload.default_reviewer_profile_id = "pp_shared_reviewer";

    expect(columnSchema.safeParse(payload).success).toBe(true);
  });

  it("accepts equal default executor and reviewer profiles when the reviewer default is null", () => {
    const payload = validColumn();
    payload.default_executor_profile_id = "pp_hermes_reviewer";
    payload.default_reviewer_profile_id = null;

    expect(columnSchema.safeParse(payload).success).toBe(true);
  });
});
