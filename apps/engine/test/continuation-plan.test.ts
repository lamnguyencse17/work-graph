import { describe, expect, it } from "vitest";
import type { Run } from "@work-graph/contracts";
import { CONTINUATION_LIMIT, planContinuation } from "../src/runs/continuation";
import * as ids from "./support/ids";

const CAPABILITIES = {
  transport: "oneshot_stream_json",
  protocol_version: "1",
  source_liveness: "unverified",
  session_identity: true,
  exact_resume: false,
  resume_fallback: "none",
  steering: false,
  interrupt: true,
  permission_prompts: false,
  question_prompts: false,
  plan_dialogs: false,
  elicitation: false,
  usage: true,
  cost: false,
  context_window: null,
  structured_activity: true,
  access_modes: ["read_only"],
} as Run["provider_capabilities"];

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 1,
    node_id: "n_1",
    platform: "hermes",
    model: "model-a",
    executor_profile_id: "p_1",
    policy_version: 4,
    provider_session_id: null,
    provider_version: "1.2.3",
    provider_profile: "hermes",
    provider_name: "hermes",
    provider_capabilities: CAPABILITIES,
    ...overrides,
  } as Run;
}

describe("planContinuation", () => {
  it("resumes in place when the adapter can resume exactly", () => {
    const plan = planContinuation({
      run: run({
        provider_session_id: "s_1",
        provider_capabilities: { ...CAPABILITIES, exact_resume: true },
      }),
      chain: [],
    });

    expect(plan).toEqual({ kind: "resume" });
  });

  it("continues rather than resuming a session with no recorded identity", () => {
    // The adapter refuses a resume whose profile, provider, or version it cannot
    // compare, and that refusal is non-retriable: planning a resume from the id
    // alone burns the run's single continuation on a call that cannot succeed.
    const plan = planContinuation({
      run: run({
        provider_session_id: "s_1",
        provider_version: undefined,
        provider_capabilities: { ...CAPABILITIES, exact_resume: true },
      }),
      chain: [],
    });

    expect(plan.kind).toBe("continue");
  });

  it("continues in a new run when there is no live session", () => {
    const plan = planContinuation({ run: run(), chain: [] });

    expect(plan).toMatchObject({
      kind: "continue",
      continuation_of_run_id: 1,
      chain_length: 1,
      snapshot: {
        node_id: "n_1",
        platform: "hermes",
        model: "model-a",
        executor_profile_id: "p_1",
        policy_version: 4,
        provider_session_id: null,
        provider_version: "1.2.3",
      },
    });
  });

  it("continues when a session exists but exact resume is unavailable", () => {
    const plan = planContinuation({
      run: run({ provider_session_id: "s_1" }),
      chain: [],
    });

    expect(plan).toMatchObject({ kind: "continue" });
  });

  it("copies the adapter identity so the continuation records what ran it", () => {
    const plan = planContinuation({ run: run(), chain: [] });

    expect(plan).toMatchObject({
      kind: "continue",
      snapshot: {
        provider_version: "1.2.3",
        provider_profile: "hermes",
        provider_name: "hermes",
        provider_capabilities: CAPABILITIES,
      },
    });
  });

  it("refuses when this run already has a continuation", () => {
    // Depth is not the only way to exceed the bound: one expired dialog could
    // otherwise start several runs that each see an empty chain.
    expect(
      planContinuation({
        run: run(),
        chain: [],
        children: [run({ id: ids.runId(2) })],
      }),
    ).toEqual({ kind: "refused", code: "CONTINUATION_ALREADY_STARTED" });
  });

  it("refuses a chain that has reached the continuation bound", () => {
    const chain = Array.from({ length: CONTINUATION_LIMIT }, (_, index) =>
      run({ id: ids.runId(index + 2) }),
    );

    expect(planContinuation({ run: run(), chain })).toEqual({
      kind: "refused",
      code: "CONTINUATION_LIMIT_REACHED",
    });
  });

  it("still resumes past the bound when the adapter can resume", () => {
    // The bound limits new sessions, not the ability to continue the one that
    // already exists.
    const chain = Array.from({ length: CONTINUATION_LIMIT }, (_, index) =>
      run({ id: ids.runId(index + 2) }),
    );

    expect(
      planContinuation({
        run: run({
          provider_session_id: "s_1",
          provider_capabilities: { ...CAPABILITIES, exact_resume: true },
        }),
        chain,
      }),
    ).toEqual({ kind: "resume" });
  });
});
