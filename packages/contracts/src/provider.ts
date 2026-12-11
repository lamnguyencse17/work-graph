import { z } from "zod";
import {
  interactionRequestSchema,
  providerDialogTypeSchema,
} from "./interaction";
import { jsonRecordSchema } from "./json";
import { idSchema, platformSchema, timestampSchema } from "./scalars";
import { validateNoSecrets } from "./security";

/**
 * Every reasoning-effort level any supported platform documents. A platform
 * advertises a subset; a level one does not advertise is refused for that
 * platform rather than dropped, so a setting is never silently discarded.
 */
export const providerEffortSchema = z.enum([
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
]);
export type ProviderEffort = z.infer<typeof providerEffortSchema>;

/**
 * The effort a run on `modelId` asks for: that model's own level, else the
 * profile's. One reader so the two adapters cannot disagree about which wins.
 */
/** The level a role runs at: its own choice first, then the model's, then the profile's. */
export function effortForRole(
  profile: {
    readonly models: readonly ProviderModel[];
    readonly effort: ProviderEffort | null;
    readonly role_efforts?: Partial<ProviderRoleEfforts> | null;
  },
  role: keyof ProviderRoleEfforts,
  modelId: string,
): ProviderEffort | null {
  return profile.role_efforts?.[role] ?? effortForModel(profile, modelId);
}

export function effortForModel(
  profile: {
    readonly models: readonly ProviderModel[];
    readonly effort: ProviderEffort | null;
  },
  modelId: string,
): ProviderEffort | null {
  const model = profile.models.find((entry) => entry.id === modelId);
  return model?.effort ?? profile.effort;
}

export const providerModelSchema = z
  .object({
    id: z.string().min(1),
    label: z.string().min(1).optional(),
    context_window: z.number().int().positive().optional(),
    /**
     * This model's own reasoning effort. Effort belongs to a model: a profile
     * that runs `haiku` and `opus` rarely wants one level for both.
     */
    effort: providerEffortSchema.nullable().default(null),
    /**
     * Where the model comes from — the endpoint's host, a catalog's name. Two
     * ids can be the same string and mean different things, so a picker that
     * hides this makes the list unreadable.
     */
    provider: z.string().min(1).nullable().default(null),
  })
  .strict();
export type ProviderModel = z.infer<typeof providerModelSchema>;

/**
 * Default model per run role. A null value means the profile has no default
 * for that role and resolution falls through to the node or board.
 */
export const providerRoleDefaultsSchema = z
  .object({
    worker: z.string().min(1).nullable().default(null),
    orchestrator: z.string().min(1).nullable().default(null),
    reviewer: z.string().min(1).nullable().default(null),
  })
  .strict();
export type ProviderRoleDefaults = z.infer<typeof providerRoleDefaultsSchema>;

/**
 * The level each role runs at, when the person wants the same model to think
 * harder as an orchestrator than as a worker. It sits above the model's own
 * level, because a role is a narrower statement than "this model here".
 */
export const providerRoleEffortsSchema = z
  .object({
    worker: providerEffortSchema.nullable().default(null),
    orchestrator: providerEffortSchema.nullable().default(null),
    reviewer: providerEffortSchema.nullable().default(null),
  })
  .strict();
export type ProviderRoleEfforts = z.infer<typeof providerRoleEffortsSchema>;

/**
 * The levels each platform documents today, in one place.
 *
 * The engine refuses a level its adapter cannot pass and the form offers these
 * until `GET /api/platforms` answers with what the CLI actually advertises, so a
 * level added here reaches both without a second edit — the drift this table
 * exists to end was four copies of the same list.
 */
export const PROVIDER_EFFORT_LEVELS: Record<
  z.infer<typeof platformSchema>,
  readonly ProviderEffort[]
> = {
  hermes: ["none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra"],
  claude: ["low", "medium", "high", "xhigh", "max"],
};

export const providerCapabilitiesSchema = z.record(z.string(), z.boolean());
export type ProviderCapabilities = z.infer<typeof providerCapabilitiesSchema>;

export const filesystemScopeSchema = z.enum(["workspace", "read_only", "none"]);
export type FilesystemScope = z.infer<typeof filesystemScopeSchema>;

/**
 * Tool access granted by a provider profile. `allowed_tools` and
 * `denied_tools` must be disjoint, so a permission decision is never
 * ambiguous.
 */
export const toolPermissionsSchema = z
  .object({
    allowed_tools: z.array(z.string().min(1)),
    denied_tools: z.array(z.string().min(1)),
    filesystem_scope: filesystemScopeSchema,
    network_access: z.boolean(),
  })
  .strict()
  .superRefine((permissions, ctx) => {
    const allowed = new Set(permissions.allowed_tools);
    permissions.denied_tools.forEach((tool, index) => {
      if (allowed.has(tool)) {
        ctx.addIssue({
          code: "custom",
          message: "must not also appear in allowed_tools",
          path: ["denied_tools", index],
        });
      }
    });
  });
export type ToolPermissions = z.infer<typeof toolPermissionsSchema>;

/**
 * Non-secret provider configuration. Secrets are referenced by environment
 * variable names (for example `api_key_env`) and never stored in the profile,
 * so the security scan covers the whole profile: free-form labels such as
 * `name` and model ids/labels, role defaults, capabilities, and tool
 * permissions are just as capable of carrying a credential as `config` is.
 */
