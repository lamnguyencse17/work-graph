import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../src/db/client";
import { closeDatabase, openDatabase } from "../src/db/client";
import { RunQueueRepository } from "../src/runtime/queue";
import { seedStage } from "./support/stage-fixture";
import { RunRepository, type CreateRunInput } from "../src/runs/repository";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-29T00:00:00.000Z";
const LEASE_EXPIRES_AT = "2026-11-29T00:01:00.000Z";
const RENEWED_LEASE_EXPIRES_AT = "2026-11-29T00:02:00.000Z";
const PROFILE_ID = "profile_primary";
const BOARD_ID = "b_primary";
const COLUMN_ID = "c_todo";
const NODE_ID = "n_primary";
const OWNER_A = "engine_a";
const OWNER_B = "engine_b";

const directories: string[] = [];

interface StoredRun {
  id: number;
  node_id: string;
  status: string;
  workspace_id: string | null;
  lease_owner: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
  started_at: string | null;
  ended_at: string | null;
  exit_reason: string | null;
  provider_session_id: string | null;
  provider_version: string | null;
  provider_profile: string | null;
  provider_name: string | null;
  provider_capabilities_json: string | null;
  updated_at: string;
}

let handle: DatabaseHandle;
let repository: RunRepository;
let queue: RunQueueRepository;
let clockNow: string;

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-queue-"));
  directories.push(directory);
  return join(directory, "work-graph.sqlite");
}

