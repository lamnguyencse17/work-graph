import { z } from "zod";
import { runStatusSchema } from "./run";
import {
  idSchema,
  intIdSchema,
  nodeIdSchema,
  timestampSchema,
} from "./scalars";
import { validateNoSecrets } from "./security";

/**
 * Who wrote a comment. A person writes the request; the agent's side of the
 * thread is the answer its run ended on, which is already recorded as a run. So
 * `agent` exists for the engine to note something in the same thread without
 * pretending to be one, and `human` is what an operator's request carries.
 */
export const commentAuthorSchema = z.enum(["human", "agent", "engine"]);
export type CommentAuthor = z.infer<typeof commentAuthorSchema>;

/** Text that must carry content rather than whitespace. */
const bodySchema = z
  .string()
  .min(1)
  .refine((value) => value.trim().length > 0, {
    message: "a comment must say something",
  });

/**
 * A comment is a request written against a card, not an edit to it. The card's
 * body stays the scope; the thread is what changed after it.
 */
/**
 * What an entry in the thread is. A request is a person telling a run what to do;
 * an answer is what a run concluded; a notice is the engine recording that a run
 * ended without concluding anything — a lease reclaimed, a provider that died. The
 * engine reads requests only, and the thread states which is which instead of every
 * reader inferring it from a null.
 */
export const commentKindSchema = z.enum(["request", "answer", "notice"]);
export type CommentKind = z.infer<typeof commentKindSchema>;

export const commentCreateSchema = z
  .object({ body: bodySchema })
  .strict()
  .superRefine((comment, ctx) => {
    validateNoSecrets(comment.body, ctx, ["body"]);
  });
export type CommentCreate = z.infer<typeof commentCreateSchema>;

/**
 * A stored comment. Comments are append-only: a request that could be edited
 * after the fact would not record what the run was actually told, which is the
 * reason this exists instead of rewriting the card's goal.
 *
 * `read_by_run_id` is the run whose brief carried it, so the thread can say
 * "asked, then run 13 answered" rather than listing text nobody acted on.
 * `read_by_run_status` is how that run ended: a request read by a run that was
 * cancelled or failed was never acted on, and the thread has to be able to say so
 * instead of showing a request as delivered.
 */
export const commentSchema = z
  .object({
    id: idSchema,
    node_id: nodeIdSchema,
    author: commentAuthorSchema,
    body: bodySchema,
    /**
     * What this entry is. Derived from `run_id` when the row is read, so the
     * engine's rule (requests are human entries) and the thread's rule are the
     * same field rather than two independent tests.
     */
    kind: commentKindSchema,
    /**
     * The run whose answer this entry is. Null for a person's request; set when
     * the engine wrote a run's conclusion into the thread.
     */
    run_id: intIdSchema.nullable(),
    created_at: timestampSchema,
    read_by_run_id: intIdSchema.nullable(),
    read_by_run_status: runStatusSchema.nullable(),
    read_at: timestampSchema.nullable(),
  })
  .strict();
export type Comment = z.infer<typeof commentSchema>;
