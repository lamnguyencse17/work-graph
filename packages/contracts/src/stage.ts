import { z } from "zod";
import { columnPolicySchema } from "./column";
import { metadataSchema } from "./json";
import { retryPolicySchema } from "./retry";
import { addReviewerSeparationIssue } from "./reviewer";
import { idSchema, intIdSchema, timestampSchema } from "./scalars";

/** Stage configuration is the former column policy, now owned by a Node. */
export const stageConfigSchema = z
  .object({
    description: z.string().default(""),
    guide_markdown: z.string().min(1),
    color_token: z.string().min(1).nullable().default(null),
    icon: z.string().min(1).nullable().default(null),
    policy: columnPolicySchema,
    default_executor_profile_id: idSchema.nullable().default(null),
    default_reviewer_profile_id: idSchema.nullable().default(null),
    retry_policy: retryPolicySchema,
    policy_version: intIdSchema,
  })
  .strict()
  .superRefine((stage, ctx) => {
    if (stage.policy.approval_policy !== "reviewer_required") {
      return;
    }

    addReviewerSeparationIssue(
      ctx,
      stage.default_executor_profile_id,
      stage.default_reviewer_profile_id,
      ["default_reviewer_profile_id"],
      "default_reviewer_profile_id must differ from default_executor_profile_id when approval_policy is reviewer_required",
    );
  });
export type StageConfig = z.infer<typeof stageConfigSchema>;

/** A stage is a Node that the board projects as a column. */
export const stageNodeSchema = z
  .object({
    id: idSchema,
    board_id: idSchema,
    kind: z.literal("stage"),
    title: z.string().min(1),
    body: z.string().default(""),
    workflow_state: z.string().min(1),
    stage_node_id: z.null().default(null),
    parent_node_id: idSchema.nullable().default(null),
    order: z.number().int().min(0).default(0),
    stage: stageConfigSchema,
    metadata: metadataSchema.default({}),
    created_at: timestampSchema,
    updated_at: timestampSchema,
  })
  .strict();
export type StageNode = z.infer<typeof stageNodeSchema>;
