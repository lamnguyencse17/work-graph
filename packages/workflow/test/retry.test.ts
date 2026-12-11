import { describe, expect, it } from "vitest";
import {
  RUN_STATUS_CLASS,
  retryActionSchema,
  retryPolicySchema,
  runSchema,
  runStatusSchema,
  type RetryAction,
  type RetryPolicy,
  type Run,
  type RunStatus,
} from "@work-graph/contracts";
import { classifyRetry } from "../src/retry";

const TIMESTAMP = "2026-11-29T10:00:00.000Z";
const ENDED_AT = "2026-11-29T10:05:00.000Z";

const DEFAULT_POLICY = retryPolicySchema.parse({});
const ALLOW_ALL_POLICY = retryPolicySchema.parse({
  max_attempts: 3,
  allowed_platforms: ["hermes", "claude"],
  allowed_models: ["hermes-large", "claude-opus"],
});

function makeRun(
  status: RunStatus = "failed",
  overrides: Partial<Run> = {},
): Run {
  const statusClass = RUN_STATUS_CLASS[status];
  const unsuccessful = statusClass === "terminal_failure";
  const attempt = overrides.attempt ?? 1;

  return runSchema.parse({
    id: 42,
    node_id: "n_01",
    platform: "hermes",
    model: "hermes-large",
    executor_profile_id: "pp_worker",
    policy_version: 1,
    provider_session_id: "ps_01",
    role: "worker",
    status,
    attempt,
    retryability: unsuccessful ? "non_retriable" : "not_applicable",
    retry_reason: unsuccessful
      ? status === "failed"
        ? "provider_timeout"
        : "operator_cancelled"
      : null,
    retry_actions: unsuccessful
      ? [{ action: "stop", enabled: true, disabled_reason: null }]
      : [],
    retry_of_run_id: overrides.retry_of_run_id ?? (attempt > 1 ? 41 : null),
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: status === "queued" ? null : "w_01",
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at:
      statusClass === "active" || statusClass === "terminal_success"
        ? TIMESTAMP
        : null,
    ended_at:
      statusClass === "terminal_success" || statusClass === "terminal_failure"
        ? ENDED_AT
        : null,
    exit_reason:
      unsuccessful && status !== "failed" ? "operator_cancelled" : null,
    usage: null,
    error:
      status === "failed"
        ? {
            code: "provider_timeout",
            message: "Provider timed out",
            detail: null,
          }
        : null,
    created_at: TIMESTAMP,
    ...overrides,
  });
}

function input(
  overrides: Partial<Parameters<typeof classifyRetry>[0]> = {},
): Parameters<typeof classifyRetry>[0] {
  return {
    run: makeRun(),
    policy: DEFAULT_POLICY,
    platformAllowed: true,
    modelAllowed: true,
    checkpointAvailable: false,
    humanApprovalAvailable: false,
    ...overrides,
  };
}

function actionNames(
  result: ReturnType<typeof classifyRetry>,
): RetryAction["action"][] {
  return result.retry_actions.map((entry) => entry.action);
}

function expectAction(
  result: ReturnType<typeof classifyRetry>,
  name: RetryAction["action"],
  enabled: boolean,
  disabledReason: string | null,
): void {
  expect(result.retry_actions).toContainEqual({
    action: name,
    enabled,
    disabled_reason: disabledReason,
  });
}

function expectContractCompatible(
  result: ReturnType<typeof classifyRetry>,
): void {
  for (const entry of result.retry_actions) {
    expect(retryActionSchema.safeParse(entry).success).toBe(true);
  }

  const run = runSchema.parse({
    ...makeRun(),
    retryability: result.retryability,
    retry_reason: result.reason,
    retry_actions: result.retry_actions,
  });
  expect(run.retryability).toBe(result.retryability);
}

const NON_UNSUCCESSFUL_STATUSES = runStatusSchema.options.filter(
  (status) => RUN_STATUS_CLASS[status] !== "terminal_failure",
);

