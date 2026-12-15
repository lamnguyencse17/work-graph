import { describe, expect, it } from "vitest";
import type {
  ApprovalCondition,
  ApprovalOperator,
  Column,
  ColumnPolicy,
  JsonValue,
  RetryPolicy,
} from "@work-graph/contracts";
import {
  approvalRequired,
  evaluateApprovalCondition,
  evaluateCriteria,
  isTransitionAllowed,
  isWipLimitReached,
  validatePolicyShape,
} from "../src/column-policy";
import * as ids from "./support/ids";

const RETRY_POLICY: RetryPolicy = {
  max_attempts: 2,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
};

function makeColumn(policy: Partial<ColumnPolicy> = {}): Column {
  return {
    id: "c_ready",
    board_id: ids.boardId("b_01"),
    name: "Ready",
    description: "",
    guide_markdown: "Wait until the work is ready to start.",
    order: 2,
    color_token: null,
    icon: null,
    workflow_state: "ready",
    policy: {
      allowed_from: ["todo"],
      allowed_to: ["running"],
      entry_criteria: [],
      exit_criteria: [],
      required_artifacts: [],
      required_checks: [],
      satisfying_states: [],
      approval_policy: "none",
      approval_condition: null,
      executor_override: null,
      advance_on_complete: null,
      wip_limit: null,
      runtime_controlled: false,
      allow_decompose: false,
      allow_browser: null,
      allow_skills: null,
      allowed_skills: [],
      workspace_mode: "shared",
      ...policy,
    },
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    retry_policy: RETRY_POLICY,
    policy_version: 1,
  };
}

function makeCondition(
  operator: ApprovalOperator,
  value: JsonValue,
  fact = "value",
): ApprovalCondition {
  return { fact, operator, value };
}

const OPERATORS: ApprovalOperator[] = [
  "eq",
  "neq",
  "gt",
  "gte",
  "lt",
  "lte",
  "in",
  "not_in",
];

describe("isTransitionAllowed", () => {
  it("allows a target state when the source is permitted", () => {
    const column = makeColumn();

    expect(isTransitionAllowed(column, "todo", "running")).toBe(true);
  });

  it("treats an empty allowed_from list as unrestricted", () => {
    const column = makeColumn({ allowed_from: [] });

    expect(isTransitionAllowed(column, "blocked", "running")).toBe(true);
  });

  it("rejects a source outside allowed_from", () => {
    const column = makeColumn();

    expect(isTransitionAllowed(column, "triage", "running")).toBe(false);
  });

  it("rejects a target outside allowed_to even when the source is permitted", () => {
    const column = makeColumn();

    expect(isTransitionAllowed(column, "todo", "review")).toBe(false);
  });

  it("rejects every target when allowed_to is empty", () => {
    const column = makeColumn({ allowed_to: [] });

    expect(isTransitionAllowed(column, "todo", "running")).toBe(false);
  });
});

describe("evaluateCriteria", () => {
  it("satisfies an empty criteria list", () => {
    expect(evaluateCriteria([], new Map())).toEqual({
      satisfied: true,
      missing: [],
    });
  });

  it("accepts truthy primitives and non-empty containers", () => {
    const facts = new Map<string, JsonValue>([
      ["enabled", true],
      ["attempts", 2],
      ["label", "ready"],
      ["items", [0]],
      ["context", { value: false }],
    ]);

    expect(
      evaluateCriteria(
        ["enabled", "attempts", "label", "items", "context"],
        facts,
      ),
    ).toEqual({ satisfied: true, missing: [] });
  });

  it.each([
    { label: "false", value: false },
    { label: "zero", value: 0 },
    { label: "an empty string", value: "" },
    { label: "an empty array", value: [] },
    { label: "an empty object", value: {} },
    { label: "null", value: null },
  ])("reports a criterion whose fact is $label", ({ value }) => {
    const facts = new Map<string, JsonValue>([["criterion", value]]);

    expect(evaluateCriteria(["criterion"], facts)).toEqual({
      satisfied: false,
      missing: ["criterion"],
    });
  });

  it("reports an absent fact as missing", () => {
    expect(evaluateCriteria(["approval"], new Map())).toEqual({
      satisfied: false,
      missing: ["approval"],
    });
  });

  it("returns only unsatisfied criteria in their original order", () => {
    const facts = new Map<string, JsonValue>([
      ["first", false],
      ["second", true],
      ["fourth", ""],
    ]);

    expect(
      evaluateCriteria(["first", "second", "third", "fourth"], facts),
    ).toEqual({
      satisfied: false,
      missing: ["first", "third", "fourth"],
    });
  });
});

