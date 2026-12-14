import { describe, expect, it } from "vitest";
import { workNodeSchema as nodeSchema } from "../src/node";

function validNode(): Record<string, unknown> {
  return {
    id: "n_01",
    board_id: "b_01",
    title: "Implement graph readiness",
    body: "Compute readiness from durable graph state.",
    workflow_state: "ready",
    executor_platform: "hermes",
    executor_profile_id: "pp_hermes_main",
    model_override: "hermes-large",
    reviewer_profile_id: null,
    review_required: false,
    allow_decompose_override: null,
    retry_policy: {
      max_attempts: 2,
      auto_retry: true,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: ["hermes", "claude"],
      allowed_models: [],
      non_retriable_reasons: [],
    },
    workspace_id: null,
    priority: 2,
    acceptance_criteria: ["Readiness is deterministic."],
    result: null,
    metadata: {},
    created_at: "2026-11-28T10:00:00.000Z",
    updated_at: "2026-11-28T10:00:00.000Z",
    completed_at: null,
  };
}

function issuePaths(payload: unknown): string[] {
  const parsed = nodeSchema.safeParse(payload);

  if (parsed.success) {
    return [];
  }

  return parsed.error.issues.map((issue) => issue.path.join("."));
}

function validResult(): Record<string, unknown> {
  return {
    summary: "Graph readiness is implemented and verified.",
    outcome: "completed",
    artifact_ids: [],
    metadata: {},
  };
}

