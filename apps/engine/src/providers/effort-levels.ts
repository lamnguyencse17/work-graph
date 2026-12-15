import type { ProviderEffort } from "@work-graph/contracts";
import { ProviderRunError } from "../runtime/provider";
import type { ProviderDescriptor } from "./registry";

/**
 * The argv tokens a reasoning-effort level adds.
 *
 * The levels and the flag are the descriptor's own facts, so an adapter that
 * grows a level and the picker that offers it read the same list. `null` adds
 * nothing and leaves the CLI its own default; a level the descriptor does not
 * declare refuses the run instead of being dropped, because a setting that
 * cannot be applied is still a setting someone asked for.
 */
export function effortArguments(
  descriptor: ProviderDescriptor,
  effort: string | null,
): string[] {
  if (effort === null) return [];
  const levels: readonly string[] = descriptor.effort_levels;
  if (!levels.includes(effort) || descriptor.effort_flag === null) {
    throw new ProviderRunError(
      "invalid_provider_configuration",
      "non_retriable",
      {
        platform: descriptor.platform,
        effort,
        flag: descriptor.effort_flag,
      },
    );
  }
  return [descriptor.effort_flag, effort];
}

/** The levels a platform offers, for a form that has not asked the engine yet. */
export function effortLevelsFor(
  descriptor: ProviderDescriptor,
): readonly ProviderEffort[] {
  return descriptor.effort_levels;
}
