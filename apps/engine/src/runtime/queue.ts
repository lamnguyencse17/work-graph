import {
  idSchema,
  intIdSchema,
  providerRuntimeSnapshotSchema,
  providerSessionIdSchema,
  timestampSchema,
  type Platform,
  type ProviderRuntimeSnapshot,
  type Run,
  type RunStatus,
} from "@work-graph/contracts";
import {
  and,
  asc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notInArray,
} from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import { mapRun } from "../db/mappers";
import { nodes, runs } from "../db/schema";
import {
  LEASED_RUN_STATUSES,
  SETTLEABLE_RUN_STATUSES,
  validateRunMutation,
} from "../runs/lifecycle";
import { systemClock, type Clock } from "./clock";

/**
 * Why a lease was reclaimed. A closed set because the value reaches `exit_reason` and
 * `retry_reason`: a typo there rewrites the audit trail, and a compile error is cheaper
 * than a run that says the wrong thing forever.
 */
export type ReclaimReason = "Lease expired." | "Engine restarted.";

const LEASED_RUN_STATUSES_SQL = `(${LEASED_RUN_STATUSES.map(
  (status) => `'${status}'`,
).join(", ")})`;

const OWNED_SETTLEABLE_SQL = `status in (${SETTLEABLE_RUN_STATUSES.map(
  (status) => `'${status}'`,
).join(", ")})
  and lease_owner = ?
  and lease_expires_at > ?
  and started_at is not null
  and ended_at is null`;

export type ProviderIdentityWriteResult =
  "written" | "identity_mismatch" | "lease_lost";

export interface RunQueueEntry {
  readonly id: number;
  readonly nodeId: string;
  readonly status: RunStatus;
  readonly leaseOwner: string | null;
  readonly leaseExpiresAt: string | null;
  readonly heartbeatAt: string | null;
}

export interface RunQueueClaim extends RunQueueEntry {
  readonly status: "starting";
  readonly leaseOwner: string;
  readonly leaseExpiresAt: string;
  readonly heartbeatAt: string;
}

export interface OwnedTerminalUpdate {
  readonly status: "completed" | "failed" | "cancelled";
  readonly endedAt: string;
  readonly exitReason?: string | null | undefined;
  readonly retryability?: Run["retryability"] | undefined;
  readonly retryReason?: string | null | undefined;
  readonly retryActions?: Run["retry_actions"] | undefined;
  readonly error?: Run["error"] | undefined;
  /**
   * What the provider reported for this attempt. Absent means "the settlement did
   * not report usage", which leaves the column alone rather than clearing it: a
   * retry inherits nothing, and a settlement that says nothing must not erase a
   * number that was already durable.
   */
  readonly usage?: Run["usage"] | undefined;
}

interface QueueRow {
  readonly id: number;
  readonly node_id: string;
  readonly status: string;
  readonly lease_owner: string | null;
  readonly lease_expires_at: string | null;
  readonly heartbeat_at: string | null;
}

interface ClaimRow extends QueueRow {
  readonly status: "starting";
  readonly lease_owner: string;
  readonly lease_expires_at: string;
  readonly heartbeat_at: string;
}

function normalizedLimit(limit: number): number {
  if (!Number.isSafeInteger(limit) || limit < 1) {
    throw new RangeError("Queue limit must be a positive safe integer.");
  }
  return limit;
}

function normalizedTimestamp(value: string): string {
  return timestampSchema.parse(value);
}

function mapQueueEntry(row: QueueRow): RunQueueEntry {
  return {
    id: row.id,
    nodeId: row.node_id,
    status: row.status as RunStatus,
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    heartbeatAt: row.heartbeat_at,
  };
}

function mapClaim(row: ClaimRow): RunQueueClaim {
  return {
    id: row.id,
    nodeId: row.node_id,
    status: "starting",
    leaseOwner: row.lease_owner,
    leaseExpiresAt: row.lease_expires_at,
    heartbeatAt: row.heartbeat_at,
  };
}

