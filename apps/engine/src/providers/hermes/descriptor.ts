import type { ProviderEffort } from "@work-graph/contracts";
import { detectHermesPlatform } from "../detection";
import type { ProviderDescriptor } from "../registry";
import { HERMES_TIER2_CAPABILITIES } from "./discovery";

/**
 * Hermes, declared once.
 *
 * Everything the engine answers with a table elsewhere — the levels the CLI
 * takes and the flag that carries one, the capability manifest a run is
 * snapshotted with, how the platform is found on this machine, how many runs of
 * it may be in flight — lives here, beside the adapter that has to honour it.
 *
 * The level list is what the Tier 2 surface documents: `--reasoning` accepts all
 * eight, measured against the installed CLI's own help text by
 * `detectCapabilities`. A level in this list that the binary later refuses fails
 * at argv construction, before a child exists.
 */
const HERMES_EFFORT_LEVELS: readonly ProviderEffort[] = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
];

export const HERMES_DESCRIPTOR: ProviderDescriptor = {
  platform: "hermes",
  label: "Hermes",
  effort_levels: HERMES_EFFORT_LEVELS,
  effort_flag: "--reasoning",
  capabilities: HERMES_TIER2_CAPABILITIES,
  // A Hermes turn is a child process with its own gateway session; four at once
  // is what the engine's own ceiling admits without queueing behind itself.
  max_concurrency: 4,
  detect: detectHermesPlatform,
};
