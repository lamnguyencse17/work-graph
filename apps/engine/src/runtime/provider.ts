import type {
  JsonRecord,
  ProviderDialogType,
  ProviderRuntimeSnapshot,
  Run,
  RunCommand,
  RunProviderOutput,
} from "@work-graph/contracts";
import { z } from "zod";

export type { RunProviderOutput } from "@work-graph/contracts";

/**
 * What a provider can actually do, stated once and snapshotted on the run.
 * Every field is required and unknown keys are rejected: a capability that a
 * reader depends on must never be absent because an adapter forgot it.
 */
export const providerAccessModeSchema = z.enum([
  "read_only",
  "workspace_write",
  "full_access",
]);

export const providerTransportSchema = z.enum([
  "oneshot_stream_json",
  "bidirectional_stream_json",
  "acp",
  "sdk",
  /** One HTTP request and one answer; no child process, no stream. */
  "http_completions",
]);

export const providerCapabilityManifestSchema = z
  .object({
    transport: providerTransportSchema,
    protocol_version: z.string().min(1),
    source_liveness: z.enum(["verified", "unverified"]),
    session_identity: z.boolean(),
    exact_resume: z.boolean(),
    resume_fallback: z.enum(["none", "replay_context"]),
    steering: z.boolean(),
    interrupt: z.boolean(),
    permission_prompts: z.boolean(),
    question_prompts: z.boolean(),
    plan_dialogs: z.boolean(),
    elicitation: z.boolean(),
    usage: z.boolean(),
    cost: z.boolean(),
    context_window: z.number().int().positive().nullable(),
    structured_activity: z.boolean(),
    access_modes: z.array(providerAccessModeSchema).min(1),
  })
  .strict()
  .superRefine((manifest, ctx) => {
    // Readers rely on these pairings: exact resume is meaningless without a
    // session identity, and cost reporting presupposes usage reporting.
    if (manifest.exact_resume && !manifest.session_identity) {
      ctx.addIssue({
        code: "custom",
        path: ["exact_resume"],
        message: "exact_resume requires session_identity",
      });
    }
    if (manifest.cost && !manifest.usage) {
      ctx.addIssue({
        code: "custom",
        path: ["cost"],
        message: "cost requires usage",
      });
    }
  });

export type ProviderCapabilityManifest = z.infer<
  typeof providerCapabilityManifestSchema
>;

/**
 * The one parse every adapter goes through before a snapshot is written, so a
 * malformed manifest fails at construction instead of reaching the run row.
 */
export function parseProviderCapabilityManifest(
  value: unknown,
): ProviderCapabilityManifest {
  const parsed = providerCapabilityManifestSchema.safeParse(value);
  if (!parsed.success) {
    throw new ProviderRunError(
      "invalid_provider_capabilities",
      "non_retriable",
    );
  }
  return parsed.data;
}

/**
 * Rebuilds the capabilities that will be persisted, so the boundary cannot
 * pass an object through unvalidated: the manifest is parsed, the legacy
 * `tier` and `streaming` members are type-checked, and the `mid_run_input`
 * alias the endpoint gates on must agree with `steering`.
 */
export function parseSnapshotCapabilities(
  value: unknown,
): ProviderCapabilityManifest & {
  readonly tier?: string;
  readonly streaming?: boolean;
  readonly mid_run_input: boolean;
} {
  const invalid = (): never => {
    throw new ProviderRunError(
      "invalid_provider_capabilities",
      "non_retriable",
    );
  };
  if (typeof value !== "object" || value === null) return invalid();
  const { tier, streaming, mid_run_input, ...rest } = value as Record<
    string,
    unknown
  >;
  if (tier !== undefined && typeof tier !== "string") return invalid();
  if (streaming !== undefined && typeof streaming !== "boolean") {
    return invalid();
  }
  const manifest = parseProviderCapabilityManifest(rest);
  if (
    typeof mid_run_input !== "boolean" ||
    mid_run_input !== manifest.steering
  ) {
    return invalid();
  }
  return {
    ...manifest,
    ...(tier === undefined ? {} : { tier }),
    ...(streaming === undefined ? {} : { streaming }),
    mid_run_input,
  };
}

export const MAX_RUN_BUDGET_SECONDS = Math.floor(2_147_483_647 / 1_000);

/**
 * A durable command handed to a live provider. The row's state and timestamps
 * stay in the command store; the provider sees only what it must act on.
 */
export interface ProviderCommandInput {
  readonly run: Run;
  readonly command: Pick<RunCommand, "id" | "kind" | "payload">;
  readonly signal: AbortSignal;
}

/**
 * A dialog the adapter reported while its manifest says the capability is
 * absent. Recorded rather than dropped: silently ignoring a provider's question
 * leaves a run waiting on an answer nobody was asked for.
 */
export const PROVIDER_DIALOG_UNSUPPORTED = "provider_dialog_unsupported";

/** Fails closed unless the manifest advertises the requested dialog kind. */
export function assertInteractionCapability(
  capabilities: ProviderCapabilityManifest | undefined,
  type: ProviderDialogType,
): void {
  const advertised =
    type === "question"
      ? capabilities?.question_prompts
      : capabilities?.permission_prompts;
  if (advertised !== true) {
    throw new ProviderRunError(PROVIDER_DIALOG_UNSUPPORTED, "non_retriable");
  }
}

export class ProviderRunError extends Error {
  readonly reason: string;
  readonly retryability: "retriable" | "non_retriable" | "unknown";
  /**
   * Why the executor could not run, in the provider's own words: which platform had no
   * adapter, which binary did not answer. Recorded on the run so a person reads a cause
   * instead of `executor_unavailable` with nothing beside it.
   */
  readonly detail: JsonRecord | null;
  /**
   * What the executor knows about delivery when it raised this. `unknown` (the
   * default) means the command may or may not have been applied, so it is
   * expired; `refused` means the executor declined it and nothing was applied,
   * so it is rejected and the dialog stays answerable.
   */
  readonly delivery: "unknown" | "refused";

  constructor(
    reason: string,
    retryability: "retriable" | "non_retriable" | "unknown",
    detail: JsonRecord | null = null,
    delivery: "unknown" | "refused" = "unknown",
  ) {
    super(reason);
    this.name = "ProviderRunError";
    this.reason = reason;
    this.retryability = retryability;
    this.detail = detail;
    this.delivery = delivery;
  }
}

export interface RunProvider {
  readonly snapshot?: ProviderRuntimeSnapshot;
  validateResume?(run: Run): void;
  /**
   * Delivers a claimed mid-run command. Only a provider that implements the
   * `mid_run_input` capability it advertises defines this; an executor that
   * cannot deliver rejects the command instead of silently dropping it.
   */
  sendCommand?(input: ProviderCommandInput): void | Promise<void>;
  execute(input: {
    run: Run;
    workspacePath: string;
    signal: AbortSignal;
  }): AsyncIterable<RunProviderOutput>;
}
