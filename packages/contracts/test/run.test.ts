import { describe, expect, it } from "vitest";
import {
  RUN_STATUS_CLASS,
  leasePolicy,
  retryActionSchema,
  runSchema,
  runStatusSchema,
  type RunStatus,
  type RunStatusClass,
} from "../src/run";

const CREATED_AT = "2026-11-28T10:00:00.000Z";
const STARTED_AT = "2026-11-28T10:01:00.000Z";
const ENDED_AT = "2026-11-28T10:05:00.000Z";
const LEASE_OWNER = "engine_01";
const LEASE_EXPIRES_AT = "2026-11-28T10:02:00.000Z";
const HEARTBEAT_AT = "2026-11-28T10:01:30.000Z";
const LATE_HEARTBEAT_AT = "2026-11-28T10:03:00.000Z";

const ALL_STATUSES: readonly RunStatus[] = runStatusSchema.options;

/** Status members of one lifetime class, derived from the contract table. */
function statusesOfClass(statusClass: RunStatusClass): RunStatus[] {
  return ALL_STATUSES.filter(
    (status) => RUN_STATUS_CLASS[status] === statusClass,
  );
}

const PRE_START_STATUSES = statusesOfClass("pre_start");
const ACTIVE_STATUSES = statusesOfClass("active");
const TERMINAL_SUCCESS_STATUSES = statusesOfClass("terminal_success");
const TERMINAL_FAILURE_STATUSES = statusesOfClass("terminal_failure");
const STARTED_REQUIRED_STATUSES = [
  ...ACTIVE_STATUSES,
  ...TERMINAL_SUCCESS_STATUSES,
];

const SETTLED_STATUSES: RunStatus[] = [
  ...TERMINAL_SUCCESS_STATUSES,
  ...TERMINAL_FAILURE_STATUSES,
];

const UNSETTLED_STATUSES = ALL_STATUSES.filter(
  (status) => !SETTLED_STATUSES.includes(status),
);

/**
 * Lifetime classes that must never hold execution resources: a run that has
 * not started and a run that has already settled are both lease-free.
 */
const UNLEASED_STATUSES: RunStatus[] = [
  ...PRE_START_STATUSES.filter((status) => status !== "starting"),
  ...SETTLED_STATUSES,
];

/**
 * Retry classification is only meaningful for unsuccessful settlement. Every
 * other status is retry-neutral: no classification, reason, or actions.
 */
const RETRY_NEUTRAL_STATUSES = ALL_STATUSES.filter(
  (status) => RUN_STATUS_CLASS[status] !== "terminal_failure",
);

const NON_NUMERIC_USAGE: Array<[string, unknown]> = [
  ["input_tokens", "many"],
  ["cached_tokens", true],
  ["cost_usd", null],
];

/** Recognizable by value alone, so no field can smuggle it through. */
const CREDENTIAL_VALUE = "sk-live-abcdefghijklmnop";

function validRun(): Record<string, unknown> {
  return {
    id: 42,
    node_id: "n_01",
    platform: "hermes",
    model: "hermes-large",
    executor_profile_id: "pp_hermes_main",
    policy_version: 3,
    provider_session_id: null,
    role: "worker",
    status: "queued",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: null,
    started_at: null,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
    created_at: CREATED_AT,
  };
}

function runWith(overrides: Record<string, unknown>): Record<string, unknown> {
  return { ...validRun(), ...overrides };
}

function actionFor(
  action: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return { action, enabled: true, disabled_reason: null, ...overrides };
}

/**
 * A run that satisfies every rule for its status, so each test can break
 * exactly one field and observe the resulting issue.
 */
