import {
  platformSchema,
  providerEffortSchema,
  type Platform,
} from "@work-graph/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  BUILT_IN_PROVIDER_DESCRIPTORS,
  descriptorOnlyRegistry,
} from "../../src/providers/descriptors";
import {
  ProviderRegistry,
  type ProviderDescriptor,
  type RegisteredProvider,
} from "../../src/providers/registry";
import { CLAUDE_DESCRIPTOR } from "../../src/providers/claude/descriptor";
import { HERMES_DESCRIPTOR } from "../../src/providers/hermes/descriptor";
import { OPENAI_COMPATIBLE_DESCRIPTOR } from "../../src/providers/openai-compatible/descriptor";
import type { Run } from "@work-graph/contracts";
import type { WorkNode } from "@work-graph/contracts";
import { ProviderRunError, type RunProvider } from "../../src/runtime/provider";

/**
 * The registry is what replaced the closed enum and the switch tables: the
 * engine asks it which platforms exist, what effort each takes, how each is
 * detected, and how many runs of each may be in flight. These cases hold it to
 * the two properties that make that safe — a declaration that contradicts itself
 * is refused at registration, and a platform nothing registered is refused at
 * run creation instead of falling through to another adapter.
 */

function descriptor(
  overrides: Partial<ProviderDescriptor> = {},
): ProviderDescriptor {
  return {
    ...HERMES_DESCRIPTOR,
    ...overrides,
  };
}

function provider(
  overrides: Partial<ProviderDescriptor> = {},
  factory: RegisteredProvider["factory"] = async () => null,
): RegisteredProvider {
  return { descriptor: descriptor(overrides), factory };
}

function run(platform: Platform): Run {
  return {
    id: 1,
    node_id: "n_1",
    platform,
    model: "model-a",
    provider_session_id: null,
  } as Run;
}

const NODE = { id: "n_1" } as WorkNode;

describe("ProviderRegistry", () => {
  it("answers for the platform an adapter registered", () => {
    const registry = new ProviderRegistry().register(
      provider({ platform: "hermes" }),
    );
    expect(registry.platforms()).toEqual(["hermes"]);
    expect(registry.effortLevels("hermes")).toContain("ultra");
    expect(registry.effortFlag("hermes")).toBe("--reasoning");
    expect(registry.concurrency("hermes")).toBe(4);
  });

  it("refuses a platform the contract does not carry, because it is durable data", () => {
    expectRefusal(
      () => registryWith({ platform: "codex" as Platform }),
      "not in the contract vocabulary",
    );
  });

  it("refuses the same platform twice", () => {
    const registry = new ProviderRegistry().register(provider());
    expectRefusal(() => registry.register(provider()), "already registered");
  });

  it("refuses a level the contract's effort vocabulary does not know", () => {
    expectRefusal(
      () => registryWith({ effort_levels: ["turbo" as never] }),
      "declares unknown effort",
    );
  });

  it("refuses levels with no flag to carry them", () => {
    expectRefusal(
      () => registryWith({ effort_flag: null }),
      "declares levels but no effort flag",
    );
  });

  it("refuses a concurrency cap that could never admit a run", () => {
    expectRefusal(
      () => registryWith({ max_concurrency: 0 }),
      "invalid concurrency cap",
    );
  });

  it("refuses a run on a platform nothing registered", async () => {
    const registry = new ProviderRegistry();
    await expect(
      registry.create({ run: run("claude"), node: NODE }),
    ).rejects.toMatchObject({
      reason: "executor_unavailable",
      retryability: "non_retriable",
    });
  });

  it("asks only the adapter that declares the run's platform", async () => {
    const hermes = vi.fn(async () => null);
    const claude = vi.fn(async (): Promise<RunProvider> => ({
      execute: async function* () {},
    }));
    const registry = new ProviderRegistry()
      .register({ descriptor: HERMES_DESCRIPTOR, factory: hermes })
      .register({ descriptor: CLAUDE_DESCRIPTOR, factory: claude });

    await registry.create({ run: run("claude"), node: NODE });

    expect(hermes).not.toHaveBeenCalled();
    expect(claude).toHaveBeenCalledTimes(1);
  });

  it("refuses a run whose adapter declined it", async () => {
    const registry = new ProviderRegistry().register(provider());
    await expect(
      registry.create({ run: run("hermes"), node: NODE }),
    ).rejects.toMatchObject({ reason: "executor_unavailable" });
  });

  it("grants nothing for an adapter that takes no effort flag", () => {
    const registry = new ProviderRegistry().register(
      provider({ effort_levels: [], effort_flag: null }),
    );
    expect(registry.effortLevels("hermes")).toEqual([]);
    expectRefusal(() => registry.effortFlag("hermes"), "takes no effort flag");
  });
});

describe("the shipped declarations", () => {
  it("declare a platform for every slug the contract carries", () => {
    const declared = new Set(
      BUILT_IN_PROVIDER_DESCRIPTORS.map((entry) => entry.platform),
    );
    for (const platform of platformSchema.options) {
      expect(declared.has(platform), platform).toBe(true);
    }
  });

  it("declare only levels the contract's effort union knows", () => {
    for (const entry of BUILT_IN_PROVIDER_DESCRIPTORS) {
      for (const level of entry.effort_levels) {
        expect(
          providerEffortSchema.safeParse(level).success,
          `${entry.platform}: ${level}`,
        ).toBe(true);
      }
    }
  });

  it("claim no capability the adapter cannot implement", () => {
    // The endpoint adapter has no dialog seam, no session and no resume. These
    // flags gate controls a person would otherwise be offered and then refused.
    expect(OPENAI_COMPATIBLE_DESCRIPTOR.capabilities).toMatchObject({
      permission_prompts: false,
      question_prompts: false,
      plan_dialogs: false,
      elicitation: false,
      session_identity: false,
      exact_resume: false,
      steering: false,
      structured_activity: false,
    });
    expect(OPENAI_COMPATIBLE_DESCRIPTOR.effort_levels).toEqual([]);
  });
});

describe("a descriptor-only registry", () => {
  it("reports the shipped platforms without being able to start a run", async () => {
    const registry = descriptorOnlyRegistry();
    expect(registry.platforms().length).toBe(
      BUILT_IN_PROVIDER_DESCRIPTORS.length,
    );
    await expect(
      registry.create({ run: run("hermes"), node: NODE }),
    ).rejects.toMatchObject({ reason: "executor_unavailable" });
  });
});

function registryWith(
  overrides: Partial<ProviderDescriptor>,
): ProviderRegistry {
  return new ProviderRegistry().register(provider(overrides));
}

/**
 * Asserts the refusal and the rule it names. A `ProviderRunError` carries the
 * code in `message` and the explanation in `detail.reason`, so a case that only
 * matched the code could not tell two refusals apart.
 */
function expectRefusal(run: () => unknown, fragment: string): void {
  let thrown: unknown = null;
  try {
    run();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(ProviderRunError);
  const error = thrown as ProviderRunError;
  expect(error.reason).toBe("invalid_provider_configuration");
  expect(error.retryability).toBe("non_retriable");
  const reason = error.detail?.reason;
  expect(typeof reason === "string" ? reason : "").toContain(fragment);
}
