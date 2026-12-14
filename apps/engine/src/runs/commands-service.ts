import { isDeepStrictEqual } from "node:util";
import {
  runCommandClaimOwnerSchema,
  runCommandFailureCodeSchema,
  runCommandKindEnvelopeSchema,
  runCommandSubmissionSchema,
  timestampSchema,
  type RunCommand,
  type RunCommandFailureCode,
  type RunCommandSubmission,
} from "@work-graph/contracts";
import type { RunRepository } from "./repository";
import { LIVE_RUN_STATUSES } from "./lifecycle";
import type { RunCommandRepository } from "./commands-repository";
import { systemClock, type Clock } from "../runtime/clock";

const COMMANDABLE_RUN_STATUSES = new Set<string>(LIVE_RUN_STATUSES);

/**
 * A stored payload comes back through JSON, so a comparison against the
 * in-memory submission must use the same representation: `-0` becomes `0` and
 * key order stops mattering.
 */
function canonicalJson(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value)) as unknown;
}

function isBusyDatabaseError(error: unknown): boolean {
  if (typeof error !== "object" || error === null) {
    return false;
  }
  const code = (error as { code?: unknown }).code;
  // better-sqlite3 reports both bare verdicts and extended variants such as
  // SQLITE_BUSY_SNAPSHOT, so match the family rather than one exact string.
  return (
    typeof code === "string" &&
    (code.startsWith("SQLITE_BUSY") || code.startsWith("SQLITE_LOCKED"))
  );
}

export type DurableRunCommandErrorCode =
  | "COMMAND_UNSUPPORTED"
  | "COMMAND_INVALID"
  | "COMMAND_RUN_MISSING"
  | "COMMAND_RUN_TERMINAL"
  | "IDEMPOTENCY_MISMATCH";

export class DurableRunCommandError extends Error {
  constructor(
    readonly code: DurableRunCommandErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "DurableRunCommandError";
  }
}

interface RunCommandServiceDependencies {
  readonly commands: RunCommandRepository;
  readonly runs: Pick<RunRepository, "getRun">;
  readonly clock?: Clock;
}

/**
 * Owns command validation and the durable claim/apply lifecycle. Reads
 * reconcile a command whose run has ended into `abandoned`, so no caller
 * observes a command that can never run as still pending.
 */
export class DurableRunCommandService {
  private readonly commands: RunCommandRepository;
  private readonly runs: Pick<RunRepository, "getRun">;
  private readonly clock: Clock;

  constructor(dependencies: RunCommandServiceDependencies) {
    this.commands = dependencies.commands;
    this.runs = dependencies.runs;
    this.clock = dependencies.clock ?? systemClock;
  }

  /**
   * Reports whether this call created the row. A replay returns the stored row
   * with `created: false`, so a caller can publish the acceptance event exactly
   * once without making that event the source of command state.
   */
  submit(
    runId: number,
    input: unknown,
  ): { readonly command: RunCommand; readonly created: boolean } {
    const envelope = runCommandKindEnvelopeSchema.safeParse(input);
    if (!envelope.success) {
      throw new DurableRunCommandError(
        "COMMAND_UNSUPPORTED",
        "Command kind is not supported.",
      );
    }

    const parsed = runCommandSubmissionSchema.safeParse(input);
    if (!parsed.success) {
      throw new DurableRunCommandError(
        "COMMAND_INVALID",
        "Command payload is invalid.",
        { issues: parsed.error.issues },
      );
    }

    const existing = this.commands.getByKey(runId, parsed.data.idempotency_key);
    if (existing !== null) {
      this.assertSameCommand(existing, parsed.data);
      return { command: this.reconcileAbandoned(existing), created: false };
    }

    const run = this.runs.getRun(runId);
    if (run === null) {
      throw new DurableRunCommandError(
        "COMMAND_RUN_MISSING",
        "Run was not found.",
      );
    }
    // An answer is the one command a finished run still takes: it starts the run
    // that continues the work, so the human never has to open a follow-up. The
    // supervisor settles it, and a run that cannot continue refuses it there.
    if (
      !COMMANDABLE_RUN_STATUSES.has(run.status) &&
      parsed.data.kind !== "answer"
    ) {
      throw new DurableRunCommandError(
        "COMMAND_RUN_TERMINAL",
        "Run is no longer accepting commands.",
        { status: run.status },
      );
    }

    const created = this.commands.createOrGet(runId, parsed.data, this.clock());
    // A concurrent submitter can win the insert between the lookup above and
    // this call; the row that comes back is still subject to the same compare,
    // and `created` comes from the insert itself so it cannot report a second
    // creation for a row another submitter wrote.
    this.assertSameCommand(created.command, parsed.data);
    if (created.created) this.onSubmit?.();
    return created;
  }

  /**
   * Called after a command is stored. The supervisor wakes on it, because a
   * late answer is work nobody was otherwise going to look at.
   */
  onSubmit: (() => void) | null = null;

  /**
   * Answers that outlived their run. They are never abandoned: the supervisor
   * settles each one as a continuation or a refusal.
   */
  listAcceptedLateAnswers(limit: number): RunCommand[] {
    return this.commands.listAcceptedLateAnswers(limit);
  }