function statusRun(status: RunStatus): Record<string, unknown> {
  const statusClass = RUN_STATUS_CLASS[status];
  const payload = runWith({ status, workspace_id: "ws_01" });

  if (status === "queued") {
    payload.workspace_id = null;
  }

  if (statusClass === "active" || statusClass === "terminal_success") {
    payload.started_at = STARTED_AT;
  }

  if (status === "failed") {
    payload.retryability = "retriable";
    payload.error = {
      code: "provider_timeout",
      message: "Provider timed out",
      detail: null,
    };
    payload.retry_reason = "provider_timeout";
    payload.retry_actions = [actionFor("retry_same")];
  }

  if (status === "cancelled" || status === "reclaimed") {
    payload.retryability = "non_retriable";
    payload.retry_reason = "operator_cancelled";
    payload.retry_actions = [actionFor("stop")];
  }

  if (SETTLED_STATUSES.includes(status)) {
    payload.ended_at = ENDED_AT;
  }

  return payload;
}

/** An active run that has claimed a lease from the queue. */
function leasedRun(status: RunStatus): Record<string, unknown> {
  return {
    ...statusRun(status),
    lease_owner: LEASE_OWNER,
    lease_expires_at: LEASE_EXPIRES_AT,
    heartbeat_at: HEARTBEAT_AT,
  };
}

function expectValid(payload: Record<string, unknown>): void {
  expect(runSchema.safeParse(payload).success).toBe(true);
}

function expectIssue(
  payload: Record<string, unknown>,
  path: Array<string | number>,
  message: string | RegExp,
): void {
  const result = runSchema.safeParse(payload);

  expect(result.success).toBe(false);
  if (result.success) {
    return;
  }

  const matching = result.error.issues.filter((issue) => {
    const samePath = JSON.stringify(issue.path) === JSON.stringify(path);
    const sameMessage =
      typeof message === "string"
        ? issue.message === message
        : message.test(issue.message);

    return samePath && sameMessage;
  });

  expect(
    matching.length,
    `expected issue at ${JSON.stringify(path)} with message ${String(message)}; got ${JSON.stringify(result.error.issues)}`,
  ).toBeGreaterThan(0);
}

