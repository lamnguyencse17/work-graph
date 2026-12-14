import { CLAUDE_DESCRIPTOR } from "./claude/descriptor";
import { HERMES_DESCRIPTOR } from "./hermes/descriptor";
import { OPENAI_COMPATIBLE_DESCRIPTOR } from "./openai-compatible/descriptor";
import { ProviderRegistry } from "./registry";

/**
 * Every adapter this build ships, as declarations.
 *
 * Used where only the *facts* matter — what platforms exist, what levels each
 * one takes, how it is detected — and no run can be started: a server built
 * without adapters still reports what the platform does, and a profile is still
 * checked against the levels its platform declares. The composition root builds
 * the runnable registry from `adapters.ts` instead.
 */
export const BUILT_IN_PROVIDER_DESCRIPTORS = [
  HERMES_DESCRIPTOR,
  CLAUDE_DESCRIPTOR,
  OPENAI_COMPATIBLE_DESCRIPTOR,
] as const;

/**
 * A registry of declarations with no runnable adapter.
 *
 * The factory returns null, which `ProviderRegistry.create` reports as
 * `executor_unavailable` — the honest answer for a process that was never given
 * the adapters. Detection and profile validation read only the descriptor.
 */
export function descriptorOnlyRegistry(): ProviderRegistry {
  const registry = new ProviderRegistry();
  for (const descriptor of BUILT_IN_PROVIDER_DESCRIPTORS) {
    registry.register({ descriptor, factory: async () => null });
  }
  return registry;
}
