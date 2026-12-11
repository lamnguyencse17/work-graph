import {
  RUN_COMMAND_LEASE_EXPIRED_CODE,
  RUN_COMMAND_RUN_TERMINAL_CODE,
  type RunCommand,
  type RunCommandSubmission,
} from "@work-graph/contracts";
import { and, asc, eq, exists, inArray, lt, ne, notInArray } from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import { mapRunCommand } from "../db/mappers";
import { runCommands, runs } from "../db/schema";
import { LIVE_RUN_STATUSES } from "./lifecycle";

export class RunCommandRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  /**
   * Insert-or-fetch under the unique key. `onConflictDoNothing` makes replay
   * atomic across concurrent submitters; the caller compares kind and payload
   * on whichever row comes back, inserted or stored. `created` is reported
   * from the insert result, not from the preceding lookup, so the caller can
   * emit a creation event exactly once even when it loses the insert race.
   */
  createOrGet(
    runId: number,
    submission: RunCommandSubmission,
    at: string,
  ): { readonly command: RunCommand; readonly created: boolean } {
    const inserted = this.handle.orm
      .insert(runCommands)
      .values({
        runId,
        kind: submission.kind,
        idempotencyKey: submission.idempotency_key,
        payloadJson: JSON.stringify(submission.payload),
        state: "accepted",
        errorCode: null,
        claimedAt: null,
        claimedBy: null,
        appliedAt: null,
        rejectedAt: null,
        expiredAt: null,
        abandonedAt: null,
        createdAt: at,
        updatedAt: at,
      })
      .onConflictDoNothing()
      .returning()
      .get();

    if (inserted !== undefined) {
      return { command: mapRunCommand(inserted), created: true };
    }

    const existing = this.getByKey(runId, submission.idempotency_key);
    if (existing === null) {
      throw new Error(
        "Command insert conflicted without a stored row for its idempotency key.",
      );
    }
    return { command: existing, created: false };
  }

  get(id: number): RunCommand | null {
    const row = this.handle.orm
      .select()
      .from(runCommands)
      .where(eq(runCommands.id, id))
      .get();
    return row === undefined ? null : mapRunCommand(row);
  }

  getByKey(runId: number, idempotencyKey: string): RunCommand | null {
    const row = this.handle.orm
      .select()
      .from(runCommands)
      .where(
        and(
          eq(runCommands.runId, runId),
          eq(runCommands.idempotencyKey, idempotencyKey),
        ),
      )
      .get();
    return row === undefined ? null : mapRunCommand(row);
  }

  listForRun(runId: number): RunCommand[] {
    return this.handle.orm
      .select()
      .from(runCommands)
      .where(eq(runCommands.runId, runId))
      .orderBy(asc(runCommands.id))
      .all()
      .map(mapRunCommand);
  }

  /**
   * The executor's poll only ever acts on `accepted` rows, so it reads just
   * those instead of scanning a run's whole command history every tick.
   */
  listAcceptedForRun(runId: number): RunCommand[] {
    return this.handle.orm
      .select()
      .from(runCommands)
      .where(
        and(eq(runCommands.runId, runId), eq(runCommands.state, "accepted")),
      )
      .orderBy(asc(runCommands.id))
      .all()
      .map(mapRunCommand);
  }

  /**
   * Accepted answers whose run has ended. A run can no longer take them, so the
   * supervisor settles each one as a continuation or a refusal.
   */
  listAcceptedLateAnswers(limit: number): RunCommand[] {
    return this.handle.orm
      .select({
        command: runCommands,
      })
      .from(runCommands)
      .innerJoin(runs, eq(runs.id, runCommands.runId))
      .where(
        and(
          eq(runCommands.kind, "answer"),
          eq(runCommands.state, "accepted"),
          notInArray(runs.status, [...LIVE_RUN_STATUSES]),
        ),
      )
      .orderBy(asc(runCommands.id))
      .limit(limit)
      .all()
      .map((row) => mapRunCommand(row.command));
  }

  /**
   * A delivery that ends with an unknown outcome settles its own claim at once:
   * the executor knows it stopped waiting, and a provider that may still act is
   * exactly the unknown-outcome case. It is never `rejected`.
   */
  expireClaim(id: number, claimedBy: string, at: string): RunCommand | null {
    const row = this.handle.orm
      .update(runCommands)
      .set({
        state: "expired",
        errorCode: RUN_COMMAND_LEASE_EXPIRED_CODE,
        expiredAt: at,
        updatedAt: at,
      })
      .where(
        and(
          eq(runCommands.id, id),
          eq(runCommands.state, "claimed"),
          eq(runCommands.claimedBy, claimedBy),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRunCommand(row);
  }

  /**
   * A delivery that stops while it holds this owner's claim cannot prove the
   * provider did not act, so the claim becomes a terminal unknown outcome
   * instead of staying claimed forever behind the sweep's owner exclusion.
   */
  expireOwnedClaims(runId: number, claimedBy: string, at: string): number {
    const rows = this.handle.orm
      .update(runCommands)
      .set({
        state: "expired",
        errorCode: RUN_COMMAND_LEASE_EXPIRED_CODE,
        expiredAt: at,
        updatedAt: at,
      })
      .where(
        and(
          eq(runCommands.runId, runId),
          eq(runCommands.state, "claimed"),
          eq(runCommands.claimedBy, claimedBy),
        ),
      )
      .returning({ id: runCommands.id })
      .all();
    return rows.length;
  }

  /**
   * Claim is a compare-and-set: only the first owner sees the claimed row, and
   * only while the parent run is still live. A command accepted just before its
   * run ended can never be executed, so it stops being claimable with it.
   */
  claim(id: number, claimedBy: string, at: string): RunCommand | null {
    const row = this.handle.orm
      .update(runCommands)
      .set({ state: "claimed", claimedAt: at, claimedBy, updatedAt: at })
      .where(
        and(
          eq(runCommands.id, id),
          eq(runCommands.state, "accepted"),
          exists(
            this.handle.orm
              .select({ id: runs.id })
              .from(runs)
              .where(
                and(
                  eq(runs.id, runCommands.runId),
                  inArray(runs.status, [...LIVE_RUN_STATUSES]),
                ),
              ),
          ),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRunCommand(row);
  }

  /**
   * The claim a late answer takes. The ordinary claim refuses a command whose
   * run has ended, because no executor should run it; a late answer is the one
   * command an ended run still settles, and its caller is the engine. The guard
   * is the inverse of `claim`'s, so a live run's answer can never be taken here.
   */
  claimLateAnswer(
    id: number,
    claimedBy: string,
    at: string,
  ): RunCommand | null {
    const row = this.handle.orm
      .update(runCommands)
      .set({ state: "claimed", claimedAt: at, claimedBy, updatedAt: at })
      .where(
        and(
          eq(runCommands.id, id),
          eq(runCommands.state, "accepted"),
          exists(
            this.handle.orm
              .select({ id: runs.id })
              .from(runs)
              .where(
                and(
                  eq(runs.id, runCommands.runId),
                  notInArray(runs.status, [...LIVE_RUN_STATUSES]),
                ),
              ),
          ),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRunCommand(row);
  }

  apply(id: number, claimedBy: string, at: string): RunCommand | null {
    const row = this.handle.orm
      .update(runCommands)
      .set({ state: "applied", appliedAt: at, updatedAt: at })
      .where(
        and(
          eq(runCommands.id, id),
          eq(runCommands.state, "claimed"),
          eq(runCommands.claimedBy, claimedBy),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRunCommand(row);
  }

  reject(
    id: number,
    claimedBy: string,
    errorCode: string,
    at: string,
  ): RunCommand | null {
    const row = this.handle.orm
      .update(runCommands)
      .set({
        state: "rejected",
        errorCode,
        rejectedAt: at,
        updatedAt: at,
      })
      .where(
        and(
          eq(runCommands.id, id),
          eq(runCommands.state, "claimed"),
          eq(runCommands.claimedBy, claimedBy),
        ),
      )
      .returning()
      .get();
    return row === undefined ? null : mapRunCommand(row);
  }

  /**
   * A stale claim cannot be distinguished from a still-running executor.
   * Record an explicit unknown outcome instead of re-arming it for a second
   * provider execution. `excludeOwner` keeps a live executor's own claims out
   * of the sweep, so a supervisor can sweep while it is delivering.
   */
  expireStaleClaims(
    staleBefore: string,
    at: string,
    excludeOwner?: string,
  ): number {
    const rows = this.handle.orm
      .update(runCommands)
      .set({
        state: "expired",
        errorCode: RUN_COMMAND_LEASE_EXPIRED_CODE,
        expiredAt: at,
        updatedAt: at,
      })
      .where(
        and(
          eq(runCommands.state, "claimed"),
          lt(runCommands.claimedAt, staleBefore),
          excludeOwner === undefined
            ? undefined
            : ne(runCommands.claimedBy, excludeOwner),
        ),
      )
      .returning({ id: runCommands.id })
      .all();
    return rows.length;
  }

  /**
   * A terminal run can never execute an unclaimed command, so those rows are a
   * known non-delivery rather than an unknown one. Mark them abandoned so a
   * client polling the run is never left with a command pending forever.
   */
  abandonAccepted(runId: number, at: string): number {
    const rows = this.handle.orm
      .update(runCommands)
      .set({
        state: "abandoned",
        errorCode: RUN_COMMAND_RUN_TERMINAL_CODE,
        abandonedAt: at,
        updatedAt: at,
      })
      // An answer is never abandoned: a run can still take it as the seed of a
      // continuation, so its settlement belongs to the supervisor.
      .where(
        and(
          eq(runCommands.runId, runId),
          eq(runCommands.state, "accepted"),
          ne(runCommands.kind, "answer"),
        ),
      )
      .returning({ id: runCommands.id })
      .all();
    return rows.length;
  }
}