describe("runSchema", () => {
  it("accepts a valid queued run snapshot", () => {
    const run = runSchema.parse(validRun());

    expect(run.platform).toBe("hermes");
    expect(run.model).toBe("hermes-large");
    expect(run.status).toBe("queued");
    expect(run.executor_profile_id).toBe("pp_hermes_main");
    expect(run.policy_version).toBe(3);
  });

  it("renames provider_profile_id to executor_profile_id", () => {
    const run = runSchema.parse(validRun());

    expect(run.executor_profile_id).toBe("pp_hermes_main");
    expect("provider_profile_id" in run).toBe(false);
  });

  it("defaults retry_actions to an empty array and reviewed_run_id to null", () => {
    const payload = validRun();
    delete payload.retry_actions;
    delete payload.reviewed_run_id;

    const run = runSchema.parse(payload);

    expect(run.retry_actions).toEqual([]);
    expect(run.reviewed_run_id).toBeNull();
  });

  it("accepts a nullable provider session id", () => {
    expectValid({ ...validRun(), provider_session_id: null });
  });

  it("accepts a non-secret provider runtime snapshot", () => {
    const run = runSchema.parse({
      ...validRun(),
      provider_version: "0.23.4",
      provider_profile: "worker",
      provider_name: "provider-a",
      provider_capabilities: { tier: "tier2_stream_json", resume: true },
    });

    expect(run.provider_version).toBe("0.23.4");
    expect(run.provider_profile).toBe("worker");
    expect(run.provider_name).toBe("provider-a");
    expect(run.provider_capabilities).toEqual({
      tier: "tier2_stream_json",
      resume: true,
    });
  });

  it("rejects a credential-shaped provider session id", () => {
    expect(
      runSchema.safeParse(runWith({ provider_session_id: CREDENTIAL_VALUE }))
        .success,
    ).toBe(false);
  });

  it("rejects a partial provider runtime snapshot", () => {
    expect(
      runSchema.safeParse(runWith({ provider_version: "0.23.4" })).success,
    ).toBe(false);
  });

  it("rejects a credential in provider capabilities", () => {
    expect(
      runSchema.safeParse({
        ...validRun(),
        provider_capabilities: { token: CREDENTIAL_VALUE },
      }).success,
    ).toBe(false);
  });

  it("accepts retry linkage to a prior run on a later attempt", () => {
    const run = runSchema.parse({
      ...statusRun("running"),
      attempt: 2,
      retry_of_run_id: 41,
    });

    expect(run.retry_of_run_id).toBe(41);
    expect(run.retryability).toBe("not_applicable");
    expect(run.retry_reason).toBeNull();
    expect(run.retry_actions).toEqual([]);
  });

  it("accepts a reviewer run that targets a different run", () => {
    expectValid(
      runWith({
        role: "reviewer",
        reviewed_run_id: 41,
      }),
    );
  });

  it.each(PRE_START_STATUSES)(
    "accepts pre-start status %s without a workspace or start stamp",
    (status) => {
      expectValid(statusRun(status));
    },
  );

  it.each(ACTIVE_STATUSES)(
    "accepts active status %s with a workspace and started_at",
    (status) => {
      expectValid(statusRun(status));
    },
  );

  it.each(TERMINAL_SUCCESS_STATUSES)(
    "accepts terminal success status %s with started_at and ended_at",
    (status) => {
      expectValid(statusRun(status));
    },
  );

  it.each(TERMINAL_FAILURE_STATUSES)(
    "accepts terminal failure status %s with or without started_at",
    (status) => {
      expectValid({ ...statusRun(status), started_at: null });
      expectValid({ ...statusRun(status), started_at: STARTED_AT });
    },
  );

  it("rejects a run without a platform snapshot", () => {
    const payload = validRun();
    delete payload.platform;

    expectIssue(
      payload,
      ["platform"],
      'Invalid option: expected one of "hermes"|"claude"|"openai"',
    );
  });

  it("rejects an unknown run role", () => {
    expectIssue(
      { ...validRun(), role: "observer" },
      ["role"],
      'Invalid option: expected one of "worker"|"orchestrator"|"reviewer"',
    );
  });

  it("rejects an unknown run status", () => {
    expectIssue(
      { ...validRun(), status: "sleeping" },
      ["status"],
      /Invalid option/,
    );
  });

  it("rejects a zero attempt number", () => {
    expectIssue({ ...validRun(), attempt: 0 }, ["attempt"], /Too small/);
  });

  it("rejects an unknown retryability classification", () => {
    expectIssue(
      { ...validRun(), retryability: "maybe" },
      ["retryability"],
      /Invalid option/,
    );
  });

  it("rejects a run without policy_version", () => {
    const payload = validRun();
    delete payload.policy_version;

    expectIssue(
      payload,
      ["policy_version"],
      "Invalid input: expected number, received undefined",
    );
  });

  it.each([0, -1])(
    "rejects non-positive policy_version %i",
    (policyVersion) => {
      expectIssue(
        { ...validRun(), policy_version: policyVersion },
        ["policy_version"],
        /Too small/,
      );
    },
  );

  it("rejects a run without executor_profile_id", () => {
    const payload = validRun();
    delete payload.executor_profile_id;

    expectIssue(
      payload,
      ["executor_profile_id"],
      "Invalid input: expected string, received undefined",
    );
  });

  it("rejects the legacy provider_profile_id field", () => {
    const payload = validRun();
    delete payload.executor_profile_id;
    payload.provider_profile_id = "pp_hermes_main";

    expectIssue(payload, [], 'Unrecognized key: "provider_profile_id"');
  });

  it("rejects an unknown run field", () => {
    expectIssue(
      { ...validRun(), unexpected_field: true },
      [],
      'Unrecognized key: "unexpected_field"',
    );
  });

  it.each(
    ALL_STATUSES.filter(
      (status) => status !== "queued" && status !== "starting",
    ),
  )("rejects started status %s without a workspace", (status) => {
    const payload = {
      ...statusRun(status),
      started_at: STARTED_AT,
      workspace_id: null,
    };

    expectIssue(
      payload,
      ["workspace_id"],
      "workspace_id is required once a run starts executing",
    );
  });

  it.each(["failed", "cancelled"] as const)(
    "accepts a pre-start %s run without a workspace",
    (status) => {
      const payload = {
        ...statusRun(status),
        started_at: null,
        workspace_id: null,
      };
      expectValid(payload);
    },
  );

  it("rejects a reclaimed run without a workspace even before a start stamp", () => {
    expectIssue(
      { ...statusRun("reclaimed"), started_at: null, workspace_id: null },
      ["workspace_id"],
      "workspace_id is required once a run starts executing",
    );
  });

  it("accepts a claimed starting run before workspace creation", () => {
    const payload = statusRun("starting");
    payload.workspace_id = null;
    expectValid(payload);
  });

  it("rejects a queued run that already owns a workspace", () => {
    expectIssue(
      { ...validRun(), workspace_id: "ws_01" },
      ["workspace_id"],
      "queued runs require workspace_id null",
    );
  });

  it.each(SETTLED_STATUSES)(
    "rejects settled status %s without ended_at",
    (status) => {
      const payload = statusRun(status);
      delete payload.ended_at;

      expectIssue(
        payload,
        ["ended_at"],
        "ended_at is required for a terminal status",
      );
    },
  );

  it.each(UNSETTLED_STATUSES)(
    "rejects unsettled status %s with ended_at",
    (status) => {
      expectIssue(
        { ...statusRun(status), ended_at: ENDED_AT },
        ["ended_at"],
        "ended_at must be null until the run is terminal",
      );
    },
  );

  it.each(PRE_START_STATUSES)(
    "rejects pre-start status %s that has already started",
    (status) => {
      expectIssue(
        { ...statusRun(status), started_at: STARTED_AT },
        ["started_at"],
        "started_at must be null before the run starts",
      );
    },
  );

  it.each(STARTED_REQUIRED_STATUSES)(
    "rejects status %s without started_at",
    (status) => {
      expectIssue(
        { ...statusRun(status), started_at: null },
        ["started_at"],
        "started_at is required once the run has started",
      );
    },
  );

  it.each(SETTLED_STATUSES)(
    "rejects status %s whose start is after its end",
    (status) => {
      expectIssue(
        { ...statusRun(status), started_at: ENDED_AT, ended_at: STARTED_AT },
        ["started_at"],
        "started_at must not be after ended_at",
      );
    },
  );

  it.each(SETTLED_STATUSES)(
    "accepts status %s whose start equals its end",
    (status) => {
      expectValid({
        ...statusRun(status),
        started_at: STARTED_AT,
        ended_at: STARTED_AT,
      });
    },
  );

  it("rejects a completed run that carries an error", () => {
    expectIssue(
      {
        ...statusRun("completed"),
        error: { code: "boom", message: "Boom", detail: null },
      },
      ["error"],
      "completed runs require error to be null",
    );
  });

  it("rejects a failed run without an error", () => {
    expectIssue(
      { ...statusRun("failed"), error: null },
      ["error"],
      "failed runs require error to be non-null",
    );
  });

  it.each(RETRY_NEUTRAL_STATUSES)(
    "rejects status %s with a retry classification",
    (status) => {
      expectIssue(
        { ...statusRun(status), retryability: "retriable" },
        ["retryability"],
        "only unsuccessful terminal runs may set retryability",
      );
    },
  );

  it.each(TERMINAL_FAILURE_STATUSES)(
    "rejects unsuccessful status %s with not_applicable retryability",
    (status) => {
      expectIssue(
        { ...statusRun(status), retryability: "not_applicable" },
        ["retryability"],
        "unsuccessful terminal runs require a retry classification",
      );
    },
  );

  it.each(RETRY_NEUTRAL_STATUSES)(
    "rejects status %s that carries a retry_reason",
    (status) => {
      expectIssue(
        { ...statusRun(status), retry_reason: "provider_timeout" },
        ["retry_reason"],
        "only unsuccessful terminal runs may set retry_reason",
      );
    },
  );

  it.each(RETRY_NEUTRAL_STATUSES)(
    "rejects status %s that carries retry actions",
    (status) => {
      expectIssue(
        { ...statusRun(status), retry_actions: [actionFor("retry_same")] },
        ["retry_actions"],
        "only unsuccessful terminal runs may set retry_actions",
      );
    },
  );

  it.each(TERMINAL_FAILURE_STATUSES)(
    "rejects status %s without a retry_reason",
    (status) => {
      expectIssue(
        { ...statusRun(status), retry_reason: null },
        ["retry_reason"],
        "unsuccessful terminal runs require a retry_reason",
      );
    },
  );

  it.each(TERMINAL_FAILURE_STATUSES)(
    "rejects status %s with no retry actions",
    (status) => {
      expectIssue(
        { ...statusRun(status), retry_actions: [] },
        ["retry_actions"],
        "unsuccessful terminal runs require at least one retry action",
      );
    },
  );

  it("rejects a retriable run whose actions are all disabled", () => {
    expectIssue(
      {
        ...statusRun("failed"),
        retry_actions: [
          actionFor("retry_same", {
            enabled: false,
            disabled_reason: "provider is cooling down",
          }),
          actionFor("stop", { enabled: false, disabled_reason: "keep trying" }),
        ],
      },
      ["retry_actions"],
      "retriable runs require at least one enabled retry action other than stop",
    );
  });

  it("rejects a retriable run whose only enabled action is stop", () => {
    expectIssue(
      {
        ...statusRun("failed"),
        retry_actions: [
          actionFor("retry_same", {
            enabled: false,
            disabled_reason: "provider is cooling down",
          }),
          actionFor("stop"),
        ],
      },
      ["retry_actions"],
      "retriable runs require at least one enabled retry action other than stop",
    );
  });

  it("accepts a retriable run with one enabled action among disabled ones", () => {
    expectValid({
      ...statusRun("failed"),
      retry_actions: [
        actionFor("retry_same", {
          enabled: false,
          disabled_reason: "provider is cooling down",
        }),
        actionFor("change_model"),
      ],
    });
  });

  it("rejects a retriable_with_changes run that enables retry_same", () => {
    expectIssue(
      {
        ...statusRun("failed"),
        retryability: "retriable_with_changes",
        retry_actions: [actionFor("retry_same"), actionFor("change_model")],
      },
      ["retry_actions", 0, "action"],
      "retriable_with_changes runs must not enable retry_same",
    );
  });

  it("accepts a retriable_with_changes run that changes configuration", () => {
    expectValid({
      ...statusRun("failed"),
      retryability: "retriable_with_changes",
      retry_actions: [
        actionFor("retry_same", {
          enabled: false,
          disabled_reason: "same configuration already failed",
        }),
        actionFor("retry_with_changes"),
      ],
    });
  });

  it("rejects a retriable_with_changes run whose actions are all disabled", () => {
    expectIssue(
      {
        ...statusRun("failed"),
        retryability: "retriable_with_changes",
        retry_actions: [
          actionFor("retry_with_changes", {
            enabled: false,
            disabled_reason: "no alternative configuration is available",
          }),
          actionFor("change_model", {
            enabled: false,
            disabled_reason: "policy forbids another model",
          }),
          actionFor("stop", {
            enabled: false,
            disabled_reason: "keep the failure open",
          }),
        ],
      },
      ["retry_actions"],
      "retriable_with_changes runs require at least one enabled action other than stop",
    );
  });

  it.each([
    "retry_same",
    "change_model",
    "request_approval",
    "resume_checkpoint",
  ])("rejects a non_retriable run that enables %s", (action) => {
    expectIssue(
      {
        ...statusRun("cancelled"),
        retry_actions: [actionFor("stop"), actionFor(action)],
      },
      ["retry_actions", 1, "enabled"],
      "non_retriable runs permit only the stop action to be enabled",
    );
  });

  it("accepts a non_retriable run that enables only stop", () => {
    expectValid({
      ...statusRun("reclaimed"),
      retry_actions: [
        actionFor("stop"),
        actionFor("retry_same", {
          enabled: false,
          disabled_reason: "invalid action would repeat",
        }),
      ],
    });
  });

  it("rejects a non_retriable run whose disabled actions omit a reason", () => {
    expectIssue(
      {
        ...statusRun("cancelled"),
        retry_actions: [actionFor("retry_same", { enabled: false })],
      },
      ["retry_actions", 0, "disabled_reason"],
      "disabled retry actions require disabled_reason",
    );
  });

  it("accepts an unknown classification with any non-empty action list", () => {
    expectValid({
      ...statusRun("failed"),
      retryability: "unknown",
      retry_actions: [
        actionFor("retry_same", {
          enabled: false,
          disabled_reason: "classification pending",
        }),
      ],
    });
  });

  it("rejects a disabled retry action without a disabled_reason", () => {
    expectIssue(
      {
        ...statusRun("failed"),
        retry_actions: [actionFor("retry_same", { enabled: false })],
      },
      ["retry_actions", 0, "disabled_reason"],
      "disabled retry actions require disabled_reason",
    );
  });

  it("rejects an enabled retry action with a disabled_reason", () => {
    expectIssue(
      {
        ...statusRun("failed"),
        retry_actions: [
          actionFor("retry_same", { disabled_reason: "not now" }),
        ],
      },
      ["retry_actions", 0, "disabled_reason"],
      "enabled retry actions require disabled_reason null",
    );
  });

  it("rejects a reviewer run without a reviewed_run_id", () => {
    expectIssue(
      runWith({ role: "reviewer", reviewed_run_id: null }),
      ["reviewed_run_id"],
      "reviewer runs require reviewed_run_id",
    );
  });

  it("rejects a reviewer run that targets its own run", () => {
    expectIssue(
      runWith({ role: "reviewer", reviewed_run_id: 42 }),
      ["reviewed_run_id"],
      "reviewer runs must not review their own run",
    );
  });

  it("rejects a non-reviewer run that sets reviewed_run_id", () => {
    expectIssue(
      runWith({ role: "worker", reviewed_run_id: 41 }),
      ["reviewed_run_id"],
      "only reviewer runs may set reviewed_run_id",
    );
  });

  it("rejects retry_of_run_id on a first attempt", () => {
    expectIssue(
      { ...validRun(), attempt: 1, retry_of_run_id: 41 },
      ["retry_of_run_id"],
      "retry_of_run_id requires attempt greater than 1",
    );
  });

  it("rejects a run whose retry linkage points at itself", () => {
    expectIssue(
      { ...statusRun("running"), attempt: 2, retry_of_run_id: 42 },
      ["retry_of_run_id"],
      "retry_of_run_id must differ from the run id",
    );
  });

  it.each([2, 3])("rejects attempt %i without retry linkage", (attempt) => {
    expectIssue(
      { ...statusRun("running"), attempt, retry_of_run_id: null },
      ["retry_of_run_id"],
      "attempt greater than 1 requires retry_of_run_id or continuation_of_run_id",
    );
  });

  it("accepts a continuation as the only reason for a later attempt", () => {
    // A continuation is a new start of the same work: the adapter could not
    // resume, so the attempt advanced without a retry behind it.
    const run = runSchema.parse({
      ...statusRun("running"),
      attempt: 2,
      retry_of_run_id: null,
      continuation_of_run_id: 40,
    });

    expect(run.continuation_of_run_id).toBe(40);
  });

  it("accepts continuation linkage on a later attempt", () => {
    const run = runSchema.parse({
      ...statusRun("running"),
      attempt: 2,
      retry_of_run_id: 41,
      continuation_of_run_id: 40,
    });

    expect(run.continuation_of_run_id).toBe(40);
  });

  it("rejects continuation_of_run_id on a first attempt", () => {
    expectIssue(
      { ...validRun(), attempt: 1, continuation_of_run_id: 41 },
      ["continuation_of_run_id"],
      "continuation_of_run_id requires attempt greater than 1",
    );
  });

  it("rejects a continuation that points at its own run", () => {
    expectIssue(
      {
        ...statusRun("running"),
        attempt: 2,
        retry_of_run_id: 41,
        continuation_of_run_id: 42,
      },
      ["continuation_of_run_id"],
      "continuation_of_run_id must differ from the run id",
    );
  });

  it("accepts a bounded numeric usage record", () => {
    const run = runSchema.parse({
      ...statusRun("running"),
      usage: { input_tokens: 1200, output_tokens: 340, cost_usd: 0.42 },
    });

    expect(run.usage).toEqual({
      input_tokens: 1200,
      output_tokens: 340,
      cost_usd: 0.42,
    });
  });

  it.each(NON_NUMERIC_USAGE)(
    "rejects non-numeric usage value for %s",
    (key, value) => {
      expectIssue(
        { ...statusRun("running"), usage: { [key]: value } },
        ["usage", key],
        "usage values must be finite numbers",
      );
    },
  );

  it("rejects a nested usage value", () => {
    expectIssue(
      { ...statusRun("running"), usage: { provider: { cost_usd: 1 } } },
      ["usage", "provider"],
      "usage values must be finite numbers",
    );
  });

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "rejects non-finite usage value %s",
    (value) => {
      expectIssue(
        { ...statusRun("running"), usage: { cost_usd: value } },
        ["usage", "cost_usd"],
        "must be a finite number",
      );
    },
  );

  it("rejects an oversized usage record", () => {
    expectIssue(
      { ...statusRun("running"), usage: { ["k".repeat(70_000)]: 1 } },
      ["usage"],
      "must serialize to at most 65536 bytes",
    );
  });
});

