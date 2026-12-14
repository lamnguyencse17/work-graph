import { randomUUID } from "node:crypto";
import { providerProfileSchema } from "@work-graph/contracts";
import type { FastifyInstance } from "fastify";
import type { DatabaseHandle } from "../../db/client";
import type { GraphRepository } from "../../graph/repository";
import {
  type PlatformDetectionOptions,
  type PlatformsResponse,
  detectPlatforms,
} from "../../providers/detection";
import { descriptorOnlyRegistry } from "../../providers/descriptors";
import type { ProviderRegistry } from "../../providers/registry";
import {
  assertEffortForPlatform,
  assertReviewerModelKept,
  assertWorkerModelKept,
  profileNameTaken,
  providerProfileView,
} from "../../providers/profile-policy";
import { HttpError } from "../errors";
import {
  idParamsSchema,
  parseInput,
  providerProfileCreateSchema,
  providerProfilePatchSchema,
} from "../schemas";
import { systemClock, type Clock } from "../../runtime/clock";

export function registerProfileRoutes(
  app: FastifyInstance,
  deps: {
    graph: GraphRepository;
    database: DatabaseHandle;
    platforms: PlatformDetectionOptions | undefined;
    /** Where a timestamp this route writes comes from. */
    readonly clock?: Clock;
    /**
     * The adapters this process runs; detection probes exactly these. Absent in
     * a test server that has no adapters, where the shipped declarations are
     * still what a profile and the picker are checked against.
     */
    providers?: ProviderRegistry;
  },
): void {
  const { graph, database, platforms } = deps;
  const clock = deps.clock ?? systemClock;
  const providers = deps.providers ?? descriptorOnlyRegistry();

  app.get("/api/provider-profiles", async () => ({
    profiles: graph.listProviderProfiles().map(providerProfileView),
  }));

  // One call for the form: what this machine can run, read from files and short
  // probes, never from a credential. A disabled adapter is omitted entirely.
  //
  // Detection resolves each binary through a login shell, which is synchronous and
  // blocks the event loop while SSE and run orchestration share it. The answer changes
  // when a CLI is installed or a cache file is written, both of which a person can wait
  // five seconds for, so a short-lived answer is reused instead of re-probing.
  const detectionTtlMs = 5_000;
  let lastDetection: { at: number; value: PlatformsResponse } | null = null;
  app.get("/api/platforms", async (): Promise<PlatformsResponse> => {
    const now = Date.now();
    if (lastDetection !== null && now - lastDetection.at < detectionTtlMs) {
      return lastDetection.value;
    }
    const value = await detectPlatforms(
      platforms,
      providers.list().map((provider) => provider.descriptor),
    );
    lastDetection = { at: now, value };
    return value;
  });

  app.post("/api/provider-profiles", async (request, reply) => {
    const input = parseInput(providerProfileCreateSchema, request.body);
    const now = clock();
    // The full contract validates the assembled row: the secret scan, unique
    // model ids, and role defaults that name a model the profile does not carry.
    const candidate = providerProfileSchema.parse({
      ...input,
      id: `pp_${randomUUID()}`,
      created_at: now,
      updated_at: now,
    });
    assertEffortForPlatform(
      candidate.platform,
      candidate.effort ?? null,
      providers,
    );

    const duplicate = graph
      .listProviderProfiles()
      .find(
        (profile) =>
          profile.platform === candidate.platform &&
          profile.name.toLowerCase() === candidate.name.toLowerCase(),
      );
    if (duplicate !== undefined) {
      throw profileNameTaken(candidate.platform, candidate.name);
    }

    const created = graph.createProviderProfile(candidate);

    return reply.code(201).send(providerProfileView(created));
  });

  app.patch("/api/provider-profiles/:id", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const existing = graph.getProviderProfile(id);
    if (existing === null) {
      throw new HttpError(
        404,
        "PROFILE_NOT_FOUND",
        `Provider profile ${id} was not found.`,
        { resource: "provider_profile", id },
      );
    }

    const patch = parseInput(providerProfilePatchSchema, request.body);
    const candidate = providerProfileSchema.parse({
      ...existing,
      ...patch,
      id,
      created_at: existing.created_at,
      updated_at: clock(),
    });
    assertEffortForPlatform(
      candidate.platform,
      candidate.effort ?? null,
      providers,
    );
    if (candidate.role_defaults.worker === null) {
      assertWorkerModelKept(graph, id, null);
    }
    if (candidate.role_defaults.reviewer === null) {
      assertReviewerModelKept(graph, id, null);
    }

    if (candidate.name.toLowerCase() !== existing.name.toLowerCase()) {
      const duplicate = graph
        .listProviderProfiles()
        .find(
          (profile) =>
            profile.id !== id &&
            profile.platform === candidate.platform &&
            profile.name.toLowerCase() === candidate.name.toLowerCase(),
        );
      if (duplicate !== undefined) {
        throw profileNameTaken(candidate.platform, candidate.name);
      }
    }

    const updated = graph.updateProviderProfile(candidate);

    return providerProfileView(updated);
  });

  app.delete("/api/provider-profiles/:id", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const existing = graph.getProviderProfile(id);
    if (existing === null) {
      throw new HttpError(
        404,
        "PROFILE_NOT_FOUND",
        `Provider profile ${id} was not found.`,
        { resource: "provider_profile", id },
      );
    }

    // Count and delete are one decision. Read apart, a second writer can create a run
    // between them and this delete leaves that run pointing at nothing.
    database.transaction(() => {
      const counted = graph.countProviderProfileReferences(id);
      const total =
        counted.board_count +
        counted.stage_count +
        counted.node_count +
        counted.run_count;
      if (total > 0) {
        throw new HttpError(
          409,
          "PROFILE_IN_USE",
          `Provider profile ${id} is still referenced by ${total} record${total === 1 ? "" : "s"}.`,
          counted,
        );
      }
      graph.deleteProviderProfile(id);
      return counted;
    });

    return reply.code(204).send();
  });
}
