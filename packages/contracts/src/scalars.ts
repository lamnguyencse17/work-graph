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
export const platformSchema = z.enum(["hermes", "claude"]);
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