describe("runSchema leases", () => {
  it.each(UNLEASED_STATUSES)(
    "rejects status %s that holds a lease",
    (status) => {
      const payload = leasedRun(status);

      for (const field of [
        "lease_owner",
        "lease_expires_at",
        "heartbeat_at",
      ] as const) {
        expectIssue(
          payload,
          [field],
          `${field} must be null outside an active or claimed run`,
        );
      }
    },
  );

  it("accepts a claimed starting run that holds a lease", () => {
    expectValid(leasedRun("starting"));
  });

  it("accepts an active run that holds a lease with a fresh heartbeat", () => {
    expectValid(leasedRun("running"));
  });

  it("accepts an active run that holds a lease before its first heartbeat", () => {
    expectValid({
      ...statusRun("running"),
      lease_owner: LEASE_OWNER,
      lease_expires_at: LEASE_EXPIRES_AT,
    });
  });

  it("rejects a lease expiry without a lease owner", () => {
    expectIssue(
      { ...statusRun("running"), lease_expires_at: LEASE_EXPIRES_AT },
      ["lease_owner"],
      "a lease requires lease_owner and lease_expires_at together",
    );
  });

  it("rejects a lease owner without an expiry", () => {
    expectIssue(
      { ...statusRun("running"), lease_owner: LEASE_OWNER },
      ["lease_expires_at"],
      "a lease requires lease_owner and lease_expires_at together",
    );
  });

  it("rejects a heartbeat without a lease expiry", () => {
    expectIssue(
      { ...statusRun("running"), heartbeat_at: HEARTBEAT_AT },
      ["heartbeat_at"],
      "heartbeat_at requires lease_expires_at",
    );
  });

  it("rejects a heartbeat after the lease expires", () => {
    expectIssue(
      { ...leasedRun("running"), heartbeat_at: LATE_HEARTBEAT_AT },
      ["heartbeat_at"],
      "heartbeat_at must not be after lease_expires_at",
    );
  });

  it("accepts a heartbeat at the lease expiry instant", () => {
    expectValid({ ...leasedRun("running"), heartbeat_at: LEASE_EXPIRES_AT });
  });
});

