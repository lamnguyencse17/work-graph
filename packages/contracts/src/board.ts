import { z } from "zod";

import { boardIdSchema, idSchema, timestampSchema } from "./scalars";

/**
 * A board is the workspace work runs in: it owns the defaults every stage inherits,
 * and the goal the work serves.
 *
 * It had no contract, so the engine's record and the screen's type were kept in step
 * by hand. That is how `default_reviewer_profile_id` reached the screen while the
 * canonical model still described a board without one.
 */
/** A board is active, paused, or archived; nothing else is a board state. */
export const boardStatusSchema = z.enum(["active", "paused", "archived"]);
export type BoardStatus = z.infer<typeof boardStatusSchema>;

export const boardSchema = z
  .object({
    id: boardIdSchema,
    name: z.string().min(1),
    goal: z.string(),
    /** The executor a stage inherits when it names none of its own. */
    default_executor_profile_id: idSchema.nullable().default(null),
    /** The reviewer a stage inherits when it names none of its own. */
    default_reviewer_profile_id: idSchema.nullable().default(null),
    /**
     * Whether a card on this board may be split into children when neither the
     * card nor its stage says otherwise. The first of the three levels.
     */
    allow_decompose: z.boolean().default(false),
    created_at: timestampSchema,
    updated_at: timestampSchema,
  })
  .strict();

export type Board = z.infer<typeof boardSchema>;
