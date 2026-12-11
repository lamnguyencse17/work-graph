import { z } from "zod";
import { platformSchema } from "./scalars";

/**
 * Bounded retry behavior. Automatic retry is opt-in and capped by
 * max_attempts; every retry remains auditable.
 */
export const retryPolicySchema = z
  .object({
    max_attempts: z.number().int().min(0).default(2),
    auto_retry: z.boolean().default(false),
    prefer_checkpoint_resume: z.boolean().default(false),
    requires_human_approval: z.boolean().default(false),
    allowed_platforms: z.array(platformSchema).default([]),
    allowed_models: z.array(z.string().min(1)).default([]),
    non_retriable_reasons: z.array(z.string().min(1)).default([]),
  })
  .strict();
export type RetryPolicy = z.infer<typeof retryPolicySchema>;