describe("evaluateApprovalCondition", () => {
  it("matches equal primitive values", () => {
    const facts = new Map<string, JsonValue>([["value", "high"]]);

    expect(evaluateApprovalCondition(makeCondition("eq", "high"), facts)).toBe(
      true,
    );
    expect(evaluateApprovalCondition(makeCondition("eq", "low"), facts)).toBe(
      false,
    );
  });

  it("matches unequal primitive values", () => {
    const facts = new Map<string, JsonValue>([["value", 2]]);

    expect(evaluateApprovalCondition(makeCondition("neq", 3), facts)).toBe(
      true,
    );
    expect(evaluateApprovalCondition(makeCondition("neq", 2), facts)).toBe(
      false,
    );
  });

  it("compares JSON arrays and objects structurally", () => {
    const facts = new Map<string, JsonValue>([
      ["value", { levels: [1, 2], approved: true }],
    ]);

    expect(
      evaluateApprovalCondition(
        makeCondition("eq", { approved: true, levels: [1, 2] }),
        facts,
      ),
    ).toBe(true);
  });

  it("does not coerce values for equality", () => {
    const facts = new Map<string, JsonValue>([["value", "2"]]);

    expect(evaluateApprovalCondition(makeCondition("eq", 2), facts)).toBe(
      false,
    );
    expect(evaluateApprovalCondition(makeCondition("neq", 2), facts)).toBe(
      true,
    );
  });

  it.each([
    { operator: "gt", boundary: 2, expected: false },
    { operator: "gt", boundary: 1, expected: true },
    { operator: "gte", boundary: 2, expected: true },
    { operator: "gte", boundary: 3, expected: false },
    { operator: "lt", boundary: 3, expected: true },
    { operator: "lt", boundary: 2, expected: false },
    { operator: "lte", boundary: 2, expected: true },
    { operator: "lte", boundary: 1, expected: false },
  ] as const)(
    "evaluates $operator against numeric boundary $boundary as $expected",
    ({ operator, boundary, expected }) => {
      const facts = new Map<string, JsonValue>([["value", 2]]);

      expect(
        evaluateApprovalCondition(makeCondition(operator, boundary), facts),
      ).toBe(expected);
    },
  );

  it("compares strings without mixing them with numbers", () => {
    const facts = new Map<string, JsonValue>([["value", "beta"]]);

    expect(evaluateApprovalCondition(makeCondition("gt", "alpha"), facts)).toBe(
      true,
    );
    expect(evaluateApprovalCondition(makeCondition("lt", 3), facts)).toBe(
      false,
    );
  });

  it.each(["gt", "gte", "lt", "lte"] as const)(
    "rejects incompatible types for %s",
    (operator) => {
      const facts = new Map<string, JsonValue>([["value", true]]);

      expect(evaluateApprovalCondition(makeCondition(operator, 1), facts)).toBe(
        false,
      );
    },
  );

  it("supports in and not_in membership", () => {
    const facts = new Map<string, JsonValue>([["value", "high"]]);

    expect(
      evaluateApprovalCondition(
        makeCondition("in", ["high", "critical"]),
        facts,
      ),
    ).toBe(true);
    expect(
      evaluateApprovalCondition(makeCondition("not_in", ["low"]), facts),
    ).toBe(true);
    expect(
      evaluateApprovalCondition(
        makeCondition("not_in", ["high", "critical"]),
        facts,
      ),
    ).toBe(false);
  });

  it("uses structural equality for membership", () => {
    const facts = new Map<string, JsonValue>([["value", { level: 2 }]]);

    expect(
      evaluateApprovalCondition(
        makeCondition("in", [{ level: 1 }, { level: 2 }]),
        facts,
      ),
    ).toBe(true);
  });

  it.each(["in", "not_in"] as const)(
    "rejects a non-array membership value for %s",
    (operator) => {
      const facts = new Map<string, JsonValue>([["value", "high"]]);

      expect(
        evaluateApprovalCondition(makeCondition(operator, "high"), facts),
      ).toBe(false);
    },
  );

  it.each(OPERATORS)(
    "fails closed when the fact for %s is absent",
    (operator) => {
      const value = operator === "in" || operator === "not_in" ? [] : 1;

      expect(
        evaluateApprovalCondition(makeCondition(operator, value), new Map()),
      ).toBe(false);
    },
  );
});

