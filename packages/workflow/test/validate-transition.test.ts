import { describe, expect, it } from "vitest";
import {
  columnSchema,
  jsonValueSchema,
  workNodeSchema,
  providerProfileSchema,
  transitionProposalSchema,
  runSchema,
  type Column,
  type ColumnPolicy,
  type JsonValue,
  type WorkNode,
  type ProviderProfile,
  type Run,
  type TransitionProposal,
} from "@work-graph/contracts";
import type {
  ExecutorResolution,
  GraphSnapshot,
  ReviewerResolution,
} from "@work-graph/graph";
import {
  validateTransition,
  type TransitionArtifact,
  type TransitionCheck,
  type ValidateTransitionInput,
} from "../src/validate-transition";
import type { WorkflowBoard } from "../src/resolution";
import * as ids from "./support/ids";

const TIMESTAMP = "2026-11-29T10:00:00.000Z";
const ENDED_AT = "2026-11-29T10:05:00.000Z";

function makeColumn(
  id: string,
  workflowState: string,
  policy: Partial<ColumnPolicy> = {},
  overrides: Partial<Column> = {},
): Column {
  return columnSchema.parse({
    id,
    board_id: "b_01",
    order: 0,
    name: workflowState,
    description: "",
    guide_markdown: `Guide for ${workflowState}.`,
    color_token: null,
    icon: null,
    workflow_state: workflowState,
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
      ...policy,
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
    ...overrides,
  });
}

function makeNode(overrides: Partial<WorkNode> = {}): WorkNode {
  return workNodeSchema.parse({
    id: "n_01",
    board_id: "b_01",
    title: "Implement transition validation",
    body: "",
    workflow_state: "running",
    kind: "work",
    stage_node_id: "c_running",
    executor_platform: "hermes",
    executor_profile_id: "pp_worker",
    model_override: null,
    reviewer_profile_id: null,
    review_required: false,
    allow_decompose_override: null,
    retry_policy: {
      max_attempts: 2,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: [],
      allowed_models: [],
      non_retriable_reasons: [],
    },
    workspace_id: "w_01",
    priority: 1,
    acceptance_criteria: [],
    result: null,
    metadata: {},
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    completed_at: null,
    parent_node_id: null,
    external_ref: null,
    policy_version: 1,
    last_run_id: 42,
    ...overrides,
  });
}

function makeRun(overrides: Partial<Run> = {}): Run {
  return runSchema.parse({
    id: 42,
    node_id: "n_01",
    platform: "hermes",
    model: "hermes-large",
    executor_profile_id: "pp_worker",
    policy_version: 1,
    provider_session_id: "ps_01",
    role: "worker",
    status: "completing",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: "w_01",
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: TIMESTAMP,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
    created_at: TIMESTAMP,
    ...overrides,
  });
}

function makeProfile(
  id: string,
  platform: ProviderProfile["platform"],
  model: string,
): ProviderProfile {
  return providerProfileSchema.parse({
    id,
    platform,
    name: id,
    config: {},
    models: [{ id: model }],
    role_defaults: {
      worker: model,
      orchestrator: model,
      reviewer: model,
    },
    capabilities: {},
    tool_permissions: {
      allowed_tools: [],
      denied_tools: [],
      filesystem_scope: "workspace",
      network_access: false,
    },
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
  });
}

const PROFILES = [
  makeProfile("pp_worker", "hermes", "hermes-large"),
  makeProfile("pp_reviewer", "claude", "claude-opus"),
];

const BOARD: WorkflowBoard = {
  id: "b_01",
  goal: "Ship deterministic workflow validation.",
  default_executor_profile_id: "pp_worker",
};

function makeProposal(
  overrides: Partial<TransitionProposal> = {},
): TransitionProposal {
  return transitionProposalSchema.parse({
    node_id: "n_01",
    run_id: 42,
    proposed_state: "review",
    summary: "Implementation is ready for review.",
    evidence: [{ type: "artifact", id: "a_diff" }],
    completed_checks: [],
    unresolved_risks: [],
    approval_request: null,
    ...overrides,
  });
}

function makeArtifact(
  overrides: Partial<TransitionArtifact> = {},
): TransitionArtifact {
  return {
    id: "a_diff",
    name: "diff_summary",
    node_id: "n_01",
    run_id: 42,
    available: true,
    ...overrides,
  };
}

function makeCheck(overrides: Partial<TransitionCheck> = {}): TransitionCheck {
  return {
    name: "unit",
    status: "passed",
    node_id: "n_01",
    run_id: 42,
    ...overrides,
  };
}

