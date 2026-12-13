import { z } from "zod";
import { jsonRecordSchema } from "./json";
import {
  idSchema,
  nodeIdSchema,
  runIdSchema,
  intIdSchema,
  platformSchema,
  timestampSchema,
} from "./scalars";
import { validateNoSecrets } from "./security";
import { providerSessionIdSchema } from "./provider";

export const runRoleSchema = z.enum(["worker", "orchestrator", "reviewer"]);
export type RunRole = z.infer<typeof runRoleSchema>;

export const providerRuntimeSnapshotSchema = z
  .object({
    version: z.string().min(1),
    profile: z.string().min(1),
    provider: z.string().min(1),
    capabilities: jsonRecordSchema,
  })
  .strict()
  .superRefine((snapshot, ctx) => {
    validateNoSecrets(snapshot.version, ctx, ["version"]);
    validateNoSecrets(snapshot.profile, ctx, ["profile"]);
    validateNoSecrets(snapshot.provider, ctx, ["provider"]);
    validateNoSecrets(snapshot.capabilities, ctx, ["capabilities"]);
  });
export type ProviderRuntimeSnapshot = z.infer<
  typeof providerRuntimeSnapshotSchema
>;

/**
 * How one run points at another: a retry of it, a continuation of it, or the
 * review of it. The column is one of three, and the CHECK is generated from here.
 */
export const runRelationSchema = z.enum([
  "retry_of",
  "continuation_of",
  "reviewed",
]);
export type RunRelation = z.infer<typeof runRelationSchema>;

export const runStatusSchema = z.enum([
  "queued",
  "starting",
  "running",
  "paused",
  "waiting_input",
  "waiting_approval",
  "review",
  "completing",
  "completed",
  "failed",
  "cancelled",
  "reclaimed",
]);
export type RunStatus = z.infer<typeof runStatusSchema>;

/** Where a status sits in the lifetime of a run. */
export type RunStatusClass =
  "pre_start" | "active" | "terminal_success" | "terminal_failure";

/**
 * Exhaustive lifetime class for every run status. A new status fails
 * typecheck until its lifetime behavior is stated here, and every start,
 * settlement, and retry rule is derived from this table instead of a
 * hand-maintained list.
 */
export const RUN_STATUS_CLASS: Record<RunStatus, RunStatusClass> = {
  queued: "pre_start",
  starting: "pre_start",
  running: "active",
  paused: "active",
  waiting_input: "active",
  waiting_approval: "active",
  review: "active",
  completing: "active",
  completed: "terminal_success",
  failed: "terminal_failure",
  cancelled: "terminal_failure",
  reclaimed: "terminal_failure",
};

export const retryabilitySchema = z.enum([
  "not_applicable",
  "retriable",
  "retriable_with_changes",
  "non_retriable",
  "unknown",
]);
export type Retryability = z.infer<typeof retryabilitySchema>;

export const retryActionSchema = z
  .object({
    action: z.enum([
      "retry_same",
      "retry_with_changes",
      "resume_checkpoint",
      "request_approval",
      "change_workspace",
      "change_platform",
      "change_model",
      "stop",
    ]),
    enabled: z.boolean(),
    disabled_reason: z.string().min(1).nullable().default(null),
  })
  .strict();
export type RetryAction = z.infer<typeof retryActionSchema>;

export const runErrorSchema = z
  .object({
    code: z.string().min(1),
    message: z.string().min(1),
    detail: z.string().nullable().default(null),
  })
  .strict();
export type RunError = z.infer<typeof runErrorSchema>;

/**
 * Usage counters are untrusted provider output: bounded JSON whose every
 * value must be a finite number, so totals stay cheap to sum and compare.
 */
const usageSchema = jsonRecordSchema
  .superRefine((usage, ctx) => {
    for (const [key, value] of Object.entries(usage)) {
      if (typeof value !== "number" || !Number.isFinite(value)) {
        ctx.addIssue({
          code: "custom",
          path: [key],
          message: "usage values must be finite numbers",
        });
      }
    }
  })
  .nullable()
  .default(null);

type AddIssue = (path: Array<string | number>, message: string) => void;

type StartedAtPolicy = "forbidden" | "required" | "optional";

/**
 * The start stamp is fixed by the lifetime class: pre-start runs are
 * unstamped, active and successful runs must be stamped, and an unsuccessful
 * failure keeps whatever start time it managed to record before dying.
 */
