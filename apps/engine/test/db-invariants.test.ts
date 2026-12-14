import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../src/db/client";

/**
 * The invariants the engine is allowed to assume, enforced by SQLite itself.
 *
 * Every case here goes through `handle.sqlite.prepare(...)` rather than a
 * repository: the point is that a *direct* write — a repair script, a second
 * engine, a module that never read the contract — is refused by the database.
 * A rule only the TypeScript validates is a rule the next writer can skip.
 */

const CREATED_AT = "2026-11-29T00:00:00.000Z";
const directories: string[] = [];

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-invariants-"));
  directories.push(directory);
  return join(directory, "work-graph.sqlite");
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

/** A board, a stage, a work node and the profile a run must name. */
function seed(handle: DatabaseHandle): void {
  handle.sqlite
    .prepare(
      "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      "pp_01",
      "hermes",
      "Primary",
      "[]",
      "{}",
      '{"allowed_tools":[],"denied_tools":[],"filesystem_scope":"workspace","network_access":false}',
      CREATED_AT,
      CREATED_AT,
    );
  handle.sqlite
    .prepare(
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
    )
    .run("b_01", "Board", "Goal", CREATED_AT, CREATED_AT);
  handle.sqlite
    .prepare(
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, 'stage', ?, '', ?, ?, ?, '{}', ?, ?)`,
    )
    .run(
      "s_01",
      "b_01",
      "Todo",
      "todo",
      0,
      JSON.stringify({ policy_version: 1 }),
      CREATED_AT,
      CREATED_AT,
    );
  handle.sqlite
    .prepare(
      "insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      "n_01",
      "b_01",
      "Task",
      "Body",
      "ready",
      "s_01",
      "{}",
      CREATED_AT,
      CREATED_AT,
    );
}

interface RunOverrides {
  readonly platform?: string;
  readonly model?: string;
  readonly role?: string;
  readonly executorProfileId?: string;
  readonly status?: string;
  readonly retryability?: string;
  readonly reviewedRunId?: number | null;
  readonly retryOfRunId?: number | null;
  readonly heartbeatAt?: string | null;
  readonly startedAt?: string | null;
  readonly endedAt?: string | null;
}

function insertRun(
  handle: DatabaseHandle,
  overrides: RunOverrides = {},
): number {
  const result = handle.sqlite
    .prepare(
      `insert into runs (
        node_id, platform, model, executor_profile_id, policy_version, role, attempt,
        status, retryability, reviewed_run_id, retry_of_run_id, heartbeat_at,
        started_at, ended_at, created_at, updated_at
      ) values (?, ?, ?, ?, 1, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "n_01",
      overrides.platform ?? "hermes",
      overrides.model ?? "model-a",
      overrides.executorProfileId ?? "pp_01",
      overrides.role ?? "worker",
      overrides.status ?? "completed",
      overrides.retryability ?? "not_applicable",
      overrides.reviewedRunId ?? null,
      overrides.retryOfRunId ?? null,
      overrides.heartbeatAt ?? null,
      overrides.startedAt ?? null,
      overrides.endedAt ?? null,
      CREATED_AT,
      CREATED_AT,
    );
  return Number(result.lastInsertRowid);
}

describe("runs identity is immutable at the SQL boundary", () => {
  it("refuses a direct update of platform, model, role or executor_profile_id", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      const runId = insertRun(handle);
      const attempts = [
        ["platform", "update runs set platform = 'claude' where id = ?", true],
        ["model", "update runs set model = 'model-b' where id = ?", true],
        ["role", "update runs set role = 'reviewer' where id = ?", true],
        [
          "executor_profile_id",
          "update runs set executor_profile_id = 'pp_02' where id = ?",
          true,
        ],
      ] as const;
      for (const [column, statement] of attempts) {
        expect(
          () => handle.sqlite.prepare(statement).run(runId),
          column,
        ).toThrow(/runs identity columns are immutable/);
      }
      // Nothing was written by a refused statement: the row still says what it said.
      expect(
        handle.sqlite
          .prepare(
            "select platform, model, role, executor_profile_id from runs where id = ?",
          )
          .get(runId),
      ).toEqual({
        platform: "hermes",
        model: "model-a",
        role: "worker",
        executor_profile_id: "pp_01",
      });
    } finally {
      closeDatabase(handle);
    }
  });

  it("allows a write that repeats the identity, so a whole-row update still works", () => {
    // The repositories write whole rows (`mutableRunValues` includes role and
    // executor_profile_id), so an unchanged value must not be an abort: the
    // trigger fires on the column being in the SET list, and the WHEN decides.
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      const runId = insertRun(handle);
      expect(() =>
        handle.sqlite
          .prepare(
            "update runs set platform = ?, model = ?, role = ?, executor_profile_id = ?, status = ? where id = ?",
          )
          .run("hermes", "model-a", "worker", "pp_01", "running", runId),
      ).not.toThrow();
      expect(
        handle.sqlite
          .prepare("select status from runs where id = ?")
          .get(runId),
      ).toEqual({ status: "running" });
    } finally {
      closeDatabase(handle);
    }
  });

  it("keeps the trigger as a database object, not a convention", () => {
    const handle = openDatabase(databasePath());
    try {
      const trigger = handle.sqlite
        .prepare(
          "select sql from sqlite_master where type = 'trigger' and name = 'runs_identity_immutable'",
        )
        .get() as { sql: string } | undefined;
      expect(trigger?.sql).toContain("BEFORE UPDATE OF");
      for (const column of [
        "platform",
        "model",
        "role",
        "executor_profile_id",
      ]) {
        expect(trigger?.sql).toContain(`\`${column}\``);
      }
    } finally {
      closeDatabase(handle);
    }
  });
});

