import { describe, expect, it } from "vitest";
import {
  HERMES_TIER2_CAPABILITIES,
  type HermesProfileSnapshot,
} from "../../src/providers/hermes/discovery";
import { HermesProvider } from "../../src/providers/hermes/provider";
import { CLAUDE_CAPABILITIES } from "../../src/providers/claude/discovery";
import { ClaudeProvider } from "../../src/providers/claude/provider";
import { providerTransportSchema } from "../../src/runtime/provider";

const PROFILE: HermesProfileSnapshot = {
  name: "default",
  version: "0.23.4",
  model: "runtime-model",
  provider: "provider-a",
  capabilities: HERMES_TIER2_CAPABILITIES,
};

function buildProvider(): HermesProvider {
  return new HermesProvider({
    binary: "unused",
    profile: PROFILE,
    toolsets: () => "file",
    maxTurns: 1,
    runBudgetSeconds: 5,
    rawRoot: "/unused",
    brief: () => "brief",
  });
}

/**
 * The conformance matrix in `docs/adapters/conformance.md` is only trustworthy
 * while a manifest cannot claim a capability the adapter has no seam for. These
 * assertions fail the moment a flag is flipped without the matching code.
 */
describe("provider capability conformance", () => {
  it("advertises steering only when the provider exposes a command seam", () => {
    const provider = buildProvider();
    const capabilities = provider.snapshot.capabilities as Record<
      string,
      unknown
    >;

    expect(capabilities.steering).toBe(
      typeof (provider as { sendCommand?: unknown }).sendCommand === "function",
    );
  });

  it("claims no dialog capability while the port has no dialog method", () => {
    const provider = buildProvider();
    const capabilities = provider.snapshot.capabilities as Record<
      string,
      unknown
    >;

    // One assertion per kind so a failure names the offending capability.
    expect(capabilities.permission_prompts).toBe(false);
    expect(capabilities.question_prompts).toBe(false);
    expect(capabilities.plan_dialogs).toBe(false);
    expect(capabilities.elicitation).toBe(false);
  });

  it("advertises permission prompts only with the command seam that answers them", () => {
    // The Claude manifest flipped on a measured transport, and the seam that
    // delivers the verdict is `sendCommand`: a manifest that claimed prompts
    // without it would put an ask in front of a human whose answer had nowhere
    // to go.
    const provider = new ClaudeProvider({
      binary: "unused",
      version: "probe",
      profile: "probe",
      model: "model-a",
      maxTurns: 1,
      maxBudgetUsd: null,
      effort: null,
      runBudgetSeconds: 5,
      allowedTools: ["Read"],
      deniedTools: ["Bash"],
      capabilities: CLAUDE_CAPABILITIES,
      prompt: () => "brief",
    });

    expect(provider.snapshot.capabilities.permission_prompts).toBe(
      typeof provider.sendCommand === "function",
    );
  });

  it("names a transport the manifest schema can express", () => {
    const provider = buildProvider();
    const capabilities = provider.snapshot.capabilities as Record<
      string,
      unknown
    >;

    // Derived from the schema enum, not restated, so the two cannot drift.
    expect(
      providerTransportSchema.safeParse(capabilities.transport).success,
    ).toBe(true);
  });

  it("keeps the transport a wire fact, not a capability claim", () => {
    // A transport the enum cannot express is what let Claude's real one sit behind
    // a value describing a different protocol. The fix must not swing the other
    // way: Claude's channel is bidirectional while its steering seam is shut,
    // because mid-run input arrives as a queued follow-up turn rather than inside
    // the running one. If the name ever implies a capability, this is the check
    // that catches it.
    expect(
      providerTransportSchema.safeParse(CLAUDE_CAPABILITIES.transport).success,
    ).toBe(true);
    expect(CLAUDE_CAPABILITIES.transport).toBe("bidirectional_stream_json");
    expect(CLAUDE_CAPABILITIES.steering).toBe(false);
    expect(CLAUDE_CAPABILITIES.mid_run_input).toBe(false);
    expect(buildProvider().snapshot.capabilities).toMatchObject({
      transport: "oneshot_stream_json",
    });
  });

  it("does not claim verified source liveness before a live turn", () => {
    // The Tier 2 live gate has not run; flipping this value must be a
    // deliberate edit that also updates the gate record.
    expect(HERMES_TIER2_CAPABILITIES.source_liveness).toBe("unverified");
  });
});
