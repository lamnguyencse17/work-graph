import { describe, expect, expectTypeOf, it } from "vitest";
import * as contracts from "../src/index";
import type {
  Column,
  Edge,
  Event,
  Interaction,
  NodeId,
  WorkNode,
  Platform,
  ProviderProfile,
  Run,
  TransitionProposal,
} from "../src/index";

const schemaNames: readonly (keyof typeof contracts)[] = [
  "platformSchema",
  "retryPolicySchema",
  "edgeTypeSchema",
  "edgeSchema",
  "columnPolicySchema",
  "columnSchema",
  "runSchema",
  "eventSchema",
  "interactionSchema",
  "providerProfileSchema",
  "transitionProposalSchema",
];

describe("contracts index", () => {
  it("exports every contract schema", () => {
    for (const name of schemaNames) {
      expect(contracts[name]).toBeDefined();
    }
  });

  it("exports concrete inferred types for every contract", () => {
    expectTypeOf<Platform>().toEqualTypeOf<"hermes" | "claude" | "openai">();
    expectTypeOf<WorkNode["id"]>().toEqualTypeOf<NodeId>();
    expectTypeOf<Edge["type"]>().toEqualTypeOf<
      "blocks" | "decomposes" | "informs" | "follows" | "relates"
    >();
    expectTypeOf<Column["policy_version"]>().toEqualTypeOf<number>();
    expectTypeOf<Run["policy_version"]>().toEqualTypeOf<number>();
    expectTypeOf<Event["actor_id"]>().toEqualTypeOf<string>();
    expectTypeOf<Interaction["status"]>().toEqualTypeOf<
      | "waiting"
      | "answered"
      | "approved"
      | "rejected"
      | "expired"
      | "cancelled"
      | "stale"
    >();
    expectTypeOf<ProviderProfile["tool_permissions"]>().not.toBeAny();
    expectTypeOf<TransitionProposal["run_id"]>().toEqualTypeOf<number>();
  });
});

describe("the reviewer separation rule", () => {
  /** The rule as a caller sees it: a custom issue, or nothing at all. */
  function issuesFor(executor: string | null, reviewer: string | null) {
    type Issue = { code: "custom"; message: string; path: (string | number)[] };
    const issues: Issue[] = [];
    const ctx = {
      addIssue: (issue: Issue) => {
        issues.push(issue);
      },
      path: [] as (string | number)[],
    };
    contracts.addReviewerSeparationIssue(
      ctx as never,
      executor,
      reviewer,
      ["reviewer_id"],
      "the reviewer has to differ from the executor",
    );
    return issues;
  }

  it("reports a reviewer that is the executor", () => {
    const issues = issuesFor("platform:hermes", "platform:hermes");
    expect(issues).toHaveLength(1);
    expect(issues[0]).toMatchObject({
      code: "custom",
      path: ["reviewer_id"],
      message: "the reviewer has to differ from the executor",
    });
  });

  it("stays silent when either side is unknown", () => {
    // A pair nobody has chosen yet cannot be a separation failure, and reporting
    // one would refuse a profile before the person picks anything.
    expect(issuesFor(null, "platform:hermes")).toEqual([]);
    expect(issuesFor("platform:hermes", null)).toEqual([]);
  });

  it("stays silent when the two differ", () => {
    expect(issuesFor("platform:hermes", "platform:claude")).toEqual([]);
  });
});

describe("the retry policy defaults", () => {
  it("starts with automatic retry off and a bounded attempt count", () => {
    // Opt-in is the contract: a board that retried on its own would spend provider
    // turns nobody asked for, so every default here is the quiet one.
    const policy = contracts.retryPolicySchema.parse({});

    expect(policy).toMatchObject({
      max_attempts: 2,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: [],
      allowed_models: [],
      non_retriable_reasons: [],
    });
  });

  it("refuses a negative attempt count", () => {
    expect(
      contracts.retryPolicySchema.safeParse({ max_attempts: -1 }).success,
    ).toBe(false);
  });
});

describe("the module schemas with no file of their own", () => {
  it("accepts the two artifact states and nothing else", () => {
    expect(contracts.artifactStatusSchema.options).toEqual([
      "available",
      "unavailable",
    ]);
    expect(contracts.artifactStatusSchema.safeParse("missing").success).toBe(
      false,
    );
  });

  it("bounds a question attachment by count and media type", () => {
    expect(contracts.QUESTION_ATTACHMENT_LIMIT).toBe(4);
    expect(contracts.QUESTION_ATTACHMENT_BYTES).toBe(6 * 1024 * 1024);
    expect(
      contracts.questionAttachmentMediaTypeSchema.safeParse("image/png")
        .success,
    ).toBe(true);
    expect(
      contracts.questionAttachmentMediaTypeSchema.safeParse("application/pdf")
        .success,
    ).toBe(false);
  });
});
