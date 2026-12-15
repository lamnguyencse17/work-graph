import { z } from "zod";
import { metadataSchema } from "./json";
import { retryPolicySchema } from "./retry";
import { addReviewerSeparationIssue } from "./reviewer";
import {
  boardIdSchema,
  idSchema,
  nodeIdSchema,
  stageNodeIdSchema,
  intIdSchema,
  platformSchema,
  prioritySchema,
  timestampSchema,
} from "./scalars";
import { stageNodeSchema } from "./stage";

/**
 * Terminal outcome attached to a node after a run settles.
 */
export const nodeResultSchema = z
  .object({
    summary: z.string().min(1),
    outcome: z.enum(["completed", "failed", "cancelled"]),
    artifact_ids: z.array(idSchema).default([]),
    metadata: metadataSchema.default({}),
  })
  .strict();
export type NodeResult = z.infer<typeof nodeResultSchema>;

const nodeObjectSchema = z
  .object({
    id: nodeIdSchema,
    board_id: boardIdSchema,
    title: z.string().min(1),
    body: z.string().default(""),
    workflow_state: z.string().min(1),
    // Executor assignment is optional: an unassigned node stays in the graph
    // and is only claimable once a platform and profile are both present.
    executor_platform: platformSchema.nullable().default(null),
    executor_profile_id: idSchema.nullable().default(null),
    // A null override means the assigned profile's role default supplies the model.
    model_override: z.string().min(1).nullable().default(null),
    reviewer_profile_id: idSchema.nullable().default(null),
    review_required: z.boolean().default(false),
    // Null inherits the stage policy's allow_decompose; true or false overrides it.
    allow_decompose_override: z.boolean().nullable().default(null),
    retry_policy: retryPolicySchema,
    workspace_id: idSchema.nullable().default(null),
    priority: prioritySchema,
    acceptance_criteria: z.array(z.string().min(1)).default([]),
    result: nodeResultSchema.nullable().default(null),
    metadata: metadataSchema.default({}),
    created_at: timestampSchema,
    updated_at: timestampSchema,
    completed_at: timestampSchema.nullable().default(null),
    parent_node_id: nodeIdSchema.nullable().default(null),
    external_ref: z.string().min(1).nullable().default(null),
    policy_version: intIdSchema.nullable().default(null),
    last_run_id: intIdSchema.nullable().default(null),
  })
  .strict();

type RefinableNode = z.infer<typeof nodeObjectSchema>;

function refineNode(node: RefinableNode, ctx: z.RefinementCtx) {
  const hasPlatform = node.executor_platform !== null;
  const hasProfile = node.executor_profile_id !== null;

  if (hasPlatform !== hasProfile) {
    ctx.addIssue({
      code: "custom",
      message: hasPlatform
        ? "executor_profile_id is required when executor_platform is set"
        : "executor_platform is required when executor_profile_id is set",
      path: hasPlatform ? ["executor_profile_id"] : ["executor_platform"],
    });
  }

  if (node.review_required) {
    addReviewerSeparationIssue(
      ctx,
      node.executor_profile_id,
      node.reviewer_profile_id,
      ["reviewer_profile_id"],
      "reviewer_profile_id must differ from executor_profile_id when review_required is true",
    );
  }

  // A settled node records its terminal outcome and the instant it settled,
  // so neither can exist without the other.
  const hasResult = node.result !== null;
  const hasCompletedAt = node.completed_at !== null;

  if (hasResult !== hasCompletedAt) {
    ctx.addIssue({
      code: "custom",
      message: hasResult
        ? "completed_at is required when result is set"
        : "result is required when completed_at is set",
      path: hasResult ? ["completed_at"] : ["result"],
    });
  }

  // Timestamps are canonicalized to UTC ISO 8601, so their lexical order is
  // chronological order.
  if (node.completed_at !== null && node.completed_at < node.created_at) {
    ctx.addIssue({
      code: "custom",
      message: "completed_at must not precede created_at",
      path: ["completed_at"],
    });
  }
}

/**
 * Canonical work-node shape: the node plus where it sits. `stage_node_id: null` is
 * work the board owns but no lane holds yet.
 */
/**
 * The two things a node can be: a stage in the flow, or a unit of work in one.
 * The engine's CHECK constraint is generated from this list.
 */
export const nodeKindSchema = z.enum(["stage", "work"]);
export type NodeKind = z.infer<typeof nodeKindSchema>;

export const workNodeSchema = nodeObjectSchema
  .extend({
    kind: z.literal("work").default("work"),
    stage_node_id: stageNodeIdSchema.nullable().default(null),
    order: z.number().int().min(0).default(0),
  })
  .superRefine(refineNode);
export type WorkNode = z.infer<typeof workNodeSchema>;

export const workflowNodeSchema = z.discriminatedUnion("kind", [
  stageNodeSchema,
  workNodeSchema,
]);
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;
