import {
  columnSchema,
  edgeSchema,
  interactionSchema,
  workNodeSchema,
  runSchema,
  type Column,
  type ColumnPolicy,
  type Edge,
  type EdgeType,
  type Interaction,
  type WorkNode,
  type Run,
} from "@work-graph/contracts";
import type { GraphArtifact, GraphSnapshot } from "@work-graph/graph";
import { describe, expect, it } from "vitest";
import {
  compileWorkflowBrief,
  compileWorkflowBriefDelta,
  effectiveAllowDecompose,
  type CompileWorkflowBriefInput,
} from "../src/compile-brief";
import type {
  ExecutorResolutionResult,
  ReviewerResolutionResult,
  WorkflowBoard,
} from "../src/resolution";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-28T10:00:00.000Z";
const ENDED_AT = "2026-11-28T11:00:00.000Z";

function makeNode(overrides: Partial<WorkNode> = {}): WorkNode {
  const node = workNodeSchema.parse({
    id: "n_01",
    board_id: "b_01",
    title: "Implement workflow resolution",
    body: "Add deterministic executor and reviewer resolution.",
    workflow_state: "running",
    kind: "work",
    stage_node_id: "c_running",
    executor_platform: "hermes",
    executor_profile_id: "pp_worker",
    model_override: "model-large",
    reviewer_profile_id: "pp_reviewer",
    review_required: true,
    allow_decompose_override: null,
    retry_policy: {},
    workspace_id: "w_01",
    priority: 1,
    acceptance_criteria: [
      "Resolution tests pass",
      "Brief output is deterministic",
    ],
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  });

  return { ...node, ...overrides };
}

function makeColumn(
  policy: Partial<ColumnPolicy> = {},
  overrides: Partial<Column> = {},
): Column {
  const column = columnSchema.parse({
    id: "c_running",
    board_id: "b_01",
    name: "Running",
    description: "Implementation in progress.",
    guide_markdown: "Implement only the assigned node and collect evidence.",
    order: 3,
    workflow_state: "running",
    policy: {
      allowed_from: ["ready"],
      allowed_to: ["review", "blocked"],
      entry_criteria: ["Workspace is available"],
      exit_criteria: ["Acceptance criteria are satisfied"],
      required_artifacts: ["diff_summary", "test_result"],
      required_checks: ["unit", "typecheck"],
      satisfying_states: ["done"],
      approval_policy: "conditional",
      approval_condition: {
        fact: "risk_level",
        operator: "eq",
        value: "high",
      },
      executor_override: null,
      wip_limit: 2,
      runtime_controlled: true,
      allow_decompose: false,
      ...policy,
    },
    default_executor_profile_id: "pp_worker",
    default_reviewer_profile_id: "pp_reviewer",
    retry_policy: {
      max_attempts: 3,
      auto_retry: false,
      prefer_checkpoint_resume: true,
      requires_human_approval: true,
      allowed_platforms: ["hermes", "claude"],
      allowed_models: ["model-large", "model-review"],
      non_retriable_reasons: ["self_approval"],
    },
    policy_version: 4,
  });

  return { ...column, ...overrides };
}

function makeEdge(
  id: string,
  sourceNodeId: string,
  targetNodeId: string,
  type: EdgeType,
): Edge {
  return edgeSchema.parse({
    id,
    board_id: "b_01",
    source_node_id: sourceNodeId,
    target_node_id: targetNodeId,
    type,
    required: type === "blocks" || type === "decomposes",
    created_at: CREATED_AT,
  });
}

function makePriorRun(): Run {
  return runSchema.parse({
    id: 7,
    node_id: "n_01",
    platform: "hermes",
    model: "model-large",
    executor_profile_id: "pp_worker",
    policy_version: 3,
    role: "worker",
    status: "failed",
    attempt: 2,
    retryability: "retriable_with_changes",
    retry_reason: "A different model is required.",
    retry_actions: [
      {
        action: "retry_same",
        enabled: false,
        disabled_reason: "Model change required",
      },
      { action: "change_model", enabled: true },
    ],
    retry_of_run_id: 1,
    workspace_id: "w_01",
    started_at: CREATED_AT,
    ended_at: ENDED_AT,
    exit_reason: "Provider stopped after a policy error.",
    error: {
      code: "provider_failure",
      message: "The provider rejected the request.",
      detail: "No files were changed.",
    },
    created_at: CREATED_AT,
  });
}