function makeGraph(
  node: WorkNode,
  currentColumn: Column,
  targetColumn: Column,
  run: Run,
  overrides: Partial<GraphSnapshot> = {},
): GraphSnapshot {
  const executorResolution: ExecutorResolution = {
    platform: "hermes",
    profile_id: "pp_worker",
    model: "hermes-large",
    available: true,
  };
  const reviewerResolution: ReviewerResolution = {
    profile_id: "pp_reviewer",
    available: true,
    separate: true,
  };

  return {
    nodes: [node],
    edges: [],
    columns: [currentColumn, targetColumn],
    runs: [run],
    interactions: [],
    artifacts: [],
    workspaces: [{ id: "w_01", node_id: node.id, available: true }],
    executor_resolutions: new Map([[node.id, executorResolution]]),
    reviewer_resolutions: new Map([[node.id, reviewerResolution]]),
    can_create_workspace: true,
    ...overrides,
  };
}

function makeInput(
  overrides: Partial<ValidateTransitionInput> = {},
): ValidateTransitionInput {
  const node = overrides.node ?? makeNode();
  const run = overrides.run ?? makeRun();
  const currentColumn =
    overrides.currentColumn ??
    makeColumn("c_running", "running", { allowed_to: ["review", "ready"] });
  const targetColumn =
    overrides.targetColumn ??
    makeColumn(
      "c_review",
      "review",
      { allowed_from: ["running"] },
      { default_reviewer_profile_id: "pp_reviewer" },
    );

  return {
    proposal: overrides.proposal ?? makeProposal(),
    node,
    run,
    currentColumn,
    targetColumn,
    graph: overrides.graph ?? makeGraph(node, currentColumn, targetColumn, run),
    board: overrides.board ?? BOARD,
    profiles: overrides.profiles ?? PROFILES,
    facts: overrides.facts ?? new Map(),
    targetWipCount: overrides.targetWipCount ?? 0,
    artifacts: overrides.artifacts ?? [makeArtifact()],
    checks: overrides.checks ?? [makeCheck()],
  };
}

function facts(
  entries: ReadonlyArray<readonly [string, JsonValue]>,
): ReadonlyMap<string, JsonValue> {
  return new Map(entries);
}

function expectIssue(
  result: ReturnType<typeof validateTransition>,
  code: string,
  path: Array<string | number>,
  message?: string,
): void {
  expect(result.valid).toBe(false);
  const issue = result.issues.find(
    (candidate) =>
      candidate.code === code &&
      JSON.stringify(candidate.path) === JSON.stringify(path) &&
      (message === undefined || candidate.message === message),
  );
  expect(
    issue,
    `expected ${code} at ${JSON.stringify(path)}; got ${JSON.stringify(result)}`,
  ).toBeDefined();
}

function expectOnlyIssue(
  result: ReturnType<typeof validateTransition>,
  code: string,
  path: Array<string | number>,
  message?: string,
): void {
  expect(result.valid).toBe(false);
  expect(result.issues).toHaveLength(1);
  expectIssue(result, code, path, message);
}

