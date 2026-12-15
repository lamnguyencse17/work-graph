import type { Run, WorkNode } from "@work-graph/contracts";
import {
  platformSchema,
  providerEffortSchema,
  type Platform,
  type ProviderEffort,
} from "@work-graph/contracts";
import {
  ProviderRunError,
  type ProviderCapabilityManifest,
  type RunProvider,
} from "../runtime/provider";
import type { DetectedPlatform, PlatformDetectionOptions } from "./detection";

/**
 * One adapter's declaration, and the registry that holds it.
 *
 * Everything the engine used to answer with a closed enum or a switch table —
 * which platforms exist, what effort levels each one passes, how each one is
 * detected, which capability manifest it claims, how many runs of it may be in
 * flight — is stated by the adapter's own descriptor module. The registry is a
 * lookup over those declarations, so a new provider is a new module and a
 * registration line in the composition root, not an edit to every table that
 * happens to mention a platform.
 *
 * The one fact a descriptor cannot own is the platform slug itself: it is
 * durable data (a run row, a profile row) and the contract's vocabulary is what
 * the database's CHECK constraints are generated from. That is why `register`
 * refuses a slug the contract does not know instead of widening the schema from
 * here.
 */

/** A capability manifest plus the two legacy members the run snapshot carries. */
export interface DeclaredCapabilities extends ProviderCapabilityManifest {
  readonly streaming: boolean;
  /** Legacy alias of `steering`; the command endpoint gates on this key. */
  readonly mid_run_input: boolean;
}

export interface ProviderDetectionContext {
  readonly home: string;
  readonly options: PlatformDetectionOptions;
  /** The levels this descriptor declares, reported by the detection endpoint. */
  readonly effortLevels: readonly ProviderEffort[];
}

export interface ProviderDescriptor {
  readonly platform: Platform;
  /** What a person reads in a picker. */
  readonly label: string;
  /** The levels this adapter can pass today; a level absent here is refused. */
  readonly effort_levels: readonly ProviderEffort[];
  /** The flag that carries a level, or null when the adapter takes no flag. */
  readonly effort_flag: string | null;
  /** What this adapter claims about itself, before any run is created. */
  readonly capabilities: DeclaredCapabilities;
  /** How many runs of this platform one engine may execute at once. */
  readonly max_concurrency: number;
  /** Answers "what can this machine run" for this platform. */
  readonly detect: (
    context: ProviderDetectionContext,
  ) => Promise<DetectedPlatform>;
}

export type ProviderRunFactory = (input: {
  readonly run: Run;
  readonly node: WorkNode;
}) => Promise<RunProvider | null>;

export interface RegisteredProvider {
  readonly descriptor: ProviderDescriptor;
  /** Answers only for its own platform and returns null for another's. */
  readonly factory: ProviderRunFactory;
}

function invalidRegistration(reason: string): never {
  throw new ProviderRunError(
    "invalid_provider_configuration",
    "non_retriable",
    {
      reason,
    },
  );
}

/**
 * A registry of the adapters this process runs.
 *
 * Registration validates the descriptor's own coherence, because a descriptor
 * with an empty level list and a flag, or a level the contract refuses, would
 * produce a picker that offers a setting the adapter then rejects mid-run.
 */
export class ProviderRegistry {
  private readonly byPlatform = new Map<Platform, RegisteredProvider>();

  register(provider: RegisteredProvider): this {
    const { descriptor } = provider;
    if (!platformSchema.options.includes(descriptor.platform)) {
      invalidRegistration(
        `platform "${descriptor.platform}" is not in the contract vocabulary`,
      );
    }
    if (this.byPlatform.has(descriptor.platform)) {
      invalidRegistration(
        `platform "${descriptor.platform}" is already registered`,
      );
    }
    if (typeof provider.factory !== "function") {
      invalidRegistration(`platform "${descriptor.platform}" has no factory`);
    }
    if (descriptor.label.trim() === "") {
      invalidRegistration(`platform "${descriptor.platform}" has no label`);
    }
    for (const level of descriptor.effort_levels) {
      if (!providerEffortSchema.safeParse(level).success) {
        invalidRegistration(
          `platform "${descriptor.platform}" declares unknown effort "${level}"`,
        );
      }
    }
    if (
      descriptor.effort_levels.length > 0 &&
      descriptor.effort_flag === null
    ) {
      // A level with no flag is a setting the adapter silently ignores.
      invalidRegistration(
        `platform "${descriptor.platform}" declares levels but no effort flag`,
      );
    }
    if (
      !Number.isSafeInteger(descriptor.max_concurrency) ||
      descriptor.max_concurrency < 1
    ) {
      invalidRegistration(
        `platform "${descriptor.platform}" has an invalid concurrency cap`,
      );
    }
    this.byPlatform.set(descriptor.platform, provider);
    return this;
  }

  get(platform: Platform): RegisteredProvider | null {
    return this.byPlatform.get(platform) ?? null;
  }

  /** The provider for a platform, or the refusal a run of it must settle with. */
  require(platform: Platform): RegisteredProvider {
    const provider = this.get(platform);
    if (provider === null) {
      throw new ProviderRunError("executor_unavailable", "non_retriable", {
        platform,
        reason: "no adapter is registered for this platform",
      });
    }
    return provider;
  }

  list(): readonly RegisteredProvider[] {
    return [...this.byPlatform.values()];
  }

  platforms(): readonly Platform[] {
    return this.list().map((provider) => provider.descriptor.platform);
  }

  descriptor(platform: Platform): ProviderDescriptor {
    return this.require(platform).descriptor;
  }

  effortLevels(platform: Platform): readonly ProviderEffort[] {
    return this.descriptor(platform).effort_levels;
  }

  effortFlag(platform: Platform): string {
    const flag = this.descriptor(platform).effort_flag;
    if (flag === null) {
      throw new ProviderRunError(
        "invalid_provider_configuration",
        "non_retriable",
        { platform, reason: "this adapter takes no effort flag" },
      );
    }
    return flag;
  }

  concurrency(platform: Platform): number {
    return this.descriptor(platform).max_concurrency;
  }

  /** The factory for a run's platform; a run on an unknown platform is refused. */
  async create(input: {
    readonly run: Run;
    readonly node: WorkNode;
  }): Promise<RunProvider> {
    const provider = this.require(input.run.platform);
    const created = await provider.factory(input);
    if (created === null) {
      throw new ProviderRunError("executor_unavailable", "non_retriable", {
        platform: input.run.platform,
        reason: "the adapter declined this run",
      });
    }
    return created;
  }
}
