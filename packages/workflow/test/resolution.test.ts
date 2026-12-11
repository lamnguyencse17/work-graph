import {
  columnSchema,
  workNodeSchema,
  providerProfileSchema,
  type Column,
  type ColumnPolicy,
  type WorkNode,
  type Platform,
  type ProviderProfile,
  type RunRole,
} from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import {
  resolveExecutor,
  resolveReviewer,
  type WorkflowBoard,
} from "../src/resolution";

const CREATED_AT = "2026-11-28T10:00:00.000Z";

function makeProfile(
  id: string,
  platform: Platform = "hermes",
  reviewerDefault: string | null = "model-review",
): ProviderProfile {
  return providerProfileSchema.parse({
    id,
    platform,
    name: id,
    config: {},
    models: [
      { id: "model-large" },
      { id: "model-small" },
      { id: "model-review" },
    ],
    role_defaults: {
      worker: "model-large",
      orchestrator: "model-small",
      reviewer: reviewerDefault,
    },
    capabilities: {},
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  });
}

function makeNode(overrides: Partial<WorkNode> = {}): WorkNode {
  const node = workNodeSchema.parse({
    id: "n_01",
    board_id: "b_01",
    title: "Implement the workflow",
    workflow_state: "running",
    kind: "work",
    stage_node_id: "c_01",
    retry_policy: {},
    priority: 1,
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  });

  return { ...node, ...overrides };
}

function makeColumn(
  overrides: Partial<Column> = {},
  policy: Partial<ColumnPolicy> = {},
): Column {
  const column = columnSchema.parse({
    id: "c_01",
    board_id: "b_01",
    order: 0,
    name: "Running",
    guide_markdown: "Execute the assigned node.",
    workflow_state: "running",
    policy,
    retry_policy: {},
    policy_version: 4,
  });

  return { ...column, ...overrides };
}

function makeBoard(
  defaultExecutorProfileId: string | null = "pp_board",
): WorkflowBoard {
  return {
    id: "b_01",
    goal: "Ship the workflow core",
    default_executor_profile_id: defaultExecutorProfileId,
  };
}