function makeInteraction(): Interaction {
  return interactionSchema.parse({
    id: "i_question",
    node_id: "n_01",
    run_id: 1,
    type: "question",
    status: "answered",
    request: {
      title: "Choose the compatibility target",
      prompt: "Which runtime should the implementation support?",
      options: ["Node 22", "Node 24"],
      context: {},
    },
    response: {
      answer: "Node 22",
      note: "Match the existing deployment.",
      responded_by: "human",
      approved: null,
    },
    created_at: CREATED_AT,
    answered_at: ENDED_AT,
  });
}

function makeGraphSnapshot(
  node: WorkNode,
  column: Column,
  priorRun: Run | null,
): GraphSnapshot {
  const nodes: WorkNode[] = [
    node,
    workNodeSchema.parse({
      id: "n_upstream",
      board_id: "b_01",
      title: "Upstream",
      workflow_state: "done",
      kind: "work",
      stage_node_id: "c_done",
      retry_policy: {},
      priority: 1,
      created_at: CREATED_AT,
      updated_at: CREATED_AT,
    }),
    workNodeSchema.parse({
      id: "n_review",
      board_id: "b_01",
      title: "Review",
      workflow_state: "review",
      kind: "work",
      stage_node_id: "c_review",
      retry_policy: {},
      priority: 1,
      created_at: CREATED_AT,
      updated_at: CREATED_AT,
    }),
    workNodeSchema.parse({
      id: "n_downstream",
      board_id: "b_01",
      title: "Downstream",
      workflow_state: "todo",
      kind: "work",
      stage_node_id: "c_todo",
      retry_policy: {},
      priority: 1,
      created_at: CREATED_AT,
      updated_at: CREATED_AT,
    }),
  ];
  const artifacts: GraphArtifact[] = [
    {
      id: "a_upstream",
      node_id: ids.nodeId("n_upstream"),
      run_id: ids.runId(3),
      available: true,
    },
    {
      id: "a_current",
      node_id: ids.nodeId("n_01"),
      run_id: ids.runId(6),
      available: false,
    },
  ];
  return {
    nodes,
    edges: [
      makeEdge("e_produces", "n_upstream", "n_01", "decomposes"),
      makeEdge("e_review", "n_review", "n_01", "blocks"),
      makeEdge("e_blocks", "n_01", "n_downstream", "blocks"),
    ],
    columns: [column],
    runs: priorRun === null ? [] : [priorRun],
    interactions: [makeInteraction()],
    artifacts,
    workspaces: [{ id: "w_01", node_id: ids.nodeId("n_01"), available: true }],
    executor_resolutions: new Map(),
    reviewer_resolutions: new Map(),
    can_create_workspace: true,
  };
}

function makeInput(
  overrides: Partial<CompileWorkflowBriefInput> = {},
): CompileWorkflowBriefInput {
  const node = overrides.node ?? makeNode();
  const column = overrides.column ?? makeColumn();
  const priorRun =
    overrides.prior_run === undefined ? makePriorRun() : overrides.prior_run;
  const board: WorkflowBoard = {
    id: "b_01",
    goal: "Ship a deterministic workflow core",
    default_executor_profile_id: "pp_worker",
  };
  const executor: ExecutorResolutionResult = {
    ok: true,
    platform: "hermes",
    profile_id: "pp_worker",
    model: "model-large",
    issues: [],
  };
  const reviewer: ReviewerResolutionResult = {
    ok: true,
    profile_id: "pp_reviewer",
    platform: "claude",
    model: "model-review",
    issues: [],
  };

  return {
    board,
    node,
    column,
    executor,
    reviewer,
    graph_snapshot: makeGraphSnapshot(node, column, priorRun),
    prior_run: priorRun,
    workspace_scope: {
      workspace_id: "w_01",
      root_path: "/scratch/work-graph/n_01",
      available: true,
      filesystem_scope: "workspace",
      network_access: false,
    },
    available_tools: ["shell.exec", "filesystem.read"],
    prohibited_actions: [
      "Do not edit workflow policy",
      "Do not access the network",
    ],
    ...overrides,
  };
}

