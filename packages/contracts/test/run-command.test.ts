import { describe, expect, it } from "vitest";
import {
  runCommandClaimOwnerSchema,
  runCommandSchema,
  runCommandSubmissionSchema,
} from "../src/run-command";

const CREATED_AT = "2026-11-30T00:00:00.000Z";
const OWNER = "owner_primary";

function command(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    run_id: 1,
    kind: "steer",
    idempotency_key: "cmd_steer_01",
    payload: { message: "Focus on the failing test." },
    state: "accepted",
    error_code: null,
    claimed_at: null,
    claimed_by: null,
    applied_at: null,
    rejected_at: null,
    expired_at: null,
    abandoned_at: null,
    created_at: CREATED_AT,
    updated_at: CREATED_AT,
    ...overrides,
  };
}

describe("runCommandSubmissionSchema", () => {
  it("trims a steer message", () => {
    expect(
      runCommandSubmissionSchema.parse({
        kind: "steer",
        idempotency_key: "cmd_steer_01",
        payload: { message: "  Focus.  " },
      }),
    ).toEqual({
      kind: "steer",
      idempotency_key: "cmd_steer_01",
      payload: { message: "Focus." },
    });
  });

  it("accepts an answer bound to an interaction", () => {
    expect(
      runCommandSubmissionSchema.parse({
        kind: "answer",
        idempotency_key: "cmd_answer_01",
        payload: {
          interaction_id: "i_question",
          response: { selected: "yes" },
        },
      }),
    ).toMatchObject({ kind: "answer" });
  });

  it("rejects an unknown command kind", () => {
    expect(() =>
      runCommandSubmissionSchema.parse({
        kind: "shell",
        idempotency_key: "cmd_shell_01",
        payload: { command: "echo hi" },
      }),
    ).toThrow();
  });

  it("rejects an empty steer message", () => {
    expect(() =>
      runCommandSubmissionSchema.parse({
        kind: "steer",
        idempotency_key: "cmd_steer_empty",
        payload: { message: "   " },
      }),
    ).toThrow();
  });

  it("rejects an answer without an interaction id", () => {
    expect(() =>
      runCommandSubmissionSchema.parse({
        kind: "answer",
        idempotency_key: "cmd_answer_missing",
        payload: { response: { selected: "yes" } },
      }),
    ).toThrow();
  });

  it("rejects a secret-like payload", () => {
    expect(() =>
      runCommandSubmissionSchema.parse({
        kind: "answer",
        idempotency_key: "cmd_answer_secret",
        payload: {
          interaction_id: "i_question",
          response: { api_key: "not-allowed" },
        },
      }),
    ).toThrow();
  });

  it("rejects an idempotency key with whitespace", () => {
    expect(() =>
      runCommandSubmissionSchema.parse({
        kind: "interrupt",
        idempotency_key: "cmd interrupt",
        payload: {},
      }),
    ).toThrow();
  });
});

describe("runCommandClaimOwnerSchema", () => {
  it("accepts an executor token", () => {
    expect(runCommandClaimOwnerSchema.parse("engine_01:worker")).toBe(
      "engine_01:worker",
    );
  });

  it("rejects an owner that is prose instead of a token", () => {
    expect(() => runCommandClaimOwnerSchema.parse("owner primary")).toThrow();
  });

  it("rejects an owner longer than the stored limit", () => {
    expect(() => runCommandClaimOwnerSchema.parse("a".repeat(300))).toThrow();
  });

  it("rejects a secret-shaped owner", () => {
    expect(() =>
      runCommandClaimOwnerSchema.parse("sk-abcdefghijklmnopqrstuvwx"),
    ).toThrow();
  });
});

