import { randomUUID } from "node:crypto";
import {
  stageNodeIdSchema,
  stageNodeSchema,
  workNodeSchema,
  type Event,
  type JsonRecord,
} from "@work-graph/contracts";
import type { FastifyInstance } from "fastify";
import type { DatabaseHandle } from "../../db/client";
import type { EventBroker } from "../../events";
import { assertStageOrderFree } from "../../graph/engine-state";
import type { GraphRepository } from "../../graph/repository";

import { assertUsableDefault } from "../../providers/profile-policy";
import type { Run } from "@work-graph/contracts";
import { HttpError, notFound, validationError } from "../errors";
import {
  idParamsSchema,
  nodeCreateSchema,
  nodePatchSchema,
  parseInput,
} from "../schemas";
import { systemClock, type Clock } from "../../runtime/clock";

export interface NodeRouteDeps {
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
  ) => Parameters<EventBroker["publish"]>[0];
  publishEvent: (event: Parameters<EventBroker["publish"]>[0]) => void;
  transaction: <T>(callback: () => T) => T;
  /** Runs are read before a delete, so the refusal can name what would be lost. */
  runs: { listRuns(nodeId: string): readonly Run[] };
  /**
   * Called after work is created or moved, so the engine can start it without a
   * person pressing anything: the pickup in triage, the executors in a lane that
   * runs. Absent in tests that only read.
   */
  onSettled?: (nodeId: string) => void;
}

/**
 * Work and stage creation, editing and deletion.
 *
 * A node is where the spec, the stage, the executor override and the review
 * requirement meet, so every one of these handlers validates the same three things:
 * the stage exists on this board, the defaults it names are usable, and the workflow
 * state it claims is the stage's.
 */