describe("classifyRetry", () => {
  it.each(NON_UNSUCCESSFUL_STATUSES)(
    "returns not_applicable for a %s run",
    (status) => {
      const result = classifyRetry(input({ run: makeRun(status) }));

      expect(result).toEqual({
        retryability: "not_applicable",
        reason: null,
        retry_actions: [],
      });
    },
  );

  it.each(["failed", "cancelled", "reclaimed"] as const)(
    "classifies an unsuccessful %s run",
    (status) => {
      const result = classifyRetry(input({ run: makeRun(status) }));

      expect(result.retryability).toBe("retriable");
      expect(result.reason).toBe("retry_same_configuration");
      expectAction(result, "retry_same", true, null);
      expectContractCompatible(result);
    },
  );

  it.each(["failed", "cancelled", "reclaimed"] as const)(
    "returns unknown for an unsuccessful %s run when classification is not known",
    (status) => {
      const result = classifyRetry(
        input({ run: makeRun(status), classificationKnown: false }),
      );

      expect(result.retryability).toBe("unknown");
      expect(result.reason).toBe("classification_unknown");
      expect(actionNames(result)).toEqual([
        "retry_same",
        "retry_with_changes",
        "resume_checkpoint",
        "request_approval",
        "change_workspace",
        "change_platform",
        "change_model",
        "stop",
      ]);
      expect(result.retry_actions.filter((entry) => entry.enabled)).toEqual([
        { action: "stop", enabled: true, disabled_reason: null },
      ]);
      for (const entry of result.retry_actions) {
        if (entry.action !== "stop") {
          expect(entry.enabled).toBe(false);
          expect(entry.disabled_reason).toBe(
            "retry classification is not known",
          );
        }
      }
      expectContractCompatible(result);
    },
  );

  it("returns non_retriable for a policy-listed error code", () => {
    const policy = retryPolicySchema.parse({
      non_retriable_reasons: ["permission_denied"],
    });
    const run = makeRun("failed", {
      error: { code: "permission_denied", message: "Denied", detail: null },
    });

    const result = classifyRetry(input({ run, policy }));

    expect(result.retryability).toBe("non_retriable");
    expect(result.reason).toBe("permission_denied");
    expect(actionNames(result)).toEqual([
      "retry_same",
      "retry_with_changes",
      "resume_checkpoint",
      "request_approval",
      "change_workspace",
      "change_platform",
      "change_model",
      "stop",
    ]);
    for (const entry of result.retry_actions) {
      if (entry.action === "stop") {
        expect(entry).toEqual({
          action: "stop",
          enabled: true,
          disabled_reason: null,
        });
      } else {
        expect(entry.enabled).toBe(false);
        expect(entry.disabled_reason).toBe(
          "failure reason is non-retriable: permission_denied",
        );
      }
    }
    expectContractCompatible(result);
  });

  it("uses a non-retriable exit reason when no error code exists", () => {
    const policy = retryPolicySchema.parse({
      non_retriable_reasons: ["operator_cancelled"],
    });

    const result = classifyRetry(input({ run: makeRun("cancelled"), policy }));

    expect(result.retryability).toBe("non_retriable");
    expect(result.reason).toBe("operator_cancelled");
    expectContractCompatible(result);
  });

  it("returns non_retriable at the attempt cap", () => {
    const policy = retryPolicySchema.parse({ max_attempts: 2 });
    const result = classifyRetry(
      input({ run: makeRun("failed", { attempt: 2 }), policy }),
    );

    expect(result.retryability).toBe("non_retriable");
    expect(result.reason).toBe("max_attempts_reached");
    expectAction(result, "retry_same", false, "maximum attempts reached: 2");
    expectContractCompatible(result);
  });

  it("returns non_retriable above the attempt cap", () => {
    const policy = retryPolicySchema.parse({ max_attempts: 1 });
    const result = classifyRetry(
      input({ run: makeRun("failed", { attempt: 3 }), policy }),
    );

    expect(result.retryability).toBe("non_retriable");
    expect(result.reason).toBe("max_attempts_reached");
  });

  it("allows an attempt immediately below the cap", () => {
    const policy = retryPolicySchema.parse({ max_attempts: 2 });
    const result = classifyRetry(input({ policy }));

    expect(result.retryability).toBe("retriable");
  });

  it("treats a zero attempt cap as non-retriable", () => {
    const policy = retryPolicySchema.parse({ max_attempts: 0 });
    const result = classifyRetry(input({ policy }));

    expect(result.retryability).toBe("non_retriable");
    expect(result.reason).toBe("max_attempts_reached");
  });

  it("prioritizes a non-retriable reason over the attempt cap", () => {
    const policy = retryPolicySchema.parse({
      max_attempts: 1,
      non_retriable_reasons: ["provider_timeout"],
    });
    const result = classifyRetry(input({ policy }));

    expect(result.retryability).toBe("non_retriable");
    expect(result.reason).toBe("provider_timeout");
  });

  it("prioritizes the attempt cap over a configuration mismatch", () => {
    const policy = retryPolicySchema.parse({ max_attempts: 1 });
    const result = classifyRetry(
      input({ policy, platformAllowed: false, modelAllowed: false }),
    );

    expect(result.retryability).toBe("non_retriable");
    expect(result.reason).toBe("max_attempts_reached");
  });

  it("requires changes when the platform allowlist excludes the run platform", () => {
    const policy = retryPolicySchema.parse({ allowed_platforms: ["claude"] });
    const result = classifyRetry(input({ policy, platformAllowed: true }));

    expect(result.retryability).toBe("retriable_with_changes");
    expect(result.reason).toBe("platform_not_allowed");
    expectAction(
      result,
      "retry_same",
      false,
      "platform is not allowed for retry",
    );
    expectAction(result, "retry_with_changes", true, null);
    expectAction(result, "change_platform", true, null);
    expectAction(
      result,
      "change_model",
      false,
      "model is already allowed for retry",
    );
    expectContractCompatible(result);
  });

  it("requires changes when the model allowlist excludes the run model", () => {
    const policy = retryPolicySchema.parse({ allowed_models: ["claude-opus"] });
    const result = classifyRetry(input({ policy, modelAllowed: true }));

    expect(result.retryability).toBe("retriable_with_changes");
    expect(result.reason).toBe("model_not_allowed");
    expectAction(result, "retry_same", false, "model is not allowed for retry");
    expectAction(result, "change_model", true, null);
    expectAction(
      result,
      "change_platform",
      false,
      "platform is already allowed for retry",
    );
    expectContractCompatible(result);
  });

  it("reports both configuration mismatches deterministically", () => {
    const policy = retryPolicySchema.parse({
      allowed_platforms: ["claude"],
      allowed_models: ["claude-opus"],
    });
    const result = classifyRetry(input({ policy }));

    expect(result.retryability).toBe("retriable_with_changes");
    expect(result.reason).toBe("configuration_not_allowed");
    expectAction(result, "change_platform", true, null);
    expectAction(result, "change_model", true, null);
  });

  it("honors explicit platform and model availability with empty allowlists", () => {
    const result = classifyRetry(
      input({ platformAllowed: false, modelAllowed: false }),
    );

    expect(result.retryability).toBe("retriable_with_changes");
    expect(result.reason).toBe("configuration_not_allowed");
  });

  it("requires a human decision when policy does and approval is unavailable", () => {
    const policy = retryPolicySchema.parse({ requires_human_approval: true });
    const result = classifyRetry(input({ policy }));

    expect(result.retryability).toBe("retriable_with_changes");
    expect(result.reason).toBe("human_approval_required");
    expectAction(result, "retry_same", false, "human approval is required");
    expectAction(result, "retry_with_changes", true, null);
    expectAction(result, "request_approval", true, null);
    expectContractCompatible(result);
  });

  it("allows the same configuration once required human approval is available", () => {
    const policy = retryPolicySchema.parse({ requires_human_approval: true });
    const result = classifyRetry(
      input({ policy, humanApprovalAvailable: true }),
    );

    expect(result.retryability).toBe("retriable");
    expectAction(result, "retry_same", true, null);
    expectAction(
      result,
      "request_approval",
      false,
      "human approval is already available",
    );
  });

  it("prefers an available checkpoint without changing retryability", () => {
    const policy = retryPolicySchema.parse({ prefer_checkpoint_resume: true });
    const result = classifyRetry(input({ policy, checkpointAvailable: true }));

    expect(result.retryability).toBe("retriable");
    expect(result.reason).toBe("checkpoint_resume_preferred");
    expectAction(result, "resume_checkpoint", true, null);
    expectAction(result, "retry_same", true, null);
    expectContractCompatible(result);
  });

  it("falls back to a same-configuration retry when a preferred checkpoint is absent", () => {
    const policy = retryPolicySchema.parse({ prefer_checkpoint_resume: true });
    const result = classifyRetry(input({ policy }));

    expect(result.retryability).toBe("retriable");
    expect(result.reason).toBe("retry_same_configuration");
    expectAction(
      result,
      "resume_checkpoint",
      false,
      "no checkpoint is available",
    );
    expectAction(result, "retry_same", true, null);
  });

  it("does not select a checkpoint when resume is not preferred", () => {
    const result = classifyRetry(input({ checkpointAvailable: true }));

    expect(result.retryability).toBe("retriable");
    expect(result.reason).toBe("retry_same_configuration");
    expectAction(
      result,
      "resume_checkpoint",
      false,
      "checkpoint resume is not preferred",
    );
  });

  it("does not offer a workspace change without a workspace mismatch", () => {
    const result = classifyRetry(input());

    expectAction(
      result,
      "change_workspace",
      false,
      "no workspace change is required",
    );
  });

  it("gives every disabled action a reason and every enabled action a null reason", () => {
    const cases = [
      input(),
      input({ policy: ALLOW_ALL_POLICY }),
      input({ policy: retryPolicySchema.parse({ max_attempts: 1 }) }),
      input({ platformAllowed: false }),
      input({
        policy: retryPolicySchema.parse({ requires_human_approval: true }),
      }),
      input({
        policy: retryPolicySchema.parse({ prefer_checkpoint_resume: true }),
        checkpointAvailable: true,
      }),
    ];

    for (const retryInput of cases) {
      const result = classifyRetry(retryInput);
      for (const entry of result.retry_actions) {
        if (entry.enabled) {
          expect(entry.disabled_reason).toBeNull();
        } else {
          expect(entry.disabled_reason).toEqual(expect.any(String));
          expect(entry.disabled_reason?.length).toBeGreaterThan(0);
        }
      }
    }
  });

  it("is deterministic and does not mutate its inputs", () => {
    const retryInput = input({
      policy: retryPolicySchema.parse({
        max_attempts: 3,
        prefer_checkpoint_resume: true,
        allowed_platforms: ["hermes", "claude"],
        allowed_models: ["hermes-large", "claude-opus"],
      }),
      checkpointAvailable: true,
    });
    const before = structuredClone(retryInput);

    const first = classifyRetry(retryInput);
    const second = classifyRetry(retryInput);

    expect(second).toEqual(first);
    expect(retryInput).toEqual(before);
  });

  it("keeps the policy's unrestricted defaults retriable", () => {
    const policy: RetryPolicy = DEFAULT_POLICY;
    const result = classifyRetry(input({ policy }));

    expect(result.retryability).toBe("retriable");
    expect(result.reason).toBe("retry_same_configuration");
  });
});