describe("isWipLimitReached", () => {
  it("returns false when the column has no WIP limit", () => {
    expect(isWipLimitReached(makeColumn(), 100)).toBe(false);
  });

  it("returns false below the limit", () => {
    expect(isWipLimitReached(makeColumn({ wip_limit: 3 }), 2)).toBe(false);
  });

  it("returns true at the limit", () => {
    expect(isWipLimitReached(makeColumn({ wip_limit: 3 }), 3)).toBe(true);
  });

  it("returns true above the limit", () => {
    expect(isWipLimitReached(makeColumn({ wip_limit: 3 }), 4)).toBe(true);
  });
});

describe("approvalRequired", () => {
  it("does not require approval for none", () => {
    expect(approvalRequired(makeColumn(), new Map())).toBe(false);
  });

  it("requires human approval for human_required", () => {
    const column = makeColumn({ approval_policy: "human_required" });

    expect(approvalRequired(column, new Map())).toBe(true);
  });

  it("requires reviewer approval for reviewer_required", () => {
    const column = makeColumn({ approval_policy: "reviewer_required" });

    expect(approvalRequired(column, new Map())).toBe(true);
  });

  it("requires approval when a conditional fact matches", () => {
    const column = makeColumn({
      approval_policy: "conditional",
      approval_condition: makeCondition("gte", 3, "risk_level"),
    });
    const facts = new Map<string, JsonValue>([["risk_level", 3]]);

    expect(approvalRequired(column, facts)).toBe(true);
  });

  it("does not require approval when a conditional fact does not match", () => {
    const column = makeColumn({
      approval_policy: "conditional",
      approval_condition: makeCondition("gte", 3, "risk_level"),
    });
    const facts = new Map<string, JsonValue>([["risk_level", 2]]);

    expect(approvalRequired(column, facts)).toBe(false);
  });

  it("fails closed when a conditional policy has no condition", () => {
    const column = makeColumn({ approval_policy: "conditional" });

    expect(approvalRequired(column, new Map())).toBe(true);
  });
});

describe("validatePolicyShape", () => {
  it("returns no issues for a valid policy", () => {
    expect(validatePolicyShape(makeColumn())).toEqual([]);
  });

  it("reports a duplicate allowed_from state at its second occurrence", () => {
    const issues = validatePolicyShape(
      makeColumn({ allowed_from: ["todo", "todo"] }),
    );

    expect(issues).toEqual([
      {
        code: "duplicate_allowed_from",
        path: ["policy", "allowed_from", 1],
        message: 'allowed_from contains duplicate state "todo"',
      },
    ]);
  });

  it("reports a duplicate allowed_to state at its second occurrence", () => {
    const issues = validatePolicyShape(
      makeColumn({ allowed_to: ["running", "running"] }),
    );

    expect(issues).toEqual([
      {
        code: "duplicate_allowed_to",
        path: ["policy", "allowed_to", 1],
        message: 'allowed_to contains duplicate state "running"',
      },
    ]);
  });

  it("reports a satisfying state that is not an allowed target", () => {
    const issues = validatePolicyShape(
      makeColumn({ satisfying_states: ["done"] }),
    );

    expect(issues).toEqual([
      {
        code: "satisfying_state_not_allowed",
        path: ["policy", "satisfying_states", 0],
        message: 'satisfying state "done" must appear in allowed_to',
      },
    ]);
  });

  it("accepts a satisfying state present in allowed_to", () => {
    const column = makeColumn({
      allowed_to: ["running", "done"],
      satisfying_states: ["done"],
    });

    expect(validatePolicyShape(column)).toEqual([]);
  });

  it("reports each missing satisfying state once in policy order", () => {
    const issues = validatePolicyShape(
      makeColumn({ satisfying_states: ["done", "archived", "done"] }),
    );

    expect(issues.map((issue) => issue.code)).toEqual([
      "satisfying_state_not_allowed",
      "satisfying_state_not_allowed",
    ]);
    expect(issues.map((issue) => issue.path)).toEqual([
      ["policy", "satisfying_states", 0],
      ["policy", "satisfying_states", 1],
    ]);
  });

  it.each([0, -1, 1.5])("rejects invalid WIP limit %s", (wipLimit) => {
    const issues = validatePolicyShape(makeColumn({ wip_limit: wipLimit }));

    expect(issues).toEqual([
      {
        code: "invalid_wip_limit",
        path: ["policy", "wip_limit"],
        message: "wip_limit must be a positive integer or null",
      },
    ]);
  });

  it("accepts a WIP limit on a runtime-controlled column", () => {
    const column = makeColumn({ wip_limit: 3, runtime_controlled: true });

    expect(validatePolicyShape(column)).toEqual([]);
  });
});
