import { randomUUID } from "node:crypto";
import {
  commentSchema,
  type Comment,
  type CommentAuthor,
} from "@work-graph/contracts";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import { commentReads, nodeComments, runs } from "../db/schema";
import { systemClock, type Clock } from "../runtime/clock";

type CommentRow = typeof nodeComments.$inferSelect;
type ReadRow = typeof commentReads.$inferSelect;
type RunRow = typeof runs.$inferSelect;

export interface CreateCommentInput {
  readonly node_id: string;
  readonly author: CommentAuthor;
  readonly body: string;
  /** The run whose answer this entry is, when an agent wrote it. */
  readonly run_id?: number | null;
}

function mapComment(
  row: CommentRow,
  read: ReadRow | undefined,
  run: RunRow | undefined,
): Comment {
  return commentSchema.parse({
    id: row.id,
    node_id: row.nodeId,
    author: row.author,
    // The engine writes notices for runs that ended without an answer; the model's
    // answer is the agent's entry against a run; anything else is a person's request.
    kind:
      row.author === "engine"
        ? "notice"
        : row.runId === null
          ? "request"
          : "answer",
    body: row.body,
    run_id: row.runId ?? null,
    created_at: row.createdAt,
    read_by_run_id: read?.runId ?? null,
    read_by_run_status: run?.status ?? null,
    read_at: read?.readAt ?? null,
  });
}

/**
 * A card's requests, and which run read each one.
 *
 * The read record is what makes a follow-up a follow-up: a comment nobody has
 * read is waiting for the next run, and a comment a run read and concluded on
 * belongs to the answer that run ended on. Both facts come from stored rows, not
 * from the UI's opinion of what it has shown.
 *
 * A read is only a delivery when the reading run completed. A run that compiled a
 * brief and was then cancelled carried the request nowhere, so the request stays
 * pending and the next run picks it up; the read record follows it there.
 */
export class CommentRepository {
  private readonly clock: Clock;

  constructor(
    private readonly handle: DatabaseHandle,
    options: { readonly clock?: Clock } = {},
  ) {
    this.clock = options.clock ?? systemClock;
  }

  create(input: CreateCommentInput): Comment {
    const row = {
      id: `cm_${randomUUID()}`,
      nodeId: input.node_id,
      author: input.author,
      body: input.body,
      runId: input.run_id ?? null,
      createdAt: this.clock(),
    };
    this.handle.orm.insert(nodeComments).values(row).run();
    return mapComment(row, undefined, undefined);
  }

  /** Every request on the card, oldest first, with the run that read it. */
  list(nodeId: string): Comment[] {
    const rows = this.handle.orm
      .select({ comment: nodeComments, read: commentReads, run: runs })
      .from(nodeComments)
      .leftJoin(commentReads, eq(commentReads.commentId, nodeComments.id))
      .leftJoin(runs, eq(runs.id, commentReads.runId))
      .where(eq(nodeComments.nodeId, nodeId))
      .orderBy(asc(nodeComments.createdAt), asc(nodeComments.id))
      .all();
    return rows.map((row) =>
      mapComment(row.comment, row.read ?? undefined, row.run ?? undefined),
    );
  }

  /**
   * Requests no run has carried to a conclusion yet: what the next brief has to
   * say. A request read by a run that was cancelled or failed is still here,
   * because that run concluded nothing; one read by a run still in flight is not,
   * because that run is carrying it right now.
   */
  /**
   * A run's answer, written into the thread beside the request that led to it.
   *
   * It is not a request: `pending` reads human entries only, so this can never be
   * quoted back to the next run as an instruction. Idempotent by `run_id`, so a
   * settlement that runs twice leaves one entry.
   */
  recordRunSummary(input: {
    node_id: string;
    run_id: number;
    body: string;
  }): Comment | null {
    const existing = this.handle.orm
      .select()
      .from(nodeComments)
      .where(eq(nodeComments.runId, input.run_id))
      .get();
    if (existing !== undefined)
      return mapComment(existing, undefined, undefined);
    return this.create({
      node_id: input.node_id,
      author: "agent",
      body: input.body,
      run_id: input.run_id,
    });
  }

  /**
   * The engine recording that a run ended without an answer.
   *
   * A reclaimed or failed run settles nothing, so without this the thread simply
   * stops after the request: the card looks like it is still thinking. The notice
   * names the run and the reason, is written once per run, and is never a request.
   */
  /**
   * Whether the run produced an answer in the thread. An exit criterion that names a
   * recorded decision is asking this question, and it reads the thread rather than a
   * fact table nobody writes.
   */
  hasAnswerForRun(runId: number): boolean {
    const row = this.handle.orm
      .select({ id: nodeComments.id })
      .from(nodeComments)
      .where(
        and(eq(nodeComments.runId, runId), eq(nodeComments.author, "agent")),
      )
      .limit(1)
      .get();
    return row !== undefined;
  }

  recordRunEnded(input: {
    node_id: string;
    run_id: number;
    reason: string;
  }): Comment | null {
    const existing = this.handle.orm
      .select()
      .from(nodeComments)
      .where(eq(nodeComments.runId, input.run_id))
      .get();
    if (existing !== undefined)
      return mapComment(existing, undefined, undefined);
    const reason = input.reason.trim();
    return this.create({
      node_id: input.node_id,
      author: "engine",
      body:
        reason === ""
          ? `Run #${input.run_id} ended without an answer. No verdict was produced.`
          : `Run #${input.run_id} ended without an answer: ${reason} No verdict was produced.`,
      run_id: input.run_id,
    });
  }

  pending(nodeId: string): Comment[] {
    const rows = this.handle.orm
      .select({ comment: nodeComments })
      .from(nodeComments)
      .leftJoin(commentReads, eq(commentReads.commentId, nodeComments.id))
      .leftJoin(runs, eq(runs.id, commentReads.runId))
      .where(
        and(
          eq(nodeComments.nodeId, nodeId),
          // A run's own answer is not a request: quoting it back would tell the
          // next run to do what this one already did.
          eq(nodeComments.author, "human"),
          or(
            isNull(commentReads.commentId),
            inArray(runs.status, ["cancelled", "failed", "reclaimed"]),
          ),
        ),
      )
      .orderBy(asc(nodeComments.createdAt), asc(nodeComments.id))
      .all();
    return rows.map((row) => mapComment(row.comment, undefined, undefined));
  }

  /**
   * Record that a run's brief carried these comments. The read follows the latest
   * attempt: a run that read a request and then died releases it, so the retry
   * takes the read over rather than the request being lost with the run. A run
   * that completed keeps it, so a later run is not told again what the card has
   * already acted on.
   */
  markRead(commentIds: readonly string[], runId: number): void {
    if (commentIds.length === 0) return;
    const readAt = this.clock();
    this.handle.orm
      .insert(commentReads)
      .values(commentIds.map((commentId) => ({ commentId, runId, readAt })))
      .onConflictDoUpdate({
        target: commentReads.commentId,
        set: { runId, readAt },
        setWhere: sql`(select status from runs where runs.id = ${commentReads.runId}) is not 'completed'`,
      })
      .run();
  }
}