describe("nodeSchema", () => {
  it("accepts a valid work node payload", () => {
    const node = nodeSchema.parse(validNode());

    // One node kind: no type field survives to be asserted.
    expect(node).not.toHaveProperty("type");
    expect(node.executor_platform).toBe("hermes");
  });

  it("accepts nullable reviewer, workspace, and result fields", () => {
    const node = nodeSchema.parse(validNode());

    expect(node.reviewer_profile_id).toBeNull();
    expect(node.workspace_id).toBeNull();
    expect(node.result).toBeNull();
  });

  it("accepts an intentionally unassigned node", () => {
    const payload = {
      ...validNode(),
      executor_platform: null,
      executor_profile_id: null,
      model_override: null,
    };

    const parsed = nodeSchema.safeParse(payload);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.executor_platform).toBeNull();
      expect(parsed.data.executor_profile_id).toBeNull();
      expect(parsed.data.model_override).toBeNull();
    }
  });

  it("defaults executor assignment fields to null when omitted", () => {
    const payload = validNode();
    delete payload.executor_platform;
    delete payload.executor_profile_id;
    delete payload.model_override;

    const parsed = nodeSchema.safeParse(payload);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.executor_platform).toBeNull();
      expect(parsed.data.executor_profile_id).toBeNull();
      expect(parsed.data.model_override).toBeNull();
    }
  });

  it("accepts an assigned profile with a null model override", () => {
    const payload = { ...validNode(), model_override: null };

    const parsed = nodeSchema.safeParse(payload);

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.executor_platform).toBe("hermes");
      expect(parsed.data.executor_profile_id).toBe("pp_hermes_main");
      expect(parsed.data.model_override).toBeNull();
    }
  });

  it("rejects an executor platform without an executor profile", () => {
    const payload = {
      ...validNode(),
      executor_platform: "hermes",
      executor_profile_id: null,
    };

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an executor profile without an executor platform", () => {
    const payload = {
      ...validNode(),
      executor_platform: null,
      executor_profile_id: "pp_hermes_main",
    };

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a node whose executor platform is omitted while a profile is assigned", () => {
    const payload = validNode();
    delete payload.executor_platform;

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an executor platform no adapter declares", () => {
    // The vocabulary is durable and the engine registers `openai` against it, so
    // the unknown-slug case has to use one nothing declares.
    const payload = { ...validNode(), executor_platform: "cursor" };

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown node type", () => {
    const payload = { ...validNode(), type: "epic" };

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an empty title", () => {
    const payload = { ...validNode(), title: "" };

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a node without created_at", () => {
    const payload = validNode();
    delete payload.created_at;

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown node field", () => {
    const payload = { ...validNode(), unexpected_field: true };

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("normalizes offset timestamps to UTC", () => {
    const payload = {
      ...validNode(),
      result: validResult(),
      created_at: "2026-11-28T17:00:00.123+07:00",
      updated_at: "2026-11-28T17:00:00+07:00",
      completed_at: "2026-11-28T18:30:00+07:00",
    };

    const node = nodeSchema.parse(payload);

    expect(node.created_at).toBe("2026-11-28T10:00:00.123Z");
    expect(node.updated_at).toBe("2026-11-28T10:00:00.000Z");
    expect(node.completed_at).toBe("2026-11-28T11:30:00.000Z");
  });

  it("rejects a result without completed_at", () => {
    const payload = {
      ...validNode(),
      result: validResult(),
      completed_at: null,
    };

    expect(issuePaths(payload)).toContain("completed_at");
  });

  it("rejects completed_at without a result", () => {
    const payload = {
      ...validNode(),
      result: null,
      completed_at: "2026-11-28T11:00:00.000Z",
    };

    expect(issuePaths(payload)).toContain("result");
  });

  it("rejects completed_at before created_at", () => {
    const payload = {
      ...validNode(),
      result: validResult(),
      created_at: "2026-11-28T10:00:00.000Z",
      completed_at: "2026-11-28T09:59:59.999Z",
    };

    expect(issuePaths(payload)).toContain("completed_at");
  });

  it("accepts a settled node whose completed_at equals created_at", () => {
    const payload = {
      ...validNode(),
      result: validResult(),
      created_at: "2026-11-28T10:00:00.000Z",
      completed_at: "2026-11-28T10:00:00.000Z",
    };

    expect(nodeSchema.safeParse(payload).success).toBe(true);
  });

  it("accepts a settled node whose completed_at follows created_at", () => {
    const payload = {
      ...validNode(),
      result: validResult(),
      created_at: "2026-11-28T10:00:00.000Z",
      completed_at: "2026-11-28T12:00:00.000Z",
    };

    expect(nodeSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects metadata beyond the serialized byte bound", () => {
    const payload = {
      ...validNode(),
      metadata: { transcript: "x".repeat(70_000) },
    };

    const result = nodeSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const issue = result.error.issues.find(
      (candidate) => candidate.path.join(".") === "metadata",
    );
    expect(issue?.message).toContain("bytes");
  });

  it("rejects metadata nested beyond the depth bound", () => {
    const metadata: Record<string, unknown> = {};
    let cursor = metadata;
    for (let level = 0; level < 40; level += 1) {
      const next: Record<string, unknown> = {};
      cursor.child = next;
      cursor = next;
    }

    const result = nodeSchema.safeParse({ ...validNode(), metadata });

    expect(result.success).toBe(false);
  });

  it("rejects metadata containing a non-JSON value", () => {
    const payload = {
      ...validNode(),
      metadata: { callback: () => "not json" },
    };

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects metadata containing a secret-like key", () => {
    const payload = {
      ...validNode(),
      metadata: { transport: { api_key: "redacted" } },
    };

    const result = nodeSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const issue = result.error.issues.find(
      (candidate) => candidate.path.join(".") === "metadata.transport.api_key",
    );
    expect(issue?.message).toBe("must not contain a secret-like field");
  });

  it("accepts metadata naming an environment variable for a secret", () => {
    const payload = {
      ...validNode(),
      metadata: { transport: { api_key_env: "HERMES_API_KEY" } },
    };

    expect(nodeSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects self-review when review is required", () => {
    const payload = {
      ...validNode(),
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_hermes_main",
    };

    const result = nodeSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const issue = result.error.issues.find(
      (candidate) => candidate.path.join(".") === "reviewer_profile_id",
    );
    expect(issue?.message).toBe(
      "reviewer_profile_id must differ from executor_profile_id when review_required is true",
    );
  });

  it("accepts a reviewer distinct from the executor when review is required", () => {
    const payload = {
      ...validNode(),
      review_required: true,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_reviewer",
    };

    expect(nodeSchema.safeParse(payload).success).toBe(true);
  });

  it("accepts self-review when review is not required", () => {
    const payload = {
      ...validNode(),
      review_required: false,
      allow_decompose_override: null,
      reviewer_profile_id: "pp_hermes_main",
    };

    expect(nodeSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects a non-positive last_run_id", () => {
    const payload = { ...validNode(), last_run_id: 0 };

    expect(nodeSchema.safeParse(payload).success).toBe(false);
  });

  it("accepts positive policy_version and last_run_id values", () => {
    const node = nodeSchema.parse({
      ...validNode(),
      policy_version: 3,
      last_run_id: 19,
    });

    expect(node.policy_version).toBe(3);
    expect(node.last_run_id).toBe(19);
  });
});