function insertNode(id: string): void {
  handle.sqlite
    .prepare(
      `insert into nodes (
        id, board_id, title, body, workflow_state, stage_node_id,
        retry_policy_json, created_at, updated_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      BOARD_ID,
      `Node ${id}`,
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
}

function runInput(nodeId = NODE_ID): CreateRunInput {
  return {
    node_id: ids.nodeId(nodeId),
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

function createQueuedRun(nodeId = NODE_ID): Run {
  return repository.createRun(runInput(nodeId));
}

/** The card owns priority; a run inherits it, so the queue reads the node's. */
function setPriority(nodeId: string, priority: number): void {
  handle.sqlite
    .prepare("update nodes set priority = ? where id = ?")
    .run(priority, nodeId);
}

function createQueuedRunOn(
  nodeId: string,
  platform: "hermes" | "claude",
  priority: number,
): Run {
  insertNode(nodeId);
  setPriority(nodeId, priority);
  return repository.createRun({ ...runInput(nodeId), platform });
}

function storedRun(id: number): StoredRun {
  return handle.sqlite
    .prepare(
      `select
        id, node_id, status, workspace_id, lease_owner, lease_expires_at,
        heartbeat_at, started_at, ended_at, exit_reason, provider_session_id,
        provider_version, provider_profile, provider_name,
        provider_capabilities_json, updated_at
       from runs where id = ?`,
    )
    .get(id) as StoredRun;
}

beforeEach(() => {
  clockNow = CREATED_AT;
  handle = openDatabase(databasePath());
  handle.sqlite
    .prepare(
      "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      PROFILE_ID,
      "hermes",
      "Primary",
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
    .run(BOARD_ID, "Primary", "Test board", CREATED_AT, CREATED_AT);
  seedStage(handle, {
    id: COLUMN_ID,
    boardId: BOARD_ID,
    title: "Todo",
    workflowState: "todo",
  });
  insertNode(NODE_ID);
  repository = new RunRepository(handle);
  queue = new RunQueueRepository(handle, () => clockNow);
});

afterEach(() => {
  closeDatabase(handle);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("RunQueueRepository", () => {
  it("lists only unclaimed queued runs oldest first and honors the limit", () => {
    const first = createQueuedRun();
    insertNode("n_second");
    const second = createQueuedRun("n_second");
    insertNode("n_third");
    const third = createQueuedRun("n_third");

    expect(
      queue.claim(second.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT),
    ).toEqual({
      id: second.id,
      nodeId: "n_second",
      status: "starting",
      leaseOwner: OWNER_A,
      leaseExpiresAt: LEASE_EXPIRES_AT,
      heartbeatAt: CREATED_AT,
    });
    expect(queue.listQueued(10).map((run) => run.id)).toEqual([
      first.id,
      third.id,
    ]);
    expect(queue.listQueued(1).map((run) => run.id)).toEqual([first.id]);
  });

  it("claims the most urgent card first, whatever its run's age", () => {
    const older = createQueuedRunOn("n_older", "hermes", 5);
    const urgent = createQueuedRunOn("n_urgent", "hermes", 0);

    expect(queue.listQueued(10).map((run) => run.id)).toEqual([
      urgent.id,
      older.id,
    ]);
  });

  it("leaves a saturated provider's runs out so another provider can fill the slot", () => {
    const first = createQueuedRunOn("n_a1", "hermes", 0);
    const second = createQueuedRunOn("n_a2", "hermes", 0);
    const other = createQueuedRunOn("n_b1", "claude", 9);

    // Provider A is at its own ceiling: its queue must not consume the batch the
    // engine is selecting, or provider B's run waits behind work that cannot start.
    expect(
      queue
        .listQueued(1, { excludePlatforms: ["hermes"] })
        .map((run) => run.id),
    ).toEqual([other.id]);
    // With nothing saturated the order is priority-first, so the lower-priority
    // run of B is still selectable on its own merits.
    expect(queue.listQueued(10).map((run) => run.id)).toEqual([
      first.id,
      second.id,
      other.id,
    ]);
  });

  it("atomically moves a queued run to starting and records its claim lease", () => {
    const queued = createQueuedRun();

    expect(
      queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT),
    ).toEqual({
      id: queued.id,
      nodeId: NODE_ID,
      status: "starting",
      leaseOwner: OWNER_A,
      leaseExpiresAt: LEASE_EXPIRES_AT,
      heartbeatAt: CREATED_AT,
    });
    expect(storedRun(queued.id)).toMatchObject({
      status: "starting",
      workspace_id: null,
      lease_owner: OWNER_A,
      lease_expires_at: LEASE_EXPIRES_AT,
      heartbeat_at: CREATED_AT,
      started_at: null,
      ended_at: null,
      updated_at: CREATED_AT,
    });
    expect(queue.listQueued(10)).toEqual([]);
  });

  it("rejects activation after another engine reclaims and owns the lease", () => {
    const queued = createQueuedRun();
    expect(
      queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT),
    ).not.toBeNull();
    expect(queue.reclaimExpired(LEASE_EXPIRES_AT, 10)).toHaveLength(1);
    expect(
      queue.claim(
        queued.id,
        OWNER_B,
        LEASE_EXPIRES_AT,
        RENEWED_LEASE_EXPIRES_AT,
      ),
    ).not.toBeNull();

    expect(
      queue.activate(queued.id, OWNER_A, LEASE_EXPIRES_AT, "w_stale"),
    ).toBeNull();
    expect(storedRun(queued.id)).toMatchObject({
      status: "starting",
      lease_owner: OWNER_B,
      workspace_id: null,
    });
  });

  it("records a provider session only for the current running lease owner", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.activate(queued.id, OWNER_A, CREATED_AT, "w_1");

    expect(
      queue.setProviderSessionOwned(
        queued.id,
        OWNER_A,
        CREATED_AT,
        "session-1",
      ),
    ).toBe("written");
    expect(storedRun(queued.id)).toMatchObject({
      provider_session_id: "session-1",
    });
  });

  it("rejects a provider session write from a stale lease owner", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.activate(queued.id, OWNER_A, CREATED_AT, "w_1");
    queue.reclaimExpired(LEASE_EXPIRES_AT, 10);

    expect(
      queue.setProviderSessionOwned(
        queued.id,
        OWNER_A,
        LEASE_EXPIRES_AT,
        "session-stale",
      ),
    ).toBe("lease_lost");
    expect(storedRun(queued.id)).toMatchObject({
      status: "reclaimed",
      provider_session_id: null,
    });
  });

  it("records a provider snapshot only for the current running lease owner", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.activate(queued.id, OWNER_A, CREATED_AT, "w_1");

    expect(
      queue.setProviderSnapshotOwned(queued.id, OWNER_A, CREATED_AT, {
        version: "0.23.4",
        profile: "worker",
        provider: "provider-a",
        capabilities: {
          tier: "tier2_stream_json",
          resume: true,
        },
      }),
    ).toBe("written");
    expect(storedRun(queued.id)).toMatchObject({
      provider_version: "0.23.4",
      provider_profile: "worker",
      provider_name: "provider-a",
      provider_capabilities_json: JSON.stringify({
        tier: "tier2_stream_json",
        resume: true,
      }),
    });
  });

  it("rejects a provider snapshot write from a stale lease owner", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.activate(queued.id, OWNER_A, CREATED_AT, "w_1");
    queue.reclaimExpired(LEASE_EXPIRES_AT, 10);

    expect(
      queue.setProviderSnapshotOwned(queued.id, OWNER_A, LEASE_EXPIRES_AT, {
        version: "0.23.4",
        profile: "worker",
        provider: "provider-a",
        capabilities: { tier: "tier2_stream_json", resume: true },
      }),
    ).toBe("lease_lost");
    expect(storedRun(queued.id)).toMatchObject({
      status: "reclaimed",
      provider_version: null,
      provider_profile: null,
      provider_name: null,
      provider_capabilities_json: null,
    });
  });

  it("pins the first provider session id and rejects a conflicting write", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.activate(queued.id, OWNER_A, CREATED_AT, "w_1");

    expect(
      queue.setProviderSessionOwned(
        queued.id,
        OWNER_A,
        CREATED_AT,
        "session-1",
      ),
    ).toBe("written");
    expect(
      queue.setProviderSessionOwned(
        queued.id,
        OWNER_A,
        CREATED_AT,
        "session-2",
      ),
    ).toBe("identity_mismatch");
    expect(storedRun(queued.id).provider_session_id).toBe("session-1");
  });

  it("pins the first provider snapshot and rejects a conflicting write", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.activate(queued.id, OWNER_A, CREATED_AT, "w_1");
    queue.setProviderSnapshotOwned(queued.id, OWNER_A, CREATED_AT, {
      version: "0.23.4",
      profile: "worker",
      provider: "provider-a",
      capabilities: { tier: "tier2_stream_json" },
    });

    expect(
      queue.setProviderSnapshotOwned(queued.id, OWNER_A, CREATED_AT, {
        version: "0.23.4",
        profile: "worker",
        provider: "provider-b",
        capabilities: { tier: "tier2_stream_json" },
      }),
    ).toBe("identity_mismatch");
    expect(storedRun(queued.id)).toMatchObject({
      provider_version: "0.23.4",
      provider_profile: "worker",
      provider_name: "provider-a",
    });
  });

  it("clears a mismatched provider identity only for the current lease owner", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.activate(queued.id, OWNER_A, CREATED_AT, "w_1");
    queue.setProviderSessionOwned(queued.id, OWNER_A, CREATED_AT, "session-1");
    queue.setProviderSnapshotOwned(queued.id, OWNER_A, CREATED_AT, {
      version: "0.23.4",
      profile: "worker",
      provider: "provider-a",
      capabilities: { tier: "tier2_stream_json" },
    });

    expect(
      queue.clearProviderIdentityOwned(queued.id, OWNER_B, CREATED_AT),
    ).toBe(false);
    expect(
      queue.clearProviderIdentityOwned(queued.id, OWNER_A, CREATED_AT),
    ).toBe(true);
    expect(storedRun(queued.id)).toMatchObject({
      provider_session_id: null,
      provider_version: null,
      provider_profile: null,
      provider_name: null,
      provider_capabilities_json: null,
    });
  });

  it("rejects a terminal write from a stale lease owner", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.reclaimExpired(LEASE_EXPIRES_AT, 10);
    queue.claim(queued.id, OWNER_B, LEASE_EXPIRES_AT, RENEWED_LEASE_EXPIRES_AT);

    expect(
      queue.finishOwned(queued.id, OWNER_A, LEASE_EXPIRES_AT, {
        status: "cancelled",
        endedAt: LEASE_EXPIRES_AT,
      }),
    ).toBeNull();
    expect(storedRun(queued.id)).toMatchObject({
      status: "starting",
      lease_owner: OWNER_B,
      ended_at: null,
    });
  });

  it("rejects queued cancellation after another engine claims the row", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_B, CREATED_AT, LEASE_EXPIRES_AT);

    expect(
      queue.cancelQueued(queued.id, CREATED_AT, { endedAt: CREATED_AT }),
    ).toBeNull();
    expect(storedRun(queued.id)).toMatchObject({
      status: "starting",
      lease_owner: OWNER_B,
    });
  });

  it("rejects a double claim by another owner without changing ownership", () => {
    const queued = createQueuedRun();
    const competingQueue = new RunQueueRepository(handle, () => clockNow);

    expect(
      queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT),
    ).not.toBeNull();
    expect(
      competingQueue.claim(
        queued.id,
        OWNER_B,
        CREATED_AT,
        RENEWED_LEASE_EXPIRES_AT,
      ),
    ).toBeNull();
    expect(
      competingQueue.claim(
        queued.id,
        OWNER_A,
        CREATED_AT,
        RENEWED_LEASE_EXPIRES_AT,
      ),
    ).toBeNull();
    expect(storedRun(queued.id)).toMatchObject({
      status: "starting",
      lease_owner: OWNER_A,
      lease_expires_at: LEASE_EXPIRES_AT,
      heartbeat_at: CREATED_AT,
    });
  });

  it("rejects renewal and release from a non-owner", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);

    expect(
      queue.renew(queued.id, OWNER_B, CREATED_AT, RENEWED_LEASE_EXPIRES_AT),
    ).toBe(false);
    expect(queue.release(queued.id, OWNER_B)).toBe(false);
    expect(storedRun(queued.id)).toMatchObject({
      status: "starting",
      lease_owner: OWNER_A,
      lease_expires_at: LEASE_EXPIRES_AT,
      heartbeat_at: CREATED_AT,
      updated_at: CREATED_AT,
    });
  });

  it("renews an unexpired owned lease and rejects renewal at expiry", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    clockNow = "2026-11-29T00:00:30.000Z";

    expect(
      queue.renew(queued.id, OWNER_A, clockNow, RENEWED_LEASE_EXPIRES_AT),
    ).toBe(true);
    expect(storedRun(queued.id)).toMatchObject({
      status: "starting",
      lease_owner: OWNER_A,
      lease_expires_at: RENEWED_LEASE_EXPIRES_AT,
      heartbeat_at: clockNow,
      updated_at: clockNow,
    });

    expect(
      queue.renew(
        queued.id,
        OWNER_A,
        RENEWED_LEASE_EXPIRES_AT,
        "2026-11-29T00:03:00.000Z",
      ),
    ).toBe(false);
    expect(storedRun(queued.id)).toMatchObject({
      lease_expires_at: RENEWED_LEASE_EXPIRES_AT,
      heartbeat_at: clockNow,
      updated_at: clockNow,
    });
  });

  it("releases an owned starting claim back to queued with the injected clock", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    clockNow = "2026-11-29T00:00:45.000Z";

    expect(queue.release(queued.id, OWNER_A)).toBe(true);
    expect(storedRun(queued.id)).toMatchObject({
      status: "queued",
      workspace_id: null,
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
      started_at: null,
      ended_at: null,
      updated_at: clockNow,
    });
    expect(queue.listQueued(10).map((run) => run.id)).toEqual([queued.id]);
    expect(
      queue.claim(queued.id, OWNER_B, clockNow, RENEWED_LEASE_EXPIRES_AT)
        ?.leaseOwner,
    ).toBe(OWNER_B);
  });

  it("reclaims expired leases atomically up to the limit and leaves live leases", () => {
    insertNode("n_second");
    insertNode("n_third");
    const first = createQueuedRun();
    const second = createQueuedRun("n_second");
    const third = createQueuedRun("n_third");
    queue.claim(first.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    queue.claim(second.id, OWNER_A, CREATED_AT, RENEWED_LEASE_EXPIRES_AT);
    queue.claim(third.id, OWNER_A, CREATED_AT, "2026-11-29T00:03:00.000Z");
    handle.sqlite
      .prepare(
        "update runs set status = 'running', workspace_id = ?, started_at = ? where id in (?, ?)",
      )
      .run("ws_first", CREATED_AT, first.id, second.id);

    expect(queue.reclaimExpired(RENEWED_LEASE_EXPIRES_AT, 1)).toEqual([
      {
        id: first.id,
        nodeId: NODE_ID,
        status: "reclaimed",
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
      },
    ]);
    expect(storedRun(first.id)).toMatchObject({
      status: "reclaimed",
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
      ended_at: RENEWED_LEASE_EXPIRES_AT,
      exit_reason: "Lease expired.",
      updated_at: RENEWED_LEASE_EXPIRES_AT,
    });
    expect(storedRun(second.id).status).toBe("running");
    expect(storedRun(third.id).status).toBe("starting");

    expect(
      queue.reclaimExpired(RENEWED_LEASE_EXPIRES_AT, 10).map((run) => run.id),
    ).toEqual([second.id]);
    expect(storedRun(second.id).status).toBe("reclaimed");
    expect(storedRun(third.id)).toMatchObject({
      status: "starting",
      lease_owner: OWNER_A,
      lease_expires_at: "2026-11-29T00:03:00.000Z",
      heartbeat_at: CREATED_AT,
    });
  });

  it("requeues an expired starting claim that never created a workspace", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);

    expect(queue.reclaimExpired(LEASE_EXPIRES_AT, 10)).toEqual([
      {
        id: queued.id,
        nodeId: NODE_ID,
        status: "queued",
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
      },
    ]);
    expect(repository.getRun(queued.id)).toMatchObject({
      status: "queued",
      workspace_id: null,
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
      started_at: null,
      ended_at: null,
    });
  });

  it("reclaiming an expired active lease releases the one-live-run index", () => {
    const queued = createQueuedRun();
    queue.claim(queued.id, OWNER_A, CREATED_AT, LEASE_EXPIRES_AT);
    handle.sqlite
      .prepare(
        "update runs set status = 'running', workspace_id = ?, started_at = ? where id = ?",
      )
      .run("ws_primary", CREATED_AT, queued.id);

    expect(queue.reclaimExpired(LEASE_EXPIRES_AT, 10)).toEqual([
      {
        id: queued.id,
        nodeId: NODE_ID,
        status: "reclaimed",
        leaseOwner: null,
        leaseExpiresAt: null,
        heartbeatAt: null,
      },
    ]);
    expect(repository.getRun(queued.id)).toMatchObject({
      status: "reclaimed",
      ended_at: LEASE_EXPIRES_AT,
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });
    expect(createQueuedRun().status).toBe("queued");
  });

  it.each(["completed", "failed", "cancelled", "reclaimed"] as const)(
    "rejects every queue mutation for a %s run",
    (status) => {
      const terminal = createQueuedRun();
      handle.sqlite
        .prepare(
          "update runs set status = ?, ended_at = ?, updated_at = ? where id = ?",
        )
        .run(status, LEASE_EXPIRES_AT, LEASE_EXPIRES_AT, terminal.id);

      expect(
        queue.claim(terminal.id, OWNER_A, CREATED_AT, RENEWED_LEASE_EXPIRES_AT),
      ).toBeNull();

      handle.sqlite
        .prepare(
          "update runs set lease_owner = ?, lease_expires_at = ?, heartbeat_at = ? where id = ?",
        )
        .run(OWNER_A, RENEWED_LEASE_EXPIRES_AT, CREATED_AT, terminal.id);
      expect(
        queue.renew(
          terminal.id,
          OWNER_A,
          CREATED_AT,
          "2026-11-29T00:03:00.000Z",
        ),
      ).toBe(false);
      expect(queue.release(terminal.id, OWNER_A)).toBe(false);

      handle.sqlite
        .prepare("update runs set lease_expires_at = ? where id = ?")
        .run(CREATED_AT, terminal.id);
      expect(queue.reclaimExpired(LEASE_EXPIRES_AT, 10)).toEqual([]);
      expect(storedRun(terminal.id)).toMatchObject({
        status,
        lease_owner: OWNER_A,
        lease_expires_at: CREATED_AT,
        heartbeat_at: CREATED_AT,
        ended_at: LEASE_EXPIRES_AT,
        updated_at: LEASE_EXPIRES_AT,
      });
    },
  );

  it("rejects invalid limits and a claim that is already expired", () => {
    const queued = createQueuedRun();

    expect(() => queue.listQueued(0)).toThrow(RangeError);
    expect(() => queue.reclaimExpired(CREATED_AT, 0)).toThrow(RangeError);
    expect(() =>
      queue.claim(queued.id, OWNER_A, LEASE_EXPIRES_AT, LEASE_EXPIRES_AT),
    ).toThrow(RangeError);
    expect(storedRun(queued.id)).toMatchObject({
      status: "queued",
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
      updated_at: queued.created_at,
    });
  });
});
