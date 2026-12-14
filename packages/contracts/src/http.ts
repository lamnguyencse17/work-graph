import { z } from "zod";

import { columnPolicySchema } from "./column";
import { stageConfigSchema, stageNodeSchema } from "./stage";
import { boardSchema } from "./board";
import { edgeSchema } from "./edge";
import { commentSchema } from "./comment";
import { nodeQuestionSchema } from "./question";
import { artifactVersionSchema } from "./artifact";
import { interactionSchema } from "./interaction";
import { runSchema } from "./run";
import { workNodeSchema } from "./node";
import { retryPolicySchema } from "./retry";
import { metadataSchema } from "./json";
import {
  providerCapabilitiesSchema,
  providerEffortSchema,
  providerModelSchema,
  providerRoleDefaultsSchema,
  providerRoleEffortsSchema,
  toolPermissionsSchema,
} from "./provider";
import { approvalRequestSchema, transitionEvidenceSchema } from "./transition";
import {
  platformSchema,
  prioritySchema,
  idSchema,
  intIdSchema,
} from "./scalars";
import { jsonRecordSchema } from "./json";

/**
 * The templates a board can be created from. Contracts owns the list because
 * both the engine's seeder and the web form choose from it, and a third value
 * added in one place used to be a runtime refusal in the other.
 */
export const boardTemplateSchema = z.enum([
  "default",
  "scratch",
  // Domain boards: the same workflow machine with that domain's stages,
  // guides, required artifacts and required checks. A non-coding board carries
  // no software-engineering check, which is the point of a separate template.
  "software",
  "research",
  "writing",
  "ops",
]);
export type BoardTemplate = z.infer<typeof boardTemplateSchema>;

/**
 * The HTTP request bodies the engine accepts, and the types their callers build.
 *
 * These live here, not in the engine, because the web app sent hand-written
 * copies of them and four had already drifted: `role_efforts` was missing from
 * the create payload, `fresh_session` from the retry payload, a placement alias
 * still appeared in a create the engine had stopped accepting, and
 * `workflow_state` was required by the client while the engine defaulted it. A request type
 * derived from the schema it is validated by cannot drift.
 */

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
    template: boardTemplateSchema.default("default"),
    stages: z.array(boardStageSchema).min(1).optional(),
    default_executor_profile_id: idSchema.nullable().default(null),
    default_reviewer_profile_id: idSchema.nullable().default(null),
    allow_decompose: z.boolean().default(false),
  })
  .strict()
  .refine(
    (value) => value.stages === undefined || value.template === "scratch",
    {
      error: "stages is only allowed when template is scratch.",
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
    error: "At least one mutable field is required.",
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
    error: "At least one mutable field is required.",
    path: [],
  });

export const workNodeCreateSchema = z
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

