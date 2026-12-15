import type {
  ApprovalCondition,
  Column,
  JsonValue,
} from "@work-graph/contracts";

export interface CriteriaEvaluation {
  satisfied: boolean;
  missing: string[];
}

export type PolicyShapeIssueCode =
  | "duplicate_allowed_from"
  | "duplicate_allowed_to"
  | "satisfying_state_not_allowed"
  | "invalid_wip_limit";

export interface PolicyShapeIssue {
  code: PolicyShapeIssueCode;
  path: (string | number)[];
  message: string;
}

/** The supplied column governs the source state and its permitted targets. */
export function isTransitionAllowed(
  column: Column,
  fromState: string,
  toState: string,
): boolean {
  const { allowed_from: allowedFrom, allowed_to: allowedTo } = column.policy;

  return (
    allowedTo.includes(toState) &&
    (allowedFrom.length === 0 || allowedFrom.includes(fromState))
  );
}

function isNonEmptyFact(value: JsonValue): boolean {
  if (value === null) {
    return false;
  }

  switch (typeof value) {
    case "boolean":
      return value;
    case "number":
      return value !== 0 && !Number.isNaN(value);
    case "string":
      return value.length > 0;
    case "object":
      return Array.isArray(value)
        ? value.length > 0
        : Object.keys(value).length > 0;
    // Not a `JsonValue`, but `typeof` admits them: absent stays empty and a
    // present value of any other kind counts as a fact.
    case "undefined":
      return false;
    case "bigint":
    case "function":
    case "symbol":
      return true;
  }
}

/** Criteria name facts. Missing, falsy, and empty-container facts fail closed. */
export function evaluateCriteria(
  criteria: readonly string[],
  facts: ReadonlyMap<string, JsonValue>,
): CriteriaEvaluation {
  const missing = criteria.filter((criterion) => {
    if (!facts.has(criterion)) {
      return true;
    }

    const value = facts.get(criterion);

    return value === undefined || !isNonEmptyFact(value);
  });

  return { satisfied: missing.length === 0, missing };
}

function isJsonRecord(value: JsonValue): value is { [key: string]: JsonValue } {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** JSON equality is structural and never coerces between primitive types. */
function jsonValuesEqual(left: JsonValue, right: JsonValue): boolean {
  if (left === right) {
    return true;
  }

  if (Array.isArray(left) || Array.isArray(right)) {
    return (
      Array.isArray(left) &&
      Array.isArray(right) &&
      left.length === right.length &&
      left.every((value, index) => {
        const other = right[index];

        return other !== undefined && jsonValuesEqual(value, other);
      })
    );
  }

  if (!isJsonRecord(left) || !isJsonRecord(right)) {
    return false;
  }

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  return (
    leftKeys.length === rightKeys.length &&
    leftKeys.every(
      (key) =>
        Object.hasOwn(right, key) &&
        jsonValuesEqual(left[key] as JsonValue, right[key] as JsonValue),
    )
  );
}

function isOrderedValue(value: JsonValue): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

function evaluateOrderedComparison(
  actual: JsonValue,
  expected: JsonValue,
  operator: "gt" | "gte" | "lt" | "lte",
): boolean {
  if (!isOrderedValue(actual) || !isOrderedValue(expected)) {
    return false;
  }

  if (typeof actual !== typeof expected) {
    return false;
  }

  if (
    typeof actual === "number" &&
    (!Number.isFinite(actual) || !Number.isFinite(expected))
  ) {
    return false;
  }

  switch (operator) {
    case "gt":
      return actual > expected;
    case "gte":
      return actual >= expected;
    case "lt":
      return actual < expected;
    case "lte":
      return actual <= expected;
  }
}

/** Evaluate a structured condition without coercing facts or policy values. */
export function evaluateApprovalCondition(
  condition: ApprovalCondition,
  facts: ReadonlyMap<string, JsonValue>,
): boolean {
  if (!facts.has(condition.fact)) {
    return false;
  }

  const actual = facts.get(condition.fact);

  if (actual === undefined) {
    return false;
  }

  switch (condition.operator) {
    case "eq":
      return jsonValuesEqual(actual, condition.value);
    case "neq":
      return !jsonValuesEqual(actual, condition.value);
    case "gt":
    case "gte":
    case "lt":
    case "lte":
      return evaluateOrderedComparison(
        actual,
        condition.value,
        condition.operator,
      );
    case "in":
    case "not_in": {
      if (!Array.isArray(condition.value)) {
        return false;
      }

      const included = condition.value.some((candidate) =>
        jsonValuesEqual(actual, candidate),
      );

      return condition.operator === "in" ? included : !included;
    }
  }
}

export function isWipLimitReached(
  column: Column,
  currentCount: number,
): boolean {
  const limit = column.policy.wip_limit;

  return limit !== null && currentCount >= limit;
}

/** Conditional policies fail closed if their required condition is absent. */
export function approvalRequired(
  column: Column,
  facts: ReadonlyMap<string, JsonValue>,
): boolean {
  switch (column.policy.approval_policy) {
    case "none":
      return false;
    case "human_required":
    case "reviewer_required":
      return true;
    case "conditional":
      return (
        column.policy.approval_condition === null ||
        evaluateApprovalCondition(column.policy.approval_condition, facts)
      );
  }
}

function collectDuplicateStateIssues(
  states: readonly string[],
  field: "allowed_from" | "allowed_to",
  code: PolicyShapeIssueCode,
): PolicyShapeIssue[] {
  const seen = new Set<string>();
  const issues: PolicyShapeIssue[] = [];

  states.forEach((state, index) => {
    if (seen.has(state)) {
      issues.push({
        code,
        path: ["policy", field, index],
        message: `${field} contains duplicate state "${state}"`,
      });
    }

    seen.add(state);
  });

  return issues;
}

/** Check relationships that the column's field-level schema cannot express. */
export function validatePolicyShape(column: Column): PolicyShapeIssue[] {
  const { policy } = column;
  const issues = [
    ...collectDuplicateStateIssues(
      policy.allowed_from,
      "allowed_from",
      "duplicate_allowed_from",
    ),
    ...collectDuplicateStateIssues(
      policy.allowed_to,
      "allowed_to",
      "duplicate_allowed_to",
    ),
  ];

  const allowedTargets = new Set(policy.allowed_to);
  const reportedSatisfyingStates = new Set<string>();

  policy.satisfying_states.forEach((state, index) => {
    if (!allowedTargets.has(state) && !reportedSatisfyingStates.has(state)) {
      issues.push({
        code: "satisfying_state_not_allowed",
        path: ["policy", "satisfying_states", index],
        message: `satisfying state "${state}" must appear in allowed_to`,
      });
      reportedSatisfyingStates.add(state);
    }
  });

  if (
    policy.wip_limit !== null &&
    (!Number.isInteger(policy.wip_limit) || policy.wip_limit <= 0)
  ) {
    issues.push({
      code: "invalid_wip_limit",
      path: ["policy", "wip_limit"],
      message: "wip_limit must be a positive integer or null",
    });
  }

  return issues;
}
