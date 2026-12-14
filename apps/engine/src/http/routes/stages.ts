import { randomUUID } from "node:crypto";
import {
  stageNodeSchema,
  type Event,
  type JsonRecord,
} from "@work-graph/contracts";
import type { FastifyInstance } from "fastify";
import type { DatabaseHandle } from "../../db/client";
import { policyVersions } from "../../db/schema";
import { assertStageOrderFree } from "../../graph/engine-state";
import type { GraphRepository } from "../../graph/repository";
import { assertUsableDefault } from "../../providers/profile-policy";
import { notFound } from "../errors";
import { idParamsSchema, parseInput, stagePatchSchema } from "../schemas";
import { systemClock, type Clock } from "../../runtime/clock";

export interface StageRouteDeps {
  graph: GraphRepository;
  /** Where a timestamp this route writes comes from. */
  readonly clock?: Clock;

  database: DatabaseHandle;
  platforms: Parameters<typeof assertUsableDefault>[1];
  persistEvent: (
    type: Event["type"],
    boardId: string,
    payload?: JsonRecord,
    nodeId?: string | null,
    runId?: number | null,
  ) => Event;
  publishEvent: (event: Event) => void;
}

/**
 * A lane's configuration: its guide, its policy, and the executor and reviewer
 * defaults work in it inherits.
 *
 * A patch bumps the policy version, because the version is what a run records
 * as the rules it was admitted under: editing a lane without stamping a new
 * version would make an old run claim rules it never ran with.
 */
export function registerStageRoutes(
  app: FastifyInstance,
  deps: StageRouteDeps,
): void {
  const { graph, database } = deps;
  const clock = deps.clock ?? systemClock;

  app.patch("/api/stages/:id", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const stage = graph.getStageNode(id);
    if (stage === null) {
      throw notFound("stage", id);
    }
    const patch = parseInput(stagePatchSchema, request.body);
    // A patch leaves out the fields it does not change, so each one falls back to
    // the stage it already has rather than to the contract's default.
    const next = {
      title: patch.title ?? stage.title,
      body: patch.description ?? stage.body,
      workflow_state: patch.workflow_state ?? stage.workflow_state,
      order: patch.order ?? stage.order,
      guide_markdown: patch.guide_markdown ?? stage.stage.guide_markdown,
      color_token:
        patch.color_token === undefined
          ? stage.stage.color_token
          : patch.color_token,
      icon: patch.icon === undefined ? stage.stage.icon : patch.icon,
      policy: patch.policy ?? stage.stage.policy,
      retry_policy: patch.retry_policy ?? stage.stage.retry_policy,
      default_executor_profile_id:
        patch.default_executor_profile_id === undefined
          ? stage.stage.default_executor_profile_id
          : patch.default_executor_profile_id,
      default_reviewer_profile_id:
        patch.default_reviewer_profile_id === undefined
          ? stage.stage.default_reviewer_profile_id
          : patch.default_reviewer_profile_id,
    };
    assertUsableDefault(
      graph,
      deps.platforms,
      next.default_executor_profile_id,
      "worker",
      "default_executor_profile_id",
      { requirePlatform: false },
    );
    assertUsableDefault(
      graph,
      deps.platforms,
      next.default_reviewer_profile_id,
      "reviewer",
      "default_reviewer_profile_id",
      { requirePlatform: false },
    );
    assertStageOrderFree(graph, stage.board_id, next.order, id);

    const now = clock();
    const policyVersion = stage.stage.policy_version + 1;
    const updatedStage = stageNodeSchema.parse({
      ...stage,
      title: next.title,
      body: next.body,
      workflow_state: next.workflow_state,
      order: next.order,
      stage: {
        ...stage.stage,
        description: next.body,
        guide_markdown: next.guide_markdown,
        color_token: next.color_token,
        icon: next.icon,
        policy: next.policy,
        default_executor_profile_id: next.default_executor_profile_id,
        default_reviewer_profile_id: next.default_reviewer_profile_id,
        retry_policy: next.retry_policy,
        policy_version: policyVersion,
      },
      updated_at: now,
    });

    const write = database.transaction(() => {
      const updated = graph.updateStageNode(updatedStage);
      database.orm
        .insert(policyVersions)
        .values({
          id: `pv_${randomUUID()}`,
          boardId: updated.board_id,
          // The stage is the row that owns this policy. There is no separate column
          // row to mirror: the stage id is the scope a version is read back by.
          stageNodeId: updated.id,
          version: policyVersion,
          policyJson: JSON.stringify(updated.stage.policy),
          createdBy: "user",
          createdAt: now,
        })
        .run();
      const event = deps.persistEvent(
        "node.updated",
        updated.board_id,
        {},
        updated.id,
      );
      return { updated, event };
    });
    deps.publishEvent(write.event);

    return graph.getStageNode(id)!;
  });
}
