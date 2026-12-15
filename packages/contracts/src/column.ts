import { z } from "zod";
import { jsonValueSchema } from "./json";
import { retryPolicySchema } from "./retry";
import { addReviewerSeparationIssue } from "./reviewer";
import {
  boardIdSchema,
  idSchema,
  intIdSchema,
  platformSchema,
} from "./scalars";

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
    /**
     * Whether a run in this lane may reach the network through a browser.
     * Null inherits the executor profile's `network_access`; true grants it on
     * this lane, false withholds it here. The profile's own denials still win:
     * a lane can widen the profile's default, never its explicit refusals.
     */
    allow_browser: z.boolean().nullable().default(null),
    /**
     * Whether a run in this lane may use skills. Null inherits the profile's
     * grant, true grants the skill tools on this lane, false withholds them.
     */
    allow_skills: z.boolean().nullable().default(null),
    /**
     * Where a run in this lane does its work. `shared` (the default) uses the
     * node's workspace, which every run of the card reuses. `git_worktree` gives
     * the node its own checkout on `wg/<node-id>`, cut from the configured
     * repository, so parallel coding tasks cannot edit each other's files and
     * the run's diff is captured as an artifact. Opt-in per lane: a non-coding
     * board, or an install with no repository configured, never meets it.
     */
    workspace_mode: z.enum(["shared", "git_worktree"]).default("shared"),
    /**
     * The skills this lane offers its runs, by catalog name. Empty means every
     * skill installed for the adapter. A selection is itself a grant, so it may
     * not sit beside `allow_skills: false`.
     */
    allowed_skills: z.array(z.string().min(1)).default([]),
  })
  .strict()
  .superRefine((policy, ctx) => {
    if (policy.allow_skills === false && policy.allowed_skills.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["allowed_skills"],
        message:
          "allowed_skills cannot name skills while allow_skills is false.",
      });
    }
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
    board_id: boardIdSchema,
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
