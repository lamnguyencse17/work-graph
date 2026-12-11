import { describe, expect, it } from "vitest";
import { columnSchema, type Column } from "@work-graph/contracts";
import { isTransitionAllowed, validatePolicyShape } from "../src/column-policy";
import { createDefaultColumns } from "../src/default-columns";

const DEFAULT_NAMES = [
  "Triage",
  "Todo",
  "Ready",
  "Running",
  "Waiting on Input",
  "Blocked",
  "Review",
  "Done",
  "Archived",
];

const DEFAULT_STATES = [
  "triage",
  "todo",
  "ready",
  "running",
  "waiting_on_input",
  "blocked",
  "review",
  "done",
  "archived",
];

function findColumn(columns: Column[], workflowState: string): Column {
  const column = columns.find(
    (candidate) => candidate.workflow_state === workflowState,
  );

  if (column === undefined) {
    throw new Error(`Missing default column for ${workflowState}`);
  }

  return column;
}

describe("createDefaultColumns", () => {
  it("creates the canonical columns in contract order", () => {
    const columns = createDefaultColumns("b_01");

    expect(columns.map((column) => column.name)).toEqual(DEFAULT_NAMES);
    expect(columns.map((column) => column.workflow_state)).toEqual(
      DEFAULT_STATES,
    );
    expect(columns.map((column) => column.order)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8,
    ]);
  });

  it("derives stable unique ids from the board and workflow state", () => {
    const columns = createDefaultColumns("b_01");

    expect(columns.map((column) => column.id)).toEqual([
      "c_b_01_triage",
      "c_b_01_todo",
      "c_b_01_ready",
      "c_b_01_running",
      "c_b_01_waiting_on_input",
      "c_b_01_blocked",
      "c_b_01_review",
      "c_b_01_done",
      "c_b_01_archived",
    ]);
    expect(new Set(columns.map((column) => column.id)).size).toBe(
      columns.length,
    );
  });

  it("assigns the requested board and default policy version", () => {
    const columns = createDefaultColumns("b_custom");

    expect(columns.every((column) => column.board_id === "b_custom")).toBe(
      true,
    );
    expect(columns.every((column) => column.policy_version === 1)).toBe(true);
  });

  it("applies an explicit policy version to every column", () => {
    const columns = createDefaultColumns("b_01", 7);

    expect(columns.map((column) => column.policy_version)).toEqual(
      Array.from({ length: 9 }, () => 7),
    );
  });

  it("returns equal but independent templates for repeated calls", () => {
    const first = createDefaultColumns("b_01");
    const second = createDefaultColumns("b_01");

    expect(first).toEqual(second);
    first[0]?.policy.allowed_to.push("mutated");
    first[0]?.retry_policy.allowed_platforms.push("hermes");

    expect(second).toEqual(createDefaultColumns("b_01"));
    expect(second[0]?.policy.allowed_to).not.toContain("mutated");
    expect(second[0]?.retry_policy.allowed_platforms).toEqual([]);
  });

  it("produces columns accepted by the shared contract", () => {
    for (const column of createDefaultColumns("b_01")) {
      expect(columnSchema.safeParse(column).success).toBe(true);
    }
  });

  it("produces policies without shape issues", () => {
    for (const column of createDefaultColumns("b_01")) {
      expect(validatePolicyShape(column)).toEqual([]);
    }
  });

  it("gives every column a description and actionable guide", () => {
    for (const column of createDefaultColumns("b_01")) {
      expect(column.description.length).toBeGreaterThan(0);
      expect(column.guide_markdown.length).toBeGreaterThan(0);
    }
  });

  it("allows Ready to enter ready for graph readiness checks", () => {
    const ready = findColumn(createDefaultColumns("b_01"), "ready");

    expect(ready.policy.allowed_to).toContain("ready");
  });

  it("marks Done as satisfying and permits it as a target", () => {
    const done = findColumn(createDefaultColumns("b_01"), "done");

    expect(done.policy.satisfying_states).toContain("done");
    expect(done.policy.allowed_to).toContain("done");
  });

  it.each([
    ["triage", "todo"],
    ["todo", "ready"],
    ["ready", "running"],
    ["running", "waiting_on_input"],
    ["waiting_on_input", "running"],
    ["running", "blocked"],
    ["blocked", "running"],
    ["running", "review"],
    ["review", "done"],
    ["done", "archived"],
    ["archived", "triage"],
  ])("allows the default transition from %s to %s", (fromState, toState) => {
    const columns = createDefaultColumns("b_01");
    const source = findColumn(columns, fromState);

    expect(isTransitionAllowed(source, fromState, toState)).toBe(true);
  });

  it("requires separate review evidence before Done", () => {
    const review = findColumn(createDefaultColumns("b_01"), "review");

    expect(review.policy.approval_policy).toBe("reviewer_required");
    expect(review.policy.required_artifacts).toEqual([
      "diff_summary",
      "test_result",
    ]);
    expect(review.policy.required_checks).toEqual(["unit", "typecheck"]);
  });

  it("requires human approval for direct completion", () => {
    const done = findColumn(createDefaultColumns("b_01"), "done");

    expect(done.policy.approval_policy).toBe("human_required");
  });

  it("uses bounded visible retry defaults without automatic retries", () => {
    for (const column of createDefaultColumns("b_01")) {
      expect(column.retry_policy.max_attempts).toBe(2);
      expect(column.retry_policy.auto_retry).toBe(false);
      expect(column.retry_policy.allowed_platforms).toEqual([]);
      expect(column.retry_policy.allowed_models).toEqual([]);
      expect(column.retry_policy.non_retriable_reasons).toEqual([]);
    }
  });
});
