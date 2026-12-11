import { z } from "zod";
import { jsonValueSchema } from "./json";
import { retryPolicySchema } from "./retry";
import { addReviewerSeparationIssue } from "./reviewer";
import { idSchema, intIdSchema, platformSchema } from "./scalars";

export const approvalPolicySchema = z.enum([
  "none",
  "human_required",
  "reviewer_required",
  "conditional",
]);
export type ApprovalPolicy = z.infer<typeof approvalPolicySchema>;

/**
 * Column-level executor override. The platform is mandatory so an override can
 * never silently inherit a different adapter; the model stays optional so the
 * profile's role default can supply it.
 */
export const executorOverrideSchema = z
  .object({
    platform: platformSchema,
    model: z.string().min(1).nullable().default(null),
  })
  .strict();
export type ExecutorOverride = z.infer<typeof executorOverrideSchema>;

export const approvalOperatorSchema = z.enum([
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "not_in",
]);
export type ApprovalOperator = z.infer<typeof approvalOperatorSchema>;

/**
 * Structured condition for conditional approval. The engine evaluates these
 * fields as policy; guide text is never treated as an executable condition.
 */
export const approvalConditionSchema = z
  .object({
    fact: z.string().min(1),
    operator: approvalOperatorSchema,
    value: jsonValueSchema,
  })
  .strict();
export type ApprovalCondition = z.infer<typeof approvalConditionSchema>;

/**
 * Structured column behavior. This is authoritative when it conflicts with
 * guide_markdown; the guide is human and agent instruction only.
 */
export const columnPolicySchema = z
  .object({
    allowed_from: z.array(z.string().min(1)).default([]),
    allowed_to: z.array(z.string().min(1)).default([]),
    entry_criteria: z.array(z.string().min(1)).default([]),
    exit_criteria: z.array(z.string().min(1)).default([]),
    required_artifacts: z.array(z.string().min(1)).default([]),
    required_checks: z.array(z.string().min(1)).default([]),
    satisfying_states: z.array(z.string().min(1)).default([]),
    approval_policy: approvalPolicySchema.default("none"),
    approval_condition: approvalConditionSchema.nullable().default(null),
    executor_override: executorOverrideSchema.nullable().default(null),
    wip_limit: z.number().int().positive().nullable().default(null),
    /**
     * Where a completed run sends the card, as a workflow state. A lane whose
     * work is finished by running it names its successor here, so a finished
     * card leaves intake instead of sitting there looking unfinished. Only a
     * state this lane already allows may be named.
     */
    advance_on_complete: z.string().min(1).nullable().default(null),
    runtime_controlled: z.boolean().default(false),
    /**
     * Whether a pickup run on work in this column may decompose the card into
     * child nodes. Null inherits the board's default, so the lane follows the
     * board until someone sets it; the engine refuses a child creation the
     * grant does not cover.
     */
    allow_decompose: z.boolean().nullable().default(null),
  })
  .strict()
  .superRefine((policy, ctx) => {
    if (
      policy.advance_on_complete !== null &&
      !policy.allowed_to.includes(policy.advance_on_complete)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["advance_on_complete"],
        message: `advance_on_complete must be one of allowed_to (${policy.allowed_to.join(", ") || "none"}).`,
      });
    }
    if (policy.approval_policy === "conditional") {
      if (policy.approval_condition === null) {
        ctx.addIssue({
          code: "custom",
          message:
            "approval_condition is required when approval_policy is conditional",
          path: ["approval_condition"],
        });
      }
      return;
    }

    if (policy.approval_condition !== null) {
      ctx.addIssue({
        code: "custom",
        message:
          "approval_condition is only allowed when approval_policy is conditional",
        path: ["approval_condition"],
      });
    }
  });
export type ColumnPolicy = z.infer<typeof columnPolicySchema>;

export const columnSchema = z
  .object({
    id: idSchema,
    board_id: idSchema,
    name: z.string().min(1),
    description: z.string().default(""),
    guide_markdown: z.string().min(1),
    order: z.number().int().min(0),
    color_token: z.string().min(1).nullable().default(null),
    icon: z.string().min(1).nullable().default(null),
    workflow_state: z.string().min(1),
    policy: columnPolicySchema,
    default_executor_profile_id: idSchema.nullable().default(null),
    default_reviewer_profile_id: idSchema.nullable().default(null),
    retry_policy: retryPolicySchema,
    policy_version: intIdSchema,
  })
  .strict()
  .superRefine((column, ctx) => {
    if (column.policy.approval_policy !== "reviewer_required") {
      return;
    }

    addReviewerSeparationIssue(
      ctx,
      column.default_executor_profile_id,
      column.default_reviewer_profile_id,
      ["default_reviewer_profile_id"],
      "default_reviewer_profile_id must differ from default_executor_profile_id when approval_policy is reviewer_required",
    );
  });
export type Column = z.infer<typeof columnSchema>;
