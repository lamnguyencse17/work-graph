import { and, asc, eq, isNull } from "drizzle-orm";
import { randomUUID } from "node:crypto";

import { approvalRules } from "../db/schema";
import type { DatabaseHandle } from "../db/client";
import { patternRefusal } from "./approval-scope";
import { systemClock, type Clock } from "./clock";

/**
 * Who an answer is recorded as coming from when a standing rule gave it. Named
 * rather than "engine" so a reader of a run's history can tell an automatic
 * approval from the engine settling something on its own.
 */
export const STANDING_APPROVAL_ACTOR = "board_standing_rule";

/** A stored standing approval, as it is read back. */
export interface ApprovalRule {
  readonly id: string;
  readonly boardId: string;
  readonly pattern: string;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly revokedBy: string | null;
  readonly revokedAt: string | null;
}

/** Why a standing approval could not be recorded or taken back. */
export class ApprovalRuleError extends Error {
  constructor(
    readonly reason:
      "pattern_refused" | "already_live" | "not_live" | "unknown_board",
    message: string,
  ) {
    super(message);
    this.name = "ApprovalRuleError";
  }
}

export interface GrantRuleInput {
  readonly boardId: string;
  readonly pattern: string;
  readonly grantedBy: string;
}

export interface RevokeRuleInput {
  readonly boardId: string;
  readonly pattern: string;
  readonly revokedBy: string;
}

/**
 * The store behind a board's standing approvals. Every way in goes through
 * `patternRefusal`, so a permission that could widen beyond the command an
 * operator read cannot reach the table by any caller's mistake.
 */
export class ApprovalRulesRepository {
  constructor(
    private readonly handle: DatabaseHandle,
    private readonly newId: () => string = randomUUID,
    private readonly now: Clock = systemClock,
  ) {}

  grant(input: GrantRuleInput): ApprovalRule {
    const pattern = requirePattern(input.pattern);
    requireText(input.boardId, "boardId");
    requireText(input.grantedBy, "grantedBy");

    return this.handle.transaction(() => {
      const board = this.handle.sqlite
        .prepare("select id from boards where id = ?")
        .get(input.boardId);
      if (board === undefined) {
        throw new ApprovalRuleError("unknown_board", "No such board.");
      }
      const live = this.findLive(input.boardId, pattern);
      if (live !== null) {
        throw new ApprovalRuleError(
          "already_live",
          `${pattern} is already approved for this board.`,
        );
      }
      const id = this.newId();
      this.handle.orm
        .insert(approvalRules)
        .values({
          id,
          boardId: input.boardId,
          pattern,
          createdBy: input.grantedBy,
          createdAt: this.now(),
          revokedBy: null,
          revokedAt: null,
        })
        .run();
      return this.require(id);
    });
  }

  /**
   * Takes a standing approval back. The row stays: revoking is a new fact about
   * the permission, not the erasure of who granted it.
   */
  revoke(input: RevokeRuleInput): ApprovalRule {
    const pattern = requirePattern(input.pattern);
    const revokedBy = requireText(input.revokedBy, "revokedBy");

    return this.handle.transaction(() => {
      const live = this.findLive(input.boardId, pattern);
      if (live === null) {
        throw new ApprovalRuleError(
          "not_live",
          `${pattern} is not approved for this board.`,
        );
      }
      this.handle.orm
        .update(approvalRules)
        .set({ revokedBy, revokedAt: this.now() })
        .where(eq(approvalRules.id, live.id))
        .run();
      return this.require(live.id);
    });
  }

  /** Every live rule on a board, oldest first: the order they were granted in. */
  live(boardId: string): ApprovalRule[] {
    return this.all(boardId, true);
  }

  /** Every rule ever granted on a board, revoked ones included. */
  list(boardId: string): ApprovalRule[] {
    return this.all(boardId, false);
  }

  /** The patterns a board has approved, for the decision in `autoApproval`. */
  livePatterns(boardId: string): string[] {
    return this.live(boardId).map((rule) => rule.pattern);
  }

  private all(boardId: string, onlyLive: boolean): ApprovalRule[] {
    const board = requireText(boardId, "boardId");
    const where = onlyLive
      ? and(eq(approvalRules.boardId, board), isNull(approvalRules.revokedAt))
      : eq(approvalRules.boardId, board);
    return this.handle.orm
      .select()
      .from(approvalRules)
      .where(where)
      .orderBy(asc(approvalRules.createdAt), asc(approvalRules.id))
      .all()
      .map(mapRule);
  }

  private findLive(boardId: string, pattern: string): ApprovalRule | null {
    const row = this.handle.orm
      .select()
      .from(approvalRules)
      .where(
        and(
          eq(approvalRules.boardId, boardId),
          eq(approvalRules.pattern, pattern),
          isNull(approvalRules.revokedAt),
        ),
      )
      .get();
    return row === undefined ? null : mapRule(row);
  }

  private require(id: string): ApprovalRule {
    const row = this.handle.orm
      .select()
      .from(approvalRules)
      .where(eq(approvalRules.id, id))
      .get();
    if (row === undefined) {
      throw new ApprovalRuleError("not_live", "The rule was not stored.");
    }
    return mapRule(row);
  }
}

function requirePattern(pattern: string): string {
  const refusal = patternRefusal(pattern);
  if (refusal !== null) {
    throw new ApprovalRuleError("pattern_refused", refusal);
  }
  return pattern.trim().replace(/\s+/g, " ");
}

function requireText(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new TypeError(`${field} must be non-empty`);
  }
  return trimmed;
}

function mapRule(row: typeof approvalRules.$inferSelect): ApprovalRule {
  return {
    id: row.id,
    boardId: row.boardId,
    pattern: row.pattern,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    revokedBy: row.revokedBy,
    revokedAt: row.revokedAt,
  };
}
