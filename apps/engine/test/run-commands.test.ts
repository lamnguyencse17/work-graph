import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseHandle } from "../src/db/client";
import { closeDatabase, openDatabase } from "../src/db/client";
import { RunCommandRepository } from "../src/runs/commands-repository";
import {
  DurableRunCommandError,
  DurableRunCommandService,
} from "../src/runs/commands-service";
import { RunRepository, type CreateRunInput } from "../src/runs/repository";
import { seedStage } from "./support/stage-fixture";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-30T00:00:00.000Z";
const PROFILE_ID = "profile_primary";
const BOARD_ID = "b_primary";
const COLUMN_ID = "c_todo";
const NODE_ID = "n_primary";
const RUN_ID = 1;
const OWNER = "owner_primary";

const directories: string[] = [];

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-commands-"));
  directories.push(directory);
  return join(directory, "work-graph.sqlite");
}

function later(timestamp: string, seconds = 60): string {
  return new Date(Date.parse(timestamp) + seconds * 1_000).toISOString();
}

let handle: DatabaseHandle;
let commands: RunCommandRepository;
let service: DurableRunCommandService;
let now: string;

function runInput(): CreateRunInput {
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
  };
}

function commandCount(): number {
  return (
    handle.sqlite
      .prepare("select count(*) as count from run_commands")
      .get() as {
      count: number;
    }
  ).count;
}

function submitCommand(runId: number, input: unknown) {
  return service.submit(runId, input).command;
}

function createInterrupt(idempotencyKey = "stop0") {
  return submitCommand(RUN_ID, {
    kind: "interrupt",
    idempotency_key: idempotencyKey,
    payload: {},
  });
}