describe("runs relations are checked by SQLite", () => {
  it("refuses a reviewer run that reviews itself", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      const selfReview = insertRun(handle, { role: "worker" });
      expect(() =>
        insertRun(handle, { role: "reviewer", reviewedRunId: selfReview }),
      ).not.toThrow();
      // The self-review is only expressible as an update to the row's own id, or as
      // an insert whose reviewed id is the id it is about to be given; the second
      // is checked by updating the reviewer row to point at itself.
      const reviewerId = (
        handle.sqlite
          .prepare("select id from runs where role = 'reviewer'")
          .get() as { id: number }
      ).id;
      expect(() =>
        handle.sqlite
          .prepare("update runs set reviewed_run_id = ? where id = ?")
          .run(reviewerId, reviewerId),
      ).toThrow(/runs_reviewed_run_not_self_check/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses a worker run that claims to have reviewed something", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      const subject = insertRun(handle);
      expect(() =>
        insertRun(handle, { role: "worker", reviewedRunId: subject }),
      ).toThrow(/runs_review_relation_check/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses a run that is its own retry or continuation", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      const runId = insertRun(handle);
      expect(() =>
        handle.sqlite
          .prepare("update runs set retry_of_run_id = ? where id = ?")
          .run(runId, runId),
      ).toThrow(/runs_lineage_not_self_check/);
      expect(() =>
        handle.sqlite
          .prepare("update runs set continuation_of_run_id = ? where id = ?")
          .run(runId, runId),
      ).toThrow(/runs_lineage_not_self_check/);
    } finally {
      closeDatabase(handle);
    }
  });
});

describe("runs timestamps and status are checked by SQLite", () => {
  it("refuses an unknown status and retryability", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      expect(() => insertRun(handle, { status: "almost-done" })).toThrow(
        /runs_status_check/,
      );
      expect(() => insertRun(handle, { retryability: "probably-not" })).toThrow(
        /runs_retryability_check/,
      );
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses a heartbeat that is not a canonical timestamp", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      expect(() =>
        insertRun(handle, { heartbeatAt: "2026-11-29 00:00:00" }),
      ).toThrow(/runs_heartbeat_at_check/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses a run that ended before it started", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      expect(() =>
        insertRun(handle, {
          startedAt: "2026-11-29T00:00:05.000Z",
          endedAt: "2026-11-29T00:00:04.000Z",
        }),
      ).toThrow(/runs_time_order_check/);
      expect(() =>
        insertRun(handle, {
          startedAt: "2026-11-29T00:00:04.000Z",
          endedAt: "2026-11-29T00:00:05.000Z",
        }),
      ).not.toThrow();
    } finally {
      closeDatabase(handle);
    }
  });
});

