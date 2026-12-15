import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { edgeSchema, type Event, type JsonRecord } from "@work-graph/contracts";
import {
  evaluateAllReadiness,
  type GraphSnapshot,
  type ReadinessResult,
} from "@work-graph/graph";
import type { FastifyInstance } from "fastify";
import type { DatabaseHandle } from "../../db/client";
import type { GraphRepository } from "../../graph/repository";
import { notFound, validationError } from "../errors";
import { edgeCreateSchema, idParamsSchema, parseInput } from "../schemas";
import { systemClock, type Clock } from "../../runtime/clock";

export interface EdgeRouteDeps {
  graph: GraphRepository;
  /** Where a timestamp this route writes comes from. */
  readonly clock?: Clock;

  database: DatabaseHandle;
  loadSnapshot: (boardId: string) => GraphSnapshot;
  persistEvent: (
    type: Event["type"],
    boardId: string,
    payload?: JsonRecord,
    nodeId?: string | null,
    runId?: number | null,
  ) => Event;
  publishEvent: (event: Event) => void;
}

/** The cards whose readiness the write changed, sorted so a client can diff it. */
function changedReadiness(
  before: readonly ReadinessResult[],
  after: readonly ReadinessResult[],
): string[] {
  const afterByNode = new Map(after.map((result) => [result.node_id, result]));
  return before
    .filter((result) => {
      const next = afterByNode.get(result.node_id);
      return next === undefined || !isDeepStrictEqual(result, next);
    })
    .map((result) => result.node_id)
    .sort();
}

/**
 * Edges: the dependency the engine reads to decide whether a card may start.
 *
 * A write answers what readiness it changed, because the screen has to redraw
 * the cards a new blocker unblocks — and because a client that has to re-derive
 * that rule would be the second implementation of it.
 */
export function registerEdgeRoutes(
  app: FastifyInstance,
  deps: EdgeRouteDeps,
): void {
  const { graph, database } = deps;
  const clock = deps.clock ?? systemClock;

  app.post("/api/edges", async (request, reply) => {
    const input = parseInput(edgeCreateSchema, request.body);
    if (graph.getBoard(input.board_id) === null) {
      throw notFound("board", input.board_id);
    }

    const source = graph.getNode(input.source_node_id);
    if (source === null) {
      throw notFound("node", input.source_node_id);
    }
    const target = graph.getNode(input.target_node_id);
    if (target === null) {
      throw notFound("node", input.target_node_id);
    }
    if (
      source.board_id !== input.board_id ||
      target.board_id !== input.board_id
    ) {
      throw validationError("Edge endpoints must belong to the board.", [
        {
          path: ["board_id"],
          message: "Both edge endpoints must belong to board_id.",
        },
      ]);
    }

    const candidate = edgeSchema.parse({
      id: `e_${randomUUID()}`,
      board_id: input.board_id,
      source_node_id: input.source_node_id,
      target_node_id: input.target_node_id,
      type: input.type,
      required: input.required,
      label: input.label,
      metadata: input.metadata,
      created_at: clock(),
    });

    const write = database.transaction(() => {
      const edge = graph.createEdge(candidate);
      const event = deps.persistEvent("edge.created", edge.board_id, {
        edge_id: edge.id,
        source_node_id: edge.source_node_id,
        target_node_id: edge.target_node_id,
        type: edge.type,
      });
      return { edge, event };
    });
    deps.publishEvent(write.event);

    return reply.code(201).send(write.edge);
  });

  app.delete("/api/edges/:id", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const existing = graph.getEdge(id);
    if (existing === null) {
      throw notFound("edge", id);
    }

    const before = evaluateAllReadiness(deps.loadSnapshot(existing.board_id));
    const write = database.transaction(() => {
      const deleted = graph.deleteEdge(id);
      if (!deleted) {
        throw notFound("edge", id);
      }
      const event = deps.persistEvent("edge.removed", existing.board_id, {
        edge_id: existing.id,
        source_node_id: existing.source_node_id,
        target_node_id: existing.target_node_id,
        type: existing.type,
      });
      return { deleted, event };
    });
    deps.publishEvent(write.event);
    const after = evaluateAllReadiness(deps.loadSnapshot(existing.board_id));

    return {
      deleted: write.deleted,
      readiness_changed: changedReadiness(before, after),
    };
  });
}