export const stageNodeCreateSchema = z
  .object({
    kind: z.literal("stage"),
    board_id: idSchema,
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
    title: z.string().trim().min(1).max(500).optional(),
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
    error: "At least one mutable field is required.",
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
    error: "At least one mutable field is required.",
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

/** A work card's create body, as the client writes it: kind is optional. */
export type WorkNodeCreateInput = Omit<
  z.input<typeof workNodeCreateSchema>,
  "kind"
> & { kind?: "work" };

export type StageNodeCreateInput = z.input<typeof stageNodeCreateSchema>;

export type CreateBoardRequest = z.input<typeof boardCreateSchema>;
export type UpdateBoardRequest = z.input<typeof boardPatchSchema>;
export type CreateProviderProfileRequest = z.input<
  typeof providerProfileCreateSchema
>;
export type UpdateProviderProfileRequest = z.input<
  typeof providerProfilePatchSchema
>;
export type CreateNodeRequest = WorkNodeCreateInput | StageNodeCreateInput;
export type CreateStageRequest = StageNodeCreateInput;
export type UpdateNodeRequest = z.input<typeof nodePatchSchema>;
export type UpdateStageRequest = z.input<typeof stagePatchSchema>;
export type CreateEdgeRequest = z.input<typeof edgeCreateSchema>;
export type CreateChildRequest = z.input<typeof childCreateSchema>;
export type RunStartRequest = z.input<typeof runStartSchema>;
export type RunRetryRequest = z.input<typeof runRetrySchema>;
export type TransitionRequest = z.input<typeof transitionRequestSchema>;
export type StagePatchRequest = z.input<typeof stagePatchSchema>;

/**
 * The bodies the engine answers with, validated by the client before it renders
 * them.
 *
 * A response used to reach the screen as `payload as T`, which is a promise the
 * compiler cannot keep: a route that renamed a field or a provider that changed
 * an enum left the screen rendering `undefined` with no error anywhere. These
 * schemas read the keys the client depends on and drop the rest, so the engine
 * may add a field without breaking a shipped client, and a field the client
 * reads that arrives wrong is an error instead of `undefined`.
 */

const runCommandAcceptedSchema = z.object({
  command: z.object({ id: intIdSchema, state: z.string().min(1) }),
  event_id: intIdSchema.nullable(),
});

/** An interrupt is answered with flags and no command row; reading an id off it was a crash. */
const runCancelledSchema = z.object({
  accepted: z.literal(true),
  cancelled: z.literal(true),
});

/**
 * The `latest_event_id` a board carries is a cursor, not a row id: a board with
 * no events yet answers 0, and `intIdSchema` refuses 0. Reading it as an id made
 * every fresh board a malformed response on the client.
 */
export const eventCursorSchema = z.number().int().nonnegative();

export const boardSummarySchema = z.object({
  ...boardSchema.shape,
  latest_event_id: eventCursorSchema.optional(),
});
export type BoardSummary = z.infer<typeof boardSummarySchema>;

/**
 * The board graph as the client reads it. `stage_nodes` and `work_nodes` are the
 * only names for the two kinds of node: the `columns` and `nodes` aliases that
 * repeated them were removed from the route, so a response that carried them
 * would be a second model the client could drift onto.
 */
export const boardGraphResponseSchema = z.object({
  board: boardSummarySchema,
  stage_nodes: z.array(stageNodeSchema),
  work_nodes: z.array(workNodeSchema),
  edges: z.array(edgeSchema),
  runs: z.array(runSchema),
  interactions: z.array(interactionSchema),
  readiness: z.array(
    z.object({
      node_id: idSchema,
      ready: z.boolean(),
      reasons: z.array(
        z.object({
          code: z.string(),
          message: z.string(),
          related_id: z.union([z.string(), z.number()]).nullable(),
        }),
      ),
    }),
  ),
  latest_event_id: eventCursorSchema,
});

export type BoardGraph = z.infer<typeof boardGraphResponseSchema>;

export const skillSummarySchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  source: z.enum(["hermes", "claude", "agents", "codex", "gemini", "project"]),
});
export type SkillSummary = z.infer<typeof skillSummarySchema>;

export const detectedPlatformSchema = z.object({
  platform: platformSchema,
  binary: z.object({
    path: z.string(),
    source: z.enum(["path", "login_shell", "known_directory", "not_found"]),
  }),
  models: z.array(
    z.object({
      id: z.string().min(1),
      source: z.enum(["configured", "endpoint", "catalog", "documented"]),
      provider: z.string().nullable(),
    }),
  ),
  effort_levels: z.array(z.string()),
});
export type DetectedPlatform = z.infer<typeof detectedPlatformSchema>;

export const executorResolutionSchema = z.object({
  ok: z.boolean(),
  platform: platformSchema.nullable(),
  profile_id: idSchema.nullable(),
  model: z.string().nullable(),
  issues: z.array(
    z.object({
      code: z.string(),
      level: z.enum(["node", "stage", "board", "profiles"]).optional(),
      reason: z.string().optional(),
      message: z.string(),
    }),
  ),
  levels: z
    .array(
      z.object({
        level: z.enum(["node", "stage", "board", "profiles"]),
        ok: z.boolean(),
      }),
    )
    .optional(),
});
export type ExecutorResolution = z.infer<typeof executorResolutionSchema>;

export const artifactContentSchema = z.object({
  id: idSchema,
  name: z.string(),
  media_type: z.string(),
  size_bytes: z.number().int().nonnegative(),
  text: z.string().nullable(),
  truncated: z.boolean(),
});

export const nodeOutputSchema = z.object({
  node_id: idSchema,
  stage: z.object({ id: idSchema, name: z.string() }).nullable(),
  runs: z.array(
    z.object({
      run: runSchema,
      stage: z.object({ name: z.string().nullable() }).optional(),
      answer: z.object({
        summary: z.string().nullable(),
        final_text: z.string().nullable(),
      }),
    }),
  ),
  artifacts: z.array(
    z.object({
      id: idSchema,
      run_id: intIdSchema.nullable(),
      name: z.string(),
      path: z.string(),
      media_type: z.string(),
      size_bytes: z.number().int().nonnegative(),
      status: z.enum(["available", "unavailable"]),
      versions: z.array(artifactVersionSchema),
    }),
  ),
});
export type NodeOutput = z.infer<typeof nodeOutputSchema>;

