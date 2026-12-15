import type { WorkNode } from "@work-graph/contracts";
import { sweepStaleClaims, type CommandSweep } from "./interaction-coordinator";
import { drainReclaimed } from "./run-settlement";
import type { SupervisorContext } from "./supervisor";

/**
 * The supervisor's idle sweep: what an engine does when nobody is asking for
 * anything.
 *
 * A loop that only reacts to writes never notices a lease whose engine stopped
 * renewing it, and never notices a provider that has gone quiet — both look
 * like a working engine from the outside. So the loop waits on a deadline as
 * well as on a wake, and this runs at every deadline.
 *
 * The sweep is also the supervisor's own heartbeat. `GET /health` compares
 * `last_sweep_at` against now: a wedged loop stops sweeping long before it
 * stops accepting connections, and that is the signal a watchdog can act on.
 */

/** The sweep that runs when there is nothing to launch: 15 seconds. */
export const DEFAULT_IDLE_SWEEP_MS = 15_000;

/**
 * How long a provider turn may go silent before the engine says so.
 *
 * A turn that is thinking — a long tool call, a large file read — legitimately
 * produces nothing for a while, so this is well past a normal gap. It is not a
 * timeout: the run is not killed, because killing it would throw away work that
 * is probably still happening. It is a fact recorded where a person can see it.
 */
export const DEFAULT_STALL_AFTER_MS = 120_000;

/** The liveness `GET /health` reads. Everything here is this process's own. */
export interface SupervisorHealth {
  readonly owner: string;
  readonly running: boolean;
  readonly active_runs: number;
  readonly stalled_runs: number;
  readonly last_sweep_at: string | null;
}

/** One active run, as the sweep sees it. */
export interface ActiveRunView {
  readonly runId: number;
  readonly node: WorkNode;
  readonly phase: string;
}

export interface IdleSweepOptions {
  readonly stallAfterMs: number;
  readonly batchSize: number;
  readonly commandSweep: CommandSweep;
  readonly owner: string;
  /** The runs this process is holding open right now. */
  readonly activeRuns: () => readonly ActiveRunView[];
  readonly activeCount: () => number;
  /** Whether the loop is live; a stopped supervisor is not a wedged one. */
  readonly isRunning: () => boolean;
}

export class IdleSweeper {
  /** When the last sweep ran, as the engine's clock saw it. */
  private lastSweepAt: string | null = null;
  /** Runs already reported stalled, with the newest event id at that moment. */
  private readonly stalled = new Map<number, number>();

  constructor(
    private readonly host: SupervisorContext,
    private readonly options: IdleSweepOptions,
  ) {}

  /**
   * Marks the sweep as having run.
   *
   * Called at boot as well as by the sweep: a health check that read "no sweep
   * ever happened" would call a freshly booted engine wedged.
   */
  stamp(): void {
    this.lastSweepAt = this.host.clock();
  }

  /**
   * Repairs what a dead or wedged turn left, then reports silence.
   *
   * Expired leases are reclaimed, because a lease nobody renews is a run nobody
   * is working on. Stale command claims are released, because the answer a
   * person gave must not sit behind a claim from a turn that ended. And a run
   * that has produced nothing for a long time is written down, because a silent
   * card and a working card look identical otherwise.
   */
  sweep(): void {
    this.stamp();
    try {
      drainReclaimed(
        this.host,
        () =>
          this.host.queue.reclaimExpired(
            this.host.clock(),
            this.options.batchSize,
          ),
        this.options.batchSize,
      );
    } catch (error) {
      this.host.reportError("idle_sweep_leases", error);
    }
    try {
      sweepStaleClaims(this.host, this.options.commandSweep);
    } catch (error) {
      this.host.reportError("idle_sweep_commands", error);
    }
    this.reportStalls();
  }

  /** Writes `run.stalled` once per silent stretch, never once per sweep. */
  private reportStalls(): void {
    const now = this.host.clock();
    const nowMs = Date.parse(now);
    if (!Number.isFinite(nowMs)) return;
    const active = this.options.activeRuns();
    const activeIds = new Set(active.map((item) => item.runId));
    for (const runId of [...this.stalled.keys()]) {
      if (!activeIds.has(runId)) this.stalled.delete(runId);
    }

    for (const item of active) {
      if (item.phase !== "preparing" && item.phase !== "executing") continue;
      try {
        const run = this.host.runs.getRun(item.runId);
        if (run === null) continue;
        const row = this.host.database.sqlite
          .prepare(
            "select max(id) as id, max(created_at) as at from events where run_id = ?",
          )
          .get(item.runId) as { id: number | null; at: string | null };
        const lastEventId = row.id ?? 0;
        const reported = this.stalled.get(item.runId);
        // Output since the last report: the turn is alive again, and a later
        // silence is a new fact worth writing down.
        if (reported !== undefined) {
          if (lastEventId > reported) this.stalled.delete(item.runId);
          continue;
        }
        // No event at all means nothing has happened for this run since it was
        // created, which is the case a stall report is for.
        const lastMs = row.at === null ? Number.NaN : Date.parse(row.at);
        if (!Number.isFinite(lastMs)) continue;
        const silentForMs = nowMs - lastMs;
        if (silentForMs < this.options.stallAfterMs) continue;
        const event = this.host.appendEvent(run, item.node, "run.stalled", {
          silent_for_ms: silentForMs,
          phase: item.phase,
        });
        this.stalled.set(item.runId, event.id);
        this.host.publish(event);
      } catch (error) {
        this.host.reportError("idle_sweep_stall", error, item.runId);
      }
    }
  }

  /** What `GET /health` reports about this engine. */
  snapshot(): SupervisorHealth {
    return {
      owner: this.options.owner,
      running: this.options.isRunning(),
      active_runs: this.options.activeCount(),
      stalled_runs: this.stalled.size,
      last_sweep_at: this.lastSweepAt,
    };
  }
}
