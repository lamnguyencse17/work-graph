import { z } from "zod";

/**
 * Identifier for any durable entity. Concrete entity prefixes are a
 * presentation concern, so the contract only requires a non-empty value.
 */
export const idSchema = z.string().min(1);

/**
 * Identifier for integer-keyed rows such as runs and events. Positive so that
 * zero and negative sentinels cannot leak into durable references.
 */
export const intIdSchema = z.number().int().positive();

/**
 * Branded identifiers.
 *
 * Every entity id used to be the same `string`, so a board id could be passed
 * where a node id was expected and nothing said so — the mistake surfaced as an
 * empty board or a 404, never as a compile error. A brand is a compile-time tag on
 * a string: at runtime the value is unchanged, at the type level two ids of
 * different kinds are no longer interchangeable.
 *
 * The brand enters at the boundary that already validates — the row mappers call
 * `schema.parse`, so an id read from SQLite is branded once, there, and every
 * function it reaches is checked.
 */
export const boardIdSchema = idSchema.brand<"BoardId">();
export type BoardId = z.infer<typeof boardIdSchema>;

export const nodeIdSchema = idSchema.brand<"NodeId">();
export type NodeId = z.infer<typeof nodeIdSchema>;

export const stageNodeIdSchema = idSchema.brand<"StageNodeId">();
export type StageNodeId = z.infer<typeof stageNodeIdSchema>;

export const interactionIdSchema = idSchema.brand<"InteractionId">();
export type InteractionId = z.infer<typeof interactionIdSchema>;

export const runIdSchema = intIdSchema.brand<"RunId">();
export type RunId = z.infer<typeof runIdSchema>;

export const commandIdSchema = idSchema.brand<"CommandId">();
export type CommandId = z.infer<typeof commandIdSchema>;

export const eventIdSchema = intIdSchema.brand<"EventId">();
export type EventId = z.infer<typeof eventIdSchema>;

/**
 * Token counts a provider reported. Non-negative rather than positive: a local
 * model that reports nothing for a turn reports zero, which is a real figure and
 * not a missing identifier.
 */
export const tokenUsageSchema = z
  .object({
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
  })
  .strict();
export type TokenUsage = z.infer<typeof tokenUsageSchema>;

/**
 * Execution platforms supported by the work graph.
 */
export const platformSchema = z.enum(["hermes", "claude", "openai"]);
export type Platform = z.infer<typeof platformSchema>;

/**
 * Lower values indicate more urgent work. Ordering only; the engine never
 * interprets priority as permission.
 */
export const prioritySchema = z.number().int().min(0);
export type Priority = z.infer<typeof prioritySchema>;

/**
 * Timestamps are ISO 8601 datetimes with an explicit offset. They are
 * canonicalized to UTC so two representations of the same instant compare
 * equal as strings.
 */
export const timestampSchema = z.iso
  .datetime({ offset: true })
  .transform((value) => new Date(value).toISOString());