describe("validateTransition", () => {
  it("accepts a valid proposal without mutating it", () => {
    const input = makeInput();
    const before = structuredClone(input);

    const result = validateTransition(input);

    expect(result).toEqual({ valid: true, issues: [] });
    expect(input).toEqual(before);
  });

  describe("schema gate", () => {
    it("returns structured schema issues before inspecting ownership", () => {
      const result = validateTransition(
        makeInput({
          proposal: {
            node_id: "n_other",
            proposed_state: "review",
            summary: "Missing run id.",
          },
          node: makeNode({ id: ids.nodeId("n_other") }),
        }),
      );

      expect(result.valid).toBe(false);
      expect(result.issues.length).toBeGreaterThan(0);
      expect(
        result.issues.every((issue) => issue.code === "schema_invalid"),
      ).toBe(true);
      expect(result.issues.map((issue) => issue.path)).toContainEqual([
        "proposal",
        "run_id",
      ]);
      expect(result.issues[0]?.message.length).toBeGreaterThan(0);
    });

    it("rejects unknown proposal fields", () => {
      const result = validateTransition(
        makeInput({
          proposal: { ...makeProposal(), unexpected_field: true },
        }),
      );

      expectOnlyIssue(
        result,
        "schema_invalid",
        ["proposal"],
        'Unrecognized key: "unexpected_field"',
      );
    });
  });

  describe("run ownership gate", () => {
    it("rejects a proposal for another node", () => {
      const result = validateTransition(
        makeInput({ proposal: makeProposal({ node_id: "n_other" }) }),
      );

      expectOnlyIssue(
        result,
        "run_ownership_mismatch",
        ["proposal", "node_id"],
        "proposal node_id must match the validated node",
      );
    });

    it("rejects a proposal for another run", () => {
      const result = validateTransition(
        makeInput({ proposal: makeProposal({ run_id: 41 }) }),
      );

      expectOnlyIssue(
        result,
        "run_ownership_mismatch",
        ["proposal", "run_id"],
        "proposal run_id must match the validated run",
      );
    });

    it("rejects a run owned by another node", () => {
      const result = validateTransition(
        makeInput({ run: makeRun({ node_id: ids.nodeId("n_other") }) }),
      );

      expectOnlyIssue(
        result,
        "run_ownership_mismatch",
        ["run", "node_id"],
        "run must belong to the validated node",
      );
    });

    it("rejects a completed run", () => {
      const result = validateTransition(
        makeInput({
          run: makeRun({ status: "completed", ended_at: ENDED_AT }),
        }),
      );

      expectOnlyIssue(
        result,
        "run_ownership_mismatch",
        ["run", "status"],
        "run must have an active status",
      );
    });

    it("rejects a failed run", () => {
      const result = validateTransition(
        makeInput({
          run: makeRun({
            status: "failed",
            ended_at: ENDED_AT,
            retryability: "non_retriable",
            retry_reason: "The provider rejected the request permanently.",
            retry_actions: [
              { action: "stop", enabled: true, disabled_reason: null },
            ],
            error: {
              code: "provider_rejected",
              message: "The provider rejected the request.",
              detail: null,
            },
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "run_ownership_mismatch",
        ["run", "status"],
        "run must have an active status",
      );
    });

    it.each(["queued", "starting"] as const)(
      "rejects a %s run before execution is active",
      (status) => {
        const result = validateTransition(
          makeInput({
            run: makeRun(
              status === "queued"
                ? { status, workspace_id: null, started_at: null }
                : { status, started_at: null },
            ),
          }),
        );

        expectOnlyIssue(
          result,
          "run_ownership_mismatch",
          ["run", "status"],
          "run must have an active status",
        );
      },
    );

    it("rejects a run that is not the node's last run", () => {
      const result = validateTransition(
        makeInput({ node: makeNode({ last_run_id: 41 }) }),
      );

      expectOnlyIssue(
        result,
        "run_ownership_mismatch",
        ["node", "last_run_id"],
        "node last_run_id must match the validated run",
      );
    });

    it("rejects a node outside the board", () => {
      const result = validateTransition(
        makeInput({ node: makeNode({ board_id: ids.boardId("b_other") }) }),
      );

      expectOnlyIssue(
        result,
        "run_ownership_mismatch",
        ["node", "board_id"],
        "node must belong to the validated board",
      );
    });

    it("rejects a target column outside the board", () => {
      const result = validateTransition(
        makeInput({
          targetColumn: makeColumn(
            "c_review",
            "review",
            {},
            { board_id: ids.boardId("b_other") },
          ),
        }),
      );

      expectOnlyIssue(
        result,
        "run_ownership_mismatch",
        ["targetColumn", "board_id"],
        "target column must belong to the validated board",
      );
    });
  });

  describe("current state gate", () => {
    it("rejects a stale node workflow state", () => {
      const result = validateTransition(
        makeInput({ node: makeNode({ workflow_state: "todo" }) }),
      );

      expectOnlyIssue(
        result,
        "current_state_mismatch",
        ["node", "workflow_state"],
        "node workflow_state must match the current column",
      );
    });

    it("rejects a stale node column", () => {
      const result = validateTransition(
        makeInput({ node: makeNode({ stage_node_id: ids.stageId("c_todo") }) }),
      );

      expectOnlyIssue(
        result,
        "current_state_mismatch",
        ["node", "stage_node_id"],
        "the node's stage must match the current column",
      );
    });

    it("rejects a graph snapshot with a different current state", () => {
      const input = makeInput();
      const graph = makeGraph(
        makeNode({ workflow_state: "todo" }),
        input.currentColumn,
        input.targetColumn,
        input.run,
      );
      const result = validateTransition(makeInput({ graph }));

      expectOnlyIssue(
        result,
        "current_state_mismatch",
        ["graph", "nodes"],
        "graph snapshot must contain the node in its current state",
      );
    });
  });

  describe("allowed transition gate", () => {
    it("rejects a target omitted from the source allowed_to list", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["blocked"],
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "transition_not_allowed",
        ["currentColumn", "policy", "allowed_to"],
        "transition from running to review is not allowed",
      );
    });

    it("rejects a source omitted from a non-empty allowed_from list", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_from: ["todo"],
            allowed_to: ["review"],
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "transition_not_allowed",
        ["currentColumn", "policy", "allowed_from"],
        "transition from running to review is not allowed",
      );
    });

    it("treats an empty allowed_from list as unrestricted sources", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
          }),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("rejects a proposal whose state does not match the target column", () => {
      const result = validateTransition(
        makeInput({
          targetColumn: makeColumn(
            "c_review",
            "review",
            {},
            { workflow_state: "done" },
          ),
        }),
      );

      expectOnlyIssue(
        result,
        "transition_not_allowed",
        ["targetColumn", "workflow_state"],
        "target column workflow_state must match proposed_state",
      );
    });
  });

  describe("resolution gate", () => {
    it("fails closed when no executor profile resolves", () => {
      const result = validateTransition(
        makeInput({
          node: makeNode({
            executor_platform: null,
            executor_profile_id: null,
          }),
          board: { ...BOARD, default_executor_profile_id: null },
          profiles: [],
        }),
      );

      expectOnlyIssue(
        result,
        "executor_profile_missing",
        ["resolution", "executor"],
        "No executor profile is assigned by the node, column, or board.",
      );
    });

    it("reports a selected executor profile that does not exist", () => {
      const result = validateTransition(
        makeInput({ profiles: [PROFILES[1]!] }),
      );

      expectOnlyIssue(
        result,
        "executor_profile_not_found",
        ["resolution", "executor"],
        "The selected executor profile does not exist.",
      );
    });

    it("reports an executor platform that the profile does not support", () => {
      const result = validateTransition(
        makeInput({
          node: makeNode({
            executor_platform: null,
            executor_profile_id: null,
          }),
          targetColumn: makeColumn("c_review", "review", {
            executor_override: { platform: "claude", model: null },
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "executor_platform_mismatch",
        ["resolution", "executor"],
        "The selected executor platform is not supported by the profile.",
      );
    });

    it("reports a reviewer profile that does not exist", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "reviewer_required",
          }),
          profiles: [PROFILES[0]!],
        }),
      );

      expectOnlyIssue(
        result,
        "reviewer_profile_not_found",
        ["resolution", "reviewer"],
        "The selected reviewer profile does not exist.",
      );
    });

    it("rejects a reviewer that resolves to the executor profile", () => {
      const result = validateTransition(
        makeInput({
          node: makeNode({ reviewer_profile_id: "pp_worker" }),
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "reviewer_required",
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "reviewer_not_separate",
        ["resolution", "reviewer"],
        "The reviewer profile must differ from the executor profile.",
      );
    });
  });

  describe("readiness gate", () => {
    it("does not evaluate ready-only graph gates for another target", () => {
      const input = makeInput();
      const graph = makeGraph(
        input.node,
        input.currentColumn,
        input.targetColumn,
        input.run,
        {
          executor_resolutions: new Map(),
        },
      );
      const result = validateTransition(makeInput({ graph }));

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("rejects a ready target with an unsatisfied blocking edge", () => {
      const currentColumn = makeColumn("c_running", "running", {
        allowed_to: ["ready"],
      });
      const targetColumn = makeColumn("c_ready", "ready");
      const node = makeNode();
      const run = makeRun({ status: "running" });
      const graph = makeGraph(node, currentColumn, targetColumn, run, {
        nodes: [node, makeNode({ id: ids.nodeId("n_parent") })],
        runs: [],
        edges: [
          {
            id: "e_block",
            board_id: ids.boardId("b_01"),
            source_node_id: ids.nodeId("n_parent"),
            target_node_id: ids.nodeId("n_01"),
            type: "blocks",
            required: true,
            label: null,
            metadata: {},
            created_at: TIMESTAMP,
          },
        ],
      });
      const result = validateTransition(
        makeInput({
          currentColumn,
          targetColumn,
          node,
          run,
          graph,
          proposal: makeProposal({ proposed_state: "ready" }),
        }),
      );

      expectOnlyIssue(
        result,
        "graph_not_ready",
        ["graph", "readiness"],
        "required blocks edge e_block is not satisfied",
      );
    });

    it("accepts a ready target when graph readiness passes", () => {
      const currentColumn = makeColumn("c_running", "running", {
        allowed_to: ["ready"],
      });
      const targetColumn = makeColumn("c_ready", "ready");
      const node = makeNode();
      const run = makeRun({ status: "running" });
      const graph = makeGraph(node, currentColumn, targetColumn, run, {
        runs: [],
      });
      const result = validateTransition(
        makeInput({
          currentColumn,
          targetColumn,
          node,
          run,
          graph,
          proposal: makeProposal({ proposed_state: "ready" }),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });
  });

  describe("entry and exit criteria gate", () => {
    it("reports every unmet exit criterion in policy order", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            exit_criteria: ["implementation_complete", "tests_recorded"],
          }),
          facts: facts([["implementation_complete", true]]),
        }),
      );

      expectOnlyIssue(
        result,
        "exit_criterion_unmet",
        ["facts", "tests_recorded"],
        'exit criterion "tests_recorded" is not satisfied',
      );
    });

    it("reports an unmet target entry criterion", () => {
      const result = validateTransition(
        makeInput({
          targetColumn: makeColumn("c_review", "review", {
            entry_criteria: ["implementation_run_completed"],
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "entry_criterion_unmet",
        ["facts", "implementation_run_completed"],
        'entry criterion "implementation_run_completed" is not satisfied',
      );
    });

    it.each([true, 1, "recorded", ["evidence"], { recorded: true }])(
      "accepts a structured truthy criterion fact: %j",
      (value) => {
        const result = validateTransition(
          makeInput({
            currentColumn: makeColumn("c_running", "running", {
              allowed_to: ["review"],
              exit_criteria: ["implementation_complete"],
            }),
            facts: facts([["implementation_complete", value]]),
          }),
        );

        expect(result).toEqual({ valid: true, issues: [] });
      },
    );

    it.each([false, 0, "", [], {}])(
      "rejects a structured falsy criterion fact: %j",
      (value) => {
        const result = validateTransition(
          makeInput({
            currentColumn: makeColumn("c_running", "running", {
              allowed_to: ["review"],
              exit_criteria: ["implementation_complete"],
            }),
            facts: facts([["implementation_complete", value]]),
          }),
        );

        expectOnlyIssue(
          result,
          "exit_criterion_unmet",
          ["facts", "implementation_complete"],
          'exit criterion "implementation_complete" is not satisfied',
        );
      },
    );

    it("does not execute guide text as policy", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn(
            "c_running",
            "running",
            { allowed_to: ["review"] },
            { guide_markdown: "Never allow this transition." },
          ),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });
  });

  describe("required artifacts gate", () => {
    it("accepts a named available artifact from the current node and run", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_artifacts: ["diff_summary"],
          }),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("rejects a required artifact that is not referenced by the proposal", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_artifacts: ["test_result"],
          }),
          proposal: makeProposal({ evidence: [] }),
        }),
      );

      expectOnlyIssue(
        result,
        "required_artifact_missing",
        ["proposal", "evidence"],
        'required artifact "test_result" is missing',
      );
    });

    it("enforces artifacts required by the target column", () => {
      const result = validateTransition(
        makeInput({
          targetColumn: makeColumn("c_review", "review", {
            allowed_from: ["running"],
            required_artifacts: ["diff_summary"],
          }),
          proposal: makeProposal({ evidence: [] }),
        }),
      );

      expectOnlyIssue(
        result,
        "required_artifact_missing",
        ["proposal", "evidence"],
        'required artifact "diff_summary" is missing',
      );
    });

    it("rejects an evidence reference to an unknown artifact", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_artifacts: ["diff_summary"],
          }),
          proposal: makeProposal({
            evidence: [{ type: "artifact", id: "a_missing" }],
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "artifact_not_found",
        ["proposal", "evidence", 0, "id"],
        'artifact evidence "a_missing" does not resolve to a durable artifact',
      );
    });

    it("rejects an unavailable required artifact", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_artifacts: ["diff_summary"],
          }),
          artifacts: [makeArtifact({ available: false })],
        }),
      );

      expectOnlyIssue(
        result,
        "artifact_unavailable",
        ["artifacts", 0, "available"],
        'required artifact "diff_summary" is unavailable',
      );
    });

    it("rejects a required artifact from another run", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_artifacts: ["diff_summary"],
          }),
          artifacts: [makeArtifact({ run_id: 41 })],
        }),
      );

      expectOnlyIssue(
        result,
        "artifact_ownership_mismatch",
        ["artifacts", 0, "run_id"],
        'required artifact "diff_summary" must belong to the current node and run',
      );
    });

    it("rejects forged extra artifact evidence even when required evidence exists", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_artifacts: ["diff_summary"],
          }),
          proposal: makeProposal({
            evidence: [
              { type: "artifact", id: "a_diff" },
              { type: "artifact", id: "a_other" },
            ],
          }),
          artifacts: [
            makeArtifact(),
            makeArtifact({ id: "a_other", node_id: "n_other" }),
          ],
        }),
      );

      expectOnlyIssue(
        result,
        "artifact_ownership_mismatch",
        ["artifacts", 1, "node_id"],
        'artifact evidence "a_other" must belong to the current node and run',
      );
    });
  });

  describe("required checks gate", () => {
    it("accepts a completed check with a passed durable result", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_checks: ["unit"],
          }),
          proposal: makeProposal({ completed_checks: ["unit"] }),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("rejects a required check missing from completed_checks", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_checks: ["unit"],
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "required_check_missing",
        ["proposal", "completed_checks"],
        'required check "unit" is missing from completed_checks',
      );
    });

    it("enforces checks required by the target column", () => {
      const result = validateTransition(
        makeInput({
          targetColumn: makeColumn("c_review", "review", {
            allowed_from: ["running"],
            required_checks: ["unit"],
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "required_check_missing",
        ["proposal", "completed_checks"],
        'required check "unit" is missing from completed_checks',
      );
    });

    it("rejects a completed check without a durable result", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_checks: ["unit"],
          }),
          proposal: makeProposal({ completed_checks: ["unit"] }),
          checks: [],
        }),
      );

      expectOnlyIssue(
        result,
        "required_check_missing",
        ["checks"],
        'required check "unit" has no durable result',
      );
    });

    it.each(["failed", "skipped"] as const)(
      "rejects a required check with %s status",
      (status) => {
        const result = validateTransition(
          makeInput({
            currentColumn: makeColumn("c_running", "running", {
              allowed_to: ["review"],
              required_checks: ["unit"],
            }),
            proposal: makeProposal({ completed_checks: ["unit"] }),
            checks: [makeCheck({ status })],
          }),
        );

        expectOnlyIssue(
          result,
          "required_check_not_passed",
          ["checks", 0, "status"],
          'required check "unit" must pass for the current node and run',
        );
      },
    );

    it("rejects a passing check result from another run", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_checks: ["unit"],
          }),
          proposal: makeProposal({ completed_checks: ["unit"] }),
          checks: [makeCheck({ run_id: 41 })],
        }),
      );

      expectOnlyIssue(
        result,
        "required_check_not_passed",
        ["checks", 0, "run_id"],
        'required check "unit" must pass for the current node and run',
      );
    });
  });

  describe("approval policy gate", () => {
    it("requires a human request under human_required", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "human_required",
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "approval_required",
        ["proposal", "approval_request"],
        "human approval is required",
      );
    });

    it("enforces approval required by the target column", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["done"],
          }),
          targetColumn: makeColumn("c_done", "done", {
            allowed_from: ["running"],
            approval_policy: "human_required",
          }),
          proposal: makeProposal({ proposed_state: "done" }),
        }),
      );

      expectOnlyIssue(
        result,
        "approval_required",
        ["proposal", "approval_request"],
        "human approval is required",
      );
    });

    it("rejects a reviewer request when human approval is required", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "human_required",
          }),
          proposal: makeProposal({
            approval_request: {
              approver: "reviewer",
              reason: "Review please.",
            },
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "approval_request_mismatch",
        ["proposal", "approval_request", "approver"],
        "human_required policy requires a human approval request",
      );
    });

    it("accepts a human approval request", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "human_required",
          }),
          proposal: makeProposal({
            approval_request: {
              approver: "human",
              reason: "Confirm completion.",
            },
          }),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("requires a reviewer request under reviewer_required", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "reviewer_required",
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "approval_required",
        ["proposal", "approval_request"],
        "reviewer approval is required",
      );
    });

    it("accepts a request for a separately resolved reviewer", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "reviewer_required",
          }),
          proposal: makeProposal({
            approval_request: {
              approver: "reviewer",
              reason: "Review the implementation.",
            },
          }),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("allows an orchestrator to request a separate reviewer without becoming the reviewer", () => {
      const result = validateTransition(
        makeInput({
          run: makeRun({ role: "orchestrator" }),
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "reviewer_required",
          }),
          proposal: makeProposal({
            approval_request: {
              approver: "reviewer",
              reason: "Assign independent review.",
            },
          }),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("accepts a reviewer run bound to a different reviewed run", () => {
      const result = validateTransition(
        makeInput({
          run: makeRun({ role: "reviewer", reviewed_run_id: ids.runId(41) }),
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "reviewer_required",
          }),
          proposal: makeProposal({
            approval_request: {
              approver: "reviewer",
              reason: "Independent review complete.",
            },
          }),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it.each([
      ["eq", 2, 2],
      ["neq", 2, 3],
      ["gt", 3, 2],
      ["gte", 2, 2],
      ["lt", 1, 2],
      ["lte", 2, 2],
      ["in", "high", ["high", "critical"]],
      ["not_in", "low", ["high", "critical"]],
    ] as const)(
      "requires approval when structured %s condition is true",
      (operator, actual, expected) => {
        const result = validateTransition(
          makeInput({
            currentColumn: makeColumn("c_running", "running", {
              allowed_to: ["review"],
              approval_policy: "conditional",
              approval_condition: {
                fact: "risk_level",
                operator,
                value: jsonValueSchema.parse(expected),
              },
            }),
            facts: facts([["risk_level", actual]]),
          }),
        );

        expectOnlyIssue(
          result,
          "approval_required",
          ["proposal", "approval_request"],
          "conditional approval is required",
        );
      },
    );

    it("does not require approval when a structured condition is false", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "conditional",
            approval_condition: {
              fact: "risk_level",
              operator: "eq",
              value: "high",
            },
          }),
          facts: facts([["risk_level", "low"]]),
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("fails closed when a conditional fact is missing", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "conditional",
            approval_condition: {
              fact: "risk_level",
              operator: "eq",
              value: "high",
            },
          }),
        }),
      );

      expectOnlyIssue(
        result,
        "approval_condition_fact_missing",
        ["facts", "risk_level"],
        'approval condition fact "risk_level" is missing',
      );
    });

    it("uses structural JSON equality for conditional facts", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "conditional",
            approval_condition: {
              fact: "review_scope",
              operator: "eq",
              value: { files: ["src", "test"], required: true },
            },
          }),
          facts: facts([
            ["review_scope", { required: true, files: ["src", "test"] }],
          ]),
        }),
      );

      expectOnlyIssue(
        result,
        "approval_required",
        ["proposal", "approval_request"],
        "conditional approval is required",
      );
    });
  });

  describe("target WIP gate", () => {
    it("rejects a transition when the target is at its WIP limit", () => {
      const result = validateTransition(
        makeInput({
          targetColumn: makeColumn("c_review", "review", { wip_limit: 3 }),
          targetWipCount: 3,
        }),
      );

      expectOnlyIssue(
        result,
        "target_wip_limit_reached",
        ["targetColumn", "policy", "wip_limit"],
        "target WIP limit reached: 3",
      );
    });

    it("accepts a transition below the target WIP limit", () => {
      const result = validateTransition(
        makeInput({
          targetColumn: makeColumn("c_review", "review", { wip_limit: 3 }),
          targetWipCount: 2,
        }),
      );

      expect(result).toEqual({ valid: true, issues: [] });
    });

    it("allows any current count when the target has no WIP limit", () => {
      const result = validateTransition(makeInput({ targetWipCount: 999 }));

      expect(result).toEqual({ valid: true, issues: [] });
    });
  });

  describe("gate order", () => {
    it("runs schema before ownership", () => {
      const result = validateTransition(
        makeInput({
          proposal: { ...makeProposal(), run_id: "not-a-number" },
          node: makeNode({ board_id: ids.boardId("b_other") }),
        }),
      );

      expect(result.issues[0]?.code).toBe("schema_invalid");
    });

    it("runs ownership before current state and allowed transition", () => {
      const result = validateTransition(
        makeInput({
          proposal: makeProposal({ run_id: 41 }),
          node: makeNode({ workflow_state: "todo" }),
          currentColumn: makeColumn("c_running", "running", { allowed_to: [] }),
        }),
      );

      expect(result.issues[0]?.code).toBe("run_ownership_mismatch");
    });

    it("runs current state before allowed transition and resolution", () => {
      const result = validateTransition(
        makeInput({
          node: makeNode({ workflow_state: "todo" }),
          currentColumn: makeColumn("c_running", "running", { allowed_to: [] }),
          profiles: [],
        }),
      );

      expect(result.issues[0]?.code).toBe("current_state_mismatch");
    });

    it("runs allowed transition before resolution and readiness", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", { allowed_to: [] }),
          profiles: [],
          targetColumn: makeColumn("c_ready", "ready"),
          proposal: makeProposal({ proposed_state: "ready" }),
        }),
      );

      expect(result.issues[0]?.code).toBe("transition_not_allowed");
    });

    it("runs resolution before readiness and evidence", () => {
      const input = makeInput();
      const result = validateTransition(
        makeInput({
          profiles: [],
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["ready"],
            exit_criteria: ["missing"],
          }),
          targetColumn: makeColumn("c_ready", "ready"),
          proposal: makeProposal({ proposed_state: "ready" }),
          graph: makeGraph(
            input.node,
            input.currentColumn,
            input.targetColumn,
            input.run,
            {
              executor_resolutions: new Map(),
            },
          ),
        }),
      );

      expect(result.issues[0]?.code).toBe("executor_profile_not_found");
    });

    it("runs readiness before criteria and evidence", () => {
      const currentColumn = makeColumn("c_running", "running", {
        allowed_to: ["ready"],
        exit_criteria: ["missing"],
      });
      const targetColumn = makeColumn("c_ready", "ready");
      const node = makeNode();
      const run = makeRun({ status: "running" });
      const graph = makeGraph(node, currentColumn, targetColumn, run, {
        runs: [],
        executor_resolutions: new Map(),
      });
      const result = validateTransition(
        makeInput({
          currentColumn,
          targetColumn,
          node,
          run,
          graph,
          proposal: makeProposal({ proposed_state: "ready", evidence: [] }),
        }),
      );

      expect(result.issues[0]?.code).toBe("graph_not_ready");
    });

    it("runs criteria before artifacts and checks", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            exit_criteria: ["missing"],
            required_artifacts: ["diff_summary"],
            required_checks: ["unit"],
          }),
          proposal: makeProposal({ evidence: [] }),
        }),
      );

      expect(result.issues[0]?.code).toBe("exit_criterion_unmet");
    });

    it("runs artifacts before checks and approval", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_artifacts: ["diff_summary"],
            required_checks: ["unit"],
            approval_policy: "human_required",
          }),
          proposal: makeProposal({ evidence: [] }),
        }),
      );

      expect(result.issues[0]?.code).toBe("required_artifact_missing");
    });

    it("runs checks before approval and WIP", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            required_checks: ["unit"],
            approval_policy: "human_required",
          }),
          targetColumn: makeColumn("c_review", "review", { wip_limit: 1 }),
          targetWipCount: 1,
        }),
      );

      expect(result.issues[0]?.code).toBe("required_check_missing");
    });

    it("runs approval before WIP", () => {
      const result = validateTransition(
        makeInput({
          currentColumn: makeColumn("c_running", "running", {
            allowed_to: ["review"],
            approval_policy: "human_required",
          }),
          targetColumn: makeColumn("c_review", "review", { wip_limit: 1 }),
          targetWipCount: 1,
        }),
      );

      expect(result.issues[0]?.code).toBe("approval_required");
    });
  });

  it("rejects non-JSON conditional facts without throwing", () => {
    const invalidFact = Number.POSITIVE_INFINITY;
    expect(jsonValueSchema.safeParse(invalidFact).success).toBe(false);

    const result = validateTransition(
      makeInput({
        currentColumn: makeColumn("c_running", "running", {
          allowed_to: ["review"],
          approval_policy: "conditional",
          approval_condition: { fact: "risk_level", operator: "gt", value: 1 },
        }),
        facts: facts([["risk_level", invalidFact]]),
      }),
    );

    expectOnlyIssue(
      result,
      "approval_condition_invalid",
      ["facts", "risk_level"],
      'approval condition fact "risk_level" must be a bounded JSON value',
    );
  });

  it("is deterministic across repeated validation", () => {
    const input = makeInput({
      currentColumn: makeColumn("c_running", "running", {
        allowed_to: ["review"],
        required_artifacts: ["diff_summary"],
        required_checks: ["unit"],
        approval_policy: "human_required",
      }),
      proposal: makeProposal({
        completed_checks: ["unit"],
        approval_request: { approver: "human", reason: "Confirm completion." },
      }),
    });

    expect(validateTransition(input)).toEqual(validateTransition(input));
  });
});

