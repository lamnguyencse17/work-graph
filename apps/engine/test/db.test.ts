import Database from "better-sqlite3";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  nodeKindSchema,
  platformSchema,
  runStatusSchema,
} from "@work-graph/contracts";
import { sqlIn, sqlList } from "../src/db/sql-enum";
import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../src/db/client";

const createdAt = "2026-11-29T00:00:00.000Z";
const directories: string[] = [];

/** The same stage row `insertStageNode` writes, for a handler-less connection. */
function insertStageNodeRaw(handle: Database.Database): void {
  handle
    .prepare(
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at)
       values (?, ?, 'stage', ?, '', ?, ?, ?, '{}', ?, ?)`,
    )
    .run("s_01", "b1", "Ready", "ready", 0, STAGE_JSON, createdAt, createdAt);
}

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-db-"));
  directories.push(directory);
  return join(directory, "work-graph.sqlite");
}

/**
 * A stage is a node and nothing else: seeding a board means seeding stage node
 * rows. `STAGE_JSON` is a valid `stageConfigSchema` payload.
 */
const STAGE_JSON = JSON.stringify({
  description: "Ready work",
  guide_markdown: "Pick this up.",
  color_token: null,
  icon: null,
  policy: {},
  default_executor_profile_id: null,
  default_reviewer_profile_id: null,
  retry_policy: {},
  policy_version: 1,
});

function insertStageNode(handle: DatabaseHandle, id = "s_01"): void {
  handle.sqlite
    .prepare(
      `insert into nodes (
        id, board_id, kind, title, body, workflow_state, "order",
        stage_json, retry_policy_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      "b_01",
      "stage",
      "Ready",
      "",
      "ready",
      0,
      STAGE_JSON,
      "{}",
      createdAt,
      createdAt,
    );
}

