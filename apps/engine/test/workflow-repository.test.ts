import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Interaction } from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../src/db/client";
import type {
  ArtifactRecord,
  CheckResultRecord,
  PolicyVersionRecord,
  WorkspaceRecord,
} from "../src/types";
import { WorkflowMetadataRepository } from "../src/workflow/repository";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-29T00:00:00.000Z";
const ANSWERED_AT = "2026-11-29T00:05:00.000Z";
const STALE_AT = "2026-11-29T00:10:00.000Z";

type WaitingInteraction = Extract<Interaction, { status: "waiting" }>;
type AnsweredInteraction = Extract<Interaction, { status: "answered" }>;
type ApprovedInteraction = Extract<Interaction, { status: "approved" }>;

const directories: string[] = [];
let handle: DatabaseHandle;
let repository: WorkflowMetadataRepository;

function seed(handle: DatabaseHandle): void {
  const statements = [
    [
      "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
      [
        "p_01",
        "hermes",
        "Hermes",
        '[{"id":"hermes-model"}]',
        '{"worker":"hermes-model","orchestrator":null,"reviewer":null}',
        '{"allowed_tools":[],"denied_tools":[],"filesystem_scope":"workspace","network_access":false}',
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
      ["b_01", "Board", "Ship the workflow repository", CREATED_AT, CREATED_AT],
    ],
    [
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
      ["b_02", "Other board", "Remain isolated", CREATED_AT, CREATED_AT],
    ],
    [
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "c_01",
        "b_01",
        "stage",
        "Ready",
        "",
        "ready",
        0,
        JSON.stringify({
          description: "Ready work",
          guide_markdown: "Pick this up.",
          color_token: null,
          icon: null,
          policy: {},
          default_executor_profile_id: null,
          default_reviewer_profile_id: null,
          retry_policy: {},
          policy_version: 1,
        }),
        "{}",
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        "c_02",
        "b_02",
        "stage",
        "Ready",
        "",
        "ready",
        0,
        JSON.stringify({
          description: "Ready work",
          guide_markdown: "Pick this up.",
          color_token: null,
          icon: null,
          policy: {},
          default_executor_profile_id: null,
          default_reviewer_profile_id: null,
          retry_policy: {},
          policy_version: 1,
        }),
        "{}",
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        "n_task",
        "b_01",
        "Task",
        "",
        "ready",
        "c_01",
        "{}",
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        "n_reviewer",
        "b_01",
        "Reviewer",
        "",
        "ready",
        "c_01",
        "{}",
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        "n_other",
        "b_02",
        "Other task",
        "",
        "ready",
        "c_02",
        "{}",
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into runs (id, node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, reviewed_run_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        1,
        "n_task",
        "hermes",
        "hermes-model",
        "p_01",
        1,
        "worker",
        1,
        "running",
        "not_applicable",
        null,
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into runs (id, node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, reviewed_run_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        2,
        "n_reviewer",
        "hermes",
        "hermes-model",
        "p_01",
        1,
        "reviewer",
        1,
        "running",
        "not_applicable",
        1,
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into runs (id, node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, reviewed_run_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        3,
        "n_other",
        "hermes",
        "hermes-model",
        "p_01",
        1,
        "worker",
        1,
        "running",
        "not_applicable",
        null,
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into runs (id, node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, reviewed_run_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        4,
        "n_other",
        "hermes",
        "hermes-model",
        "p_01",
        1,
        "reviewer",
        1,
        "completed",
        "not_applicable",
        3,
        CREATED_AT,
        CREATED_AT,
      ],
    ],
    [
      "insert into runs (id, node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, reviewed_run_id, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        5,
        "n_other",
        "hermes",
        "hermes-model",
        "p_01",
        1,
        "orchestrator",
        1,
        "completed",
        "not_applicable",
        // Only a reviewer run names a subject; this row exists to prove an
        // orchestrator is refused as an approver, not to describe a review.
        null,
        CREATED_AT,
        CREATED_AT,
      ],
    ],
  ] as const;

  for (const [sql, values] of statements) {
    handle.sqlite.prepare(sql).run(...values);
  }
}

function waitingInteraction(): WaitingInteraction {
  return {
    id: ids.interactionId("i_01"),
    node_id: ids.nodeId("n_task"),
    run_id: 1,
    type: "question",
    status: "waiting",
    request: {
      title: "Choose a database",
      prompt: "Should workflow metadata live in SQLite?",
      options: ["sqlite", "postgres"],
      context: {},
    },
    response: null,
    answered_at: null,
    approver_kind: null,
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
    created_at: CREATED_AT,
  };
}

function answeredInteraction(base: WaitingInteraction): AnsweredInteraction {
  return {
    id: base.id,
    node_id: base.node_id,
    run_id: base.run_id,
    type: "question",
    status: "answered",
    request: base.request,
    response: {
      answer: "sqlite",
      approved: null,
      note: null,
      responded_by: "human_local",
    },
    answered_at: ANSWERED_AT,
    approver_kind: null,
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
    created_at: base.created_at,
  };
}

function approvedInteraction(): ApprovedInteraction {
  return {
    id: ids.interactionId("i_approved"),
    node_id: ids.nodeId("n_task"),
    run_id: 1,
    type: "approval",
    status: "approved",
    request: {
      title: "Approve the repository",
      prompt: "Is the implementation ready?",
      options: ["approve", "reject"],
      context: {},
    },
    response: {
      answer: null,
      approved: true,
      note: "Looks correct.",
      responded_by: "human_local",
    },
    answered_at: ANSWERED_AT,
    approver_kind: "human",
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
    created_at: CREATED_AT,
  };
}

function reviewerApprovedInteraction(): ApprovedInteraction {
  return {
    ...approvedInteraction(),
    id: ids.interactionId("i_reviewer_approved"),
    request: {
      title: "Approve the reviewed work",
      prompt: "Did the reviewer accept this run?",
      options: ["approve", "reject"],
      context: {},
    },
    approver_kind: "reviewer_run",
    approver_run_id: 2,
    approver_node_id: ids.nodeId("n_reviewer"),
  };
}

function insertEdge(
  id: string,
  sourceNodeId: string,
  targetNodeId: string,
  type = "blocks",
  boardId = "b_01",
): void {
  handle.sqlite
    .prepare(
      `insert into edges (
        id, board_id, source_node_id, target_node_id, type, required,
        metadata_json, created_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, boardId, sourceNodeId, targetNodeId, type, 1, "{}", CREATED_AT);
}

function workspace(id: string, nodeId: string | null): WorkspaceRecord {
  return {
    id,
    board_id: "b_01",
    node_id: nodeId,
    path: `/tmp/${id}`,
    status: "active",
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
  };
}

function artifact(id: string, runId: number | null): ArtifactRecord {
  return {
    id,
    board_id: "b_01",
    node_id: "n_task",
    run_id: runId,
    name: `${id}.txt`,
    path: `/artifacts/${id}.txt`,
    media_type: "text/plain",
    size_bytes: 12,
    status: "available",
    created_at: CREATED_AT,
  };
}

function checkResult(id: string, name: string): CheckResultRecord {
  return {
    id,
    board_id: "b_01",
    node_id: "n_task",
    run_id: 1,
    name,
    status: "passed",
    evidence: { command: "pnpm test", failures: 0 },
    created_at: CREATED_AT,
  };
}

function policyVersion(
  id: string,
  version: number,
  stageNodeId: string | null,
): PolicyVersionRecord {
  return {
    id,
    board_id: "b_01",
    // The scope is the stage node: `policy_versions.column_id` was the retired
    // mirror of this column and the migration that dropped it is the reason this
    // fixture names a stage.
    stage_node_id: stageNodeId,
    version,
    policy: { required_checks: ["typecheck"] },
    created_by: "human_local",
    created_at: CREATED_AT,
  };
}

function rowCount(table: string): number {
  return (
    handle.sqlite.prepare(`select count(*) as count from ${table}`).get() as {
      count: number;
    }
  ).count;
}

beforeEach(() => {
  const directory = mkdtempSync(
    join(tmpdir(), "work-graph-workflow-repository-"),
  );
  directories.push(directory);
  handle = openDatabase(join(directory, "work-graph.sqlite"));
  seed(handle);
  repository = new WorkflowMetadataRepository(handle);
});

afterEach(() => {
  closeDatabase(handle);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("WorkflowMetadataRepository interactions", () => {
  it("creates, reads, filters, and updates an interaction while preserving created_at", () => {
    const created = repository.createInteraction(waitingInteraction());

    expect(created).toEqual(waitingInteraction());
    expect(repository.getInteraction("i_01")).toEqual(waitingInteraction());
    expect(repository.getInteraction("missing")).toBeNull();
    expect(
      repository.listInteractions({
        nodeId: "n_task",
        runId: 1,
        status: "waiting",
      }),
    ).toEqual([waitingInteraction()]);
    expect(repository.listInteractions({ status: "answered" })).toEqual([]);

    const answered = answeredInteraction(waitingInteraction());
    const updated = repository.updateInteraction({
      ...answered,
      created_at: STALE_AT,
    });

    expect(updated).toEqual(answered);
    expect(updated.created_at).toBe(CREATED_AT);
    expect(repository.getInteraction("i_01")).toEqual(answered);
  });

  it("merges a partial update without dropping the stored interaction state", () => {
    repository.createInteraction(waitingInteraction());

    const answered = repository.updateInteraction("i_01", {
      status: "answered",
      response: {
        answer: "sqlite",
        approved: null,
        note: null,
        responded_by: "human_local",
      },
      answered_at: ANSWERED_AT,
    });

    expect(answered).toEqual(answeredInteraction(waitingInteraction()));
    expect(answered.created_at).toBe(CREATED_AT);
  });

  it("rejects an impossible interaction state without writing a row", () => {
    expect(() =>
      repository.createInteraction({
        ...approvedInteraction(),
        status: "rejected",
      } as unknown as Interaction),
    ).toThrow();
    expect(rowCount("interactions")).toBe(0);
  });

  it("rejects an invalid transition without changing the stored interaction", () => {
    const waiting = repository.createInteraction(waitingInteraction());

    expect(() =>
      repository.updateInteraction("i_01", {
        status: "approved",
      }),
    ).toThrow();
    expect(repository.getInteraction("i_01")).toEqual(waiting);
  });

  it("rejects an approver binding that names the interaction's own run", () => {
    expect(() =>
      repository.createInteraction({
        ...approvedInteraction(),
        approver_kind: "reviewer_run",
        approver_run_id: 1,
        approver_node_id: ids.nodeId("n_reviewer"),
      }),
    ).toThrow();
    expect(rowCount("interactions")).toBe(0);
  });

  it("rejects a reviewer run whose declared node is not the run's node", () => {
    expect(() =>
      repository.createInteraction({
        ...approvedInteraction(),
        approver_kind: "reviewer_run",
        approver_run_id: 2,
        approver_node_id: ids.nodeId("n_other"),
      }),
    ).toThrow();
    expect(rowCount("interactions")).toBe(0);
  });

  it("retains the response and approver when an approval becomes stale", () => {
    const approved = repository.createInteraction(approvedInteraction());

    const stale = repository.updateInteraction("i_approved", {
      status: "stale",
      stale_at: STALE_AT,
      stale_reason: "The upstream result was reopened.",
    });

    expect(stale.status).toBe("stale");
    expect(stale.response).toEqual(approved.response);
    expect(stale.answered_at).toBe(approved.answered_at);
    expect(stale.approver_kind).toBe("human");
    expect(stale.created_at).toBe(CREATED_AT);
    expect(stale.stale_at).toBe(STALE_AT);
  });

  it("accepts an approval from a reviewer run bound to the reviewed run", () => {
    insertEdge("e_review", "n_reviewer", "n_task");

    const approved = repository.createInteraction(
      reviewerApprovedInteraction(),
    );

    expect(approved).toEqual(reviewerApprovedInteraction());
    expect(approved.status).toBe("approved");
    expect(approved.approver_run_id).toBe(2);
  });

  it("accepts a reviewer node as the approver", () => {
    const approved = reviewerApprovedInteraction();

    expect(
      repository.createInteraction({
        ...approved,
        approver_kind: "reviewer_node",
        approver_run_id: null,
        approver_node_id: ids.nodeId("n_reviewer"),
      }),
    ).toMatchObject({
      status: "approved",
      approver_kind: "reviewer_node",
      approver_node_id: "n_reviewer",
    });
  });

  it.each([
    ["worker", 3],
    ["orchestrator", 5],
  ] as const)(
    "rejects a %s run as an approval approver",
    (_role, approverRunId) => {
      insertEdge("e_review", "n_reviewer", "n_task");

      expect(() =>
        repository.createInteraction({
          ...reviewerApprovedInteraction(),
          approver_run_id: approverRunId,
          approver_node_id: ids.nodeId("n_reviewer"),
        }),
      ).toThrow(/reviewer role/);
      expect(rowCount("interactions")).toBe(0);
    },
  );

  it("rejects a reviewer run that reviewed an unrelated run", () => {
    insertEdge("e_review", "n_reviewer", "n_task");
    handle.sqlite
      .prepare("update runs set reviewed_run_id = 3 where id = 2")
      .run();

    expect(() =>
      repository.createInteraction(reviewerApprovedInteraction()),
    ).toThrow(/reviewed_run_id must match/);
    expect(rowCount("interactions")).toBe(0);
  });

  it("rejects changing the request after the interaction exists", () => {
    const waiting = repository.createInteraction(waitingInteraction());

    expect(() =>
      repository.updateInteraction("i_01", {
        status: "answered",
        request: {
          ...waiting.request,
          prompt: "A rewritten request",
        },
        response: {
          answer: "sqlite",
          approved: null,
          note: null,
          responded_by: "human_local",
        },
        answered_at: ANSWERED_AT,
      }),
    ).toThrow(/request is immutable/);
    expect(repository.getInteraction("i_01")).toEqual(waiting);
  });

  it("rejects rewriting the verdict of a decided approval", () => {
    repository.createInteraction(approvedInteraction());

    expect(() =>
      repository.updateInteraction("i_approved", {
        status: "stale",
        response: {
          answer: null,
          approved: false,
          note: "Changed my mind.",
          responded_by: "human_local",
        },
        stale_at: STALE_AT,
        stale_reason: "A later review reversed the verdict.",
      }),
    ).toThrow(/decided response and approver are immutable/);
    expect(repository.getInteraction("i_approved")).toEqual(
      approvedInteraction(),
    );
  });

  it("rejects rewriting the approver of a decided approval", () => {
    insertEdge("e_review", "n_reviewer", "n_task");
    repository.createInteraction(approvedInteraction());

    expect(() =>
      repository.updateInteraction("i_approved", {
        status: "stale",
        approver_kind: "reviewer_run",
        approver_run_id: 2,
        approver_node_id: ids.nodeId("n_reviewer"),
        stale_at: STALE_AT,
        stale_reason: "A reviewer replaced the original human approval.",
      }),
    ).toThrow(/decided response and approver are immutable/);
    expect(repository.getInteraction("i_approved")).toEqual(
      approvedInteraction(),
    );
  });

  it("rejects moving a decided interaction back to waiting", () => {
    repository.createInteraction(approvedInteraction());

    expect(() =>
      repository.updateInteraction("i_approved", {
        status: "waiting",
        response: null,
        answered_at: null,
        approver_kind: null,
        approver_run_id: null,
        approver_node_id: null,
        stale_at: null,
        stale_reason: null,
      }),
    ).toThrow(/cannot transition from approved to waiting/);
    expect(repository.getInteraction("i_approved")).toEqual(
      approvedInteraction(),
    );
  });

  it.each([
    { status: "approved", approved: true },
    { status: "rejected", approved: false },
  ] as const)(
    "allows a waiting approval to become $status",
    ({ status, approved: verdict }) => {
      const base = {
        ...waitingInteraction(),
        type: "approval" as const,
      };
      repository.createInteraction(base);
      const shared = {
        ...approvedInteraction(),
        id: base.id,
        node_id: base.node_id,
        run_id: base.run_id,
        request: base.request,
        response: {
          answer: null,
          approved: verdict,
          note: null,
          responded_by: "human_local",
        },
        created_at: base.created_at,
      };
      const updated = repository.updateInteraction(
        status === "approved"
          ? {
              ...shared,
              status,
              response: { ...shared.response, approved: true },
            }
          : {
              ...shared,
              status,
              response: { ...shared.response, approved: false },
            },
      );

      expect(updated.status).toBe(status);
      expect(updated.response?.approved).toBe(verdict);
    },
  );

  it.each(["expired", "cancelled"] as const)(
    "allows a waiting interaction to become %s",
    (status) => {
      repository.createInteraction(waitingInteraction());

      expect(repository.updateInteraction("i_01", { status }).status).toBe(
        status,
      );
    },
  );

  it("rejects rewriting a terminal answered interaction", () => {
    repository.createInteraction(waitingInteraction());
    const answered = repository.updateInteraction("i_01", {
      status: "answered",
      response: answeredInteraction(waitingInteraction()).response,
      answered_at: ANSWERED_AT,
    });

    expect(() =>
      repository.updateInteraction("i_01", {
        status: "expired",
        response: null,
        answered_at: null,
      }),
    ).toThrow(/cannot transition from answered to expired/);
    expect(repository.getInteraction("i_01")).toEqual(answered);
  });
});

describe("WorkflowMetadataRepository workspaces", () => {
  it("creates, lists, reads, and updates workspaces without changing created_at", () => {
    const first = repository.createWorkspace(workspace("w_01", "n_task"));
    const second = repository.createWorkspace(workspace("w_02", null));

    expect(repository.getWorkspace("w_01")).toEqual(first);
    expect(repository.getWorkspace("missing")).toBeNull();
    expect(repository.listWorkspaces("b_01")).toEqual([first, second]);

    const updated = repository.updateWorkspace({
      ...first,
      status: "archived",
      updated_at: STALE_AT,
      created_at: STALE_AT,
    });

    expect(updated).toEqual({
      ...first,
      status: "archived",
      updated_at: STALE_AT,
    });
    expect(repository.getWorkspace("w_01")).toEqual(updated);
  });

  it("rejects a workspace bound to a node on another board", () => {
    expect(() =>
      repository.createWorkspace(workspace("w_cross", "n_other")),
    ).toThrow();
    expect(rowCount("workspaces")).toBe(0);
  });
});

describe("WorkflowMetadataRepository artifacts and checks", () => {
  it("round-trips artifacts and filters them by node and run", () => {
    const attached = repository.createArtifact(artifact("a_01", 1));
    const detached = repository.createArtifact(artifact("a_02", null));

    expect(repository.getArtifact("a_01")).toEqual(attached);
    expect(repository.getArtifact("missing")).toBeNull();
    expect(repository.listArtifacts({ nodeId: "n_task" })).toEqual([
      attached,
      detached,
    ]);
    expect(repository.listArtifacts({ runId: 1 })).toEqual([attached]);

    const unavailable = repository.updateArtifact("a_01", {
      status: "unavailable",
    });

    expect(unavailable).toEqual({ ...attached, status: "unavailable" });
    expect(unavailable.created_at).toBe(CREATED_AT);
  });

  it("rejects a negative artifact size without writing a row", () => {
    expect(() =>
      repository.createArtifact({ ...artifact("a_bad", null), size_bytes: -1 }),
    ).toThrow();
    expect(rowCount("artifacts")).toBe(0);
  });

  it("round-trips check evidence and lists checks for a run", () => {
    const passed = repository.createCheckResult(checkResult("cr_01", "tests"));
    const failed = repository.createCheckResult({
      ...checkResult("cr_02", "lint"),
      status: "failed",
      evidence: { errors: 2 },
    });

    expect(repository.getCheckResult("cr_01")).toEqual(passed);
    expect(repository.getCheckResult("missing")).toBeNull();
    expect(repository.listCheckResults(1)).toEqual([passed, failed]);
    expect(repository.listCheckResults(2)).toEqual([]);
  });

  it("rejects a check whose run belongs to another node", () => {
    expect(() =>
      repository.createCheckResult({
        ...checkResult("cr_bad", "tests"),
        run_id: 3,
      }),
    ).toThrow();
    expect(rowCount("check_results")).toBe(0);
  });
});

describe("WorkflowMetadataRepository policy versions", () => {
  it("creates and lists board-wide and stage-scoped policy versions", () => {
    const boardV1 = repository.createPolicyVersion(
      policyVersion("pv_01", 1, null),
    );
    const columnV1 = repository.createPolicyVersion(
      policyVersion("pv_02", 1, "c_01"),
    );
    const boardV2 = repository.createPolicyVersion(
      policyVersion("pv_03", 2, null),
    );

    expect(repository.getPolicyVersion("pv_01")).toEqual(boardV1);
    expect(repository.getPolicyVersion("missing")).toBeNull();
    expect(repository.listPolicyVersions("b_01")).toEqual([
      boardV1,
      columnV1,
      boardV2,
    ]);
    expect(repository.listPolicyVersions("b_01", "c_01")).toEqual([columnV1]);
  });

  it("rejects a duplicate board-wide version even though SQLite treats NULL scopes as distinct", () => {
    repository.createPolicyVersion(policyVersion("pv_01", 1, null));

    expect(() =>
      repository.createPolicyVersion(policyVersion("pv_duplicate", 1, null)),
    ).toThrow(/already exists/);
    expect(rowCount("policy_versions")).toBe(1);
  });

  it("rejects a stage-scoped version bound to a stage on another board", () => {
    expect(() =>
      repository.createPolicyVersion(policyVersion("pv_cross", 1, "c_02")),
    ).toThrow();
    expect(rowCount("policy_versions")).toBe(0);
  });
});