export const transitionResultSchema = z.union([
  z.object({
    accepted: z.literal(true),
    node: workNodeSchema,
    event_id: intIdSchema,
  }),
  z.object({
    accepted: z.literal(false),
    reason: z.string(),
    details: jsonRecordSchema,
  }),
]);
export type TransitionResult = z.infer<typeof transitionResultSchema>;

export const runCommandResultSchema = z.union([
  runCommandAcceptedSchema,
  runCancelledSchema,
]);
export type RunCommandResult = z.infer<typeof runCommandResultSchema>;

/** Named envelopes, so a route's answer is validated the same way everywhere. */
export const boardsResponseSchema = z.object({
  boards: z.array(boardSummarySchema),
});
/**
 * The provider-profile projection every profile response uses.
 *
 * It is narrower than the stored row on purpose — no `config`, no timestamps —
 * and it sends `label: null` for a model with no readable name. Reusing the row
 * schema here was wrong in the direction that matters: the client would have
 * refused a response the engine has always sent.
 */
export const providerProfileViewSchema = z.object({
  id: idSchema,
  platform: platformSchema,
  name: z.string().min(1),
  models: z.array(
    z.object({
      id: z.string().min(1),
      // The view sends null for a model with no readable name; a client that
      // predates the field simply omits it.
      label: z.string().nullable().optional(),
      effort: providerEffortSchema.nullable(),
      provider: z.string().nullable(),
    }),
  ),
  capabilities: providerCapabilitiesSchema,
  role_defaults: providerRoleDefaultsSchema,
  role_efforts: providerRoleEffortsSchema,
  effort: providerEffortSchema.nullable(),
  tool_permissions: toolPermissionsSchema,
});
export type ProviderProfileView = z.infer<typeof providerProfileViewSchema>;

export const profilesResponseSchema = z.object({
  profiles: z.array(providerProfileViewSchema),
});
export const skillsResponseSchema = z.object({
  skills: z.array(skillSummarySchema),
});
export const platformsResponseSchema = z.object({
  platforms: z.array(detectedPlatformSchema),
});
export const commentsResponseSchema = z.object({
  comments: z.array(commentSchema),
});
export const commentResponseSchema = z.object({ comment: commentSchema });
export const questionsResponseSchema = z.object({
  questions: z.array(nodeQuestionSchema),
});
export const questionResponseSchema = z.object({
  question: nodeQuestionSchema,
});
export const runResponseSchema = z.object({
  run: runSchema,
  event_id: intIdSchema,
});
export const resolutionResponseSchema = z.object({
  resolution: executorResolutionSchema,
});
export const browserOpenResponseSchema = z.object({
  opened: z.boolean(),
  url: z.string(),
});
export const deleteEdgeResponseSchema = z.object({
  deleted: z.boolean(),
  readiness_changed: z.array(z.string()),
});
export const purgeNodeResponseSchema = z.object({
  purged: z.boolean(),
  node_id: idSchema,
  run_count: z.number().int().nonnegative(),
  event_id: intIdSchema,
});
export const escalationResponseSchema = z.object({
  run: runSchema,
  question: nodeQuestionSchema,
});
export const deletedSchema = z.null();

/**
 * A board's standing approval, as the API reads it back. `revoked_at` is what
 * separates the rules that take part in a match from the history of permissions
 * the board has held, and the history is kept on purpose: who granted a standing
 * permission outlives the grant.
 */
export const approvalRuleViewSchema = z
  .object({
    id: idSchema,
    boardId: idSchema,
    pattern: z.string().min(1),
    createdBy: idSchema,
    createdAt: z.string().min(1),
    revokedBy: idSchema.nullable(),
    revokedAt: z.string().min(1).nullable(),
  })
  .strict();
export type ApprovalRuleView = z.infer<typeof approvalRuleViewSchema>;

export const approvalRulesResponseSchema = z
  .object({
    live: z.array(z.string().min(1)),
    rules: z.array(approvalRuleViewSchema),
  })
  .strict();

export const approvalRuleResponseSchema = z
  .object({ rule: approvalRuleViewSchema })
  .strict();