function seedBoardAndStage(handle: DatabaseHandle): void {
  handle.sqlite
    .prepare(
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
    )
    .run("b_01", "Board", "Goal", createdAt, createdAt);
  insertStageNode(handle);
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("SQLite database", () => {
  it("migrates a file database and enables durable pragmas", () => {
    const handle = openDatabase(databasePath());

    try {
      expect(handle.sqlite.pragma("journal_mode", { simple: true })).toBe(
        "wal",
      );
      expect(handle.sqlite.pragma("foreign_keys", { simple: true })).toBe(1);
      expect(handle.sqlite.pragma("busy_timeout", { simple: true })).toBe(5000);

      const tables = handle.sqlite
        .prepare(
          "select name from sqlite_master where type = 'table' order by name",
        )
        .all()
        .map((row) => (row as { name: string }).name);
      expect(tables).toEqual([
        "__drizzle_migrations",
        "approval_rules",
        "artifact_versions",
        "artifacts",
        "boards",
        "check_results",
        "comment_reads",
        "edges",
        "events",
        "interactions",
        "node_comments",
        "node_questions",
        "nodes",
        "policy_versions",
        "provider_profiles",
        "run_commands",
        "run_retry_links",
        "runs",
        "sqlite_sequence",
        "transitions",
        "workspaces",
      ]);
    } finally {
      closeDatabase(handle);
    }
  });

  it("enforces canonical timestamps at the database boundary", () => {
    const handle = openDatabase(databasePath());

    try {
      expect(() =>
        handle.sqlite
          .prepare(
            "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
          )
          .run("b_01", "Board", "Goal", "not-a-timestamp", createdAt),
      ).toThrow(/boards_created_at_check/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("accepts canonical timestamps and rejects non-digit timestamp characters", () => {
    const handle = openDatabase(databasePath());

    try {
      const insertBoard = handle.sqlite.prepare(
        "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
      );

      expect(() =>
        insertBoard.run(
          "b_invalid",
          "Board",
          "Goal",
          "2026-xx-xxTxx:xx:xx.xxxZ",
          createdAt,
        ),
      ).toThrow(/boards_created_at_check/);

      insertBoard.run("b_valid", "Board", "Goal", createdAt, createdAt);
      expect(
        handle.sqlite
          .prepare("select created_at from boards where id = ?")
          .get("b_valid"),
      ).toEqual({ created_at: createdAt });
    } finally {
      closeDatabase(handle);
    }
  });

  it("rejects an unknown run status", () => {
    const handle = openDatabase(databasePath());

    try {
      handle.sqlite
        .prepare(
          "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "pp_01",
          "hermes",
          "Hermes",
          "{}",
          "{}",
          "{}",
          createdAt,
          createdAt,
        );
      handle.sqlite
        .prepare(
          "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
        )
        .run("b_01", "Board", "Goal", createdAt, createdAt);
      insertStageNode(handle);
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
          createdAt,
          createdAt,
        );

      expect(() =>
        handle.sqlite
          .prepare(
            "insert into runs (node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            "n_01",
            "hermes",
            "model",
            "pp_01",
            1,
            "worker",
            1,
            "not-a-run-status",
            "not_applicable",
            createdAt,
            createdAt,
          ),
      ).toThrow(/runs_status_check/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("rejects event updates and deletes", () => {
    const handle = openDatabase(databasePath());

    try {
      handle.sqlite
        .prepare(
          "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
        )
        .run("b_01", "Board", "Goal", createdAt, createdAt);
      handle.sqlite
        .prepare(
          "insert into events (board_id, type, actor_type, actor_id, payload_json, created_at) values (?, ?, ?, ?, ?, ?)",
        )
        .run("b_01", "engine.ready", "engine", "engine", "{}", createdAt);

      expect(() =>
        handle.sqlite
          .prepare("update events set payload_json = ? where board_id = ?")
          .run('{"changed":true}', "b_01"),
      ).toThrow(/events are append-only/);
      expect(() =>
        handle.sqlite
          .prepare("delete from events where board_id = ?")
          .run("b_01"),
      ).toThrow(/events are append-only/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("rejects a non-integer busy timeout before opening the database", () => {
    expect(() =>
      openDatabase(databasePath(), { busyTimeoutMs: Number.NaN }),
    ).toThrow(/busyTimeoutMs/);
  });

  it("keeps one live approval rule per pattern, and keeps a revoked one as history", () => {
    // A standing permission recorded twice is two rows an operator has to revoke
    // twice; a revoked one is kept so the record of who granted it survives the
    // grant. Both rules are the database's, not a caller's.
    const handle = openDatabase(databasePath());
    try {
      seedBoardAndStage(handle);
      const insert = handle.sqlite.prepare(
        "insert into approval_rules (id, board_id, pattern, created_by, created_at, revoked_by, revoked_at) values (?, ?, ?, ?, ?, ?, ?)",
      );
      insert.run(
        "ar_1",
        "b_01",
        "pnpm test",
        "human_local",
        createdAt,
        null,
        null,
      );

      expect(() =>
        insert.run(
          "ar_2",
          "b_01",
          "pnpm test",
          "human_local",
          createdAt,
          null,
          null,
        ),
      ).toThrow(/UNIQUE/);

      // Revoked, the same pattern may be granted again: the first grant is history.
      handle.sqlite
        .prepare(
          "update approval_rules set revoked_by = ?, revoked_at = ? where id = ?",
        )
        .run("human_local", createdAt, "ar_1");
      expect(() =>
        insert.run(
          "ar_3",
          "b_01",
          "pnpm test",
          "human_local",
          createdAt,
          null,
          null,
        ),
      ).not.toThrow();

      const live = handle.sqlite
        .prepare(
          "select id from approval_rules where board_id = ? and revoked_at is null",
        )
        .all("b_01")
        .map((row) => (row as { id: string }).id);
      expect(live).toEqual(["ar_3"]);
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses an approval rule with a timestamp that is not canonical", () => {
    const handle = openDatabase(databasePath());
    try {
      seedBoardAndStage(handle);
      expect(() =>
        handle.sqlite
          .prepare(
            "insert into approval_rules (id, board_id, pattern, created_by, created_at) values (?, ?, ?, ?, ?)",
          )
          .run(
            "ar_1",
            "b_01",
            "pnpm test",
            "human_local",
            "2026-11-29 00:00:00",
          ),
      ).toThrow(/CHECK/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("stores stages as nodes and keeps no legacy column table", () => {
    const handle = openDatabase(databasePath());

    try {
      const nodeColumns = (
        handle.sqlite.pragma("table_info(nodes)") as Array<{
          name: string;
          notnull: number;
          dflt_value: string | null;
        }>
      ).map((row) => row);
      expect(nodeColumns).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "kind",
            notnull: 1,
            dflt_value: "'work'",
          }),
          expect.objectContaining({
            name: "stage_node_id",
            notnull: 0,
            dflt_value: null,
          }),
          expect.objectContaining({
            name: "order",
            notnull: 1,
            dflt_value: "0",
          }),
          expect.objectContaining({
            name: "stage_json",
            notnull: 0,
            dflt_value: null,
          }),
        ]),
      );
      expect(nodeColumns.map((row) => row.name)).not.toContain("column_id");

      const indexes = handle.sqlite
        .prepare(
          "select name from sqlite_master where type = 'index' and tbl_name = 'nodes' order by name",
        )
        .all()
        .map((row) => (row as { name: string }).name);
      expect(indexes).toEqual(
        expect.arrayContaining([
          "nodes_board_kind_order_idx",
          "nodes_stage_node_idx",
        ]),
      );
      expect(
        handle.sqlite
          .prepare(
            "select name from sqlite_master where type = 'table' and name = 'columns'",
          )
          .get(),
      ).toBeUndefined();
      // `policy_versions.column_id` was the mirror of the stage id and the surface
      // was deliberately removed: 0024 drops it, and nothing writes it any more.
      expect(
        (
          handle.sqlite.pragma("table_info(policy_versions)") as Array<{
            name: string;
          }>
        ).map((row) => row.name),
      ).not.toContain("column_id");
      expect(handle.sqlite.pragma("foreign_key_check")).toEqual([]);
    } finally {
      closeDatabase(handle);
    }
  });

  it("renumbers duplicate stage orders and then refuses them", () => {
    const handle = openDatabase(databasePath());

    try {
      // A board whose stages share a position, as the pre-0008 schema allowed.
      const timestamp = "2026-12-02T00:00:00.000Z";
      const policy = JSON.stringify({
        max_attempts: 2,
        backoff_seconds: 0,
        on_failure: "manual",
      });
      // A stage row carries a stage config and no parent stage; a work row is the
      // opposite, and the table checks both.
      const insertStage = handle.sqlite.prepare(
        'insert into nodes (id, board_id, kind, title, body, workflow_state, parent_node_id, stage_json, retry_policy_json, "order", created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      handle.sqlite
        .prepare(
          "insert into boards (id, name, goal, default_executor_profile_id, created_at, updated_at) values (?, ?, ?, null, ?, ?)",
        )
        .run("b_dup", "Dup", "goal", timestamp, timestamp);
      // Reproduce the pre-migration state, in which the index did not exist.
      handle.sqlite.exec("drop index nodes_stage_order_unique");
      const stage = (id: string, order: number, createdAt: string) =>
        insertStage.run(
          id,
          "b_dup",
          "stage",
          id,
          "",
          "todo",
          null,
          JSON.stringify({ policy_version: 1 }),
          policy,
          order,
          createdAt,
          timestamp,
        );
      const work = (id: string, order: number, createdAt: string) =>
        insertStage.run(
          id,
          "b_dup",
          "work",
          id,
          "",
          "todo",
          null,
          null,
          policy,
          order,
          createdAt,
          timestamp,
        );
      stage("s_a", 2, "2026-12-02T00:00:01.000Z");
      stage("s_b", 2, "2026-12-02T00:00:02.000Z");
      stage("s_c", 7, "2026-12-02T00:00:03.000Z");

      // The migration's own statements, run against this data.
      // Resolved from this file: the suite also runs from the repo root, where
      // `process.cwd()` names no migrations directory.
      const migration = readFileSync(
        new URL("../migrations/0008_stage_order_unique.sql", import.meta.url),
        "utf8",
      );
      for (const statement of migration.split("--> statement-breakpoint")) {
        handle.sqlite.exec(statement);
      }

      const orders = handle.sqlite
        .prepare(
          'select id, "order" from nodes where board_id = ? order by "order"',
        )
        .all("b_dup") as { id: string; order: number }[];
      expect(orders).toEqual([
        { id: "s_a", order: 0 },
        { id: "s_b", order: 1 },
        { id: "s_c", order: 2 },
      ]);

      // The index a duplicate would now hit.
      expect(() => stage("s_d", 1, "2026-12-02T00:00:04.000Z")).toThrow(
        /UNIQUE/,
      );
      // Work nodes still share a position inside a stage.
      expect(() => work("w_a", 0, "2026-12-02T00:00:05.000Z")).not.toThrow();
    } finally {
      closeDatabase(handle);
    }
  });

  it("persists expanded work-node fields", () => {
    const handle = openDatabase(databasePath());

    try {
      seedBoardAndStage(handle);
      const insertNode = handle.sqlite.prepare(
        'insert into nodes (id, board_id, title, body, workflow_state, kind, stage_node_id, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      );
      insertNode.run(
        "n_expanded",
        "b_01",
        "Task",
        "",
        "ready",
        "work",
        "s_01",
        7,
        null,
        "{}",
        createdAt,
        createdAt,
      );

      expect(
        handle.sqlite
          .prepare(
            'select kind, stage_node_id, "order", stage_json from nodes where id = ?',
          )
          .get("n_expanded"),
      ).toEqual({
        kind: "work",
        stage_node_id: "s_01",
        order: 7,
        stage_json: null,
      });
    } finally {
      closeDatabase(handle);
    }
  });

  it("preserves legacy nodes and dependent edges across the expand migration", () => {
    const path = databasePath();
    const legacy = new Database(path);
    const migrationsDirectory = join(import.meta.dirname, "../migrations");

    try {
      legacy.pragma("foreign_keys = ON");
      for (const migration of [
        "0000_tiny_boomerang.sql",
        "0001_provider_runtime_snapshot.sql",
      ]) {
        legacy.exec(
          readFileSync(join(migrationsDirectory, migration), "utf8").replaceAll(
            "--> statement-breakpoint",
            "",
          ),
        );
      }
      legacy.exec(
        "create table __drizzle_migrations (id serial primary key, hash text not null, created_at bigint)",
      );
      const journal = JSON.parse(
        readFileSync(join(migrationsDirectory, "meta/_journal.json"), "utf8"),
      ) as { entries: [{ when: number }, { when: number }] };
      const recordMigration = legacy.prepare(
        "insert into __drizzle_migrations (id, hash, created_at) values (?, ?, ?)",
      );
      recordMigration.run(0, "0000_tiny_boomerang", journal.entries[0].when);
      recordMigration.run(
        1,
        "0001_provider_runtime_snapshot",
        journal.entries[1].when,
      );

      legacy
        .prepare(
          "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
        )
        .run("b_legacy", "Legacy", "Goal", createdAt, createdAt);
      legacy
        .prepare(
          "insert into columns (id, board_id, name, guide_text, position, workflow_state, policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "c_legacy",
          "b_legacy",
          "Ready",
          "Guide",
          0,
          "ready",
          "{}",
          createdAt,
          createdAt,
        );
      const insertLegacyNode = legacy.prepare(
        "insert into nodes (id, board_id, type, title, body, workflow_state, column_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      );
      insertLegacyNode.run(
        "n_a",
        "b_legacy",
        "task",
        "A",
        "",
        "ready",
        "c_legacy",
        "{}",
        createdAt,
        createdAt,
      );
      insertLegacyNode.run(
        "n_b",
        "b_legacy",
        "task",
        "B",
        "",
        "ready",
        "c_legacy",
        "{}",
        createdAt,
        createdAt,
      );
      legacy
        .prepare(
          "insert into edges (id, board_id, source_node_id, target_node_id, type, required, created_at) values (?, ?, ?, ?, ?, ?, ?)",
        )
        .run("e_ab", "b_legacy", "n_a", "n_b", "follows", 1, createdAt);
    } finally {
      legacy.close();
    }

    const handle = openDatabase(path);

    try {
      expect(
        handle.sqlite
          .prepare(
            'select id, kind, "order", stage_node_id, stage_json from nodes order by id',
          )
          .all(),
      ).toEqual([
        {
          // The legacy column survives the burn as the stage node it always was; a
          // work node pointing at a column id would otherwise dangle after the drop.
          id: "c_legacy",
          kind: "stage",
          order: 0,
          stage_node_id: null,
          stage_json: expect.stringContaining('"guide_markdown":"Guide"'),
        },
        {
          id: "n_a",
          kind: "work",
          order: 0,
          // The legacy rows named their column, the column table is gone, and 0005
          // carries that reference over: without the COALESCE these nodes would survive
          // the migration unreachable, which is what this test now pins.
          stage_node_id: "c_legacy",
          stage_json: null,
        },
        {
          id: "n_b",
          kind: "work",
          order: 0,
          stage_node_id: "c_legacy",
          stage_json: null,
        },
      ]);
      expect(
        handle.sqlite
          .prepare(
            "select id, source_node_id, target_node_id from edges where id = ?",
          )
          .get("e_ab"),
      ).toEqual({ id: "e_ab", source_node_id: "n_a", target_node_id: "n_b" });
      expect(handle.sqlite.pragma("foreign_key_check")).toEqual([]);
      // The columns table is gone: the migration drops it rather than keeping
      // two representations of a stage.
      expect(
        handle.sqlite
          .prepare(
            "select name from sqlite_master where type = 'table' and name = 'columns'",
          )
          .get(),
      ).toBeUndefined();
      expect(
        (
          handle.sqlite.pragma("table_info(nodes)") as Array<{ name: string }>
        ).map((row) => row.name),
      ).not.toContain("column_id");
    } finally {
      closeDatabase(handle);
    }
  });

  it("rejects an unknown node kind", () => {
    const handle = openDatabase(databasePath());

    try {
      seedBoardAndStage(handle);
      expect(() =>
        handle.sqlite
          .prepare(
            "insert into nodes (id, board_id, title, body, workflow_state, kind, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            "n_bad_kind",
            "b_01",
            "Bad",
            "",
            "ready",
            "other",
            "s_01",
            "{}",
            createdAt,
            createdAt,
          ),
      ).toThrow(/nodes_kind_check/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("rejects a stage reference to a missing node", () => {
    const handle = openDatabase(databasePath());

    try {
      seedBoardAndStage(handle);
      expect(() =>
        handle.sqlite
          .prepare(
            "insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)",
          )
          .run(
            "n_bad_stage",
            "b_01",
            "Bad",
            "",
            "ready",
            "s_missing",
            "{}",
            createdAt,
            createdAt,
          ),
      ).toThrow(/FOREIGN KEY constraint failed/);
    } finally {
      closeDatabase(handle);
    }
  });

  it("keeps every row verbatim across the openai platform migration", () => {
    // The migration widens `runs.platform`'s CHECK by rebuilding the table, which
    // is the one migration shape that can lose data silently. This applies the
    // history up to the rebuild, writes a run, applies the rebuild, and reads the
    // row back: the rebuild must copy it whole, keep its indexes, and then accept
    // the new value while still refusing an unknown one.
    const migrationsDir = join(__dirname, "..", "migrations");
    const files = readdirSync(migrationsDir)
      .filter((file) => /^\d{4}_.*\.sql$/.test(file))
      .sort();
    const rebuild = files.find((file) => file.startsWith("0025"));
    expect(rebuild).toBeDefined();
    const rebuildAt = rebuild ?? "";

    const path = databasePath();
    const handle = new Database(path);
    try {
      handle.pragma("foreign_keys = ON");
      for (const file of files) {
        // Everything before the rebuild, then the rebuild and whatever follows
        // it, in journal order. A later migration installs triggers on `runs`,
        // and a rebuild renames the table underneath them.
        if (file >= rebuildAt) continue;
        handle.exec(readFileSync(join(migrationsDir, file), "utf8"));
      }
      handle
        .prepare(
          "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
        )
        .run("b1", "B", "g", createdAt, createdAt);
      handle
        .prepare(
          "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "p1",
          "hermes",
          "P",
          '[{"id":"m"}]',
          "{}",
          "{}",
          createdAt,
          createdAt,
        );
      insertStageNodeRaw(handle);
      handle
        .prepare(
          `insert into runs (node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, created_at, updated_at, provider_name, usage_json)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "s_01",
          "claude",
          "m",
          "p1",
          1,
          "worker",
          1,
          "completed",
          "not_applicable",
          createdAt,
          createdAt,
          "claude",
          '{"input_tokens":1}',
        );

      handle.exec(readFileSync(join(migrationsDir, rebuild as string), "utf8"));

      expect(
        handle
          .prepare(
            "select platform, model, status, provider_name, usage_json from runs",
          )
          .all(),
      ).toEqual([
        {
          platform: "claude",
          model: "m",
          status: "completed",
          provider_name: "claude",
          usage_json: '{"input_tokens":1}',
        },
      ]);
      expect(handle.pragma("foreign_key_check")).toEqual([]);
      expect(
        handle
          .prepare(
            "select name from sqlite_master where type='index' and tbl_name='runs'",
          )
          .all()
          .map((row) => (row as { name: string }).name)
          .sort(),
      ).toEqual([
        "runs_node_created_idx",
        "runs_one_live_per_node",
        "runs_status_lease_idx",
      ]);

      handle
        .prepare(
          "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .run(
          "p2",
          "openai",
          "O",
          '[{"id":"m"}]',
          "{}",
          "{}",
          createdAt,
          createdAt,
        );
      handle
        .prepare(
          `insert into runs (node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, created_at, updated_at)
           values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          "s_01",
          "openai",
          "m",
          "p2",
          1,
          "worker",
          2,
          "completed",
          "not_applicable",
          createdAt,
          createdAt,
        );
      expect(() =>
        handle
          .prepare(
            `insert into runs (node_id, platform, model, executor_profile_id, policy_version, role, attempt, status, retryability, created_at, updated_at)
             values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .run(
            "s_01",
            "cursor",
            "m",
            "p2",
            1,
            "worker",
            3,
            "completed",
            "not_applicable",
            createdAt,
            createdAt,
          ),
      ).toThrow(/runs_platform_check/);
    } finally {
      handle.close();
    }
  });

  it("applies migrations only once", () => {
    const path = databasePath();
    const first = openDatabase(path);
    closeDatabase(first);
    const second = openDatabase(path);

    try {
      expect(
        second.sqlite
          .prepare("select count(*) as count from __drizzle_migrations")
          .get(),
      ).toEqual({ count: 27 });
    } finally {
      closeDatabase(second);
    }
  });
});

describe("the enum lists the database enforces", () => {
  it("are the contract's own, so a value added there is insertable here", () => {
    // These were hand-written beside each table, and a value added to the
    // contract was refused by SQLite at insert time — a constraint error naming
    // the column, not the value. The lists are generated now from the same enum
    // the engine validates with, and the DDL is what SQLite enforces, so reading
    // the emitted `in (...)` back is the check that the two agree.
    const path = databasePath();
    const handle = openDatabase(path);
    try {
      const ddl = handle.sqlite
        .prepare("select sql from sqlite_master where name = 'runs'")
        .get() as { sql: string } | undefined;
      for (const status of runStatusSchema.options) {
        expect(ddl?.sql).toContain(`'${status}'`);
      }
      // `platform` is the other durable enum: a value the contract learns has to
      // be insertable here, or a run on it dies at the insert with a constraint
      // error naming the column.
      for (const platform of platformSchema.options) {
        expect(ddl?.sql).toContain(`'${platform}'`);
      }
      const nodes = handle.sqlite
        .prepare("select sql from sqlite_master where name = 'nodes'")
        .get() as { sql: string } | undefined;
      for (const kind of nodeKindSchema.options) {
        expect(nodes?.sql).toContain(`'${kind}'`);
      }
    } finally {
      closeDatabase(handle);
    }
  });

  it("refuses to inline a value that could end the quote", () => {
    // The values come from a schema, never from input, but a quote reaching the
    // string would close the list and let the rest run as SQL.
    expect(() => sqlList(["passed", "passed') or ('1'='1"])).toThrow(
      /cannot inline/,
    );
    expect(() =>
      sqlIn({} as Parameters<typeof sqlIn>[0], {
        options: ["x'y"],
      }),
    ).toThrow(/cannot inline/);
  });
});