export const providerProfileSchema = z
  .object({
    id: idSchema,
    platform: platformSchema,
    name: z.string().min(1),
    config: jsonRecordSchema.default({}),
    models: z.array(providerModelSchema).min(1),
    role_defaults: providerRoleDefaultsSchema,
    role_efforts: providerRoleEffortsSchema.default({
      worker: null,
      orchestrator: null,
      reviewer: null,
    }),
    /** `null` passes no flag and leaves the CLI its own default. */
    effort: providerEffortSchema.nullable().default(null),
    capabilities: providerCapabilitiesSchema.default({}),
    tool_permissions: toolPermissionsSchema,
    created_at: timestampSchema,
    updated_at: timestampSchema,
  })
  .strict()
  .superRefine((profile, ctx) => {
    validateNoSecrets(profile, ctx);

    const seenModelIds = new Set<string>();
    profile.models.forEach((model, index) => {
      if (seenModelIds.has(model.id)) {
        ctx.addIssue({
          code: "custom",
          message: `model id "${model.id}" must be unique`,
          path: ["models", index, "id"],
        });
        return;
      }
      seenModelIds.add(model.id);
    });

    const roleDefaults = [
      ["worker", profile.role_defaults.worker],
      ["orchestrator", profile.role_defaults.orchestrator],
      ["reviewer", profile.role_defaults.reviewer],
    ] as const;

    for (const [role, modelId] of roleDefaults) {
      if (modelId !== null && !seenModelIds.has(modelId)) {
        ctx.addIssue({
          code: "custom",
          message: `role default "${role}" must reference a declared model`,
          path: ["role_defaults", role],
        });
      }
    }
  });
export type ProviderProfile = z.infer<typeof providerProfileSchema>;

export const providerSessionIdSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/)
  .superRefine((sessionId, ctx) => {
    validateNoSecrets(sessionId, ctx, []);
  });
export type ProviderSessionId = z.infer<typeof providerSessionIdSchema>;

/**
 * Bounds one provider payload and the adapter that produces it share. An
 * adapter that restates 256 or 8_192 keeps emitting after the contract
 * tightens, and the rejection lands at append time - mid-run, after the
 * payload was already produced - so the number lives here once.
 */
export const PROVIDER_TOOL_CALL_ID_MAX = 256;
export const PROVIDER_REQUEST_ID_MAX = 256;
export const PROVIDER_COMPLETION_SUMMARY_MAX = 8_192;
/** One console line per tool call: the command, pattern or path it ran. */
export const PROVIDER_TOOL_DETAIL_MAX = 300;

/** The alphabet a provider correlation token may use. */
export const PROVIDER_CORRELATION_TOKEN = /^[A-Za-z0-9._:-]+$/;

const providerTextPayloadSchema = z.object({ text: z.string() }).strict();
const providerToolPayloadSchema = z
  .object({
    tool_name: z.string().min(1),
    tool_call_id: z.string().min(1).max(PROVIDER_TOOL_CALL_ID_MAX).optional(),
    // The line the call ran, bounded here for the same reason the id is: the
    // adapter and the schema must agree, or the rejection lands at append time
    // in the middle of a run.
    detail: z.string().min(1).max(PROVIDER_TOOL_DETAIL_MAX).optional(),
  })
  .strict();
const providerUsagePayloadSchema = z
  .object({
    usage: z.record(z.string().min(1), z.number().finite()),
    /**
     * The turn these tokens belong to, when the provider has more than one. A
     * provider may report a turn's usage from several overlapping records, so the
     * reader needs the boundary that says "these add up, those do not".
     */
    turn: z.number().int().min(1).optional(),
  })
  .strict();

const providerCompletionPayloadSchema = z
  .object({ summary: z.string().min(1).max(PROVIDER_COMPLETION_SUMMARY_MAX) })
  .strict();

/**
 * A dialog the provider is blocked on. The correlation id is the adapter's own
 * request identity, restricted to a token alphabet so it can be compared as an
 * exact string and replayed without creating a second interaction.
 */
export const providerInteractionPayloadSchema = z
  .object({
    provider_request_id: z
      .string()
      .trim()
      .min(1)
      .max(PROVIDER_REQUEST_ID_MAX)
      .regex(
        PROVIDER_CORRELATION_TOKEN,
        "must be a provider correlation token, not prose",
      )
      .superRefine((value, ctx) => {
        // The alphabet admits key-shaped strings, so scan by value exactly as
        // the session-id token does.
        validateNoSecrets(value, ctx, ["provider_request_id"]);
      }),
    type: providerDialogTypeSchema,
    request: interactionRequestSchema,
  })
  .strict();
export type ProviderInteractionPayload = z.infer<
  typeof providerInteractionPayloadSchema
>;

/** Normalized provider output. `session` and `completion` are control data. */
export const runProviderOutputSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("progress"), payload: jsonRecordSchema }).strict(),
  z
    .object({
      type: z.literal("assistant.message.delta"),
      payload: providerTextPayloadSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("assistant.message.completed"),
      payload: providerTextPayloadSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("tool.started"),
      payload: providerToolPayloadSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("tool.finished"),
      payload: providerToolPayloadSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("usage.recorded"),
      payload: providerUsagePayloadSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("session"),
      payload: z.object({ session_id: providerSessionIdSchema }).strict(),
    })
    .strict(),
  z
    .object({
      type: z.literal("completion"),
      payload: providerCompletionPayloadSchema,
    })
    .strict(),
  z
    .object({
      type: z.literal("interaction"),
      payload: providerInteractionPayloadSchema,
    })
    .strict(),
]);
export type RunProviderOutput = z.infer<typeof runProviderOutputSchema>;