beforeEach(() => {
  handle = openDatabase(databasePath());
  handle.sqlite
    .prepare(
      `insert into provider_profiles (
        id, platform, name, models_json, role_defaults_json,
        tool_permissions_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      PROFILE_ID,
      "hermes",
      PROFILE_ID,
      '["model-a"]',
      "{}",
      "{}",
      CREATED_AT,
      CREATED_AT,
    );
  handle.sqlite
    .prepare(
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
    )
    .run(BOARD_ID, "Board", "Goal", CREATED_AT, CREATED_AT);
  seedStage(handle, {
    id: COLUMN_ID,
    boardId: BOARD_ID,
    title: "Todo",
    workflowState: "todo",
  });
  handle.sqlite
    .prepare(
      `insert into nodes (
        id, board_id, title, body, workflow_state, stage_node_id,
        retry_policy_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      NODE_ID,
      BOARD_ID,
      "Node",
      "Test node",
      "todo",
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
  handle.sqlite
    .prepare(
      `insert into workspaces (id, board_id, node_id, path, status, created_at, updated_at)
       values (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      "w_primary",
      BOARD_ID,
      NODE_ID,
      "/tmp/work",
      "active",
      CREATED_AT,
      CREATED_AT,
    );
  const runs = new RunRepository(handle);
  runs.createRun(runInput());
  commands = new RunCommandRepository(handle);
  now = CREATED_AT;
  service = new DurableRunCommandService({
    commands,
    runs,
    clock: () => now,
  });
});

afterEach(() => {
  closeDatabase(handle);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("DurableRunCommandService", () => {
  it("accepts a command and returns the same row for a repeated idempotency key", () => {
    const input = {
      kind: "steer" as const,
      idempotency_key: "cmd_steer_01",
      payload: { message: "  Focus on the failing test.  " },
    };

    const created = submitCommand(RUN_ID, input);
    const repeated = submitCommand(RUN_ID, input);

    expect(created).toEqual({
      id: created.id,
      run_id: RUN_ID,
      kind: "steer",
      idempotency_key: "cmd_steer_01",
      payload: { message: "Focus on the failing test." },
      state: "accepted",
      error_code: null,
      claimed_at: null,
      claimed_by: null,
      applied_at: null,
      rejected_at: null,
      expired_at: null,
      abandoned_at: null,
      created_at: CREATED_AT,
      updated_at: CREATED_AT,
    });
    expect(created.payload).toEqual({ message: "Focus on the failing test." });
    expect(repeated.id).toBe(created.id);
    expect(commandCount()).toBe(1);
    expect(service.listForRun(RUN_ID)).toEqual([created]);
  });

  it("reports creation only on the submit that inserted the row", () => {
    const input = {
      kind: "steer" as const,
      idempotency_key: "cmd_create_signal",
      payload: { message: "Keep going." },
    };

    const first = service.submit(RUN_ID, input);
    const replay = service.submit(RUN_ID, input);

    expect(first.created).toBe(true);
    expect(replay.created).toBe(false);
    expect(replay.command.id).toBe(first.command.id);
    expect(commandCount()).toBe(1);
  });

  it("replays a keys row after apply without reopening it", () => {
    const created = createInterrupt("stop_replay_applied");
    service.claim(created.id, OWNER);
    service.apply(created.id, OWNER);

    const replay = submitCommand(RUN_ID, {
      kind: "interrupt",
      idempotency_key: "stop_replay_applied",
      payload: {},
    });

    expect(replay).toMatchObject({
      id: created.id,
      state: "applied",
      claimed_by: OWNER,
    });
    expect(commandCount()).toBe(1);
  });

  it("rejects a repeated idempotency key with a different payload", () => {
    submitCommand(RUN_ID, {
      kind: "steer",
      idempotency_key: "cmd_steer_02",
      payload: { message: "First instruction." },
    });

    expect(() =>
      submitCommand(RUN_ID, {
        kind: "steer",
        idempotency_key: "cmd_steer_02",
        payload: { message: "Different instruction." },
      }),
    ).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "IDEMPOTENCY_MISMATCH",
      }),
    );
    expect(commandCount()).toBe(1);
  });

  it("claims a command once and applies it once", () => {
    const created = createInterrupt("stop1");

    const claimed = service.claim(created.id, OWNER);
    const duplicateClaim = service.claim(created.id, OWNER);
    const applied = service.apply(created.id, OWNER);
    const duplicateApply = service.apply(created.id, OWNER);

    expect(claimed).toMatchObject({
      state: "claimed",
      claimed_at: CREATED_AT,
      claimed_by: OWNER,
      applied_at: null,
    });
    expect(duplicateClaim).toBeNull();
    expect(applied).toMatchObject({
      state: "applied",
      claimed_at: CREATED_AT,
      claimed_by: OWNER,
      applied_at: CREATED_AT,
    });
    expect(duplicateApply).toBeNull();
    expect(service.get(created.id)).toEqual(applied);
  });

  it("does not let a different owner apply or reject a claim", () => {
    const created = createInterrupt("stop_wrong_owner");
    service.claim(created.id, OWNER);

    expect(service.apply(created.id, "owner_other")).toBeNull();
    expect(
      service.reject(created.id, "owner_other", "PROVIDER_REJECTED"),
    ).toBeNull();
    expect(service.get(created.id)?.state).toBe("claimed");
  });

  it("rejects an unsupported command kind without creating a row or touching the run", () => {
    expect(() =>
      submitCommand(RUN_ID, {
        kind: "shell",
        idempotency_key: "cmd_shell_01",
        payload: { command: "rm -rf /" },
      }),
    ).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_UNSUPPORTED",
      }),
    );

    expect(commandCount()).toBe(0);
    expect(
      handle.sqlite.prepare("select status from runs where id = ?").get(RUN_ID),
    ).toEqual({ status: "queued" });
  });

  it("reports a malformed supported command as invalid", () => {
    expect(() =>
      submitCommand(RUN_ID, {
        kind: "steer",
        idempotency_key: "cmd_steer_invalid",
        payload: { message: "   " },
      }),
    ).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_INVALID",
      }),
    );

    expect(commandCount()).toBe(0);
  });

  it("rejects a command for a missing run", () => {
    expect(() =>
      submitCommand(RUN_ID + 1, {
        kind: "interrupt",
        idempotency_key: "stop_missing_run",
        payload: {},
      }),
    ).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_RUN_MISSING",
      }),
    );
    expect(commandCount()).toBe(0);
  });

  it("rejects a command for a terminal run", () => {
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);

    expect(() =>
      submitCommand(RUN_ID, {
        kind: "interrupt",
        idempotency_key: "stop_terminal_run",
        payload: {},
      }),
    ).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_RUN_TERMINAL",
      }),
    );
    expect(commandCount()).toBe(0);
  });

  it("replays a stored command after its run reaches a terminal state", () => {
    const created = createInterrupt("stop_late_replay");
    service.claim(created.id, OWNER);
    service.apply(created.id, OWNER);
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);

    const replay = submitCommand(RUN_ID, {
      kind: "interrupt",
      idempotency_key: "stop_late_replay",
      payload: {},
    });

    expect(replay).toMatchObject({
      id: created.id,
      state: "applied",
      claimed_by: OWNER,
    });
    expect(commandCount()).toBe(1);
  });

  it("replays an unclaimed command as abandoned once its run has ended", () => {
    const created = createInterrupt("stop_replay_after_end");
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);

    const replay = submitCommand(RUN_ID, {
      kind: "interrupt",
      idempotency_key: "stop_replay_after_end",
      payload: {},
    });

    expect(replay).toMatchObject({
      id: created.id,
      state: "abandoned",
      error_code: "RUN_TERMINAL",
      abandoned_at: CREATED_AT,
    });
    expect(commandCount()).toBe(1);
  });

  it("refuses to claim a command whose run has already ended", () => {
    const created = createInterrupt("stop_claim_after_end");
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);

    expect(service.claim(created.id, OWNER)).toBeNull();
    expect(commands.get(created.id)?.state).toBe("accepted");
  });

  it("accepts and replays a payload that changes under JSON storage", () => {
    const input = {
      kind: "answer" as const,
      idempotency_key: "cmd_negative_zero",
      payload: { interaction_id: "i_question", response: { delta: -0 } },
    };

    const created = submitCommand(RUN_ID, input);
    const replay = submitCommand(RUN_ID, input);

    expect(replay.id).toBe(created.id);
    expect(JSON.stringify(created.payload)).toBe(
      '{"interaction_id":"i_question","response":{"delta":0}}',
    );
  });

  it("rejects a different payload when the insert loses the race", () => {
    submitCommand(RUN_ID, {
      kind: "interrupt",
      idempotency_key: "stop_lost_race",
      payload: {},
    });
    const lookup = vi.spyOn(commands, "getByKey").mockReturnValueOnce(null);

    expect(() =>
      submitCommand(RUN_ID, {
        kind: "steer",
        idempotency_key: "stop_lost_race",
        payload: { message: "Different instruction." },
      }),
    ).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "IDEMPOTENCY_MISMATCH",
      }),
    );
    lookup.mockRestore();
  });

  it("still answers a read when the abandonment repair is blocked", () => {
    const created = createInterrupt("stop_busy_repair");
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);
    const repair = vi
      .spyOn(commands, "abandonAccepted")
      .mockImplementation(() => {
        throw Object.assign(new Error("database is locked"), {
          code: "SQLITE_BUSY",
        });
      });

    expect(service.listForRun(RUN_ID)).toEqual([
      expect.objectContaining({ id: created.id, state: "accepted" }),
    ]);
    repair.mockRestore();
  });

  it("surfaces a non-contention failure from the abandonment repair", () => {
    createInterrupt("stop_broken_repair");
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);
    const repair = vi
      .spyOn(commands, "abandonAccepted")
      .mockImplementation(() => {
        throw Object.assign(new Error("check failed"), {
          code: "SQLITE_CONSTRAINT_CHECK",
        });
      });

    expect(() => service.listForRun(RUN_ID)).toThrow(/check failed/);
    repair.mockRestore();
  });

  it("answers from storage when the abandonment repair changes no rows", () => {
    const created = createInterrupt("stop_lost_abandon");
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);
    handle.sqlite
      .prepare(
        "update run_commands set state = 'abandoned', abandoned_at = ?, error_code = 'RUN_TERMINAL' where id = ?",
      )
      .run(CREATED_AT, created.id);
    const repair = vi.spyOn(commands, "abandonAccepted").mockReturnValue(0);

    expect(service.get(created.id)).toMatchObject({
      state: "abandoned",
      error_code: "RUN_TERMINAL",
    });
    repair.mockRestore();
  });

  it("stores a claim owner containing dots, colons, and hyphens", () => {
    const created = createInterrupt("stop_owner_alphabet");
    const owner = "engine_01:worker-1.v2";

    const claimed = service.claim(created.id, owner);

    expect(claimed).toMatchObject({ state: "claimed", claimed_by: owner });
    expect(service.get(created.id)).toMatchObject({ claimed_by: owner });
  });

  it("rejects a claim owner that the database would refuse", () => {
    const created = createInterrupt("stop_bad_owner");

    expect(() => service.claim(created.id, "   ")).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_INVALID",
      }),
    );
    expect(service.get(created.id)?.state).toBe("accepted");
  });

  it("rejects an invalid owner before applying a claim", () => {
    const created = createInterrupt("stop_apply_bad_owner");
    service.claim(created.id, OWNER);

    expect(() => service.apply(created.id, " ".repeat(300))).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_INVALID",
      }),
    );
    expect(service.get(created.id)?.state).toBe("claimed");
  });

  it("rejects an invalid owner before rejecting a claim", () => {
    const created = createInterrupt("stop_reject_bad_owner");
    service.claim(created.id, OWNER);

    expect(() =>
      service.reject(created.id, "   ", "PROVIDER_REJECTED"),
    ).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_INVALID",
      }),
    );
    expect(service.get(created.id)?.state).toBe("claimed");
  });

  it("abandons an unclaimed command once its run has ended", () => {
    const created = createInterrupt("stop_abandoned");
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);

    const listed = service.listForRun(RUN_ID);

    expect(listed).toEqual([
      expect.objectContaining({
        id: created.id,
        state: "abandoned",
        error_code: "RUN_TERMINAL",
        claimed_at: null,
        claimed_by: null,
        abandoned_at: CREATED_AT,
      }),
    ]);
    expect(service.claim(created.id, OWNER)).toBeNull();
  });

  it("abandons an unclaimed command when it is read directly", () => {
    const created = createInterrupt("stop_abandoned_get");
    handle.sqlite
      .prepare(
        "update runs set status = 'completed', workspace_id = ?, started_at = ?, ended_at = ? where id = ?",
      )
      .run("w_primary", CREATED_AT, CREATED_AT, RUN_ID);

    expect(service.get(created.id)).toMatchObject({
      state: "abandoned",
      error_code: "RUN_TERMINAL",
      abandoned_at: CREATED_AT,
    });
  });

  it("leaves an unclaimed command pending while its run is live", () => {
    const created = createInterrupt("stop_still_pending");

    expect(service.listForRun(RUN_ID)).toEqual([created]);
    expect(service.get(created.id)?.state).toBe("accepted");
  });

  it("rejects a claimed command with a durable error code", () => {
    const created = submitCommand(RUN_ID, {
      kind: "answer",
      idempotency_key: "cmd_answer_rejected",
      payload: {
        interaction_id: "i_question",
        response: { selected: "no" },
      },
    });

    service.claim(created.id, OWNER);
    const rejected = service.reject(created.id, OWNER, "PROVIDER_REJECTED");

    expect(rejected).toMatchObject({
      state: "rejected",
      error_code: "PROVIDER_REJECTED",
      claimed_by: OWNER,
      applied_at: null,
      rejected_at: CREATED_AT,
    });
    expect(service.apply(created.id, OWNER)).toBeNull();
  });

  it("expires a stale claim as an unknown outcome instead of re-executing it", () => {
    const created = submitCommand(RUN_ID, {
      kind: "answer",
      idempotency_key: "cmd_answer_01",
      payload: {
        interaction_id: "i_question",
        response: { selected: "yes" },
      },
    });
    service.claim(created.id, OWNER);

    now = later(CREATED_AT, 300);
    const expired = service.expireStaleClaims(later(CREATED_AT, 120));

    expect(expired).toBe(1);
    expect(service.get(created.id)).toMatchObject({
      state: "expired",
      error_code: "COMMAND_LEASE_EXPIRED",
      claimed_at: CREATED_AT,
      claimed_by: OWNER,
      applied_at: null,
      rejected_at: null,
      expired_at: now,
      updated_at: now,
    });
    expect(service.claim(created.id, OWNER)).toBeNull();
    expect(service.apply(created.id, OWNER)).toBeNull();
    expect(service.reject(created.id, OWNER, "PROVIDER_REJECTED")).toBeNull();
  });

  it("leaves a fresh claim untouched when expiring stale claims", () => {
    const created = createInterrupt("stop_fresh");
    now = later(CREATED_AT, 300);
    service.claim(created.id, OWNER);

    now = later(CREATED_AT, 360);
    const expired = service.expireStaleClaims(later(CREATED_AT, 120));

    expect(expired).toBe(0);
    expect(service.get(created.id)).toMatchObject({
      state: "claimed",
      claimed_at: later(CREATED_AT, 300),
      claimed_by: OWNER,
    });
  });

  it("rejects a stale-claim cutoff in the future", () => {
    expect(() => service.expireStaleClaims(later(CREATED_AT, 60))).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_INVALID",
      }),
    );
  });

  it("does not reject a command before it is claimed", () => {
    const created = createInterrupt("stop_unclaimed");

    expect(service.reject(created.id, OWNER, "PROVIDER_REJECTED")).toBeNull();
    expect(service.get(created.id)?.state).toBe("accepted");
  });

  it("rejects a rejection code that is not UPPER_SNAKE", () => {
    const created = createInterrupt("stop_bad_code");
    service.claim(created.id, OWNER);

    expect(() =>
      service.reject(created.id, OWNER, "bad-code" as never),
    ).toThrowError(
      expect.objectContaining<Partial<DurableRunCommandError>>({
        code: "COMMAND_INVALID",
      }),
    );
    expect(service.get(created.id)?.state).toBe("claimed");
  });

  it("expires one claim held by its owner", () => {
    const created = createInterrupt("stop_expire_one");
    service.claim(created.id, OWNER);

    expect(service.expireClaim(created.id, "engine_other")).toBeNull();
    expect(service.expireClaim(created.id, OWNER)).toMatchObject({
      state: "expired",
      error_code: "COMMAND_LEASE_EXPIRED",
      claimed_by: OWNER,
    });
  });

  it("expires only this owner's leftover claims for a run", () => {
    const mine = createInterrupt("stop_settle_mine");
    const foreign = createInterrupt("stop_settle_other");
    service.claim(mine.id, OWNER);
    service.claim(foreign.id, "engine_other");

    now = later(CREATED_AT, 60);
    const expired = service.expireOwnedClaims(RUN_ID, OWNER);

    expect(expired).toBe(1);
    expect(service.get(mine.id)).toMatchObject({
      state: "expired",
      error_code: "COMMAND_LEASE_EXPIRED",
      claimed_by: OWNER,
    });
    expect(service.get(foreign.id)?.state).toBe("claimed");
  });

  it("lists only accepted commands for the executor", () => {
    const claimed = createInterrupt("stop_pending_a");
    const pending = createInterrupt("stop_pending_b");
    service.claim(claimed.id, OWNER);

    expect(service.listPending(RUN_ID).map((command) => command.id)).toEqual([
      pending.id,
    ]);
  });

  it("expires stale claims except those owned by the given executor", () => {
    const mine = createInterrupt("stop_owned_mine");
    const foreign = createInterrupt("stop_owned_other");
    service.claim(mine.id, OWNER);
    service.claim(foreign.id, "engine_other");

    now = later(CREATED_AT, 300);
    const expired = service.expireStaleClaims(later(CREATED_AT, 120), {
      excludeOwner: OWNER,
    });

    expect(expired).toBe(1);
    expect(service.get(mine.id)).toMatchObject({
      state: "claimed",
      claimed_by: OWNER,
    });
    expect(service.get(foreign.id)).toMatchObject({
      state: "expired",
      claimed_by: "engine_other",
    });
  });
});

describe("run_commands schema", () => {
  it("rejects a stored applied state without a claim timestamp", () => {
    const created = createInterrupt("stop2");

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'applied', applied_at = ? where id = ?",
        )
        .run(CREATED_AT, created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a stored unknown command kind", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare("update run_commands set kind = 'shell' where id = ?")
        .run(created.id),
    ).toThrow(/run_commands_kind_check/);
  });

  it("rejects a stored unknown command state", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare("update run_commands set state = 'running' where id = ?")
        .run(created.id),
    ).toThrow(/run_commands_state_check/);
  });

  it("rejects a stored non-alphanumeric idempotency key", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set idempotency_key = 'bad key' where id = ?",
        )
        .run(created.id),
    ).toThrow(/run_commands_idempotency_key_check/);
  });

  it("rejects stored malformed payload JSON", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set payload_json = 'not-json' where id = ?",
        )
        .run(created.id),
    ).toThrow(/run_commands_payload_json_check/);
  });

  it("rejects an accepted stored command with a claim timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare("update run_commands set claimed_at = ? where id = ?")
        .run(CREATED_AT, created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a claimed stored command without a claim owner", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'claimed', claimed_at = ? where id = ?",
        )
        .run(CREATED_AT, created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a claimed stored command with an error code", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'claimed', claimed_at = ?, claimed_by = ?, error_code = 'FAILED' where id = ?",
        )
        .run(CREATED_AT, OWNER, created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a stored rejected command without an error code", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'rejected', claimed_at = ?, claimed_by = ?, rejected_at = ? where id = ?",
        )
        .run(CREATED_AT, OWNER, CREATED_AT, created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a stored expired command with the wrong failure code", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'expired', claimed_at = ?, claimed_by = ?, expired_at = ?, error_code = 'FAILED' where id = ?",
        )
        .run(CREATED_AT, OWNER, CREATED_AT, created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a stored rejected command with a malformed error code", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'rejected', claimed_at = ?, claimed_by = ?, rejected_at = ?, error_code = 'bad-code' where id = ?",
        )
        .run(CREATED_AT, OWNER, CREATED_AT, created.id),
    ).toThrow(/run_commands_error_code_check/);
  });

  it("rejects a stored command with a malformed created timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set created_at = 'not-a-time' where id = ?",
        )
        .run(created.id),
    ).toThrow(/run_commands_created_at_check/);
  });

  it("rejects a stored command with a malformed updated timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set updated_at = 'not-a-time' where id = ?",
        )
        .run(created.id),
    ).toThrow(/run_commands_updated_at_check/);
  });

  it("rejects a stored claimed command with a malformed claim timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'claimed', claimed_at = 'not-a-time', claimed_by = ? where id = ?",
        )
        .run(OWNER, created.id),
    ).toThrow(/run_commands_claimed_at_check/);
  });

  it("rejects a stored applied command with a malformed applied timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'applied', claimed_at = ?, claimed_by = ?, applied_at = 'not-a-time' where id = ?",
        )
        .run(CREATED_AT, OWNER, created.id),
    ).toThrow(/run_commands_applied_at_check/);
  });

  it("rejects a stored rejected command with a malformed rejected timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'rejected', claimed_at = ?, claimed_by = ?, rejected_at = 'not-a-time', error_code = 'FAILED' where id = ?",
        )
        .run(CREATED_AT, OWNER, created.id),
    ).toThrow(/run_commands_rejected_at_check/);
  });

  it("rejects a stored expired command with a malformed expiry timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'expired', claimed_at = ?, claimed_by = ?, expired_at = 'not-a-time', error_code = 'COMMAND_LEASE_EXPIRED' where id = ?",
        )
        .run(CREATED_AT, OWNER, created.id),
    ).toThrow(/run_commands_expired_at_check/);
  });

  it("rejects a stored abandoned command with the wrong failure code", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'abandoned', abandoned_at = ?, error_code = 'FAILED' where id = ?",
        )
        .run(CREATED_AT, created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a stored abandoned command without an abandonment timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'abandoned', error_code = 'RUN_TERMINAL' where id = ?",
        )
        .run(created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a stored abandoned command that keeps a claim owner", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'abandoned', claimed_by = ?, abandoned_at = ?, error_code = 'RUN_TERMINAL' where id = ?",
        )
        .run(OWNER, CREATED_AT, created.id),
    ).toThrow(/run_commands_state_times_check/);
  });

  it("rejects a stored abandoned command with a malformed abandonment timestamp", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'abandoned', abandoned_at = 'not-a-time', error_code = 'RUN_TERMINAL' where id = ?",
        )
        .run(created.id),
    ).toThrow(/run_commands_abandoned_at_check/);
  });

  it("rejects a stored claim owner outside the token alphabet", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'claimed', claimed_at = ?, claimed_by = ? where id = ?",
        )
        .run(CREATED_AT, "owner primary", created.id),
    ).toThrow(/run_commands_claimed_by_check/);
  });

  it("rejects a stored claim owner containing a control character", () => {
    const created = createInterrupt();

    expect(() =>
      handle.sqlite
        .prepare(
          "update run_commands set state = 'claimed', claimed_at = ?, claimed_by = ? where id = ?",
        )
        .run(CREATED_AT, "owner\tprimary", created.id),
    ).toThrow(/run_commands_claimed_by_check/);
  });
});