describe("validateTransition refusals the mutation report found unreached", () => {
  it("refuses a node that belongs to another board", () => {
    const result = validateTransition(
      makeInput({ node: makeNode({ board_id: ids.boardId("b_02") }) }),
    );

    expectIssue(result, "run_ownership_mismatch", ["node", "board_id"]);
  });

  it("refuses a current column that belongs to another board", () => {
    const result = validateTransition(
      makeInput({
        currentColumn: makeColumn(
          "c_running",
          "running",
          { allowed_to: ["review", "ready"] },
          { board_id: ids.boardId("b_02") },
        ),
      }),
    );

    expectIssue(result, "run_ownership_mismatch", [
      "currentColumn",
      "board_id",
    ]);
  });

  it("refuses an artifact that belongs to another run", () => {
    const result = validateTransition(
      makeInput({ artifacts: [makeArtifact({ run_id: 99 })] }),
    );

    expect(
      result.issues.map((entry) => entry.code),
      "evidence pointing at somebody else's artifact is not evidence",
    ).toContain("artifact_ownership_mismatch");
  });

  it("refuses an artifact that is no longer available", () => {
    const result = validateTransition(
      makeInput({ artifacts: [makeArtifact({ available: false })] }),
    );

    expect(result.issues.map((entry) => entry.code)).toContain(
      "artifact_unavailable",
    );
  });

  it("refuses a column whose required check did not pass", () => {
    const result = validateTransition(
      makeInput({
        targetColumn: makeColumn(
          "c_review",
          "review",
          { allowed_from: ["running"], required_checks: ["unit"] },
          { default_reviewer_profile_id: "pp_reviewer" },
        ),
        // A check has to be claimed by the proposal before its stored result is
        // read; without this the validator reports the check as missing instead.
        proposal: makeProposal({ completed_checks: ["unit"] }),
        checks: [makeCheck({ status: "failed" })],
      }),
    );

    expect(result.issues.map((entry) => entry.code)).toContain(
      "required_check_not_passed",
    );
  });

  it("asks for human approval when the column requires it and none was requested", () => {
    const result = validateTransition(
      makeInput({
        targetColumn: makeColumn(
          "c_review",
          "review",
          { allowed_from: ["running"], approval_policy: "human_required" },
          { default_reviewer_profile_id: "pp_reviewer" },
        ),
      }),
    );

    expectIssue(
      result,
      "approval_required",
      ["proposal", "approval_request"],
      "human approval is required",
    );
  });

  it("refuses an approval request whose approver the policy cannot accept", () => {
    const result = validateTransition(
      makeInput({
        targetColumn: makeColumn(
          "c_review",
          "review",
          { allowed_from: ["running"], approval_policy: "human_required" },
          { default_reviewer_profile_id: "pp_reviewer" },
        ),
        proposal: makeProposal({
          approval_request: { approver: "reviewer", reason: "self review" },
        }),
      }),
    );

    expectIssue(result, "approval_request_mismatch", [
      "proposal",
      "approval_request",
      "approver",
    ]);
  });

  it("makes self-approval unreachable, because the run schema refuses both shapes", () => {
    // `approvalRequestIssues` guards a reviewer run whose `reviewed_run_id` is null or
    // its own id. Neither can reach the validator: the schema refuses a reviewer run
    // with no reviewed run, and refuses one pointed at itself. The guard stays as
    // defence in depth and this case records why it can never be exercised.
    expect(
      runSchema.safeParse({
        ...makeRun(),
        role: "reviewer",
        reviewed_run_id: null,
      }).success,
      "a reviewer run must name the run it reviewed",
    ).toBe(false);

    expect(
      runSchema.safeParse({
        ...makeRun(),
        role: "reviewer",
        reviewed_run_id: 42,
      }).success,
      "a reviewer run must not review its own run",
    ).toBe(false);
  });
});
