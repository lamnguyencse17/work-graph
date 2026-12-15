import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../src/db/client";
import { closeDatabase, openDatabase } from "../src/db/client";
import {
  EVENT_LIST_DEFAULT_LIMIT,
  EVENT_LIST_MAX_LIMIT,
  RunRepository,
  type CreateRunInput,
  type RecordTransitionInput,
} from "../src/runs/repository";
import { seedStage } from "./support/stage-fixture";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-29T00:00:00.000Z";
const PROFILE_ID = "profile_primary";
const REVIEWER_PROFILE_ID = "profile_reviewer";
const BOARD_ID = "b_primary";
const COLUMN_ID = "c_todo";
const NODE_ID = "n_primary";

const directories: string[] = [];

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-runs-"));
  directories.push(directory);
  return join(directory, "work-graph.sqlite");
}

function later(timestamp: string, seconds = 60): string {
  return new Date(Date.parse(timestamp) + seconds * 1_000).toISOString();
}

let handle: DatabaseHandle;
let repository: RunRepository;

function insertBoard(id: string): void {
  handle.sqlite
    .prepare(
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
    )
    .run(id, `Board ${id}`, "Test board", CREATED_AT, CREATED_AT);
}

function insertNode(
  id: string,
  boardId = BOARD_ID,
  workflowState = "todo",
): void {
  handle.sqlite
    .prepare(
      `insert into nodes (
        id, board_id, title, body, workflow_state, stage_node_id,
        retry_policy_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      boardId,
      `Node ${id}`,
      "Test node",
      workflowState,
      COLUMN_ID,
      JSON.stringify({
        max_attempts: 2,
        auto_retry: false,
        prefer_checkpoint_resume: false,
        requires_human_approval: false,
        allowed_platforms: [],
        allowed_models: [],
        non_retriable_reasons: [],
      }),
      CREATED_AT,
      CREATED_AT,
    );
}

function insertEdge(
  sourceNodeId: string,
  targetNodeId: string,
  type: string,
): void {
  handle.sqlite
    .prepare(
      `insert into edges (
        id, board_id, source_node_id, target_node_id, type, required,
        metadata_json, created_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `e_${sourceNodeId}_${targetNodeId}_${type}`,
      BOARD_ID,
      sourceNodeId,
      targetNodeId,
      type,
      1,
      "{}",
      CREATED_AT,
    );
}

function runInput(overrides: Partial<CreateRunInput> = {}): CreateRunInput {
  return {
    node_id: ids.nodeId(NODE_ID),
    platform: "hermes",
    model: "model-a",
    executor_profile_id: PROFILE_ID,
    policy_version: 1,
    provider_session_id: null,
    role: "worker",
    status: "queued",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: null,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: null,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
    ...overrides,
  };
}

function completed(run: Run): Run {
  return {
    ...run,
    status: "completed",
    workspace_id: "ws_primary",
    started_at: run.created_at,
    ended_at: later(run.created_at),
  };
}

function failed(run: Run): Run {
  return {
    ...run,
    status: "failed",
    workspace_id: "ws_primary",
    started_at: run.created_at,
    ended_at: later(run.created_at),
    retryability: "non_retriable",
    retry_reason: "The provider rejected the request permanently.",
    retry_actions: [{ action: "stop", enabled: true, disabled_reason: null }],
    error: {
      code: "provider_rejected",
      message: "The provider rejected the request.",
      detail: null,
    },
  };
}

function starting(run: Run): Run {
  return {
    ...run,
    status: "starting",
    workspace_id: "ws_primary",
  };
}

function running(run: Run): Run {
  return {
    ...run,
    status: "running",
    workspace_id: "ws_primary",
    started_at: run.created_at,
    ended_at: null,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    error: null,
  };
}

function completeRun(run: Run): Run {
  const started = repository.updateRun(
    running(repository.updateRun(starting(run))),
  );
  return repository.updateRun(completed(started));
}

function createActiveRun(overrides: Partial<CreateRunInput> = {}): Run {
  return repository.createRun(
    runInput({
      status: "running",
      workspace_id: "ws_primary",
      started_at: CREATED_AT,
      ...overrides,
    }),
  );
}

function nodeLastRunId(nodeId = NODE_ID): number | null {
  const row = handle.sqlite
    .prepare("select last_run_id as lastRunId from nodes where id = ?")
    .get(nodeId) as { lastRunId: number | null };
  return row.lastRunId;
}

function runCount(): number {
  return (
    handle.sqlite.prepare("select count(*) as count from runs").get() as {
      count: number;
    }
  ).count;
}

function transitionCount(): number {
  return (
    handle.sqlite
      .prepare("select count(*) as count from transitions")
      .get() as {
      count: number;
    }
  ).count;
}

function transitionInput(
  run: Run,
  overrides: Partial<RecordTransitionInput> = {},
): RecordTransitionInput {
  return {
    board_id: BOARD_ID,
    node_id: NODE_ID,
    run_id: run.id,
    from_state: "todo",
    to_state: "ready",
    proposal: {
      node_id: NODE_ID,
      run_id: run.id,
      proposed_state: "ready",
      summary: "The node is ready.",
      evidence: [{ type: "test", name: "unit", status: "passed" }],
      completed_checks: ["unit"],
      unresolved_risks: [],
      approval_request: null,
    },
    validation: { valid: true, issues: [] },
    actor_type: "worker",
    actor_id: `run_${run.id}`,
    ...overrides,
  };
}

function insertProfile(id: string): void {
  handle.sqlite
    .prepare(
      `insert into provider_profiles (
        id, platform, name, models_json, role_defaults_json,
        tool_permissions_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(id, "hermes", id, '["model-a"]', "{}", "{}", CREATED_AT, CREATED_AT);
}

beforeEach(() => {
  handle = openDatabase(databasePath());
  insertProfile(PROFILE_ID);
  insertProfile(REVIEWER_PROFILE_ID);
  insertBoard(BOARD_ID);
  seedStage(handle, {
    id: COLUMN_ID,
    boardId: BOARD_ID,
    title: "Todo",
    workflowState: "todo",
  });
  insertNode(NODE_ID);
  repository = new RunRepository(handle);
});

afterEach(() => {
  closeDatabase(handle);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("RunRepository runs", () => {
  it("creates a run, returns the stored row, and points the node at it", () => {
    const created = repository.createRun(runInput());

    expect(created.id).toBeGreaterThan(0);
    expect(created.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(repository.getRun(created.id)).toEqual(created);
    expect(repository.listRuns(NODE_ID)).toEqual([created]);
    expect(repository.getLiveRun(NODE_ID)).toEqual(created);
    expect(nodeLastRunId()).toBe(created.id);
  });

  it("rejects a second live run for the same node", () => {
    const first = repository.createRun(runInput());

    expect(() => repository.createRun(runInput())).toThrow(
      /UNIQUE constraint failed: runs\.node_id/,
    );
    expect(repository.listRuns(NODE_ID)).toEqual([first]);
    expect(nodeLastRunId()).toBe(first.id);
  });

  it("allows a new run after the previous run is terminal", () => {
    const first = repository.createRun(runInput());
    const finished = completeRun(first);
    const second = repository.createRun(runInput());

    expect(finished.status).toBe("completed");
    expect(repository.getLiveRun(NODE_ID)).toEqual(second);
    expect(repository.listRuns(NODE_ID)).toEqual([finished, second]);
    expect(nodeLastRunId()).toBe(second.id);
  });

  it("refuses to change the immutable platform or model", () => {
    const created = repository.createRun(runInput());

    expect(() =>
      repository.updateRun({ ...created, platform: "claude" }),
    ).toThrow(/platform is immutable/);
    expect(() =>
      repository.updateRun({ ...created, model: "model-b" }),
    ).toThrow(/model is immutable/);
    expect(repository.getRun(created.id)).toEqual(created);
  });

  it("pins the first provider session and runtime snapshot", () => {
    const created = repository.createRun(runInput());
    const identified = repository.updateRun({
      ...created,
      provider_session_id: "session-1",
      provider_version: "0.23.4",
      provider_profile: "worker",
      provider_name: "provider-a",
      provider_capabilities: { tier: "tier2_stream_json" },
    });

    expect(() =>
      repository.updateRun({ ...identified, provider_session_id: "session-2" }),
    ).toThrow(/provider session is immutable/);
    expect(() =>
      repository.updateRun({ ...identified, provider_name: "provider-b" }),
    ).toThrow(/provider runtime snapshot is immutable/);
    expect(repository.getRun(created.id)).toEqual(identified);
  });

  it("rejects moving a run to another node", () => {
    insertNode("n_other");
    const created = repository.createRun(runInput());

    expect(() =>
      repository.updateRun({ ...created, node_id: ids.nodeId("n_other") }),
    ).toThrow(/node_id is immutable/);
    expect(repository.getRun(created.id)).toEqual(created);
  });

  it("rejects changing a run role", () => {
    const created = repository.createRun(runInput());

    expect(() =>
      repository.updateRun({ ...created, role: "orchestrator" }),
    ).toThrow(/role is immutable/);
    expect(repository.getRun(created.id)).toEqual(created);
  });

  it("rejects changing a run attempt", () => {
    const created = repository.createRun(runInput());

    expect(() => repository.updateRun({ ...created, attempt: 2 })).toThrow(
      /attempt is immutable/,
    );
    expect(repository.getRun(created.id)).toEqual(created);
  });

  it("records retry, continuation, and reviewed lineage links", () => {
    const retryNode = "n_retry";
    const continuationNode = "n_continuation";
    const reviewedNode = "n_reviewed";
    insertNode(retryNode);
    insertNode(continuationNode);
    insertNode(reviewedNode);

    const retryBase = repository.createRun(
      runInput({ node_id: ids.nodeId(retryNode) }),
    );
    repository.updateRun(failed(retryBase));
    const retry = repository.createRun(
      runInput({
        node_id: ids.nodeId(retryNode),
        attempt: 2,
        retry_of_run_id: retryBase.id,
      }),
    );

    const continuationBase = repository.createRun(
      runInput({ node_id: ids.nodeId(continuationNode) }),
    );
    repository.updateRun(failed(continuationBase));
    const continuationRetry = repository.createRun(
      runInput({
        node_id: ids.nodeId(continuationNode),
        attempt: 2,
        retry_of_run_id: continuationBase.id,
      }),
    );
    completeRun(continuationRetry);
    const continuation = repository.createRun(
      runInput({
        node_id: ids.nodeId(continuationNode),
        attempt: 3,
        retry_of_run_id: continuationBase.id,
        continuation_of_run_id: continuationRetry.id,
      }),
    );

    const reviewedBase = repository.createRun(
      runInput({ node_id: ids.nodeId(reviewedNode) }),
    );
    completeRun(reviewedBase);
    const review = repository.createRun(
      runInput({
        node_id: ids.nodeId(reviewedNode),
        role: "reviewer",
        executor_profile_id: REVIEWER_PROFILE_ID,
        reviewed_run_id: reviewedBase.id,
      }),
    );

    const links = handle.sqlite
      .prepare(
        `select relation, related_run_id as relatedRunId
         from run_retry_links
         where run_id = ?
         order by relation`,
      )
      .all(retry.id);
    const continuationLinks = handle.sqlite
      .prepare(
        "select relation, related_run_id as relatedRunId from run_retry_links where run_id = ? order by relation",
      )
      .all(continuation.id);
    const reviewLinks = handle.sqlite
      .prepare(
        "select relation, related_run_id as relatedRunId from run_retry_links where run_id = ? order by relation",
      )
      .all(review.id);

    expect(links).toEqual([
      { relation: "retry_of", relatedRunId: retryBase.id },
    ]);
    expect(continuationLinks).toEqual([
      { relation: "continuation_of", relatedRunId: continuationRetry.id },
      { relation: "retry_of", relatedRunId: continuationBase.id },
    ]);
    expect(reviewLinks).toEqual([
      { relation: "reviewed", relatedRunId: reviewedBase.id },
    ]);
  });

  it("rejects a reviewer run on a different node", () => {
    const targetNode = "n_review_target";
    const reviewerNode = "n_reviewer";
    insertNode(targetNode);
    insertNode(reviewerNode);
    const targetBase = completeRun(
      repository.createRun(runInput({ node_id: ids.nodeId(targetNode) })),
    );
    insertEdge(reviewerNode, targetNode, "informs");

    expect(() =>
      repository.createRun(
        runInput({
          node_id: ids.nodeId(reviewerNode),
          role: "reviewer",
          executor_profile_id: REVIEWER_PROFILE_ID,
          reviewed_run_id: targetBase.id,
        }),
      ),
    ).toThrow(/must belong to the same node/);

    expect(runCount()).toBe(1);
    expect(nodeLastRunId(reviewerNode)).toBeNull();
    expect(nodeLastRunId(targetNode)).toBe(targetBase.id);
  });

  it("rejects same-node review by a run with the reviewed executor profile", () => {
    const reviewedBase = completeRun(repository.createRun(runInput()));

    expect(() =>
      repository.createRun(
        runInput({ role: "reviewer", reviewed_run_id: reviewedBase.id }),
      ),
    ).toThrow(/different executor profile/);

    expect(runCount()).toBe(1);
    expect(nodeLastRunId()).toBe(reviewedBase.id);
  });

  it("rejects retry lineage that points at a run on another node", () => {
    insertNode("n_lineage_other");
    const otherBase = repository.createRun(
      runInput({ node_id: ids.nodeId("n_lineage_other") }),
    );
    repository.updateRun(failed(otherBase));

    expect(() =>
      repository.createRun(
        runInput({ attempt: 2, retry_of_run_id: otherBase.id }),
      ),
    ).toThrow(/same node/);

    expect(runCount()).toBe(1);
    expect(nodeLastRunId()).toBeNull();
  });

  it("rejects a retry whose predecessor is still live", () => {
    const live = repository.createRun(runInput());

    expect(() =>
      repository.createRun(runInput({ attempt: 2, retry_of_run_id: live.id })),
    ).toThrow(/terminal failure/);

    expect(runCount()).toBe(1);
    expect(nodeLastRunId()).toBe(live.id);
  });

  it("rejects a retry whose predecessor completed successfully", () => {
    const completedBase = completeRun(repository.createRun(runInput()));

    expect(() =>
      repository.createRun(
        runInput({ attempt: 2, retry_of_run_id: completedBase.id }),
      ),
    ).toThrow(/terminal failure/);

    expect(runCount()).toBe(1);
    expect(nodeLastRunId()).toBe(completedBase.id);
  });

  it("rejects a continuation whose predecessor is still live", () => {
    const failedBase = repository.updateRun(
      failed(repository.createRun(runInput())),
    );
    const live = repository.createRun(
      runInput({ attempt: 2, retry_of_run_id: failedBase.id }),
    );

    expect(() =>
      repository.createRun(
        runInput({
          attempt: 3,
          retry_of_run_id: failedBase.id,
          continuation_of_run_id: live.id,
        }),
      ),
    ).toThrow(/terminal status/);

    expect(runCount()).toBe(2);
    expect(nodeLastRunId()).toBe(live.id);
  });

  it("rejects lineage that does not point at an earlier attempt", () => {
    const first = repository.updateRun(
      failed(repository.createRun(runInput())),
    );
    const second = repository.updateRun(
      failed(
        repository.createRun(
          runInput({ attempt: 2, retry_of_run_id: first.id }),
        ),
      ),
    );

    expect(() =>
      repository.createRun(
        runInput({ attempt: 2, retry_of_run_id: second.id }),
      ),
    ).toThrow(/lower attempt/);

    expect(runCount()).toBe(2);
    expect(nodeLastRunId()).toBe(second.id);
  });

  it("rejects a review whose target is itself a reviewer run", () => {
    const reviewedBase = completeRun(repository.createRun(runInput()));
    const firstReview = completeRun(
      repository.createRun(
        runInput({
          role: "reviewer",
          executor_profile_id: REVIEWER_PROFILE_ID,
          reviewed_run_id: reviewedBase.id,
        }),
      ),
    );

    expect(() =>
      repository.createRun(
        runInput({
          role: "reviewer",
          reviewed_run_id: firstReview.id,
        }),
      ),
    ).toThrow(/must not itself be a reviewer/);

    expect(runCount()).toBe(2);
    expect(nodeLastRunId()).toBe(firstReview.id);
  });

  it("rejects an invalid run and leaves no partial row or node pointer", () => {
    expect(() =>
      repository.createRun(
        runInput({
          status: "running",
          // The schema rejects an active run with no workspace or start stamp.
        }),
      ),
    ).toThrow();

    expect(runCount()).toBe(0);
    expect(nodeLastRunId()).toBeNull();

    const created = repository.createRun(runInput());
    expect(repository.getRun(created.id)).toEqual(created);
  });

  it("rejects an invalid update and leaves the stored run unchanged", () => {
    const created = repository.createRun(runInput());

    expect(() =>
      repository.updateRun({ ...created, status: "running" }),
    ).toThrow();
    expect(repository.getRun(created.id)).toEqual(created);
  });

  it("allows a forward run status transition and an unchanged update", () => {
    const created = repository.createRun(runInput());

    const started = repository.updateRun(starting(created));

    expect(started.status).toBe("starting");
    expect(started.workspace_id).toBe("ws_primary");
    expect(repository.updateRun(started)).toEqual(started);
  });

  it("rejects a completed run regressing to queued", () => {
    const created = repository.createRun(runInput());
    const finished = completeRun(created);

    expect(() =>
      repository.updateRun({
        ...finished,
        status: "queued",
        workspace_id: null,
        started_at: null,
        ended_at: null,
      }),
    ).toThrow(/completed.*queued/);

    expect(repository.getRun(created.id)).toEqual(finished);
  });

  it("rejects a failed run regressing to running", () => {
    const created = repository.createRun(runInput());
    const finished = repository.updateRun(failed(created));

    expect(() =>
      repository.updateRun({
        ...running(finished),
        started_at: finished.started_at,
      }),
    ).toThrow(/failed.*running/);

    expect(repository.getRun(created.id)).toEqual(finished);
  });

  it("requires an existing run for updates", () => {
    const created = repository.createRun(runInput());

    expect(() =>
      repository.updateRun({ ...created, id: ids.runId(created.id + 1_000) }),
    ).toThrow(/not found/);
  });

  it("rolls back the run and node pointer when a lineage link is invalid", () => {
    const base = repository.createRun(runInput());
    const finished = repository.updateRun(failed(base));

    expect(() =>
      repository.createRun(
        runInput({
          attempt: 2,
          retry_of_run_id: ids.runId(999_999),
        }),
      ),
    ).toThrow(/does not exist/);

    expect(runCount()).toBe(1);
    expect(nodeLastRunId()).toBe(finished.id);

    const replacement = repository.createRun(
      runInput({ attempt: 2, retry_of_run_id: finished.id }),
    );
    expect(repository.getLiveRun(NODE_ID)).toEqual(replacement);
  });
});

describe("RunRepository events", () => {
  it("appends events and replays a board page in ascending id order", () => {
    const run = repository.createRun(runInput());
    const first = repository.appendEvent({
      board_id: ids.boardId(BOARD_ID),
      node_id: ids.nodeId(NODE_ID),
      run_id: run.id,
      type: "run.queued",
      actor_type: "worker",
      actor_id: `run_${run.id}`,
      payload: {
        platform: "hermes",
        model: "model-a",
        attempt: 1,
        retry_policy: {
          max_attempts: 2,
          auto_retry: false,
          prefer_checkpoint_resume: false,
          requires_human_approval: false,
          allowed_platforms: [],
          allowed_models: [],
          non_retriable_reasons: [],
        },
      },
    });
    repository.updateRun(starting(run));
    const second = repository.appendEvent({
      board_id: ids.boardId(BOARD_ID),
      node_id: ids.nodeId(NODE_ID),
      run_id: run.id,
      type: "run.started",
      actor_type: "worker",
      actor_id: `run_${run.id}`,
      payload: { platform: "hermes", model: "model-a" },
    });
    const third = repository.appendEvent({
      board_id: ids.boardId(BOARD_ID),
      node_id: null,
      run_id: null,
      type: "engine.ready",
      actor_type: "engine",
      actor_id: "engine",
      payload: {},
    });

    insertBoard("b_other");
    repository.appendEvent({
      board_id: ids.boardId("b_other"),
      node_id: null,
      run_id: null,
      type: "engine.ready",
      actor_type: "engine",
      actor_id: "engine",
      payload: {},
    });

    expect(repository.listEvents({ boardId: BOARD_ID })).toEqual([
      first,
      second,
      third,
    ]);
    expect(
      repository.listEvents({ boardId: BOARD_ID, after: first.id, limit: 2 }),
    ).toEqual([second, third]);
    expect(repository.listRunEvents(run.id)).toEqual([first, second]);
  });

  it("caps event pages at the maximum and defaults to the default page size", () => {
    for (let index = 0; index < EVENT_LIST_MAX_LIMIT + 1; index += 1) {
      repository.appendEvent({
        board_id: ids.boardId(BOARD_ID),
        node_id: null,
        run_id: null,
        type: "engine.ready",
        actor_type: "engine",
        actor_id: "engine",
        payload: {},
      });
    }

    const capped = repository.listEvents({
      boardId: BOARD_ID,
      limit: EVENT_LIST_MAX_LIMIT + 1,
    });
    const defaulted = repository.listEvents({ boardId: BOARD_ID });

    expect(capped).toHaveLength(EVENT_LIST_MAX_LIMIT);
    expect(defaulted).toHaveLength(EVENT_LIST_DEFAULT_LIMIT);
    expect(capped.map((event) => event.id)).toEqual(
      [...capped.map((event) => event.id)].sort((left, right) => left - right),
    );
  });

  it("rejects a run event that names another board", () => {
    insertBoard("b_other");
    const run = repository.createRun(runInput());

    expect(() =>
      repository.appendEvent({
        board_id: ids.boardId("b_other"),
        node_id: ids.nodeId(NODE_ID),
        run_id: run.id,
        type: "run.progress",
        actor_type: "worker",
        actor_id: `run_${run.id}`,
        payload: { platform: "hermes", model: "model-a" },
      }),
    ).toThrow(/does not belong to board/);

    expect(repository.listEvents({ boardId: BOARD_ID })).toEqual([]);
    expect(repository.listEvents({ boardId: "b_other" })).toEqual([]);
  });

  it("rejects an event whose run does not belong to its node", () => {
    insertNode("n_event_other");
    const run = repository.createRun(runInput());

    expect(() =>
      repository.appendEvent({
        board_id: ids.boardId(BOARD_ID),
        node_id: ids.nodeId("n_event_other"),
        run_id: run.id,
        type: "run.progress",
        actor_type: "worker",
        actor_id: `run_${run.id}`,
        payload: { platform: "hermes", model: "model-a" },
      }),
    ).toThrow(/does not belong to node/);

    expect(repository.listEvents({ boardId: BOARD_ID })).toEqual([]);
  });

  it("rejects an event that names a node which does not exist", () => {
    expect(() =>
      repository.appendEvent({
        board_id: ids.boardId(BOARD_ID),
        node_id: ids.nodeId("n_missing"),
        run_id: null,
        type: "node.created",
        actor_type: "engine",
        actor_id: "engine",
        payload: {},
      }),
    ).toThrow(/does not exist/);

    expect(repository.listEvents({ boardId: BOARD_ID })).toEqual([]);
  });

  it("rejects a lifecycle event that does not match the current run status", () => {
    const run = repository.createRun(runInput());

    expect(() =>
      repository.appendEvent({
        board_id: ids.boardId(BOARD_ID),
        node_id: ids.nodeId(NODE_ID),
        run_id: run.id,
        type: "run.started",
        actor_type: "worker",
        actor_id: `run_${run.id}`,
        payload: { platform: "hermes", model: "model-a" },
      }),
    ).toThrow(/requires run status starting/);

    expect(repository.listEvents({ boardId: BOARD_ID })).toEqual([]);
  });

  it("bounds run event pages and replays after a cursor", () => {
    const run = repository.createRun(runInput());

    const runEvents = Array.from({ length: EVENT_LIST_MAX_LIMIT + 1 }, () =>
      repository.appendEvent({
        board_id: ids.boardId(BOARD_ID),
        node_id: ids.nodeId(NODE_ID),
        run_id: run.id,
        type: "run.progress",
        actor_type: "worker",
        actor_id: `run_${run.id}`,
        payload: { platform: "hermes", model: "model-a" },
      }),
    );

    const defaulted = repository.listRunEvents(run.id);
    const capped = repository.listRunEvents(run.id, {
      limit: EVENT_LIST_MAX_LIMIT + 1,
    });
    const cursor = repository.listRunEvents(run.id, {
      after: runEvents[10]!.id,
      limit: 2,
    });

    expect(defaulted.map((event) => event.id)).toEqual(
      runEvents.slice(0, EVENT_LIST_DEFAULT_LIMIT).map((event) => event.id),
    );
    expect(capped.map((event) => event.id)).toEqual(
      runEvents.slice(0, EVENT_LIST_MAX_LIMIT).map((event) => event.id),
    );
    expect(cursor).toEqual([runEvents[11], runEvents[12]]);
  });

  it("rejects invalid run event bounds and cursors", () => {
    const run = repository.createRun(runInput());

    expect(() => repository.listRunEvents(run.id, { limit: 0 })).toThrow(
      RangeError,
    );
    expect(() => repository.listRunEvents(run.id, { limit: 1.5 })).toThrow(
      /positive integer/,
    );
    expect(() => repository.listRunEvents(run.id, { after: -1 })).toThrow(
      /non-negative integer/,
    );
    expect(() => repository.listRunEvents(run.id, { after: 1.5 })).toThrow(
      /non-negative integer/,
    );
  });

  it("rejects an invalid event without appending it", () => {
    expect(() =>
      repository.appendEvent({
        board_id: ids.boardId(BOARD_ID),
        node_id: null,
        run_id: null,
        type: "engine.warning",
        actor_type: "engine",
        actor_id: "engine",
        payload: { api_key: "not-a-real-value" },
      }),
    ).toThrow();
    expect(() =>
      repository.appendEvent({
        board_id: ids.boardId(BOARD_ID),
        node_id: null,
        run_id: null,
        type: "run.progress",
        actor_type: "engine",
        actor_id: "engine",
        payload: { platform: "hermes", model: "model-a" },
      }),
    ).toThrow();

    expect(repository.listEvents({ boardId: BOARD_ID })).toEqual([]);
  });
});

describe("RunRepository transitions", () => {
  it("records a validated transition and returns the stored row", () => {
    const run = createActiveRun();
    const input: RecordTransitionInput = {
      board_id: BOARD_ID,
      node_id: NODE_ID,
      run_id: run.id,
      from_state: "todo",
      to_state: "ready",
      proposal: {
        node_id: NODE_ID,
        run_id: run.id,
        proposed_state: "ready",
        summary: "The node is ready to start.",
        evidence: [{ type: "test", name: "unit", status: "passed" }],
        completed_checks: ["unit"],
        unresolved_risks: [],
        approval_request: null,
      },
      validation: { valid: true, issues: [] },
      actor_type: "worker",
      actor_id: `run_${run.id}`,
    };

    const transition = repository.recordTransition(input);

    expect(transition.id).toBeGreaterThan(0);
    expect(transition.created_at).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(transition).toMatchObject({
      board_id: BOARD_ID,
      node_id: NODE_ID,
      run_id: run.id,
      from_state: "todo",
      to_state: "ready",
      proposal: input.proposal,
      validation: input.validation,
      actor_type: "worker",
      actor_id: `run_${run.id}`,
    });

    const stored = handle.sqlite
      .prepare(
        "select proposal_json as proposalJson, validation_json as validationJson from transitions where id = ?",
      )
      .get(transition.id) as {
      proposalJson: string;
      validationJson: string;
    };
    expect(JSON.parse(stored.proposalJson)).toEqual(input.proposal);
    expect(JSON.parse(stored.validationJson)).toEqual(input.validation);
  });

  it("rejects a proposal whose node does not match the transition input", () => {
    const run = createActiveRun();
    const input = transitionInput(run);

    expect(() =>
      repository.recordTransition({
        ...input,
        proposal: { ...input.proposal, node_id: "n_proposal_other" },
      }),
    ).toThrow(/proposal node_id/);

    expect(transitionCount()).toBe(0);
  });

  it("rejects a proposal whose run does not match the transition input", () => {
    const run = createActiveRun();
    const input = transitionInput(run);

    expect(() =>
      repository.recordTransition({
        ...input,
        proposal: { ...input.proposal, run_id: run.id + 100 },
      }),
    ).toThrow(/proposal run_id/);

    expect(transitionCount()).toBe(0);
  });

  it("rejects a proposal state that does not match the transition target", () => {
    const run = createActiveRun();
    const input = transitionInput(run);

    expect(() =>
      repository.recordTransition({
        ...input,
        proposal: { ...input.proposal, proposed_state: "review" },
      }),
    ).toThrow(/proposed_state/);

    expect(transitionCount()).toBe(0);
  });

  it("rejects a transition whose node belongs to another board", () => {
    insertBoard("b_other");
    const run = createActiveRun();

    expect(() =>
      repository.recordTransition(
        transitionInput(run, { board_id: "b_other" }),
      ),
    ).toThrow(/does not belong to board/);

    expect(transitionCount()).toBe(0);
  });

  it("rejects a transition whose run belongs to another node", () => {
    insertNode("n_transition_other");
    const run = createActiveRun();
    const otherRun = createActiveRun({
      node_id: ids.nodeId("n_transition_other"),
    });

    expect(() =>
      repository.recordTransition(
        transitionInput(run, {
          run_id: otherRun.id,
          proposal: {
            ...transitionInput(run).proposal,
            run_id: otherRun.id,
          },
        }),
      ),
    ).toThrow(/does not belong to node/);

    expect(transitionCount()).toBe(0);
  });

  it("rejects a transition whose from_state is not the node current state", () => {
    const run = createActiveRun();
    handle.sqlite
      .prepare("update nodes set workflow_state = ? where id = ?")
      .run("ready", NODE_ID);

    expect(() => repository.recordTransition(transitionInput(run))).toThrow(
      /current workflow state/,
    );

    expect(transitionCount()).toBe(0);
  });

  it.each(["completed", "failed"] as const)(
    "rejects a transition for a %s run",
    (status) => {
      const run = createActiveRun();
      const settled = status === "completed" ? completed(run) : failed(run);
      repository.updateRun(settled);

      expect(() =>
        repository.recordTransition(transitionInput(settled)),
      ).toThrow(/settled/);

      expect(transitionCount()).toBe(0);
    },
  );

  it.each(["queued", "starting"] as const)(
    "records where a %s run will park",
    (status) => {
      const run = repository.createRun(
        runInput(
          status === "queued" ? {} : { status, workspace_id: "ws_primary" },
        ),
      );

      // The engine records the move a run has not made yet — that is how a queued
      // follow-up leaves Decision for Ready. Only a run that has ended is refused.
      expect(() =>
        repository.recordTransition(transitionInput(run)),
      ).not.toThrow();

      expect(transitionCount()).toBe(1);
    },
  );

  it("rejects a transition whose node pointer is not the run", () => {
    const run = createActiveRun();
    handle.sqlite
      .prepare("update nodes set last_run_id = ? where id = ?")
      .run(run.id + 1, NODE_ID);

    expect(() => repository.recordTransition(transitionInput(run))).toThrow(
      /last_run_id/,
    );

    expect(transitionCount()).toBe(0);
    expect(nodeLastRunId()).toBe(run.id + 1);
  });

  it("records an invalid validation as rejected transition history", () => {
    const run = createActiveRun();
    const validation = {
      valid: false,
      issues: [
        {
          code: "graph_not_ready" as const,
          message: "A blocking dependency is unsatisfied.",
          path: ["graph", "readiness"],
        },
      ],
    };

    const transition = repository.recordTransition(
      transitionInput(run, { validation }),
    );

    expect(transition.validation).toEqual(validation);
    expect(transitionCount()).toBe(1);
  });

  it("rejects an invalid transition proposal without recording it", () => {
    const run = createActiveRun();

    expect(() =>
      repository.recordTransition({
        board_id: BOARD_ID,
        node_id: NODE_ID,
        run_id: run.id,
        from_state: "todo",
        to_state: "ready",
        proposal: {
          node_id: NODE_ID,
          run_id: run.id,
          proposed_state: "ready",
          summary: "",
          evidence: [],
          completed_checks: [],
          unresolved_risks: [],
          approval_request: null,
        },
        validation: { valid: true, issues: [] },
        actor_type: "worker",
        actor_id: `run_${run.id}`,
      }),
    ).toThrow();

    const count = (
      handle.sqlite
        .prepare("select count(*) as count from transitions")
        .get() as { count: number }
    ).count;
    expect(count).toBe(0);
  });
});
