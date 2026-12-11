import { describe, expect, it } from "vitest";
import {
  parseProviderCapabilityManifest,
  parseSnapshotCapabilities,
  providerCapabilityManifestSchema,
  ProviderRunError,
  type ProviderCapabilityManifest,
} from "../../src/runtime/provider";

const MANIFEST: ProviderCapabilityManifest = {
  transport: "oneshot_stream_json",
  protocol_version: "tier2-v1",
  source_liveness: "verified",
  session_identity: true,
  exact_resume: true,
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
  access_modes: ["workspace_write"],
};

describe("providerCapabilityManifestSchema", () => {
  it("accepts a complete manifest", () => {
    expect(providerCapabilityManifestSchema.parse(MANIFEST)).toEqual(MANIFEST);
  });

  it("rejects a manifest that omits a capability", () => {
    const incomplete: Record<string, unknown> = { ...MANIFEST };
    delete incomplete.cost;

    expect(providerCapabilityManifestSchema.safeParse(incomplete).success).toBe(
      false,
    );
  });

  it("rejects an adapter that invents a capability", () => {
    expect(
      providerCapabilityManifestSchema.safeParse({ ...MANIFEST, magic: true })
        .success,
    ).toBe(false);
  });

  it("rejects an access mode outside the alphabet", () => {
    expect(
      providerCapabilityManifestSchema.safeParse({
        ...MANIFEST,
        access_modes: ["root"],
      }).success,
    ).toBe(false);
  });

  it("rejects an empty access mode list", () => {
    expect(
      providerCapabilityManifestSchema.safeParse({
        ...MANIFEST,
        access_modes: [],
      }).success,
    ).toBe(false);
  });

  it("rejects cost reporting without usage", () => {
    expect(
      providerCapabilityManifestSchema.safeParse({
        ...MANIFEST,
        cost: true,
        usage: false,
      }).success,
    ).toBe(false);
  });

  it("rejects exact resume without session identity", () => {
    expect(
      providerCapabilityManifestSchema.safeParse({
        ...MANIFEST,
        exact_resume: true,
        session_identity: false,
      }).success,
    ).toBe(false);
  });
});

describe("parseProviderCapabilityManifest", () => {
  it("throws a non-retriable provider error for an invalid manifest", () => {
    expect(() => parseProviderCapabilityManifest({ steering: false })).toThrow(
      ProviderRunError,
    );
    try {
      parseProviderCapabilityManifest({ steering: false });
    } catch (error) {
      expect(error).toMatchObject({
        reason: "invalid_provider_capabilities",
        retryability: "non_retriable",
      });
    }
  });
});

describe("parseSnapshotCapabilities", () => {
  it("rebuilds a snapshot whose steering alias agrees with the manifest", () => {
    expect(
      parseSnapshotCapabilities({
        ...MANIFEST,
        tier: "tier2_stream_json",
        streaming: true,
        mid_run_input: false,
      }),
    ).toEqual({
      ...MANIFEST,
      tier: "tier2_stream_json",
      streaming: true,
      mid_run_input: false,
    });
  });

  it("rejects a snapshot whose steering alias disagrees with the manifest", () => {
    expect(() =>
      parseSnapshotCapabilities({ ...MANIFEST, mid_run_input: true }),
    ).toThrowError("invalid_provider_capabilities");
  });

  it("rejects a legacy tier that is not a string", () => {
    expect(() =>
      parseSnapshotCapabilities({
        ...MANIFEST,
        tier: 42,
        mid_run_input: false,
      }),
    ).toThrowError("invalid_provider_capabilities");
  });
});
