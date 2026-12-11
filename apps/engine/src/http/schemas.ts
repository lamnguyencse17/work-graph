import {
  approvalRequestSchema,
  columnPolicySchema,
  idSchema,
  intIdSchema,
  jsonRecordSchema,
  metadataSchema,
  platformSchema,
  prioritySchema,
  providerCapabilitiesSchema,
  providerEffortSchema,
  providerModelSchema,
  providerRoleDefaultsSchema,
  providerRoleEffortsSchema,
  retryPolicySchema,
  stageConfigSchema,
  toolPermissionsSchema,
  transitionEvidenceSchema,
} from "@work-graph/contracts";
import { z, type ZodType } from "zod";
import { BOARD_TEMPLATES } from "../graph/board-templates";
import { validationError } from "./errors";

export const boardStageSchema = z
  .object({
    name: z.string().trim().min(1).max(500),
    workflow_state: z.string().min(1).max(200),
  })
  .strict();

export const boardCreateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    goal: z.string().trim().min(1).max(10_000),
    template: z.enum(BOARD_TEMPLATES).default("default"),
    stages: z.array(boardStageSchema).min(1).optional(),
    default_executor_profile_id: idSchema.nullable().default(null),
    default_reviewer_profile_id: idSchema.nullable().default(null),
    allow_decompose: z.boolean().default(false),
  })
  .strict()
  .refine(
    (value) => value.stages === undefined || value.template === "scratch",
    {
      message: "stages is only allowed when template is scratch.",
      path: ["stages"],
    },
  );

export const boardPatchSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    goal: z.string().trim().min(1).max(10_000).optional(),
    default_executor_profile_id: idSchema.nullable().optional(),
    default_reviewer_profile_id: idSchema.nullable().optional(),
    allow_decompose: z.boolean().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one mutable field is required.",
    path: [],
  });

/**
 * The create payload is the profile contract without the fields the engine
 * owns (id, timestamps). The full `providerProfileSchema` still validates the
 * assembled row, so the secret scan and role-default/model checks run once,
 * in one place.
 */
export const providerProfileCreateSchema = z
  .object({
    platform: platformSchema,
    name: z.string().min(1),
    models: z.array(providerModelSchema).min(1),
    role_defaults: providerRoleDefaultsSchema.default({
      worker: null,
      orchestrator: null,
      reviewer: null,
    }),
    role_efforts: providerRoleEffortsSchema.default({
      worker: null,
      orchestrator: null,
      reviewer: null,
    }),
    tool_permissions: toolPermissionsSchema,
    effort: providerEffortSchema.nullable().default(null),
    config: jsonRecordSchema.default({}),
    capabilities: providerCapabilitiesSchema.default({}),
  })
  .strict();

export const providerProfilePatchSchema = z
  .object({
    name: z.string().min(1).optional(),
    models: z.array(providerModelSchema).min(1).optional(),
    role_defaults: providerRoleDefaultsSchema.optional(),
    role_efforts: providerRoleEffortsSchema.optional(),
    tool_permissions: toolPermissionsSchema.optional(),
    effort: providerEffortSchema.nullable().optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one mutable field is required.",
    path: [],
  });

const workNodeCreateSchema = z
  .object({
    kind: z.literal("work"),
    board_id: idSchema,
    // Absent means "not placed"; null says so explicitly, which is what the board
    // sends when it inserts work between two stages.
    stage_node_id: idSchema.nullable().optional(),
    title: z.string().trim().min(1).max(500),
    body: z.string().default(""),
    workflow_state: z.string().min(1).optional(),
    executor_platform: platformSchema.nullable().default(null),
    executor_profile_id: idSchema.nullable().default(null),
    model_override: z.string().min(1).nullable().default(null),
    reviewer_profile_id: idSchema.nullable().default(null),
    review_required: z.boolean().default(false),
    allow_decompose_override: z.boolean().nullable().default(null),
    retry_policy: retryPolicySchema.optional(),
    priority: prioritySchema.default(0),
    acceptance_criteria: z.array(z.string().min(1)).default([]),
    metadata: metadataSchema.default({}),
  })
  .strict();