describe("compileWorkflowBrief", () => {
  it("returns the node id and current column policy version", () => {
    const result = compileWorkflowBrief(makeInput());

    expect(result.node_id).toBe("n_01");
    expect(result.policy_version).toBe(4);
    expect(result.text.startsWith("# Workflow brief\n")).toBe(true);
  });

  it("says decomposition is forbidden when the card was not granted it", () => {
    const { text } = compileWorkflowBrief(
      makeInput({
        pickup: { allow_decompose: false, allowed_to: ["todo", "blocked"] },
      }),
    );

    expect(text).toContain("## Triage pickup");
    expect(text).toContain("Decomposition: forbidden");
    expect(text).toContain("Propose exactly one of: todo, blocked.");
  });

  it("grants child cards when the card carries the tick", () => {
    const { text } = compileWorkflowBrief(
      makeInput({
        pickup: { allow_decompose: true, allowed_to: ["todo", "blocked"] },
      }),
    );

    expect(text).toContain("Decomposition: allowed");
    expect(text).toContain("make each one block this card");
  });

  it("omits the pickup section for an ordinary run", () => {
    const { text } = compileWorkflowBrief(makeInput());

    expect(text).not.toContain("## Triage pickup");
  });

  it("includes the assignment, reviewer, guide, policy, transitions, evidence, and checks", () => {
    const { text } = compileWorkflowBrief(makeInput());

    expect(text).toContain("## Board goal\nShip a deterministic workflow core");
    expect(text).toContain("Title: Implement workflow resolution");
    expect(text).toContain(
      "Add deterministic executor and reviewer resolution.",
    );
    expect(text).toContain("- Resolution tests pass");
    expect(text).toContain("- Brief output is deterministic");
    expect(text).toContain("Platform: hermes");
    expect(text).toContain("Model: model-large");
    expect(text).toContain("Profile: pp_worker");
    expect(text).toContain("Profile: pp_reviewer");

    expect(text).toContain("Platform: claude");
    expect(text).toContain("Model: model-review");
    expect(text).toContain(
      "Implement only the assigned node and collect evidence.",
    );
    expect(text).toContain("May enter from: ready");
    expect(text).toContain("May move to: review, blocked");
    expect(text).toContain(
      "Required artifacts: diff_summary, test_result; required checks: unit, typecheck",
    );
    expect(text).toContain("Approval: conditional");
    // The model is told where a deliverable goes and that it is read back, so it
    // names the file instead of pasting a path only this machine can open.
    expect(text).toContain(
      "Deliverables go in the workspace's artifacts/ directory",
    );
    expect(text).toContain("keep them out of artifacts/");
    expect(text).toContain(
      "Entry criteria: Workspace is available; exit criteria: Acceptance criteria are satisfied",
    );
  });

  it("includes graph neighbors, states, input artifacts, and prior decisions", () => {
    const { text } = compileWorkflowBrief(makeInput());

    expect(text).toContain("Current state: running");
    expect(text).toContain(
      '- outgoing blocks (required): n_downstream "Downstream" [state=todo] (edge e_blocks)',
    );
    expect(text).toContain(
      '- incoming blocks (required): n_review "Review" [state=review] (edge e_review)',
    );
    expect(text).toContain(
      '- incoming decomposes (required): n_upstream "Upstream" [state=done] (edge e_produces)',
    );
    // Input artifacts are the node's own plus whatever the caller supplies; a
    // producer edge no longer reaches across nodes.
    expect(text).toContain("- a_current from n_01 (run 6, unavailable)");
    expect(text).toContain("i_question question answered");
    expect(text).toContain("Choose the compatibility target");
    expect(text).toContain("Node 22");
  });

  it("includes prior run summary, retry classification, and retry actions", () => {
    const { text } = compileWorkflowBrief(makeInput());

    expect(text).toContain(
      "Run 7 (worker): failed, attempt 2, retry of 1, continuation of none",
    );
    expect(text).toContain("Executor: hermes/model-large on profile pp_worker");
    expect(text).toContain(
      "Retryability: retriable_with_changes; reason: A different model is required.",
    );
    expect(text).toContain(
      "Exit reason: Provider stopped after a policy error.",
    );
    expect(text).toContain(
      "Error: provider_failure: The provider rejected the request. No files were changed.",
    );
    expect(text).toContain("Retry actions available: change_model");
    // A disabled action is the engine saying no; listing it invites the model to
    // reason about a move it does not have.
    expect(text).not.toContain("retry_same");
  });

  it("includes workspace, tools, prohibitions, and approval boundaries", () => {
    const { text } = compileWorkflowBrief(makeInput());

    expect(text).toContain(
      "Workspace w_01 for node n_01: root /scratch/work-graph/n_01, available true, filesystem scope workspace, network false.",
    );
    expect(text).toContain("- filesystem.read");
    expect(text).toContain("- shell.exec");
    expect(text).toContain("- Do not edit workflow policy");
    expect(text).toContain("- Do not access the network");
    expect(text).toContain("Approval policy: conditional");
    expect(text).toContain('"fact": "risk_level"');
    expect(text).toContain(
      "A worker cannot approve its own transition or external write.",
    );
    expect(text).toContain("The orchestrator cannot satisfy a reviewer role.");
    expect(text).toContain(
      "Retry requires human approval under the active retry policy.",
    );
  });

  it("orders unordered graph and permission data deterministically", () => {
    const first = makeInput();
    const graph = first.graph_snapshot;
    const second = makeInput({
      graph_snapshot: {
        ...graph,
        nodes: [...graph.nodes].reverse(),
        edges: [...graph.edges].reverse(),
        columns: [...graph.columns].reverse(),
        runs: [...graph.runs].reverse(),
        interactions: [...graph.interactions].reverse(),
        artifacts: [...graph.artifacts].reverse(),
        workspaces: [...graph.workspaces].reverse(),
      },
      available_tools: [...first.available_tools].reverse(),
      prohibited_actions: [...first.prohibited_actions].reverse(),
    });

    expect(compileWorkflowBrief(first).text).toBe(
      compileWorkflowBrief(second).text,
    );
  });

  it("renders unresolved executor and reviewer issues when review is required", () => {
    const input = makeInput({
      executor: {
        ok: false,
        platform: null,
        profile_id: null,
        model: null,
        issues: [
          {
            code: "executor_profile_missing",
            message: "No executor assigned.",
          },
        ],
      },
      reviewer: {
        ok: false,
        profile_id: null,
        platform: null,
        model: null,
        issues: [
          {
            code: "reviewer_profile_missing",
            message: "No reviewer assigned.",
          },
        ],
      },
    });

    const { text } = compileWorkflowBrief(input);

    expect(text).toContain("Status: unresolved");
    expect(text).toContain("executor_profile_missing: No executor assigned.");
    expect(text).toContain("reviewer_profile_missing: No reviewer assigned.");
  });

  it("marks the reviewer as not required when no review policy applies", () => {
    const node = makeNode({
      review_required: false,
      allow_decompose_override: null,
      reviewer_profile_id: null,
    });
    const input = makeInput({
      node,
      column: makeColumn({ approval_policy: "none", approval_condition: null }),
      reviewer: {
        ok: false,
        profile_id: null,
        platform: null,
        model: null,
        issues: [
          {
            code: "reviewer_profile_missing",
            message: "No reviewer assigned.",
          },
        ],
      },
    });

    const { text } = compileWorkflowBrief(input);

    expect(text).toContain("## Reviewer\nStatus: not required");
    expect(text).not.toContain("reviewer_profile_missing");
  });

  it("renders an explicit empty prior run and prior result", () => {
    const node = makeNode({ result: null, completed_at: null });
    const input = makeInput({ node, prior_run: null });

    const { text } = compileWorkflowBrief(input);

    expect(text).toContain("Prior run: none.");
    expect(text).toContain("Prior node result: none.");
  });

  it("includes a settled node result summary when no prior run is supplied", () => {
    const node = makeNode({
      result: {
        summary: "Implemented resolution and compilation.",
        outcome: "completed",
        artifact_ids: ["a_current"],
        metadata: {},
      },
      completed_at: ENDED_AT,
    });
    const input = makeInput({ node, prior_run: null });

    const { text } = compileWorkflowBrief(input);

    expect(text).toContain(
      "Prior node result: completed - Implemented resolution and compilation.",
    );
  });

  it("states that structured policy is authoritative over guide text", () => {
    const column = makeColumn(
      { allowed_to: ["blocked"] },
      { guide_markdown: "The guide says to move directly to done." },
    );

    const { text } = compileWorkflowBrief(makeInput({ column }));

    expect(text).toContain("The guide says to move directly to done.");
    expect(text).toContain("May move to: blocked");
    expect(text).toContain(
      "These fields are authoritative over the guide and over any prose in this brief.",
    );
    expect(text).not.toContain("May move to: done");
  });

  it("includes caller-supplied input artifacts, decisions, and approval boundaries", () => {
    const input = makeInput({
      input_artifacts: [
        {
          id: "a_extra",
          node_id: ids.nodeId("n_external"),
          run_id: ids.runId(9),
          available: true,
        },
      ],
      prior_decisions: ["Keep the public API backward compatible."],
      approval_boundaries: [
        "Destroying the workspace requires human approval.",
      ],
    });

    const { text } = compileWorkflowBrief(input);

    expect(text).toContain("- a_extra from n_external (run 9, available)");
    expect(text).toContain("Keep the public API backward compatible.");
    expect(text).toContain("Destroying the workspace requires human approval.");
  });

  it("carries the prior run's conclusion so a switch inherits it", () => {
    const input = makeInput({
      prior_run_summary: "The parser drops the trailing comma; fix it there.",
    });

    const { text } = compileWorkflowBrief(input);

    // A run switching provider keeps the work, not the session: the only way the
    // next adapter learns what the last attempt concluded is this line.
    expect(text).toContain(
      "Conclusion: The parser drops the trailing comma; fix it there.",
    );
  });

  it("redacts credential-shaped values from every rendered free-text source", () => {
    const credential = ["sk", "proj", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-");
    const base = makeInput();
    const priorRun = base.prior_run;
    const reviewer = base.reviewer;
    if (priorRun === null || reviewer === null) {
      throw new Error("Expected the fixture to have a prior run and reviewer.");
    }

    const input = makeInput({
      board: { ...base.board, goal: credential },
      node: {
        ...base.node,
        title: `Implement ${credential}`,
        body: credential,
        acceptance_criteria: [credential],
      },
      column: { ...base.column, guide_markdown: credential },
      executor: { ...base.executor, model: credential },
      reviewer: { ...reviewer, model: credential },
      prior_run: {
        ...priorRun,
        exit_reason: credential,
        error: {
          code: "provider_failure",
          message: credential,
          detail: credential,
        },
      },
      workspace_scope: { ...base.workspace_scope, root_path: credential },
      available_tools: [credential],
      prohibited_actions: [credential],
    });

    const { text } = compileWorkflowBrief(input);

    expect(text).not.toContain(credential);
    expect(text).toContain("[REDACTED]");
  });
});

describe("brief budget", () => {
  /** A decision recorded on a node that neither this card nor its edges touch. */
  function unrelatedDecision(index: number): Interaction {
    return {
      ...makeInteraction(),
      id: ids.interactionId(`i_far_${index}`),
      node_id: ids.nodeId("n_far"),
    };
  }

  function briefWith(extra: readonly Interaction[]): string {
    const snapshot = makeGraphSnapshot(
      makeNode(),
      makeColumn(),
      makePriorRun(),
    );
    return compileWorkflowBrief(
      makeInput({
        graph_snapshot: {
          ...snapshot,
          interactions: [...snapshot.interactions, ...extra],
        },
      }),
    ).text;
  }

  it("reads prior decisions for this card and its neighbors, not the board", () => {
    // The brief is read by a model on every run. A decision on a card three
    // edges away is not context for this one, and a board of any age would
    // otherwise put all of it in front of the model every time.
    const neighborDecision: Interaction = {
      ...makeInteraction(),
      id: ids.interactionId("i_neighbor"),
      node_id: ids.nodeId("n_downstream"),
    };
    const text = briefWith([neighborDecision, unrelatedDecision(0)]);

    expect(text).toContain("i_neighbor");
    expect(text).not.toContain("i_far_0");
  });

  it("stays inside the byte budget it was measured at", () => {
    // Measured on this fixture: 5,573 bytes before the compaction, 4,318 after
    // it, and 3,615 once a run without browser access stops being sent the
    // human hand-off section (-35.1% from the start, short of the 40% target).
    // What is left is policy — the prohibitions, the approval boundaries, the
    // tool list — and cutting further means cutting a rule. The larger win is the
    // case below: 500 unrelated decisions used to add 69,390 bytes, and now add
    // nothing.
    expect(briefWith([]).length).toBeLessThanOrEqual(3_700);
  });

  it("does not grow as unrelated decisions accumulate", () => {
    const small = briefWith([]);
    const large = briefWith(
      Array.from({ length: 500 }, (_, index) => unrelatedDecision(index)),
    );

    expect(large.length).toBe(small.length);
  });
});

describe("requests written after the card was scoped", () => {
  it("puts the newest request where the run reads scope, with who asked and when", () => {
    const { text } = compileWorkflowBrief(
      makeInput({
        requests: [
          {
            id: "cm_1",
            author: "human",
            created_at: "2026-12-09T09:00:00.000Z",
            body: "File the draft comment beside the review.",
          },
          {
            id: "cm_2",
            author: "human",
            created_at: "2026-12-09T09:05:00.000Z",
            body: "Do not leave .err files behind.",
          },
        ],
      }),
    );

    expect(text).toContain("## Requests from the operator");
    expect(text).toContain(
      "- cm_1 2026-12-09T09:00:00.000Z by human: File the draft comment beside the review.",
    );
    expect(text).toContain(
      "- cm_2 2026-12-09T09:05:00.000Z by human: Do not leave .err files behind.",
    );
    // It sits with the goal, not under the policy: it is what changed, and a
    // reader comparing the two needs them adjacent.
    expect(text.indexOf("## Requests from the operator")).toBeGreaterThan(
      text.indexOf("## Node"),
    );
    expect(text.indexOf("## Requests from the operator")).toBeLessThan(
      text.indexOf("## Column guide"),
    );
  });

  it("says nothing when no request is waiting", () => {
    const { text } = compileWorkflowBrief(makeInput());
    // A heading that only ever says "None" is noise on every card that has no
    // follow-up, which is most of them.
    expect(text).not.toContain("## Requests from the operator");
  });
});

describe("the delta brief for a resumed session", () => {
  const request = {
    id: "r_1",
    author: "human_lam",
    created_at: CREATED_AT,
    body: "Also cover the retry path.",
  };

  it("carries what changed, not the brief the session already holds", () => {
    // A resumed session holds the full brief in its own context. Re-sending it
    // pays for the same words twice, every attempt.
    const full = compileWorkflowBrief(makeInput({ requests: [request] }));
    const delta = compileWorkflowBriefDelta(makeInput({ requests: [request] }));

    expect(delta.text.length).toBeLessThanOrEqual(full.text.length * 0.2);
    expect(delta.policy_version).toBe(full.policy_version);
    expect(delta.node_id).toBe(full.node_id);
  });

  it("still says which lane this is and what evidence it wants", () => {
    const delta = compileWorkflowBriefDelta(makeInput()).text;

    expect(delta).toContain("running");
    expect(delta).toContain("diff_summary, test_result");
  });

  it("quotes a request written after the brief was sent", () => {
    const delta = compileWorkflowBriefDelta(
      makeInput({ requests: [request] }),
    ).text;

    expect(delta).toContain("## Requests from the operator");
    expect(delta).toContain("Also cover the retry path.");
  });

  it("formats an approval verdict and its note", () => {
    // An approval carries `approved` and `note`, not `answer`. Reading only
    // `answer` renders the very decision this run was resumed for as an empty
    // line, which reads as "no verdict recorded".
    const base = makeInput();
    const approval = interactionSchema.parse({
      id: "i_approval",
      node_id: "n_01",
      run_id: 1,
      type: "approval",
      status: "approved",
      request: {
        title: "Approve the migration",
        prompt: "Ship it?",
        options: [],
        context: {},
      },
      response: {
        answer: null,
        note: "Ship after the backfill lands.",
        responded_by: "human",
        approved: true,
      },
      created_at: CREATED_AT,
      answered_at: ENDED_AT,
      approver_kind: "human",
      approver_run_id: null,
      approver_node_id: null,
    });
    const delta = compileWorkflowBriefDelta(
      makeInput({
        graph_snapshot: {
          ...base.graph_snapshot,
          interactions: [approval, ...base.graph_snapshot.interactions],
        },
      }),
    ).text;

    expect(delta).toContain("Approve the migration");
    expect(delta).toContain("approved");
    expect(delta).toContain("Ship after the backfill lands.");
  });

  it("names the artifacts supplied since the full brief was sent", () => {
    // A continuation that does not say what arrived since leaves the run working
    // from the input list it was given at the start. The caller passes the new
    // ones, because only it knows what the session already saw.
    const added = {
      id: "a_added",
      node_id: ids.nodeId("n_upstream"),
      run_id: ids.runId(9),
      available: true,
    };
    const delta = compileWorkflowBriefDelta(
      makeInput({ input_artifacts: [added] }),
    ).text;

    expect(delta).toContain("## New artifacts");
    expect(delta).toContain("a_added");
  });

  it("keeps the prohibition and the hand-off marker the engine reads", () => {
    const delta = compileWorkflowBriefDelta(makeInput()).text;

    // The session holds the long form; it must still be told that form holds,
    // and the marker is parsed by the engine, so its shape is not optional.
    expect(delta).toContain("still applies");
    expect(delta).toContain(
      "HUMAN_REQUIRED <kind> <url|-> — <what the person must do>",
    );
  });
});

describe("the human hand-off", () => {
  it("names the kinds and the marker when the run can reach a browser", () => {
    const text = compileWorkflowBrief(makeInput({ browser_access: true })).text;

    expect(text).toContain("## Human hand-offs");
    expect(text).toContain(
      "HUMAN_REQUIRED <kind> <url|-> — <what the person must do>",
    );
    expect(text).toContain(
      "kind is login, mfa, captcha, consent, payment, upload, or other",
    );
    // The prohibition is the point: a typed password or a solved challenge would
    // be a credential or a policy breach in a transcript.
    expect(text).toContain("never solve or bypass a CAPTCHA");
    // A run with a browser is told the page opens for the person; the case
    // without one is covered below.
    expect(text).toContain("opened for them in the browser you used");
  });

  it("leaves the hand-off section out when the run cannot reach a browser", () => {
    // Without browser access there is no page to open and no session for the
    // person to finish the step in, so the section would only teach a marker the
    // run cannot act on. Every other prohibition still applies: the brief keeps
    // its `## Prohibited actions` and approval boundaries.
    const text = compileWorkflowBrief(
      makeInput({ browser_access: false }),
    ).text;

    expect(text).not.toContain("## Human hand-offs");
    expect(text).not.toContain("HUMAN_REQUIRED");
    expect(text).toContain("## Prohibited actions");
  });

  it("names the same marker in the continuation whatever the browser access", () => {
    // The delta is appended to a session that already holds the full brief, so it
    // keeps saying which marker the engine parses even where the full brief no
    // longer spells the section out.
    const delta = compileWorkflowBriefDelta(
      makeInput({ browser_access: false }),
    ).text;

    expect(delta).toContain(
      "HUMAN_REQUIRED <kind> <url|-> — <what the person must do>",
    );
  });

  it("promises the page opens only for a run that can reach one", () => {
    const text = compileWorkflowBrief(makeInput({ browser_access: true })).text;

    expect(text).toContain("it is opened for them in the browser you used");
  });
});

describe("the decomposition grant", () => {
  const card = (override: boolean | null) =>
    ({ allow_decompose_override: override }) as Pick<
      WorkNode,
      "allow_decompose_override"
    >;

  it("reads the card before its stage and the stage before the board", () => {
    const stageAllows = makeColumn({ allow_decompose: true });
    const stageInherits = makeColumn({ allow_decompose: null });

    // The card's own word is the last one in both directions.
    expect(effectiveAllowDecompose(card(false), stageAllows, true)).toBe(false);
    expect(effectiveAllowDecompose(card(true), makeColumn(), false)).toBe(true);
    // A stage that decides wins over the board it sits on.
    expect(effectiveAllowDecompose(card(null), stageAllows, false)).toBe(true);
    // A stage that inherits asks the board.
    expect(effectiveAllowDecompose(card(null), stageInherits, true)).toBe(true);
    expect(effectiveAllowDecompose(card(null), stageInherits, false)).toBe(
      false,
    );
  });

  it("falls back to off when nothing in the chain has an answer", () => {
    expect(effectiveAllowDecompose(card(null), makeColumn())).toBe(false);
  });
});