describe("runCommandSchema", () => {
  it("accepts a claimed command whose owner uses the shared owner rule", () => {
    expect(
      runCommandSchema.parse(
        command({
          state: "claimed",
          claimed_at: CREATED_AT,
          claimed_by: OWNER,
        }),
      ),
    ).toMatchObject({ state: "claimed", claimed_by: OWNER });
  });

  it("accepts an applied command with claim and apply timestamps", () => {
    expect(
      runCommandSchema.parse(
        command({
          state: "applied",
          claimed_at: CREATED_AT,
          claimed_by: OWNER,
          applied_at: CREATED_AT,
          updated_at: CREATED_AT,
        }),
      ),
    ).toMatchObject({ state: "applied" });
  });

  it("accepts an expired command as an explicit unknown outcome", () => {
    expect(
      runCommandSchema.parse(
        command({
          state: "expired",
          claimed_at: CREATED_AT,
          claimed_by: OWNER,
          expired_at: CREATED_AT,
          error_code: "COMMAND_LEASE_EXPIRED",
        }),
      ),
    ).toMatchObject({ state: "expired" });
  });

  it("rejects an applied command without a claim timestamp", () => {
    expect(() =>
      runCommandSchema.parse(
        command({ state: "applied", applied_at: CREATED_AT }),
      ),
    ).toThrow();
  });

  it("rejects a claimed command without a claim owner", () => {
    expect(() =>
      runCommandSchema.parse(
        command({ state: "claimed", claimed_at: CREATED_AT }),
      ),
    ).toThrow();
  });

  it("rejects an accepted command that carries a claim timestamp", () => {
    expect(() =>
      runCommandSchema.parse(command({ claimed_at: CREATED_AT })),
    ).toThrow();
  });

  it("rejects a rejected command without an error code", () => {
    expect(() =>
      runCommandSchema.parse(
        command({
          state: "rejected",
          claimed_at: CREATED_AT,
          claimed_by: OWNER,
          rejected_at: CREATED_AT,
        }),
      ),
    ).toThrow();
  });

  it("rejects a rejected command without a claim timestamp", () => {
    expect(() =>
      runCommandSchema.parse(
        command({
          state: "rejected",
          claimed_by: OWNER,
          rejected_at: CREATED_AT,
          error_code: "PROVIDER_REJECTED",
        }),
      ),
    ).toThrow();
  });

  it("rejects an expired command with the wrong failure code", () => {
    expect(() =>
      runCommandSchema.parse(
        command({
          state: "expired",
          claimed_at: CREATED_AT,
          claimed_by: OWNER,
          expired_at: CREATED_AT,
          error_code: "PROVIDER_REJECTED",
        }),
      ),
    ).toThrow();
  });

  it("accepts an abandoned command as a known non-delivery", () => {
    expect(
      runCommandSchema.parse(
        command({
          state: "abandoned",
          abandoned_at: CREATED_AT,
          error_code: "RUN_TERMINAL",
        }),
      ),
    ).toMatchObject({ state: "abandoned" });
  });

  it("rejects an abandoned command without an abandonment timestamp", () => {
    expect(() =>
      runCommandSchema.parse(
        command({ state: "abandoned", error_code: "RUN_TERMINAL" }),
      ),
    ).toThrow();
  });

  it("rejects an abandoned command with the wrong failure code", () => {
    expect(() =>
      runCommandSchema.parse(
        command({
          state: "abandoned",
          abandoned_at: CREATED_AT,
          error_code: "PROVIDER_REJECTED",
        }),
      ),
    ).toThrow();
  });

  it("rejects an abandoned command that carries a claim owner", () => {
    expect(() =>
      runCommandSchema.parse(
        command({
          state: "abandoned",
          abandoned_at: CREATED_AT,
          claimed_by: OWNER,
          error_code: "RUN_TERMINAL",
        }),
      ),
    ).toThrow();
  });

  it("rejects an error code that is not UPPER_SNAKE", () => {
    expect(() =>
      runCommandSchema.parse(
        command({
          state: "rejected",
          claimed_at: CREATED_AT,
          claimed_by: OWNER,
          rejected_at: CREATED_AT,
          error_code: "provider rejected",
        }),
      ),
    ).toThrow();
  });
});
