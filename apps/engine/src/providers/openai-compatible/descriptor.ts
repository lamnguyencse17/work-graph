import type { ProviderDescriptor } from "../registry";
import { detectEndpointPlatform } from "../detection";
import { OPENAI_COMPATIBLE_CAPABILITIES } from "./provider";

/**
 * An OpenAI-compatible endpoint, declared once.
 *
 * This is the whole registration: a platform slug, a label, the effort levels it
 * takes (none — nothing here has been observed passing a reasoning flag over
 * `chat/completions`), the capability manifest the adapter actually implements,
 * a concurrency ceiling, and a probe. The engine reads every one of those
 * through `ProviderRegistry`; nothing else in the tree names this platform.
 *
 * Capability flags are what this adapter does, not what the OpenAI API might
 * offer: no permission prompts, no question prompts, no plan dialogs, no
 * elicitation, no session identity, and no exact resume. A local model's endpoint
 * has none of those seams, and claiming one would gate a UI control that could
 * only fail.
 */
export const OPENAI_COMPATIBLE_DESCRIPTOR: ProviderDescriptor = {
  platform: "openai",
  label: "OpenAI-compatible endpoint",
  effort_levels: [],
  effort_flag: null,
  capabilities: OPENAI_COMPATIBLE_CAPABILITIES,
  // Local endpoints are usually one model deep; three concurrent requests keeps
  // a queue moving without pretending a single GPU serves four turns at once.
  max_concurrency: 3,
  detect: (context) =>
    detectEndpointPlatform({
      platform: "openai",
      home: context.home,
      options: context.options,
      effortLevels: context.effortLevels,
    }),
};