  /**
   * The executor's pending view: only `accepted` rows of a run it knows is
   * live, so no run lookup or abandonment repair runs on every poll.
   */
  listPending(runId: number): RunCommand[] {
    return this.commands.listAcceptedForRun(runId);
  }

  /** Reads settle an `accepted` row whose run has ended into `abandoned`. */
  get(id: number): RunCommand | null {
    const command = this.commands.get(id);
    return command === null ? null : this.reconcileAbandoned(command);
  }

  /**
   * Reads settle an `accepted` row whose run has ended into `abandoned`, so the
   * list a client polls never reports a command that can never run as pending.
   */
  listForRun(runId: number): RunCommand[] {
    const run = this.runs.getRun(runId);
    if (run === null || !COMMANDABLE_RUN_STATUSES.has(run.status)) {
      this.tryAbandonAccepted(runId);
    }
    return this.commands.listForRun(runId);
  }

  /** Takes a late answer for an ended run; the inverse guard of `claim`. */
  claimLateAnswer(id: number, claimedBy: string): RunCommand | null {
    const owner = this.parseOwner(claimedBy);
    return this.commands.claimLateAnswer(id, owner, this.clock());
  }

  claim(id: number, claimedBy: string): RunCommand | null {
    const owner = this.parseOwner(claimedBy);
    return this.commands.claim(id, owner, this.clock());
  }

  apply(id: number, claimedBy: string): RunCommand | null {
    const owner = this.parseOwner(claimedBy);
    return this.commands.apply(id, owner, this.clock());
  }

  reject(
    id: number,
    claimedBy: string,
    errorCode: RunCommandFailureCode,
  ): RunCommand | null {
    const owner = this.parseOwner(claimedBy);
    const parsed = runCommandFailureCodeSchema.safeParse(errorCode);
    if (!parsed.success) {
      throw new DurableRunCommandError(
        "COMMAND_INVALID",
        "Command rejection code must be an UPPER_SNAKE code.",
      );
    }
    return this.commands.reject(id, owner, parsed.data, this.clock());
  }

  /** Settle one claim whose delivery ended with an unknown outcome. */
  expireClaim(id: number, claimedBy: string): RunCommand | null {
    const owner = this.parseOwner(claimedBy);
    return this.commands.expireClaim(id, owner, this.clock());
  }

  /**
   * Settle this executor's own leftover claims for a run. Called when the
   * delivery task ends: delivery is unknown, so the row is `expired`, never
   * `rejected`, and never left claimed behind an owner-excluded sweep.
   */
  expireOwnedClaims(runId: number, claimedBy: string): number {
    const owner = this.parseOwner(claimedBy);
    return this.commands.expireOwnedClaims(runId, owner, this.clock());
  }

  expireStaleClaims(
    staleBefore: string,
    options: { readonly excludeOwner?: string } = {},
  ): number {
    const now = this.clock();
    const cutoff = timestampSchema.safeParse(staleBefore);
    if (!cutoff.success || cutoff.data > now) {
      throw new DurableRunCommandError(
        "COMMAND_INVALID",
        "Stale-claim cutoff must be a timestamp at or before now.",
      );
    }
    return this.commands.expireStaleClaims(
      cutoff.data,
      now,
      options.excludeOwner,
    );
  }

  private parseOwner(claimedBy: string): string {
    const owner = runCommandClaimOwnerSchema.safeParse(claimedBy);
    if (!owner.success) {
      throw new DurableRunCommandError(
        "COMMAND_INVALID",
        "Command claim owner is invalid.",
      );
    }
    return owner.data;
  }

  /** Settle an accepted command whose run ended before any executor claimed it. */
  private reconcileAbandoned(command: RunCommand): RunCommand {
    if (command.state !== "accepted") {
      return command;
    }
    const run = this.runs.getRun(command.run_id);
    if (run !== null && COMMANDABLE_RUN_STATUSES.has(run.status)) {
      return command;
    }
    this.tryAbandonAccepted(command.run_id);
    // Another reader may have settled the row first, so answer from storage
    // rather than from the snapshot read before the repair.
    return this.commands.get(command.id) ?? command;
  }

  private assertSameCommand(
    command: RunCommand,
    submission: RunCommandSubmission,
  ): void {
    if (
      command.kind !== submission.kind ||
      !isDeepStrictEqual(
        canonicalJson(command.payload),
        canonicalJson(submission.payload),
      )
    ) {
      throw new DurableRunCommandError(
        "IDEMPOTENCY_MISMATCH",
        "Idempotency key was already used for a different command.",
        { command_id: command.id },
      );
    }
  }

  /**
   * Reconciliation is a read-side repair, so a write blocked by another writer
   * does not fail the read; every other failure is real and surfaces.
   */
  private tryAbandonAccepted(runId: number): number {
    try {
      return this.commands.abandonAccepted(runId, this.clock());
    } catch (error) {
      if (isBusyDatabaseError(error)) {
        return 0;
      }
      throw error;
    }
  }
}
