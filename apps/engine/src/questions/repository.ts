import { randomUUID } from "node:crypto";
import {
  nodeQuestionSchema,
  questionStatusSchema,
  type NodeQuestion,
  type QuestionAttachment,
  type QuestionStatus,
} from "@work-graph/contracts";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import { nodeQuestions } from "../db/schema";
import { systemClock, type Clock } from "../runtime/clock";

type QuestionRow = typeof nodeQuestions.$inferSelect;

function mapQuestion(row: QuestionRow): NodeQuestion {
  return nodeQuestionSchema.parse({
    id: row.id,
    node_id: row.nodeId,
    body: row.body,
    status: row.status,
    answer: row.answer,
    error:
      row.errorJson === null ? null : (JSON.parse(row.errorJson) as unknown),
    platform: row.platform,
    model: row.model,
    usage:
      row.usageJson === null ? null : (JSON.parse(row.usageJson) as unknown),
    attachments:
      row.attachmentsJson === null
        ? []
        : (JSON.parse(row.attachmentsJson) as QuestionAttachment[]),
    escalated_run_id: row.escalatedRunId,
    created_at: row.createdAt,
    answered_at: row.answeredAt,
  });
}

export class QuestionOpenError extends Error {
  constructor() {
    super("A question on this card is still being answered.");
    this.name = "QuestionOpenError";
  }
}

/**
 * Questions asked beside a card.
 *
 * Nothing here is read by the brief compiler, by a run, or by a transition: the
 * table is the whole lifecycle, and the only reader is the panel that asked. That
 * is what keeps a question out of the card — there is no path from here into a
 * brief, so there is nothing to remember not to do.
 */
export class QuestionRepository {
  private readonly clock: Clock;

  constructor(
    private readonly handle: DatabaseHandle,
    options: { readonly clock?: Clock } = {},
  ) {
    this.clock = options.clock ?? systemClock;
  }

  create(input: { node_id: string; body: string }): NodeQuestion {
    const open = this.handle.orm
      .select({ id: nodeQuestions.id })
      .from(nodeQuestions)
      .where(
        and(
          eq(nodeQuestions.nodeId, input.node_id),
          inArray(nodeQuestions.status, ["queued", "running"]),
        ),
      )
      .get();
    if (open !== undefined) throw new QuestionOpenError();

    const row = {
      id: `q_${randomUUID()}`,
      nodeId: input.node_id,
      body: input.body,
      status: "queued" as const,
      answer: null,
      errorJson: null,
      platform: null,
      model: null,
      usageJson: null,
      attachmentsJson: null,
      escalatedRunId: null,
      createdAt: this.clock(),
      answeredAt: null,
    };
    this.handle.orm.insert(nodeQuestions).values(row).run();
    return mapQuestion(row);
  }

  get(id: string): NodeQuestion | null {
    const row = this.handle.orm
      .select()
      .from(nodeQuestions)
      .where(eq(nodeQuestions.id, id))
      .get();
    return row === undefined ? null : mapQuestion(row);
  }

  /** Newest first: the panel shows the conversation, so the last answer is on top. */
  list(nodeId: string): NodeQuestion[] {
    return this.handle.orm
      .select()
      .from(nodeQuestions)
      .where(eq(nodeQuestions.nodeId, nodeId))
      .orderBy(asc(nodeQuestions.createdAt), asc(nodeQuestions.id))
      .all()
      .map(mapQuestion);
  }

  markRunning(
    id: string,
    platform: string,
    model: string,
  ): NodeQuestion | null {
    this.handle.orm
      .update(nodeQuestions)
      .set({ status: "running", platform, model })
      .where(eq(nodeQuestions.id, id))
      .run();
    return this.get(id);
  }

  answered(
    id: string,
    input: {
      answer: string;
      usage: { input_tokens: number; output_tokens: number } | null;
    },
  ): NodeQuestion | null {
    const settled = this.settle(id, {
      status: "answered",
      answer: input.answer,
      usageJson: input.usage === null ? null : JSON.stringify(input.usage),
      answeredAt: this.clock(),
    });
    return settled ? this.get(id) : null;
  }

  failed(
    id: string,
    input: { code: string; message: string },
  ): NodeQuestion | null {
    const settled = this.settle(id, {
      status: "failed",
      errorJson: JSON.stringify(input),
      answeredAt: this.clock(),
    });
    return settled ? this.get(id) : null;
  }

  /** The files the person attached, once they are on disk. */
  attached(id: string, attachments: readonly QuestionAttachment[]): void {
    this.handle.orm
      .update(nodeQuestions)
      .set({ attachmentsJson: JSON.stringify(attachments) })
      .where(eq(nodeQuestions.id, id))
      .run();
  }

  /**
   * Records that a settled question was handed to a run. The row keeps its own
   * answer — the snapshot's answer is what was said here — and the pointer says
   * where the rest of it went. A question that is still open is not handed on: the
   * runner is writing to it, and the caller refuses before reaching this.
   */
  handedTo(id: string, runId: number): NodeQuestion | null {
    this.handle.orm
      .update(nodeQuestions)
      .set({ escalatedRunId: runId })
      .where(eq(nodeQuestions.id, id))
      .run();
    return this.get(id);
  }

  cancelled(id: string): NodeQuestion | null {
    const settled = this.settle(id, {
      status: "cancelled",
      answeredAt: this.clock(),
    });
    return settled ? this.get(id) : null;
  }

  /**
   * A question is open exactly while it is queued or running, and settling it is
   * the one transition. Guarding on that makes settlement single-shot: a write
   * that arrives for a row already settled changes nothing and says so, which is
   * how an answered row can never be relabelled failed by bookkeeping.
   */
  private settle(
    id: string,
    values: Partial<typeof nodeQuestions.$inferInsert> & {
      status: QuestionStatus;
    },
  ): boolean {
    questionStatusSchema.parse(values.status);
    const result = this.handle.orm
      .update(nodeQuestions)
      .set(values)
      .where(
        and(
          eq(nodeQuestions.id, id),
          inArray(nodeQuestions.status, ["queued", "running"]),
        ),
      )
      .run();
    return result.changes > 0;
  }

  /**
   * Releases every row an engine that is no longer running left open. An open row
   * blocks the card's next question through the partial unique index, so without
   * this a crash makes the Ask box refuse for good. Called once at boot.
   */
  abandonOpen(): string[] {
    const open = this.handle.orm
      .select({ id: nodeQuestions.id })
      .from(nodeQuestions)
      .where(inArray(nodeQuestions.status, ["queued", "running"]))
      .all();
    const abandoned: string[] = [];
    for (const row of open) {
      const settled = this.settle(row.id, {
        status: "failed",
        errorJson: JSON.stringify({
          code: "QUESTION_ABANDONED",
          message: "The engine stopped while this question was being answered.",
        }),
        answeredAt: this.clock(),
      });
      if (settled) abandoned.push(row.id);
    }
    return abandoned;
  }
}
