import { PROVIDER_EFFORT_LEVELS } from "@work-graph/contracts";
import type { ProviderEffort } from "@work-graph/contracts";
import { ProviderRunError } from "../runtime/provider";

/**
 * The reasoning-effort levels each platform documents in `--help` today. One
 * table serves the adapters and the detection endpoint, so a level a CLI grows
 * cannot show in a picker the adapter then refuses.
 */
export const EFFORT_LEVELS = PROVIDER_EFFORT_LEVELS;

export type EffortPlatform = keyof typeof EFFORT_LEVELS;

/** The flag that carries a level on each platform. */
export const EFFORT_FLAGS: Record<EffortPlatform, string> = {
  hermes: "--reasoning",
  claude: "--effort",
};

export function effortLevelsFor(
  platform: EffortPlatform,
): readonly ProviderEffort[] {
  return EFFORT_LEVELS[platform];
}

export function effortFlagFor(platform: EffortPlatform): string {
  return EFFORT_FLAGS[platform];
}

/**
 * The argv tokens a level adds. `null` adds nothing and leaves the CLI its own
 * default; a level the platform does not advertise refuses the run instead of
 * being dropped, because a setting that cannot be applied is still a setting
 * someone asked for.
 */
export function effortArguments(
  platform: EffortPlatform,
  effort: string | null,
): string[] {
  if (effort === null) return [];
  const levels: readonly string[] = EFFORT_LEVELS[platform];
  if (!levels.includes(effort)) {
    throw new ProviderRunError(
      "invalid_provider_configuration",
      "non_retriable",
      {
        platform,
        effort,
        flag: EFFORT_FLAGS[platform],
      },
    );
  }
  return [EFFORT_FLAGS[platform], effort];
}