describe("resolveExecutor", () => {
  it("prefers node profile, platform, and model over column and board defaults", () => {
    const result = resolveExecutor({
      node: makeNode({
        executor_profile_id: "pp_node",
        executor_platform: "hermes",
        model_override: "model-small",
      }),
      column: makeColumn(
        { default_executor_profile_id: "pp_column" },
        { executor_override: { platform: "claude", model: "model-review" } },
      ),
      board: makeBoard(),
      profiles: [
        makeProfile("pp_node"),
        makeProfile("pp_column", "claude"),
        makeProfile("pp_board"),
      ],
      role: "worker",
    });

    expect(result).toEqual({
      ok: true,
      platform: "hermes",
      profile_id: "pp_node",
      model: "model-small",
      issues: [],
    });
  });

  it("uses the column profile and executor override before the board default", () => {
    const result = resolveExecutor({
      node: makeNode(),
      column: makeColumn(
        { default_executor_profile_id: "pp_column" },
        { executor_override: { platform: "claude", model: "model-small" } },
      ),
      board: makeBoard(),
      profiles: [makeProfile("pp_column", "claude"), makeProfile("pp_board")],
      role: "worker",
    });

    expect(result).toEqual({
      ok: true,
      platform: "claude",
      profile_id: "pp_column",
      model: "model-small",
      issues: [],
    });
  });

  it("uses the board profile and its platform and role default when no override exists", () => {
    const result = resolveExecutor({
      node: makeNode(),
      column: makeColumn(),
      board: makeBoard(),
      profiles: [makeProfile("pp_board")],
      role: "worker",
    });

    expect(result).toEqual({
      ok: true,
      platform: "hermes",
      profile_id: "pp_board",
      model: "model-large",
      issues: [],
    });
  });

  it.each<[RunRole, string]>([
    ["worker", "model-large"],
    ["orchestrator", "model-small"],
    ["reviewer", "model-review"],
  ])("uses the %s role default model", (role, expectedModel) => {
    const result = resolveExecutor({
      node: makeNode(),
      column: makeColumn(),
      board: makeBoard(),
      profiles: [makeProfile("pp_board")],
      role,
    });

    expect(result.ok).toBe(true);
    expect(result.model).toBe(expectedModel);
  });

  it("fails closed when no executor profile is assigned", () => {
    const result = resolveExecutor({
      node: makeNode(),
      column: makeColumn(),
      board: makeBoard(null),
      profiles: [],
      role: "worker",
    });

    expect(result.ok).toBe(false);
    expect(result.profile_id).toBeNull();
    expect(result.issues.map((issue) => issue.code)).toContain(
      "executor_profile_missing",
    );
  });

  it("does not fall back when the selected node profile does not exist", () => {
    const result = resolveExecutor({
      node: makeNode({
        executor_profile_id: "pp_missing",
        executor_platform: "hermes",
      }),
      column: makeColumn({ default_executor_profile_id: "pp_column" }),
      board: makeBoard(),
      profiles: [makeProfile("pp_column"), makeProfile("pp_board")],
      role: "worker",
    });

    expect(result.ok).toBe(false);
    expect(result.profile_id).toBe("pp_missing");
    expect(result.issues.map((issue) => issue.code)).toContain(
      "executor_profile_not_found",
    );
  });

  it("rejects an ambiguous duplicate profile identity", () => {
    const profile = makeProfile("pp_board");
    const result = resolveExecutor({
      node: makeNode(),
      column: makeColumn(),
      board: makeBoard(),
      profiles: [profile, profile],
      role: "worker",
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "executor_profile_ambiguous",
    );
  });

  it("rejects a node platform that does not match the selected profile", () => {
    const result = resolveExecutor({
      node: makeNode({
        executor_profile_id: "pp_board",
        executor_platform: "claude",
      }),
      column: makeColumn(),
      board: makeBoard(),
      profiles: [makeProfile("pp_board")],
      role: "worker",
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "executor_platform_mismatch",
    );
  });

  it("rejects a column platform override that does not match the selected profile", () => {
    const result = resolveExecutor({
      node: makeNode(),
      column: makeColumn(
        { default_executor_profile_id: "pp_column" },
        { executor_override: { platform: "claude", model: null } },
      ),
      board: makeBoard(),
      profiles: [makeProfile("pp_column")],
      role: "worker",
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "executor_platform_mismatch",
    );
  });

  it("rejects a model that the selected profile does not declare", () => {
    const result = resolveExecutor({
      node: makeNode({
        executor_profile_id: "pp_board",
        executor_platform: "hermes",
        model_override: "model-missing",
      }),
      column: makeColumn(),
      board: makeBoard(),
      profiles: [makeProfile("pp_board")],
      role: "worker",
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "executor_model_not_declared",
    );
  });

  it("rejects a missing role default model", () => {
    const profile = makeProfile("pp_board");
    const result = resolveExecutor({
      node: makeNode(),
      column: makeColumn(),
      board: makeBoard(),
      profiles: [
        {
          ...profile,
          role_defaults: { ...profile.role_defaults, worker: null },
        },
      ],
      role: "worker",
    });

    expect(result.ok).toBe(false);
    expect(result.model).toBeNull();
    expect(result.issues.map((issue) => issue.code)).toContain(
      "executor_model_missing",
    );
  });
});

describe("resolveReviewer", () => {
  it("uses the board reviewer when neither the node nor the column names one", () => {
    const result = resolveReviewer({
      node: makeNode({
        executor_profile_id: "pp_worker",
        executor_platform: "hermes",
        review_required: true,
        allow_decompose_override: null,
      }),
      column: makeColumn({ default_reviewer_profile_id: null }),
      profiles: [makeProfile("pp_worker"), makeProfile("pp_board", "claude")],
      boardReviewerProfileId: "pp_board",
    });

    expect(result).toEqual({
      ok: true,
      profile_id: "pp_board",
      platform: "claude",
      model: "model-review",
      issues: [],
    });
  });

  it("keeps the column reviewer when the board names a different one", () => {
    const result = resolveReviewer({
      node: makeNode({
        executor_profile_id: "pp_worker",
        executor_platform: "hermes",
        review_required: true,
        allow_decompose_override: null,
      }),
      column: makeColumn({ default_reviewer_profile_id: "pp_column" }),
      profiles: [
        makeProfile("pp_worker"),
        makeProfile("pp_column", "claude"),
        makeProfile("pp_board"),
      ],
      boardReviewerProfileId: "pp_board",
    });

    expect(result.ok).toBe(true);
    expect(result.profile_id).toBe("pp_column");
  });

  it("uses the column reviewer default when no higher-precedence reviewer exists", () => {
    const result = resolveReviewer({
      node: makeNode({
        executor_profile_id: "pp_worker",
        executor_platform: "hermes",
        review_required: true,
        allow_decompose_override: null,
      }),
      column: makeColumn({ default_reviewer_profile_id: "pp_column" }),
      profiles: [makeProfile("pp_worker"), makeProfile("pp_column")],
    });

    expect(result).toEqual({
      ok: true,
      profile_id: "pp_column",
      platform: "hermes",
      model: "model-review",
      issues: [],
    });
  });

  it("fails closed when no reviewer profile is assigned", () => {
    const result = resolveReviewer({
      node: makeNode({ review_required: true }),
      column: makeColumn(),
      profiles: [],
    });

    expect(result.ok).toBe(false);
    expect(result.profile_id).toBeNull();
    expect(result.issues.map((issue) => issue.code)).toContain(
      "reviewer_profile_missing",
    );
  });

  it("does not fall back when the explicit reviewer profile does not exist", () => {
    const result = resolveReviewer({
      node: makeNode({
        reviewer_profile_id: "pp_missing",
        review_required: true,
        allow_decompose_override: null,
      }),
      column: makeColumn({ default_reviewer_profile_id: "pp_column" }),
      profiles: [makeProfile("pp_column"), makeProfile("pp_edge")],
    });

    expect(result.ok).toBe(false);
    expect(result.profile_id).toBe("pp_missing");
    expect(result.issues.map((issue) => issue.code)).toContain(
      "reviewer_profile_not_found",
    );
  });

  it("rejects an ambiguous duplicate reviewer profile identity", () => {
    const profile = makeProfile("pp_column");
    const result = resolveReviewer({
      node: makeNode({ review_required: true }),
      column: makeColumn({ default_reviewer_profile_id: "pp_column" }),
      profiles: [profile, profile],
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "reviewer_profile_ambiguous",
    );
  });

  it("rejects an explicit reviewer that uses the executor profile", () => {
    const result = resolveReviewer({
      node: makeNode({
        executor_profile_id: "pp_worker",
        executor_platform: "hermes",
        reviewer_profile_id: "pp_worker",
        review_required: true,
        allow_decompose_override: null,
      }),
      column: makeColumn(),
      profiles: [makeProfile("pp_worker")],
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "reviewer_not_separate",
    );
  });

  it("checks separation against the column executor when the node has no explicit executor", () => {
    const result = resolveReviewer({
      node: makeNode({ review_required: true }),
      column: makeColumn({
        default_executor_profile_id: "pp_worker",
        default_reviewer_profile_id: "pp_worker",
      }),
      profiles: [makeProfile("pp_worker")],
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "reviewer_not_separate",
    );
  });

  it("checks separation against an explicitly resolved board-default executor", () => {
    const result = resolveReviewer({
      node: makeNode({ review_required: true }),
      column: makeColumn({ default_reviewer_profile_id: "pp_board" }),
      profiles: [makeProfile("pp_board")],
      executorProfileId: "pp_board",
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "reviewer_not_separate",
    );
  });

  it("rejects a reviewer profile without a reviewer role default", () => {
    const result = resolveReviewer({
      node: makeNode({
        executor_profile_id: "pp_worker",
        executor_platform: "hermes",
        review_required: true,
        allow_decompose_override: null,
      }),
      column: makeColumn({ default_reviewer_profile_id: "pp_reviewer" }),
      profiles: [
        makeProfile("pp_worker"),
        makeProfile("pp_reviewer", "hermes", null),
      ],
    });

    expect(result.ok).toBe(false);
    expect(result.model).toBeNull();
    expect(result.issues.map((issue) => issue.code)).toContain(
      "reviewer_model_missing",
    );
  });

  it("rejects a reviewer role default that is not a declared model", () => {
    const profile = makeProfile("pp_reviewer");
    const result = resolveReviewer({
      node: makeNode({
        executor_profile_id: "pp_worker",
        executor_platform: "hermes",
        review_required: true,
        allow_decompose_override: null,
      }),
      column: makeColumn({ default_reviewer_profile_id: "pp_reviewer" }),
      profiles: [
        makeProfile("pp_worker"),
        {
          ...profile,
          role_defaults: {
            ...profile.role_defaults,
            reviewer: "model-missing",
          },
        },
      ],
    });

    expect(result.ok).toBe(false);
    expect(result.issues.map((issue) => issue.code)).toContain(
      "reviewer_model_not_declared",
    );
  });
});