function startedAtPolicy(statusClass: RunStatusClass): StartedAtPolicy {
  switch (statusClass) {
    case "pre_start":
      return "forbidden";
    case "active":
    case "terminal_success":
      return "required";
    case "terminal_failure":
      return "optional";
  }
}

/** Whether a run in this lifetime class may hold a queue lease. */
export type LeasePolicy = "forbidden" | "optional";

/**
 * A lease is an execution resource. A run that has not been claimed and a run
 * that has settled must release it, while an active run may hold one for the
 * engine that owns its execution.
 */
export function leasePolicy(statusClass: RunStatusClass): LeasePolicy {
  switch (statusClass) {
    case "pre_start":
    case "terminal_success":
    case "terminal_failure":
      return "forbidden";
    case "active":
      return "optional";
  }
}

/**
 * Retry actions must agree with the classification they accompany: a
 * retriable failure needs a way forward that is not simply stopping, a failure
 * that requires changes cannot offer the unchanged retry, and a non-retriable
 * failure may only stay stopped. The general disabled_reason rule already
 * guarantees that every disabled action states why it is unavailable.
 */
function validateRetryActions(
  retryability: Retryability,
  actions: readonly RetryAction[],
  addIssue: AddIssue,
): void {
  switch (retryability) {
    case "retriable":
      if (!hasEnabledForwardAction(actions)) {
        addIssue(
          ["retry_actions"],
          "retriable runs require at least one enabled retry action other than stop",
        );
      }
      return;

    case "retriable_with_changes":
      actions.forEach((action, index) => {
        if (action.enabled && action.action === "retry_same") {
          addIssue(
            ["retry_actions", index, "action"],
            "retriable_with_changes runs must not enable retry_same",
          );
        }
      });

      // Offering only "stop", or nothing at all, leaves the operator with no
      // way to attempt the changed configuration the classification promises.
      if (!hasEnabledForwardAction(actions)) {
        addIssue(
          ["retry_actions"],
          "retriable_with_changes runs require at least one enabled action other than stop",
        );
      }
      return;

    case "non_retriable":
      actions.forEach((action, index) => {
        if (action.enabled && action.action !== "stop") {
          addIssue(
            ["retry_actions", index, "enabled"],
            "non_retriable runs permit only the stop action to be enabled",
          );
        }
      });
      return;

    case "not_applicable":
    case "unknown":
      return;
  }
}

/** A retryable failure needs one enabled action that attempts more work. */
function hasEnabledForwardAction(actions: readonly RetryAction[]): boolean {
  return actions.some((action) => action.enabled && action.action !== "stop");
}

/** The lease fields that travel together on an executing run. */
interface LeaseFields {
  lease_owner: string | null;
  lease_expires_at: string | null;
  heartbeat_at: string | null;
}

const LEASE_FIELDS: readonly (keyof LeaseFields)[] = [
  "lease_owner",
  "lease_expires_at",
  "heartbeat_at",
];

/**
 * Leases belong to the lifetime class, not to the caller's convenience:
 * pre-start and settled runs must release every lease field, while an active
 * lease is all-or-nothing and its heartbeat may never outlive the claim.
 */
function validateLease(
  run: LeaseFields & { status: RunStatus },
  statusClass: RunStatusClass,
  addIssue: AddIssue,
): void {
  const leaseForbidden =
    leasePolicy(statusClass) === "forbidden" && run.status !== "starting";
  if (leaseForbidden) {
    for (const field of LEASE_FIELDS) {
      if (run[field] !== null) {
        addIssue(
          [field],
          `${field} must be null outside an active or claimed run`,
        );
      }
    }
    return;
  }

  // The owning engine and the instant its claim expires are one fact.
  if (run.lease_owner !== null && run.lease_expires_at === null) {
    addIssue(
      ["lease_expires_at"],
      "a lease requires lease_owner and lease_expires_at together",
    );
  }

  if (run.lease_owner === null && run.lease_expires_at !== null) {
    addIssue(
      ["lease_owner"],
      "a lease requires lease_owner and lease_expires_at together",
    );
  }

  if (run.heartbeat_at === null) {
    return;
  }

  if (run.lease_expires_at === null) {
    addIssue(["heartbeat_at"], "heartbeat_at requires lease_expires_at");
    return;
  }

  // Timestamps are canonicalized to UTC, so string order is time order.
  if (run.heartbeat_at > run.lease_expires_at) {
    addIssue(
      ["heartbeat_at"],
      "heartbeat_at must not be after lease_expires_at",
    );
  }
}