describe("runSchema secret scanning", () => {
  it("rejects a credential value in exit_reason", () => {
    expectIssue(
      { ...statusRun("failed"), exit_reason: CREDENTIAL_VALUE },
      ["exit_reason"],
      "must not contain a credential value",
    );
  });

  it("rejects a credential value in retry_reason", () => {
    expectIssue(
      { ...statusRun("failed"), retry_reason: CREDENTIAL_VALUE },
      ["retry_reason"],
      "must not contain a credential value",
    );
  });

  it("rejects a credential value in the error message", () => {
    expectIssue(
      {
        ...statusRun("failed"),
        error: {
          code: "auth_failed",
          message: `rejected ${CREDENTIAL_VALUE}`,
          detail: null,
        },
      },
      ["error", "message"],
      "must not contain a credential value",
    );
  });

  it("rejects a credential value in the error detail", () => {
    expectIssue(
      {
        ...statusRun("failed"),
        error: {
          code: "auth_failed",
          message: "Authentication failed",
          detail: `Authorization: Bearer ${CREDENTIAL_VALUE}`,
        },
      },
      ["error", "detail"],
      "must not contain a credential value",
    );
  });

  it("never echoes a credential value in a validation message", () => {
    const result = runSchema.safeParse({
      ...statusRun("failed"),
      exit_reason: CREDENTIAL_VALUE,
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues
        .map((issue) => issue.message)
        .join(" ");

      expect(messages).not.toContain(CREDENTIAL_VALUE);
    }
  });

  it("accepts failure text without credentials", () => {
    expectValid({
      ...statusRun("failed"),
      exit_reason: "provider timed out after 30s",
      retry_reason: "transient_provider_error",
      error: {
        code: "provider_timeout",
        message: "Provider timed out",
        detail: "attempt 1 of 3",
      },
    });
  });
});

describe("RUN_STATUS_CLASS", () => {
  it("classifies every run status exactly once", () => {
    expect(Object.keys(RUN_STATUS_CLASS).sort()).toEqual(
      [...runStatusSchema.options].sort(),
    );
  });

  it.each([...runStatusSchema.options])(
    "derives start and settlement rules for %s from its class",
    (status) => {
      const statusClass = RUN_STATUS_CLASS[status];
      const requiresStart =
        statusClass === "active" || statusClass === "terminal_success";
      const base = statusRun(status);

      const withoutStart = runSchema.safeParse({ ...base, started_at: null });
      expect(withoutStart.success).toBe(!requiresStart);

      const withStart = runSchema.safeParse({
        ...base,
        started_at: STARTED_AT,
      });
      expect(withStart.success).toBe(statusClass !== "pre_start");
    },
  );
});

describe("leasePolicy", () => {
  it.each([...runStatusSchema.options])(
    "derives the lease rule for %s from its lifetime class",
    (status) => {
      const statusClass = RUN_STATUS_CLASS[status];
      const expected = statusClass === "active" ? "optional" : "forbidden";

      expect(leasePolicy(statusClass)).toBe(expected);
    },
  );
});

describe("retryActionSchema", () => {
  it.each([
    "retry_same",
    "retry_with_changes",
    "resume_checkpoint",
    "request_approval",
    "change_workspace",
    "change_platform",
    "change_model",
    "stop",
  ])("accepts the retry action %s", (action) => {
    expect(retryActionSchema.safeParse(actionFor(action)).success).toBe(true);
  });

  it("defaults disabled_reason to null", () => {
    const action = retryActionSchema.parse({
      action: "retry_same",
      enabled: true,
    });

    expect(action.disabled_reason).toBeNull();
  });

  it("rejects an unknown retry action", () => {
    const result = retryActionSchema.safeParse(actionFor("reboot_everything"));

    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.path).toEqual(["action"]);
      expect(result.error.issues[0]?.message).toMatch(/Invalid option/);
    }
  });
});