describe("node_questions are checked by SQLite", () => {
  function insertQuestion(
    handle: DatabaseHandle,
    overrides: {
      readonly status?: string;
      readonly body?: string;
      readonly answer?: string | null;
      readonly errorJson?: string | null;
      readonly usageJson?: string | null;
      readonly attachmentsJson?: string | null;
    } = {},
  ): void {
    handle.sqlite
      .prepare(
        "insert into node_questions (id, node_id, body, status, answer, error_json, usage_json, attachments_json, created_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        "q_01",
        "n_01",
        overrides.body ?? "Why?",
        overrides.status ?? "queued",
        overrides.answer ?? null,
        overrides.errorJson ?? null,
        overrides.usageJson ?? null,
        overrides.attachmentsJson ?? null,
        CREATED_AT,
      );
  }

  it("refuses an unknown status and an empty body", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      expect(() => insertQuestion(handle, { status: "thinking" })).toThrow(
        /node_questions_status_check/,
      );
      expect(() => insertQuestion(handle, { body: "   " })).toThrow(
        /node_questions_body_check/,
      );
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses a JSON column that is not JSON", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      expect(() => insertQuestion(handle, { errorJson: "not json" })).toThrow(
        /node_questions_error_json_check/,
      );
      expect(() => insertQuestion(handle, { usageJson: "{oops" })).toThrow(
        /node_questions_usage_json_check/,
      );
      expect(() => insertQuestion(handle, { attachmentsJson: "[1," })).toThrow(
        /node_questions_attachments_json_check/,
      );
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses an answered question with no answer, and an answer on another state", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      expect(() => insertQuestion(handle, { status: "answered" })).toThrow(
        /node_questions_answer_state_check/,
      );
      expect(() =>
        insertQuestion(handle, { status: "failed", answer: "a guess" }),
      ).toThrow(/node_questions_answer_state_check/);
      expect(() =>
        insertQuestion(handle, { status: "answered", answer: "Because." }),
      ).not.toThrow();
    } finally {
      closeDatabase(handle);
    }
  });
});

describe("the append-only event log and its cascades agree", () => {
  it("keeps the event when its run is deleted, instead of aborting the delete", () => {
    // This is the reconciliation: `events_no_delete` says nothing may delete a
    // logged event, so `run_id` cannot be `ON DELETE cascade` — the two rules
    // together made deleting a card with runs fail on its own audit trail.
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      const runId = insertRun(handle);
      handle.sqlite
        .prepare(
          "insert into events (board_id, node_id, run_id, type, actor_type, actor_id, payload_json, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "b_01",
          "n_01",
          runId,
          "run.queued",
          "engine",
          "engine",
          "{}",
          CREATED_AT,
        );

      expect(() =>
        handle.sqlite.prepare("delete from runs where id = ?").run(runId),
      ).not.toThrow();

      expect(
        handle.sqlite
          .prepare(
            "select board_id, node_id, run_id, type from events where board_id = ?",
          )
          .get("b_01"),
      ).toEqual({
        board_id: "b_01",
        node_id: "n_01",
        // The run is gone; the statement about it is not.
        run_id: null,
        type: "run.queued",
      });
    } finally {
      closeDatabase(handle);
    }
  });

  it("still refuses to delete an event directly", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      const runId = insertRun(handle);
      handle.sqlite
        .prepare(
          "insert into events (board_id, node_id, run_id, type, actor_type, actor_id, payload_json, created_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "b_01",
          "n_01",
          runId,
          "run.queued",
          "engine",
          "engine",
          "{}",
          CREATED_AT,
        );
      expect(() =>
        handle.sqlite
          .prepare("delete from events where board_id = ?")
          .run("b_01"),
      ).toThrow(/events are append-only/);
      expect(() =>
        handle.sqlite
          .prepare("update events set payload_json = '{}' where board_id = ?")
          .run("b_01"),
      ).toThrow(/events are append-only/);
      // The run link may only clear because the run was deleted. While the run is
      // still there, a direct write cannot detach the event from it.
      expect(() =>
        handle.sqlite
          .prepare("update events set run_id = null where board_id = ?")
          .run("b_01"),
      ).toThrow(/events run link may only clear/);
      expect(() =>
        handle.sqlite
          .prepare("update events set run_id = ? where board_id = ?")
          .run(runId + 1, "b_01"),
      ).toThrow(/events run link may only clear/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses an event payload that is not JSON", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      expect(() =>
        handle.sqlite
          .prepare(
            "insert into events (board_id, type, actor_type, actor_id, payload_json, created_at) values (?, ?, ?, ?, ?, ?)",
          )
          .run(
            "b_01",
            "engine.ready",
            "engine",
            "engine",
            "not-json",
            CREATED_AT,
          ),
      ).toThrow(/events_payload_json_check/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("keeps the schema's foreign keys satisfied after the rebuild", () => {
    const handle = openDatabase(databasePath());
    try {
      seed(handle);
      insertRun(handle);
      expect(handle.sqlite.pragma("foreign_key_check")).toEqual([]);
    } finally {
      closeDatabase(handle);
    }
  });
});