/**
 * A run is one execution attempt. Platform and model are immutable snapshots:
 * changing either creates a new run.
 */
export const runSchema = z
  .object({
    id: runIdSchema,
    node_id: nodeIdSchema,
    platform: platformSchema,
    model: z.string().min(1),
    executor_profile_id: idSchema,
    policy_version: intIdSchema,
    provider_session_id: providerSessionIdSchema.nullable().default(null),
    provider_version: z.string().min(1).optional(),
    provider_profile: z.string().min(1).optional(),
    provider_name: z.string().min(1).optional(),
    provider_capabilities: jsonRecordSchema.optional(),
    role: runRoleSchema,
    status: runStatusSchema,
    attempt: z.number().int().min(1),
    retryability: retryabilitySchema,
    retry_reason: z.string().min(1).nullable().default(null),
    retry_actions: z.array(retryActionSchema).default([]),
    retry_of_run_id: runIdSchema.nullable().default(null),
    continuation_of_run_id: runIdSchema.nullable().default(null),
    reviewed_run_id: runIdSchema.nullable().default(null),
    // The lane the run was started from, when that is not the running lane: the
    // card is put back there when the run settles.
    origin_state: z.string().min(1).nullable().default(null),
    workspace_id: idSchema.nullable().default(null),
    lease_owner: z.string().min(1).nullable().default(null),
    lease_expires_at: timestampSchema.nullable().default(null),
    heartbeat_at: timestampSchema.nullable().default(null),
    started_at: timestampSchema.nullable().default(null),
    ended_at: timestampSchema.nullable().default(null),
    exit_reason: z.string().min(1).nullable().default(null),
    usage: usageSchema,
    error: runErrorSchema.nullable().default(null),
    created_at: timestampSchema,
  })
  .strict()
  .superRefine((run, ctx) => {
    const addIssue: AddIssue = (path, message) => {
      ctx.addIssue({ code: "custom", path, message });
    };

    const snapshotFields = [
      run.provider_version,
      run.provider_profile,
      run.provider_name,
      run.provider_capabilities,
    ];
    const presentSnapshots = snapshotFields.filter(
      (value) => value !== undefined,
    ).length;
    if (presentSnapshots !== 0 && presentSnapshots !== snapshotFields.length) {
      addIssue(
        ["provider_version"],
        "provider runtime snapshot fields must be present together",
      );
    }

    const statusClass = RUN_STATUS_CLASS[run.status];
    const isTerminal =
      statusClass === "terminal_success" || statusClass === "terminal_failure";
    const isUnsuccessfulSettled = statusClass === "terminal_failure";
    const startPolicy = startedAtPolicy(statusClass);

    // A run that began provider execution must own a workspace. A queued
    // cancellation or pre-start failure has no start stamp and needs none.
    if (
      (run.started_at !== null || run.status === "reclaimed") &&
      run.workspace_id === null
    ) {
      addIssue(
        ["workspace_id"],
        "workspace_id is required once a run starts executing",
      );
    }

    if (run.status === "queued" && run.workspace_id !== null) {
      addIssue(["workspace_id"], "queued runs require workspace_id null");
    }

    if (startPolicy === "forbidden" && run.started_at !== null) {
      addIssue(["started_at"], "started_at must be null before the run starts");
    }

    if (startPolicy === "required" && run.started_at === null) {
      addIssue(
        ["started_at"],
        "started_at is required once the run has started",
      );
    }

    // Timestamps are canonicalized to UTC, so string order is time order.
    if (
      run.started_at !== null &&
      run.ended_at !== null &&
      run.started_at > run.ended_at
    ) {
      addIssue(["started_at"], "started_at must not be after ended_at");
    }

    // Settlement bookkeeping is exactly two-sided: terminal runs are stamped,
    // every other status must stay unstamped.
    if (isTerminal && run.ended_at === null) {
      addIssue(["ended_at"], "ended_at is required for a terminal status");
    }

    if (!isTerminal && run.ended_at !== null) {
      addIssue(["ended_at"], "ended_at must be null until the run is terminal");
    }

    validateLease(run, statusClass, addIssue);

    if (run.status === "completed" && run.error !== null) {
      addIssue(["error"], "completed runs require error to be null");
    }

    if (run.status === "failed" && run.error === null) {
      addIssue(["error"], "failed runs require error to be non-null");
    }

    // Failure text and provider output are untrusted: no field may carry a
    // credential value, and each issue names the field that does.
    validateNoSecrets(run.error, ctx, ["error"]);
    validateNoSecrets(run.exit_reason, ctx, ["exit_reason"]);
    validateNoSecrets(run.retry_reason, ctx, ["retry_reason"]);
    validateNoSecrets(run.provider_version, ctx, ["provider_version"]);
    validateNoSecrets(run.provider_profile, ctx, ["provider_profile"]);
    validateNoSecrets(run.provider_name, ctx, ["provider_name"]);
    validateNoSecrets(run.provider_capabilities, ctx, [
      "provider_capabilities",
    ]);

    // Retry classification describes an unsuccessful execution, so every
    // status that is not an unsuccessful settlement is retry-neutral: no
    // classification, no reason, and no actions.
    if (!isUnsuccessfulSettled) {
      if (run.retryability !== "not_applicable") {
        addIssue(
          ["retryability"],
          "only unsuccessful terminal runs may set retryability",
        );
      }

      if (run.retry_reason !== null) {
        addIssue(
          ["retry_reason"],
          "only unsuccessful terminal runs may set retry_reason",
        );
      }

      if (run.retry_actions.length > 0) {
        addIssue(
          ["retry_actions"],
          "only unsuccessful terminal runs may set retry_actions",
        );
      }
    }

    if (isUnsuccessfulSettled) {
      if (run.retryability === "not_applicable") {
        addIssue(
          ["retryability"],
          "unsuccessful terminal runs require a retry classification",
        );
      }

      if (run.retry_reason === null) {
        addIssue(
          ["retry_reason"],
          "unsuccessful terminal runs require a retry_reason",
        );
      }

      if (run.retry_actions.length === 0) {
        addIssue(
          ["retry_actions"],
          "unsuccessful terminal runs require at least one retry action",
        );
      }

      validateRetryActions(run.retryability, run.retry_actions, addIssue);
    }

    run.retry_actions.forEach((action, index) => {
      if (action.enabled && action.disabled_reason !== null) {
        addIssue(
          ["retry_actions", index, "disabled_reason"],
          "enabled retry actions require disabled_reason null",
        );
      }

      if (!action.enabled && action.disabled_reason === null) {
        addIssue(
          ["retry_actions", index, "disabled_reason"],
          "disabled retry actions require disabled_reason",
        );
      }
    });

    // Review is independent work: a reviewer may not review itself.
    if (run.role === "reviewer") {
      if (run.reviewed_run_id === null) {
        addIssue(["reviewed_run_id"], "reviewer runs require reviewed_run_id");
      } else if (run.reviewed_run_id === run.id) {
        addIssue(
          ["reviewed_run_id"],
          "reviewer runs must not review their own run",
        );
      }
    } else if (run.reviewed_run_id !== null) {
      addIssue(
        ["reviewed_run_id"],
        "only reviewer runs may set reviewed_run_id",
      );
    }

    // Retry lineage is explicit in both directions: a later attempt must name
    // its predecessor, and no run may name itself.
    if (run.retry_of_run_id !== null && run.attempt <= 1) {
      addIssue(
        ["retry_of_run_id"],
        "retry_of_run_id requires attempt greater than 1",
      );
    }

    if (run.retry_of_run_id !== null && run.retry_of_run_id === run.id) {
      addIssue(
        ["retry_of_run_id"],
        "retry_of_run_id must differ from the run id",
      );
    }

    // An attempt is any new start of the same work, so a continuation counts as
    // one: the adapter could not resume, and the work began again. Only a run
    // that names neither a retry nor a continuation may look like a first
    // attempt while claiming a later one.
    if (
      run.attempt > 1 &&
      run.retry_of_run_id === null &&
      run.continuation_of_run_id === null
    ) {
      addIssue(
        ["retry_of_run_id"],
        "attempt greater than 1 requires retry_of_run_id or continuation_of_run_id",
      );
    }

    // A continuation names an earlier run whose work this attempt carries
    // forward; like a retry it is never a first attempt and never itself.
    if (run.continuation_of_run_id !== null && run.attempt <= 1) {
      addIssue(
        ["continuation_of_run_id"],
        "continuation_of_run_id requires attempt greater than 1",
      );
    }

    if (
      run.continuation_of_run_id !== null &&
      run.continuation_of_run_id === run.id
    ) {
      addIssue(
        ["continuation_of_run_id"],
        "continuation_of_run_id must differ from the run id",
      );
    }
  });
export type Run = z.infer<typeof runSchema>;
