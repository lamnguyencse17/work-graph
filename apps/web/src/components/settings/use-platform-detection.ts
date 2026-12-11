import { useState } from "react";
import type { DetectedModel, ProviderProfileSummary } from "@/lib/types";
import { api } from "@/lib/api";
import { DOCUMENTED_EFFORT_LEVELS, platformLabel } from "@/lib/view-model";
import { parseModels, plural } from "@/lib/format";

type Platform = ProviderProfileSummary["platform"];

export interface PlatformDetectionOptions {
  /** Model ids the engine reported, ready to merge into what the person typed. */
  onModels: (ids: string[]) => void;
  /** The levels this platform offers, or the documented ones when it advertises none. */
  onEffortLevels: (levels: string[]) => void;
}

export interface PlatformDetection {
  readonly detecting: boolean;
  readonly note: string | null;
  readonly error: string | null;
  readonly models: readonly DetectedModel[];
  /** What this platform offers before anything is detected. */
  readonly levelsFor: (platform: Platform) => string[];
  /**
   * `quiet` is the pass the form makes on its own when it opens: a machine that
   * has no such CLI is not an error the person caused, so it is said as a note
   * and the manual box stays the way forward.
   */
  detect: (platform: Platform, quiet?: boolean) => Promise<void>;
  /** Forgets a previous probe: another platform's models are not this one's. */
  reset: (platform: Platform) => void;
}

/**
 * The detection client the profile form uses.
 *
 * Detection is a convenience: a failed probe states its reason and touches nothing
 * the person typed, and an empty answer is never a reason to erase manual entry.
 * The engine payload is interpreted here so the form does not have to know which
 * shape means "not installed" and which means "installed, no models".
 */
export function usePlatformDetection(
  options: PlatformDetectionOptions,
): PlatformDetection {
  const [detecting, setDetecting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [models, setModels] = useState<DetectedModel[]>([]);

  async function detect(platform: Platform, quiet = false): Promise<void> {
    setDetecting(true);
    setError(null);
    setNote(null);
    try {
      const { platforms } = await api.listPlatforms();
      const match = platforms.find((item) => item.platform === platform);
      if (match === undefined) {
        const reason = `The engine found no ${platformLabel(platform)} installation on this machine.`;
        if (quiet) setNote(`${reason} Add the models you use by name.`);
        else setError(reason);
        return;
      }
      if (match.models.length === 0) {
        setError(
          `${platformLabel(platform)} was found but named no models to offer.`,
        );
        return;
      }
      const ids = [...new Set(match.models.map((model) => model.id))];
      options.onModels(ids);
      setModels(match.models);
      if (match.effort_levels.length > 0) {
        options.onEffortLevels(match.effort_levels);
      }
      // A binary that was not found still answers with documented models; saying
      // "at claude" would claim a location that does not exist.
      const where =
        match.binary.source === "not_found"
          ? " from its documentation (the CLI is not on this PATH)"
          : ` at ${match.binary.path}`;
      setNote(
        `Found ${plural(ids.length, "model", "models")} for ${platformLabel(match.platform)}${where}.`,
      );
    } catch (failure) {
      // The reason is the engine's message; the typed models stay untouched.
      const reason =
        failure instanceof Error ? failure.message : "Detection failed.";
      if (quiet) setNote(`${reason} Add the models you use by name.`);
      else setError(reason);
    } finally {
      setDetecting(false);
    }
  }

  return {
    detecting,
    note,
    error,
    models,
    levelsFor: (platform) => DOCUMENTED_EFFORT_LEVELS[platform],
    detect,
    reset: (platform) => {
      setModels([]);
      setNote(null);
      setError(null);
      options.onEffortLevels(DOCUMENTED_EFFORT_LEVELS[platform]);
    },
  };
}

export { parseModels };