export function registerNodeRoutes(
  app: FastifyInstance,
  deps: NodeRouteDeps,
): void {
  const { graph } = deps;
  const clock = deps.clock ?? systemClock;

  app.post("/api/nodes", async (request, reply) => {
    const input = parseInput(nodeCreateSchema, request.body);
    const board = graph.getBoard(input.board_id);
    if (board === null) {
      throw notFound("board", input.board_id);
    }

    const now = clock();
    const stages = graph.listStageNodes(board.id);
    const nextStageOrder = stages.reduce(
      (maximum, stage) => Math.max(maximum, stage.order + 1),
      0,
    );

    if (input.kind === "stage") {
      assertStageOrderFree(
        graph,
        board.id,
        input.order ?? nextStageOrder,
        null,
      );
      const candidate = stageNodeSchema.parse({
        id: `s_${randomUUID()}`,
        board_id: board.id,
        kind: "stage",
        title: input.title,
        body: input.body,
        workflow_state: input.workflow_state,
        stage_node_id: null,
        parent_node_id: null,
        order: input.order ?? nextStageOrder,
        stage: input.stage,
        metadata: input.metadata,
        created_at: now,
        updated_at: now,
      });
      assertUsableDefault(
        graph,
        deps.platforms,
        candidate.stage.default_executor_profile_id,
        "worker",
        "default_executor_profile_id",
        { requirePlatform: false },
      );
      assertUsableDefault(
        graph,
        deps.platforms,
        candidate.stage.default_reviewer_profile_id,
        "reviewer",
        "default_reviewer_profile_id",
        { requirePlatform: false },
      );

      const created = deps.transaction(() => {
        const stage = graph.createStageNode(candidate);
        const event = deps.persistEvent("node.created", board.id, {}, stage.id);
        return { stage, event };
      });
      deps.publishEvent(created.event);

      return reply.code(201).send(created.stage);
    }

    // Work with no stage is interstitial: the board owns it between lanes, and its
    // state is the one the caller names. Work that names a stage must name one on
    // this board, and must not claim a state that stage is not in.
    const stage =
      input.stage_node_id === undefined || input.stage_node_id === null
        ? null
        : graph.getStageNode(input.stage_node_id);
    if (
      input.stage_node_id !== undefined &&
      input.stage_node_id !== null &&
      (stage === null || stage.board_id !== board.id)
    ) {
      throw new HttpError(
        400,
        "STAGE_REQUIRED",
        "A work node must name an existing stage on its board.",
        {
          issues: [
            {
              path: ["stage_node_id"],
              message: `Stage ${input.stage_node_id} was not found on board ${board.id}.`,
            },
          ],
        },
      );
    }
    if (
      stage !== null &&
      input.workflow_state !== undefined &&
      input.workflow_state !== stage.workflow_state
    ) {
      throw validationError(
        "A work node's workflow state must match its stage.",
        [
          {
            path: ["workflow_state"],
            message: `Stage ${stage.id} is in workflow state ${stage.workflow_state}.`,
          },
        ],
      );
    }

    // The stage owns the workflow state and the column projection; a caller can
    // no longer place work anywhere else.
    const candidate = workNodeSchema.parse({
      id: `n_${randomUUID()}`,
      board_id: board.id,
      kind: "work",
      title: input.title,
      body: input.body,
      workflow_state: stage?.workflow_state ?? input.workflow_state ?? "todo",
      stage_node_id: stage?.id ?? null,
      parent_node_id: null,
      executor_platform: input.executor_platform,
      executor_profile_id: input.executor_profile_id,
      model_override: input.model_override,
      reviewer_profile_id: input.reviewer_profile_id,
      review_required: input.review_required,
      allow_decompose_override: input.allow_decompose_override ?? null,
      retry_policy: input.retry_policy ?? stage?.stage.retry_policy ?? {},
      workspace_id: null,
      priority: input.priority,
      acceptance_criteria: input.acceptance_criteria,
      result: null,
      metadata: input.metadata,
      created_at: now,
      updated_at: now,
      completed_at: null,
      external_ref: null,
      policy_version: null,
      last_run_id: null,
    });
    assertUsableDefault(
      graph,
      deps.platforms,
      candidate.executor_profile_id,
      "worker",
      "executor_profile_id",
      {
        requirePlatform: false,
      },
    );
    assertUsableDefault(
      graph,
      deps.platforms,
      candidate.reviewer_profile_id,
      "reviewer",
      "reviewer_profile_id",
      {
        requirePlatform: false,
      },
    );

    const created = deps.transaction(() => {
      const node = graph.createWorkNode(candidate);
      const event = deps.persistEvent("node.created", board.id, {}, node.id);
      return { node, event };
    });
    deps.publishEvent(created.event);

    // A card may be created straight into a lane that dispatches itself; the move
    // a human would later make is the same event, so it happens here too.
    deps.onSettled?.(created.node.id);

    // The response is the work node, not the legacy column projection: a caller that
    // just placed work needs to see where it landed.
    return reply.code(201).send(graph.getNode(created.node.id) ?? created.node);
  });

  app.patch("/api/nodes/:id", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const patch = parseInput(nodePatchSchema, request.body);
    const existing = graph.getNode(id);
    if (existing === null) {
      throw notFound("node", id);
    }

    const now = clock();
    const candidate = workNodeSchema.parse({
      ...existing,
      ...patch,
      updated_at: now,
    });
    assertUsableDefault(
      graph,
      deps.platforms,
      candidate.executor_profile_id,
      "worker",
      "executor_profile_id",
    );
    assertUsableDefault(
      graph,
      deps.platforms,
      candidate.reviewer_profile_id,
      "reviewer",
      "reviewer_profile_id",
    );

    const write = deps.transaction(() => {
      const node = graph.updateWorkNode(candidate);
      const event = deps.persistEvent(
        "node.updated",
        node.board_id,
        {},
        node.id,
      );
      return { node, event };
    });
    deps.publishEvent(write.event);
    return write.node;
  });

  /**
   * Deletes a card for good. Archiving is where finished work rests; a card that
   * should never have existed does not belong there, and hiding it is not the same
   * as keeping it beside the work that was done. The trail stays: a run's record
   * outlives the card it ran for.
   */
  app.post("/api/nodes/:id/purge", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const node = graph.getNode(id);

    if (node === null) {
      if (graph.getStageNode(id) !== null) {
        throw new HttpError(
          409,
          "STAGE_NODE_NOT_PURGEABLE",
          `Node ${id} is a lane, not a card. Lanes are removed from the board's settings.`,
          { stage_node_id: id },
        );
      }
      throw new HttpError(404, "NODE_NOT_FOUND", `Node ${id} was not found.`, {
        resource: "node",
        id,
      });
    }

    const nodeRuns = deps.runs.listRuns(node.id);
    const active = nodeRuns.find(
      (run) =>
        run.status === "queued" ||
        run.status === "starting" ||
        run.status === "running",
    );

    if (active !== undefined) {
      throw new HttpError(
        409,
        "RUN_ACTIVE",
        `Run ${active.id} is ${active.status}; stop it before deleting the card.`,
        { run_id: active.id, status: active.status },
      );
    }

    const now = clock();
    const write = deps.transaction(() => {
      const purged = graph.purgeWorkNode(node.id, now);
      if (purged === null) {
        throw new HttpError(
          404,
          "NODE_NOT_FOUND",
          `Node ${id} was not found.`,
          {
            resource: "node",
            id,
          },
        );
      }
      const event = deps.persistEvent(
        "node.deleted",
        node.board_id,
        { run_count: nodeRuns.length, reason: "delete_requested" },
        node.id,
      );
      return { event };
    });

    deps.publishEvent(write.event);
    return reply.code(200).send({
      purged: true,
      node_id: node.id,
      run_count: nodeRuns.length,
      event_id: write.event.id,
    });
  });

  app.delete("/api/nodes/:id", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const stage = graph.getStageNode(id);
    const work = stage === null ? graph.getNode(id) : null;

    if (stage === null && work === null) {
      throw new HttpError(404, "NODE_NOT_FOUND", `Node ${id} was not found.`, {
        resource: "node",
        id,
      });
    }

    const now = clock();

    if (stage !== null) {
      const count = graph.countWorkNodesInStage(stage.id);
      if (count > 0) {
        throw new HttpError(
          409,
          "STAGE_NOT_EMPTY",
          `Stage ${stage.id} still holds ${count} node${count === 1 ? "" : "s"}.`,
          { stage_node_id: stage.id, count },
        );
      }

      deps.transaction(() => {
        if (!graph.deleteStageNode(stage.id)) {
          throw new HttpError(
            404,
            "NODE_NOT_FOUND",
            `Node ${stage.id} was not found.`,
            { resource: "node", id: stage.id },
          );
        }
      });

      return reply.code(204).send();
    }

    // A work node is never deleted: its creation event references it, and events are
    // append-only by trigger, so a cascade would fail and a delete would lose the trail.
    // Archiving preserves both the row and the history, and is what the caller asked for.
    const node = work!;
    const nodeRuns = deps.runs.listRuns(node.id);
    // The lane the card sits in has to agree with the state it is in: archiving a
    // card whose stage still points at Intake left it drawn in Intake, so the
    // person saw their archive succeed and nothing change.
    const archivedStage = graph
      .listStageNodes(node.board_id)
      .find((stage) => stage.workflow_state === "archived");
    const archived = deps.transaction(() => {
      const updated = graph.updateWorkNode(node.id, {
        workflow_state: "archived",
        ...(archivedStage === undefined
          ? {}
          : { stage_node_id: stageNodeIdSchema.parse(archivedStage.id) }),
        updated_at: now,
      });
      deps.persistEvent(
        "node.updated",
        updated.board_id,
        {
          archived: true,
          reason: "delete_requested",
          run_count: nodeRuns.length,
          ...(archivedStage === undefined
            ? {}
            : { stage_node_id: archivedStage.id }),
        },
        updated.id,
      );
      return updated;
    });

    return reply.code(200).send(graph.getNode(archived.id) ?? archived);
  });
}
