import type { ProviderEffort } from "@work-graph/contracts";
import { CLAUDE_CAPABILITIES } from "./discovery";
import { detectClaudePlatform } from "../detection";
import type { ProviderDescriptor } from "../registry";

/**
 * Claude Code, declared once.
 *
 * Claude stops at `max`: the lower three levels are not part of the range the
 * CLI documents, and offering them would store a setting the adapter then
 * refuses at construction. The capability manifest is the measured one from
 * `discovery.ts` — one dialog proven by a live gate, three unobserved and
 * therefore false.
 */
const CLAUDE_EFFORT_LEVELS: readonly ProviderEffort[] = [
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const CLAUDE_DESCRIPTOR: ProviderDescriptor = {
  platform: "claude",
  label: "Claude Code",
  effort_levels: CLAUDE_EFFORT_LEVELS,
  effort_flag: "--effort",
  capabilities: CLAUDE_CAPABILITIES,
  // One CLI process per run and the same ceiling as the engine's own.
  max_concurrency: 4,
  detect: detectClaudePlatform,
};