const stageNodeCreateSchema = z
  .object({
    kind: z.literal("stage"),
    board_id: idSchema,
    type: z.literal("stage").default("stage"),
    title: z.string().trim().min(1).max(500),
    body: z.string().default(""),
    workflow_state: z.string().min(1),
    order: z.number().int().min(0).optional(),
    stage: stageConfigSchema,
    metadata: metadataSchema.default({}),
  })
  .strict();

export const nodeCreateSchema = z.preprocess(
  (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? { kind: "work", ...value }
      : value,
  z.discriminatedUnion("kind", [workNodeCreateSchema, stageNodeCreateSchema]),
);

export const stagePatchSchema = z
  .object({
    name: z.string().trim().min(1).max(500).optional(),
    description: z.string().optional(),
    guide_markdown: z.string().min(1).optional(),
    order: z.number().int().min(0).optional(),
    color_token: z.string().min(1).nullable().optional(),
    icon: z.string().min(1).nullable().optional(),
    workflow_state: z.string().min(1).optional(),
    policy: columnPolicySchema.optional(),
    default_executor_profile_id: idSchema.nullable().optional(),
    default_reviewer_profile_id: idSchema.nullable().optional(),
    retry_policy: retryPolicySchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one mutable field is required.",
    path: [],
  });

export const nodePatchSchema = z
  .object({
    title: z.string().trim().min(1).max(500).optional(),
    body: z.string().optional(),
    priority: prioritySchema.optional(),
    acceptance_criteria: z.array(z.string().min(1)).optional(),
    executor_platform: platformSchema.nullable().optional(),
    executor_profile_id: idSchema.nullable().optional(),
    model_override: z.string().min(1).nullable().optional(),
    reviewer_profile_id: idSchema.nullable().optional(),
    review_required: z.boolean().optional(),
    allow_decompose_override: z.boolean().nullable().optional(),
    retry_policy: retryPolicySchema.optional(),
    metadata: metadataSchema.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, {
    message: "At least one mutable field is required.",
    path: [],
  });

export const edgeCreateSchema = z
  .object({
    board_id: idSchema,
    source_node_id: idSchema,
    target_node_id: idSchema,
    type: z.enum(["blocks", "decomposes", "informs", "follows", "relates"]),
    required: z.boolean(),
    label: z.string().min(1).nullable().default(null),
    metadata: metadataSchema.default({}),
  })
  .strict();

/** A child card the picking-up run asks its parent to hold. */
export const childCreateSchema = z
  .object({
    run_id: z.number().int().positive(),
    title: z.string().trim().min(1).max(500),
    body: z.string().default(""),
    acceptance_criteria: z.array(z.string().min(1)).default([]),
    priority: prioritySchema.default(0),
  })
  .strict();

export const runStartSchema = z.object({}).strict().default({});
export const runRetrySchema = z
  .object({
    platform: platformSchema.optional(),
    executor_profile_id: idSchema.optional(),
    model: z.string().min(1).optional(),
    // Ask for a session of its own: a resumed one keeps the policy it was launched
    // under, including a turn budget that is already spent.
    fresh_session: z.boolean().optional(),
  })
  .strict()
  .default({});
export const runIdParamsSchema = z.object({
  id: z.coerce.number().int().positive(),
});

export const transitionRequestSchema = z
  .object({
    run_id: intIdSchema,
    proposed_state: z.string().min(1),
    summary: z.string().min(1),
    evidence: z.array(transitionEvidenceSchema).default([]),
    completed_checks: z.array(z.string().min(1)).default([]),
    unresolved_risks: z.array(z.string().min(1)).default([]),
    approval_request: approvalRequestSchema.nullable().default(null),
  })
  .strict();

export const idParamsSchema = z.object({ id: idSchema }).strict();
export const nodeQuestionParamsSchema = z
  .object({ id: idSchema, qid: idSchema })
  .strict();

export function parseInput<Output>(
  schema: ZodType<Output>,
  value: unknown,
): Output {
  const result = schema.safeParse(value);

  if (!result.success) {
    throw validationError(
      "Request validation failed.",
      result.error.issues.map((issue) => ({
        path: issue.path.map((segment) =>
          typeof segment === "number" ? segment : String(segment),
        ),
        message: issue.message,
      })),
    );
  }

  return result.data;
}
