import { statSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import type { DatabaseHandle } from "../../db/client";
import type { EventBroker } from "../../events";
import { systemClock, type Clock } from "../../runtime/clock";
import type { SupervisorHealth } from "../../runtime/supervisor";

/**
 * The engine's answer to "is this thing actually working".
 *
 * The old route answered `{status: "ok"}` unconditionally, which is the one thing
 * a health check must not do: a process that is listening but has stopped
 * sweeping, or lost its database, reported ready. This one probes each surface
 * the engine depends on and says `503` when one of them is broken, so the two
 * callers that matter — the desktop shell's watchdog and the browser test
 * harness — are told the truth instead of a status code.
 *
 * It answers outside `/api` on purpose: no token, no origin check, because a
 * liveness probe is asked by the process that started this one, not by a page.
 */

/** How stale the last idle sweep may be. Three sweeps at 15s, with no slack. */
export const DEFAULT_SWEEP_STALE_MS = 45_000;

/**
 * A WAL this large means checkpoints have stopped landing: every reader is
 * holding a snapshot open, or the disk is gone. Well above a busy board's peak,
 * so it only fires when something is actually wrong.
 */
export const DEFAULT_WAL_BYTES_LIMIT = 256 * 1024 * 1024;

/** A run held by a live lease, the states one is in while a turn is happening. */
const LIVE_LEASED_STATUSES = [
  "starting",
  "running",
  "paused",
  "waiting_input",
  "waiting_approval",
  "review",
  "completing",
] as const;

export interface HealthRouteOptions {
  readonly database: DatabaseHandle;
  readonly eventBroker: EventBroker;
  /**
   * This process's supervisor, when it has one. Absent or null means the engine
   * runs its API without executing work (a test, an embedded server), and the
   * supervisor is reported as absent rather than as healthy.
   */
  readonly supervisor?: () => SupervisorHealth | null;
  readonly clock?: Clock;
  readonly sweepStaleMs?: number;
  readonly stallAfterMs?: number;
  readonly walBytesLimit?: number;
}

interface DatabaseProbe {
  readonly ok: boolean;
  readonly latency_ms: number;
  readonly error: string | null;
}

function probeDatabase(database: DatabaseHandle): DatabaseProbe {
  const started = performance.now();
  try {
    database.sqlite.prepare("select 1 as ok").get();
    return {
      ok: true,
      latency_ms: Math.round((performance.now() - started) * 100) / 100,
      error: null,
    };
  } catch (error) {
    return {
      ok: false,
      latency_ms: Math.round((performance.now() - started) * 100) / 100,
      error: error instanceof Error ? error.message : "unknown database error",
    };
  }
}

/**
 * The WAL's size on disk, or 0 when there is none.
 *
 * `-wal` beside the database file, because that is what SQLite writes; a memory
 * database has no file and honestly reports nothing.
 */
function walBytes(database: DatabaseHandle): number {
  const name = database.sqlite.name;
  if (typeof name !== "string" || name.length === 0 || name === ":memory:") {
    return 0;
  }
  try {
    return statSync(`${name}-wal`).size;
  } catch {
    return 0;
  }
}

/** Leased runs, and how many of them have produced nothing for a long time. */
function leasedRunCounts(
  database: DatabaseHandle,
  silentSince: string,
): { active: number; stalled: number } {
  const placeholders = LIVE_LEASED_STATUSES.map(() => "?").join(", ");
  const active = (
    database.sqlite
      .prepare(
        `select count(*) as count from runs
         where lease_owner is not null and status in (${placeholders})`,
      )
      .get(...LIVE_LEASED_STATUSES) as { count: number }
  ).count;
  // A run whose newest event is older than the stall threshold. `updated_at` is
  // the fallback: a run that never wrote an event still has a row timestamp.
  const stalled = (
    database.sqlite
      .prepare(
        `select count(*) as count from runs r
         where r.lease_owner is not null and r.status in (${placeholders})
           and coalesce(
             (select max(e.created_at) from events e where e.run_id = r.id),
             r.updated_at
           ) < ?`,
      )
      .get(...LIVE_LEASED_STATUSES, silentSince) as { count: number }
  ).count;
  return { active, stalled };
}

export function registerHealthRoutes(
  app: FastifyInstance,
  options: HealthRouteOptions,
): void {
  const clock = options.clock ?? systemClock;
  const sweepStaleMs = options.sweepStaleMs ?? DEFAULT_SWEEP_STALE_MS;
  const stallAfterMs = options.stallAfterMs ?? 120_000;
  const walBytesLimit = options.walBytesLimit ?? DEFAULT_WAL_BYTES_LIMIT;

  app.get("/health", async (_request, reply) => {
    const now = clock();
    const nowMs = Date.parse(now);
    const database = probeDatabase(options.database);
    const supervisor = options.supervisor?.() ?? null;
    // A database that cannot answer `select 1` cannot answer this either: the
    // counts are reported as zero and the failed probe is the finding.
    let counts = { active: 0, stalled: 0 };
    if (database.ok) {
      try {
        counts = leasedRunCounts(
          options.database,
          new Date(nowMs - stallAfterMs).toISOString(),
        );
      } catch {
        counts = { active: 0, stalled: 0 };
      }
    }

    const sweepAgeMs =
      supervisor?.last_sweep_at == null
        ? null
        : nowMs - Date.parse(supervisor.last_sweep_at);
    const supervisorHealthy =
      supervisor === null ||
      !supervisor.running ||
      (sweepAgeMs !== null &&
        Number.isFinite(sweepAgeMs) &&
        sweepAgeMs <= sweepStaleMs);

    const bytes = walBytes(options.database);
    const healthy = database.ok && supervisorHealthy && bytes <= walBytesLimit;

    const body = {
      status: healthy ? "ok" : "unhealthy",
      engine: "ready",
      version: "dev",
      checked_at: now,
      database,
      supervisor:
        supervisor === null
          ? null
          : {
              ...supervisor,
              // The number a watchdog reads: how long since this engine last
              // swept. A wedged loop stops sweeping before it stops listening.
              sweep_age_ms:
                sweepAgeMs !== null && Number.isFinite(sweepAgeMs)
                  ? sweepAgeMs
                  : null,
              ok: supervisorHealthy,
            },
      active_runs: supervisor?.active_runs ?? counts.active,
      stalled_runs: Math.max(supervisor?.stalled_runs ?? 0, counts.stalled),
      open_sse_streams: options.eventBroker.subscriberCount,
      wal_bytes: bytes,
    };

    return reply.code(healthy ? 200 : 503).send(body);
  });
}