function terminalRunChanges(update: OwnedTerminalUpdate): Partial<Run> {
  return {
    status: update.status,
    ended_at: update.endedAt,
    exit_reason: update.exitReason ?? null,
    retryability: update.retryability ?? "not_applicable",
    retry_reason: update.retryReason ?? null,
    retry_actions: update.retryActions ?? [],
    error: update.error ?? null,
    ...(update.usage === undefined ? {} : { usage: update.usage }),
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
  };
}

function terminalSet(update: OwnedTerminalUpdate, now: string) {
  return {
    status: update.status,
    endedAt: update.endedAt,
    exitReason: update.exitReason ?? null,
    retryability: update.retryability ?? "not_applicable",
    retryReason: update.retryReason ?? null,
    retryActionsJson: JSON.stringify(update.retryActions ?? []),
    ...(update.usage === undefined
      ? {}
      : {
          usageJson:
            update.usage === null ? null : JSON.stringify(update.usage),
        }),
    errorJson:
      update.error === null || update.error === undefined
        ? null
        : JSON.stringify(update.error),
    leaseOwner: null,
    leaseExpiresAt: null,
    heartbeatAt: null,
    updatedAt: now,
  };
}

/**
 * Queued runs are the durable queue. A claim moves one to starting and writes
 * its lease in the same conditional statement, so another engine cannot win
 * the row between selection and update.
 */
export class RunQueueRepository {
  constructor(
    private readonly handle: DatabaseHandle,
    private readonly clock: Clock = systemClock,
  ) {}

