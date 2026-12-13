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
    expectTypeOf<Platform>().toEqualTypeOf<"hermes" | "claude">();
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
