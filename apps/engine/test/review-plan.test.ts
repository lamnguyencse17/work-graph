import { describe, expect, it } from "vitest";
import type {
  Column,
  ProviderProfile,
  Run,
  WorkNode,
} from "@work-graph/contracts";
import { planReviewRun } from "../src/runs/review";

/**
 * The planner only reads a handful of fields off each aggregate; the deep
 * contract shapes are exercised by the contract suites, so these fixtures are
 * deliberately narrow and typed at the boundary.
 */
function workerRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 1,
    node_id: "n_work",
    role: "worker",
    status: "completed",
    platform: "hermes",
    model: "deepseek-v4.1-flash",
    executor_profile_id: "p_exec",
    policy_version: 2,
    ...overrides,
  } as Run;
}

function node(overrides: Record<string, unknown> = {}): WorkNode {
  return {
    id: "n_work",
    board_id: "b_1",
    executor_profile_id: "p_exec",
    reviewer_profile_id: "p_review",
    ...overrides,
  } as unknown as WorkNode;
}

function column(overrides: Record<string, unknown> = {}): Column {
  return {
    id: "c_1",
    board_id: "b_1",
    policy_version: 3,
    default_executor_profile_id: "p_exec",
    default_reviewer_profile_id: null,
    ...overrides,
  } as unknown as Column;
}

function profile(
  id: string,
  overrides: Record<string, unknown> = {},
): ProviderProfile {
  return {
    id,
    platform: "hermes",
    models: [{ id: "deepseek-v4.1-flash" }, { id: "other-model" }],
    role_defaults: {
      worker: "deepseek-v4.1-flash",
      reviewer: "other-model",
      orchestrator: "deepseek-v4.1-flash",
    },
    ...overrides,
  } as unknown as ProviderProfile;
}

describe("planReviewRun", () => {
  it("plans a review run on a distinct reviewer profile", () => {
    const plan = planReviewRun({
      run: workerRun(),
      node: node(),
      column: column(),
      profiles: [profile("p_exec"), profile("p_review")],
    });

    expect(plan).toEqual({
      kind: "review",
      input: {
        node_id: "n_work",
        platform: "hermes",
        model: "other-model",
        executor_profile_id: "p_review",
        // The reviewed run's policy, not the column's current version.
        policy_version: 2,
        reviewed_run_id: 1,
      },
    });
  });

  it("refuses a reviewer that resolves to the executor profile", () => {
    const plan = planReviewRun({
      run: workerRun(),
      node: node({ reviewer_profile_id: "p_exec" }),
      column: column(),
      profiles: [profile("p_exec")],
    });

    expect(plan).toMatchObject({
      kind: "refused",
      code: "REVIEWER_NOT_SEPARATE",
    });
  });

  it("refuses a distinct profile that would run the same model", () => {
    const plan = planReviewRun({
      run: workerRun(),
      node: node(),
      column: column(),
      profiles: [
        profile("p_exec"),
        profile("p_review", {
          role_defaults: {
            worker: "deepseek-v4.1-flash",
            reviewer: "deepseek-v4.1-flash",
            orchestrator: "deepseek-v4.1-flash",
          },
        }),
      ],
    });

    expect(plan).toMatchObject({
      kind: "refused",
      code: "REVIEWER_NOT_SEPARATE",
    });
  });

  it("plans nothing when the node has no reviewer configured", () => {
    const plan = planReviewRun({
      run: workerRun(),
      node: node({ reviewer_profile_id: null }),
      column: column(),
      profiles: [profile("p_exec")],
    });

    expect(plan).toEqual({ kind: "none" });
  });

  it("plans nothing for a run that has not completed, or is itself a review", () => {
    for (const run of [
      workerRun({ status: "running" }),
      workerRun({ role: "reviewer" }),
    ]) {
      expect(
        planReviewRun({
          run,
          node: node(),
          column: column(),
          profiles: [profile("p_exec"), profile("p_review")],
        }),
      ).toEqual({ kind: "none" });
    }
  });

  it("refuses a reviewer profile that does not exist", () => {
    const plan = planReviewRun({
      run: workerRun(),
      node: node(),
      column: column(),
      profiles: [profile("p_exec")],
    });

    expect(plan).toMatchObject({
      kind: "refused",
      code: "REVIEWER_UNRESOLVED",
    });
  });
});