  private getRun(runId: number): Run | null {
    const row = this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.id, runId))
      .get();
    if (row === undefined) return null;
    try {
      return mapRun(row);
    } catch {
      return null;
    }
  }

  /**
   * The queued runs a claim may take, most urgent first.
   *
   * Two ordering facts decide what a saturated lane does to the rest of the
   * board. Priority is the *node's* (the card owns it, the run inherits it), and
   * a provider at its own concurrency ceiling is excluded here rather than
   * after selection: filtering later would let the blocked provider's runs
   * consume the batch and leave a free engine slot unfilled while another
   * provider's run waited behind them.
   */
  listQueued(
    limit: number,
    options: { readonly excludePlatforms?: readonly Platform[] } = {},
  ): Run[] {
    const exclude = options.excludePlatforms ?? [];
    return this.handle.orm
      .select({ run: runs })
      .from(runs)
      .innerJoin(nodes, eq(nodes.id, runs.nodeId))
      .where(
        and(
          eq(runs.status, "queued"),
          isNull(runs.leaseOwner),
          isNull(runs.leaseExpiresAt),
          isNull(runs.heartbeatAt),
          exclude.length === 0
            ? undefined
            : notInArray(runs.platform, [...exclude]),
        ),
      )
      .orderBy(asc(nodes.priority), asc(runs.createdAt), asc(runs.id))
      .limit(normalizedLimit(limit))
      .all()
      .map((row) => mapRun(row.run));
  }

  claim(
    runId: number,
    owner: string,
    now: string,
    leaseExpiresAt: string,
  ): RunQueueClaim | null {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const claimedAt = normalizedTimestamp(now);
    const expiresAt = normalizedTimestamp(leaseExpiresAt);
    if (expiresAt <= claimedAt) {
      throw new RangeError("Claim lease expiry must be after the claim time.");
    }

    const current = this.getRun(id);
    if (
      current === null ||
      current.status !== "queued" ||
      current.lease_owner !== null ||
      current.lease_expires_at !== null ||
      current.heartbeat_at !== null ||
      current.workspace_id !== null ||
      current.started_at !== null ||
      current.ended_at !== null
    ) {
      return null;
    }
    validateRunMutation(current, {
      status: "starting",
      lease_owner: leaseOwner,
      lease_expires_at: expiresAt,
      heartbeat_at: claimedAt,
    });

    const row = this.handle.sqlite
      .prepare(
        `update runs
         set status = 'starting',
             lease_owner = ?,
             lease_expires_at = ?,
             heartbeat_at = ?,
             updated_at = ?
         where id = ?
           and status = 'queued'
           and lease_owner is null
           and lease_expires_at is null
           and heartbeat_at is null
           and workspace_id is null
           and started_at is null
           and ended_at is null
         returning id, node_id, status, lease_owner, lease_expires_at, heartbeat_at`,
      )
      .get(leaseOwner, expiresAt, claimedAt, claimedAt, id) as
      ClaimRow | undefined;

    return row === undefined ? null : mapClaim(row);
  }

  ownsStarting(runId: number, owner: string, now: string): boolean {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const checkedAt = normalizedTimestamp(now);
    return (
      this.handle.sqlite
        .prepare(
          `select id from runs
           where id = ?
             and status = 'starting'
             and lease_owner = ?
             and lease_expires_at > ?
             and started_at is null
             and ended_at is null`,
        )
        .get(id, leaseOwner, checkedAt) !== undefined
    );
  }

  touchOwnedRunning(runId: number, owner: string, now: string): boolean {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const checkedAt = normalizedTimestamp(now);
    return (
      this.handle.sqlite
        .prepare(
          `update runs
           set updated_at = updated_at
           where id = ?
             and ${OWNED_SETTLEABLE_SQL}
           returning id`,
        )
        .get(id, leaseOwner, checkedAt) !== undefined
    );
  }

  setProviderSessionOwned(
    runId: number,
    owner: string,
    now: string,
    sessionId: string,
  ): ProviderIdentityWriteResult {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const checkedAt = normalizedTimestamp(now);
    const providerSessionId = providerSessionIdSchema.parse(sessionId);
    return this.handle.transaction(() => {
      if (!this.ownsRunningRow(id, leaseOwner, checkedAt)) {
        return "lease_lost";
      }
      const current = this.handle.sqlite
        .prepare(`select provider_session_id from runs where id = ?`)
        .get(id) as { provider_session_id: string | null };
      if (
        current.provider_session_id !== null &&
        current.provider_session_id !== providerSessionId
      ) {
        return "identity_mismatch";
      }
      this.handle.sqlite
        .prepare(
          `update runs
           set provider_session_id = ?,
               updated_at = updated_at
           where id = ?
             and ${OWNED_SETTLEABLE_SQL}
           returning id`,
        )
        .get(providerSessionId, id, leaseOwner, checkedAt);
      return "written";
    });
  }

  setProviderSnapshotOwned(
    runId: number,
    owner: string,
    now: string,
    snapshotInput: ProviderRuntimeSnapshot,
  ): ProviderIdentityWriteResult {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const checkedAt = normalizedTimestamp(now);
    const snapshot = providerRuntimeSnapshotSchema.parse(snapshotInput);
    const capabilitiesJson = JSON.stringify(snapshot.capabilities);
    return this.handle.transaction(() => {
      if (!this.ownsRunningRow(id, leaseOwner, checkedAt)) {
        return "lease_lost";
      }
      const current = this.handle.sqlite
        .prepare(
          `select provider_version, provider_profile, provider_name,
                  provider_capabilities_json
           from runs where id = ?`,
        )
        .get(id) as {
        provider_version: string | null;
        provider_profile: string | null;
        provider_name: string | null;
        provider_capabilities_json: string | null;
      };
      const isUnset =
        current.provider_version === null &&
        current.provider_profile === null &&
        current.provider_name === null &&
        current.provider_capabilities_json === null;
      const isSame =
        current.provider_version === snapshot.version &&
        current.provider_profile === snapshot.profile &&
        current.provider_name === snapshot.provider &&
        current.provider_capabilities_json === capabilitiesJson;
      if (!isUnset && !isSame) {
        return "identity_mismatch";
      }
      this.handle.sqlite
        .prepare(
          `update runs
           set provider_version = ?,
               provider_profile = ?,
               provider_name = ?,
               provider_capabilities_json = ?,
               updated_at = updated_at
           where id = ?
             and ${OWNED_SETTLEABLE_SQL}
           returning id`,
        )
        .get(
          snapshot.version,
          snapshot.profile,
          snapshot.provider,
          capabilitiesJson,
          id,
          leaseOwner,
          checkedAt,
        );
      return "written";
    });
  }

  private ownsRunningRow(runId: number, owner: string, now: string): boolean {
    return (
      this.handle.sqlite
        .prepare(
          `select id from runs
           where id = ?
             and ${OWNED_SETTLEABLE_SQL}`,
        )
        .get(runId, owner, now) !== undefined
    );
  }

  clearProviderIdentityOwned(
    runId: number,
    owner: string,
    now: string,
  ): boolean {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const checkedAt = normalizedTimestamp(now);
    return (
      this.handle.sqlite
        .prepare(
          `update runs
           set provider_session_id = null,
               provider_version = null,
               provider_profile = null,
               provider_name = null,
               provider_capabilities_json = null,
               updated_at = updated_at
           where id = ?
             and ${OWNED_SETTLEABLE_SQL}
           returning id`,
        )
        .get(id, leaseOwner, checkedAt) !== undefined
    );
  }

  activate(
    runId: number,
    owner: string,
    now: string,
    workspaceId: string,
  ): Run | null {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const activatedAt = normalizedTimestamp(now);
    const workspace = idSchema.parse(workspaceId);
    const current = this.getRun(id);
    if (
      current === null ||
      current.status !== "starting" ||
      current.lease_owner !== leaseOwner ||
      current.lease_expires_at === null ||
      current.lease_expires_at <= activatedAt ||
      current.started_at !== null ||
      current.ended_at !== null
    ) {
      return null;
    }
    validateRunMutation(current, {
      status: "running",
      workspace_id: workspace,
      started_at: activatedAt,
    });
    const row = this.handle.orm
      .update(runs)
      .set({
        status: "running",
        workspaceId: workspace,
        startedAt: activatedAt,
        updatedAt: activatedAt,
      })
      .where(
        and(
          eq(runs.id, id),
          eq(runs.status, "starting"),
          eq(runs.leaseOwner, leaseOwner),
          gt(runs.leaseExpiresAt, activatedAt),
          isNull(runs.startedAt),
          isNull(runs.endedAt),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRun(row);
  }

  finishOwned(
    runId: number,
    owner: string,
    now: string,
    update: OwnedTerminalUpdate,
  ): Run | null {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const finishedAt = normalizedTimestamp(now);
    const endedAt = normalizedTimestamp(update.endedAt);
    const values = terminalSet({ ...update, endedAt }, finishedAt);
    const current = this.getRun(id);
    if (
      current === null ||
      !SETTLEABLE_RUN_STATUSES.includes(current.status) ||
      current.lease_owner !== leaseOwner ||
      current.lease_expires_at === null ||
      current.lease_expires_at <= finishedAt ||
      current.ended_at !== null
    ) {
      return null;
    }
    validateRunMutation(current, terminalRunChanges({ ...update, endedAt }));
    const row = this.handle.orm
      .update(runs)
      .set(values)
      .where(
        and(
          eq(runs.id, id),
          eq(runs.leaseOwner, leaseOwner),
          gt(runs.leaseExpiresAt, finishedAt),
          inArray(runs.status, [...SETTLEABLE_RUN_STATUSES]),
          isNull(runs.endedAt),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRun(row);
  }

  failQueued(
    runId: number,
    now: string,
    update: Omit<OwnedTerminalUpdate, "status">,
  ): Run | null {
    const id = intIdSchema.parse(runId);
    const failedAt = normalizedTimestamp(now);
    const endedAt = normalizedTimestamp(update.endedAt);
    const terminal = { ...update, status: "failed" as const, endedAt };
    const values = {
      ...terminalSet(terminal, failedAt),
      workspaceId: null,
    };
    const current = this.getRun(id);
    if (
      current === null ||
      current.status !== "queued" ||
      current.lease_owner !== null ||
      current.lease_expires_at !== null ||
      current.heartbeat_at !== null ||
      current.started_at !== null ||
      current.ended_at !== null
    ) {
      return null;
    }
    validateRunMutation(current, {
      ...terminalRunChanges(terminal),
      workspace_id: null,
    });
    const row = this.handle.orm
      .update(runs)
      .set(values)
      .where(
        and(
          eq(runs.id, id),
          eq(runs.status, "queued"),
          isNull(runs.leaseOwner),
          isNull(runs.leaseExpiresAt),
          isNull(runs.heartbeatAt),
          isNull(runs.startedAt),
          isNull(runs.endedAt),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRun(row);
  }

  cancelQueued(
    runId: number,
    now: string,
    update: Omit<OwnedTerminalUpdate, "status">,
  ): Run | null {
    const id = intIdSchema.parse(runId);
    const cancelledAt = normalizedTimestamp(now);
    const endedAt = normalizedTimestamp(update.endedAt);
    const values = {
      ...terminalSet({ ...update, status: "cancelled", endedAt }, cancelledAt),
      workspaceId: null,
    };
    const current = this.getRun(id);
    if (
      current === null ||
      current.status !== "queued" ||
      current.lease_owner !== null ||
      current.lease_expires_at !== null ||
      current.heartbeat_at !== null ||
      current.started_at !== null ||
      current.ended_at !== null
    ) {
      return null;
    }
    validateRunMutation(current, {
      ...terminalRunChanges({ ...update, status: "cancelled", endedAt }),
      workspace_id: null,
    });
    const row = this.handle.orm
      .update(runs)
      .set(values)
      .where(
        and(
          eq(runs.id, id),
          eq(runs.status, "queued"),
          isNull(runs.leaseOwner),
          isNull(runs.leaseExpiresAt),
          isNull(runs.heartbeatAt),
          isNull(runs.startedAt),
          isNull(runs.endedAt),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRun(row);
  }

  renew(
    runId: number,
    owner: string,
    now: string,
    leaseExpiresAt: string,
  ): boolean {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const renewedAt = normalizedTimestamp(now);
    const expiresAt = normalizedTimestamp(leaseExpiresAt);
    if (expiresAt <= renewedAt) {
      throw new RangeError(
        "Renewed lease expiry must be after the renewal time.",
      );
    }

    const row = this.handle.sqlite
      .prepare(
        `update runs
         set lease_expires_at = ?,
             heartbeat_at = ?,
             updated_at = ?
         where id = ?
           and lease_owner = ?
           and lease_expires_at is not null
           and lease_expires_at > ?
           and status in ${LEASED_RUN_STATUSES_SQL}
         returning id`,
      )
      .get(expiresAt, renewedAt, renewedAt, id, leaseOwner, renewedAt);

    return row !== undefined;
  }

  release(runId: number, owner: string): boolean {
    const id = intIdSchema.parse(runId);
    const leaseOwner = idSchema.parse(owner);
    const releasedAt = normalizedTimestamp(this.clock());
    const current = this.getRun(id);
    if (
      current === null ||
      current.status !== "starting" ||
      current.lease_owner !== leaseOwner ||
      current.started_at !== null ||
      current.ended_at !== null
    ) {
      return false;
    }
    validateRunMutation(current, {
      status: "queued",
      workspace_id: null,
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });

    const row = this.handle.sqlite
      .prepare(
        `update runs
         set status = 'queued',
             workspace_id = null,
             lease_owner = null,
             lease_expires_at = null,
             heartbeat_at = null,
             updated_at = ?
         where id = ?
           and status = 'starting'
           and lease_owner = ?
           and started_at is null
           and ended_at is null
         returning id`,
      )
      .get(releasedAt, id, leaseOwner);

    return row !== undefined;
  }

  reclaimExpired(now: string, limit: number): RunQueueEntry[] {
    const reclaimedAt = normalizedTimestamp(now);
    const reclaimLimit = normalizedLimit(limit);

    return this.handle.transaction(() => {
      const rows = this.handle.orm
        .select()
        .from(runs)
        .where(
          and(
            isNotNull(runs.leaseOwner),
            isNotNull(runs.leaseExpiresAt),
            lte(runs.leaseExpiresAt, reclaimedAt),
            inArray(runs.status, LEASED_RUN_STATUSES),
          ),
        )
        .orderBy(asc(runs.leaseExpiresAt), asc(runs.id))
        .limit(reclaimLimit)
        .all()
        .map(mapRun);

      return this.reclaimRows(rows, reclaimedAt, "Lease expired.");
    });
  }

  /**
   * Reclaims every leased run owned by a different process, whatever its lease says.
   *
   * A lease is a promise made by one process that it is still working. When a second
   * process starts, the first one is gone by definition — this engine is the only writer
   * of its database — so its promise has expired regardless of the timestamp. Reclaiming
   * by owner rather than by clock is what stops a restart inside the lease window from
   * leaving a run `running` forever: `reclaimExpired` cannot see it, and nothing else
   * sweeps.
   */
  reclaimForeign(owner: string, now: string, limit: number): RunQueueEntry[] {
    const parsedOwner = idSchema.parse(owner);
    const reclaimedAt = normalizedTimestamp(now);
    const reclaimLimit = normalizedLimit(limit);

    return this.handle.transaction(() => {
      const rows = this.handle.orm
        .select()
        .from(runs)
        .where(
          and(
            isNotNull(runs.leaseOwner),
            // reclaimRows matches on lease_expires_at, so a null one could never be
            // updated: it would take a slot in the batch and the sweep would stop early
            // believing it had drained everything.
            isNotNull(runs.leaseExpiresAt),
            ne(runs.leaseOwner, parsedOwner),
            inArray(runs.status, LEASED_RUN_STATUSES),
          ),
        )
        .orderBy(asc(runs.id))
        .limit(reclaimLimit)
        .all()
        .map(mapRun);

      return this.reclaimRows(rows, reclaimedAt, "Engine restarted.");
    });
  }

  private reclaimRows(
    rows: readonly Run[],
    reclaimedAt: string,
    reason: ReclaimReason,
  ): RunQueueEntry[] {
    const reclaimed: RunQueueEntry[] = [];
    for (const current of rows) {
      const entry =
        current.status === "starting" && current.started_at === null
          ? this.requeueUnstarted(current, reclaimedAt)
          : this.reclaimLeased(current, reclaimedAt, reason);
      if (entry !== undefined) reclaimed.push(entry);
    }
    return reclaimed.sort((left, right) => left.id - right.id);
  }

  /** A claim whose provider never started goes back in the queue; nothing ran. */
  private requeueUnstarted(
    current: Run,
    reclaimedAt: string,
  ): RunQueueEntry | undefined {
    validateRunMutation(current, {
      status: "queued",
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });
    const updated = this.handle.sqlite
      .prepare(
        `update runs
         set status = 'queued',
             lease_owner = null,
             lease_expires_at = null,
             heartbeat_at = null,
             updated_at = ?
         where id = ?
           and status = 'starting'
           and lease_owner = ?
           and lease_expires_at = ?
           and started_at is null
         returning id, node_id, status, lease_owner, lease_expires_at, heartbeat_at`,
      )
      .get(
        reclaimedAt,
        current.id,
        current.lease_owner,
        current.lease_expires_at,
      ) as QueueRow | undefined;
    return updated === undefined ? undefined : mapQueueEntry(updated);
  }

  /** A run that started loses its lease terminally; the reason is recorded either way. */
  private reclaimLeased(
    current: Run,
    reclaimedAt: string,
    reason: ReclaimReason,
  ): RunQueueEntry | undefined {
    validateRunMutation(current, {
      status: "reclaimed",
      started_at: current.started_at ?? reclaimedAt,
      ended_at: reclaimedAt,
      exit_reason: reason,
      retryability: "unknown",
      retry_reason: reason,
      retry_actions: [{ action: "stop", enabled: true, disabled_reason: null }],
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });
    const updated = this.handle.sqlite
      .prepare(
        `update runs
         set status = 'reclaimed',
             started_at = coalesce(started_at, ?),
             lease_owner = null,
             lease_expires_at = null,
             heartbeat_at = null,
             ended_at = ?,
             exit_reason = ?,
             retryability = 'unknown',
             retry_reason = ?,
             retry_actions_json = '[{"action":"stop","enabled":true,"disabled_reason":null}]',
             updated_at = ?
         where id = ?
           and lease_owner = ?
           and lease_expires_at = ?
           and status in ${LEASED_RUN_STATUSES_SQL}
         returning id, node_id, status, lease_owner, lease_expires_at, heartbeat_at`,
      )
      .get(
        reclaimedAt,
        reclaimedAt,
        reason,
        reason,
        reclaimedAt,
        current.id,
        current.lease_owner,
        current.lease_expires_at,
      ) as QueueRow | undefined;
    return updated === undefined ? undefined : mapQueueEntry(updated);
  }
}
