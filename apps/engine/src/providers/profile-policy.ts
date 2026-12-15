import { type ProviderProfile } from "@work-graph/contracts";
import type { GraphRepository } from "../graph/repository";
import type { PlatformDetectionOptions } from "./detection";
import type { ProviderRegistry } from "./registry";
import { HttpError, validationError } from "../http/errors";

/** Provider-profile policy: what a profile may say about itself, and what an edit may
 * take away from the work that references it. Nothing here knows about HTTP. */
/** The single projection every provider-profile response uses. */
export function providerProfileView(profile: ProviderProfile) {
  return {
    id: profile.id,
    platform: profile.platform,
    name: profile.name,
    models: profile.models.map((model) => ({
      label: model.label ?? null,
      id: model.id,
      effort: model.effort,
      provider: model.provider,
    })),
    capabilities: profile.capabilities,
    role_defaults: profile.role_defaults,
    role_efforts: profile.role_efforts,
    effort: profile.effort,
    // The edit form initialises from this view. Leaving tool permissions out meant saving
    // an edit silently reset filesystem scope, network and both tool lists.
    tool_permissions: profile.tool_permissions,
  };
}

export function profileNameTaken(platform: string, name: string): HttpError {
  return new HttpError(
    409,
    "PROFILE_NAME_TAKEN",
    `A ${platform} profile named "${name}" already exists.`,
    { platform, name },
  );
}

/**
 * The effort vocabulary is per platform: Claude stops at `max`, Hermes reaches
 * `ultra`. Storing a level the adapter will refuse makes the profile look valid
 * and throws at provider construction, so the write is refused here instead.
 */
export function assertEffortForPlatform(
  platform: ProviderProfile["platform"],
  effort: string | null,
  providers: ProviderRegistry,
): void {
  if (effort === null) return;
  // A platform this engine does not run offers no level at all: the profile may
  // still be stored for a machine that does, so the check is "the adapter this
  // process has registered would refuse this level", not "the level is unknown".
  const registered = providers.get(platform);
  if (registered === null) return;
  const levels = registered.descriptor.effort_levels;
  if (!(levels as readonly string[]).includes(effort)) {
    throw validationError(`${platform} does not offer effort ${effort}.`, [
      {
        path: ["effort"],
        message: `Known levels for ${platform}: ${levels.join(", ")}.`,
      },
    ]);
  }
}

/**
 * A profile that a board, stage or node names as a default cannot lose the model
 * that default needs: the reference would survive and every run through it would
 * fail with `executor_model_missing`.
 */
export function assertWorkerModelKept(
  graph: GraphRepository,
  profileId: string,
  next: string | null,
): void {
  if (next !== null) return;
  const references = graph.countProviderProfileReferences(profileId);
  const places =
    references.board_count + references.stage_count + references.node_count;
  if (places === 0) return;
  throw new HttpError(
    409,
    "PROFILE_IN_USE",
    "This profile is a default elsewhere, so it needs its worker model.",
    {
      resource: "provider_profile",
      id: profileId,
      references,
    },
  );
}

/**
 * The reviewer half of the same promise: a profile that some board, stage or node
 * names as its reviewer cannot drop the reviewer model those reviews would use.
 */
export function assertReviewerModelKept(
  graph: GraphRepository,
  profileId: string,
  next: string | null,
): void {
  if (next !== null) return;
  if (!graph.isReviewerDefaultAnywhere(profileId)) return;
  throw new HttpError(
    409,
    "PROFILE_IN_USE",
    "This profile is a reviewer default elsewhere, so it needs its reviewer model.",
    { resource: "provider_profile", id: profileId },
  );
}

/**
 * A default is a promise: naming a profile for a role says a run can reach a model
 * for that role on this machine. Existence alone let a profile with no model for the
 * role, or on a platform this engine cannot run, be saved and then fail every run as
 * `executor_model_missing` — the failure this refuses at the choice.
 *
 * One function for both roles and every level (board, stage, node), because the
 * check has to mean the same thing wherever it is applied.
 */
export function assertUsableDefault(
  graph: GraphRepository,
  platforms: PlatformDetectionOptions | undefined,
  profileId: string | null,
  role: "worker" | "reviewer",
  field: string,
  options_: { requirePlatform?: boolean } = {},
): void {
  if (profileId === null) return;

  const profile = graph.getProviderProfile(profileId);
  if (profile === null) {
    throw validationError(`${field} names a profile that does not exist.`, [
      {
        path: [field],
        message: `Provider profile ${profileId} was not found.`,
      },
    ]);
  }

  // A board default promises the machine can run this platform now. A stage or node
  // override is config for the work, and a run started before its adapter is
  // installed must still fail closed at run time rather than being refused here.
  const enabled = platforms?.enabled;
  if (
    options_.requirePlatform !== false &&
    enabled !== undefined &&
    !(enabled as readonly string[]).includes(profile.platform)
  ) {
    throw validationError(`${field} names a platform this engine cannot run.`, [
      {
        path: [field],
        message: `No ${profile.platform} adapter is enabled in this engine (enabled: ${enabled.join(", ") || "none"}).`,
      },
    ]);
  }

  const model = profile.role_defaults[role];
  if (model === null || !profile.models.some((item) => item.id === model)) {
    throw validationError(`${field} names a profile with no ${role} model.`, [
      {
        path: [field],
        message:
          role === "reviewer"
            ? `Provider profile ${profileId} offers no model for the reviewer role.`
            : `Provider profile ${profileId} offers no model for the worker role.`,
      },
    ]);
  }
}
