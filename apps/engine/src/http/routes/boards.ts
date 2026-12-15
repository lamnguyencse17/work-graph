import { randomUUID } from "node:crypto";
import { boardIdSchema } from "@work-graph/contracts";
import { evaluateAllReadiness } from "@work-graph/graph";
import type { FastifyInstance } from "fastify";
import type { DatabaseHandle } from "../../db/client";
import { buildBoardStages } from "../../graph/board-templates";
import type { GraphSnapshot } from "@work-graph/graph";
import type { GraphRepository } from "../../graph/repository";
import { assertUsableDefault } from "../../providers/profile-policy";
import { HttpError, notFound } from "../errors";
import {
  boardCreateSchema,
  boardPatchSchema,
  idParamsSchema,
  parseInput,
} from "../schemas";
import { systemClock, type Clock } from "../../runtime/clock";

export interface BoardRouteDeps {
  graph: GraphRepository;
  database: DatabaseHandle;
  platforms: Parameters<typeof assertUsableDefault>[1];
  /** Where a timestamp this route writes comes from. */
  readonly clock?: Clock;

  /** The snapshot the readiness evaluator reads, built by the composition root. */
  loadSnapshot: (boardId: string) => GraphSnapshot;
}

/** The newest event on a board, so a client knows where its replay starts. */
function latestEventId(database: DatabaseHandle, boardId: string): number {
  const row = database.sqlite
    .prepare("select coalesce(max(id), 0) as id from events where board_id = ?")
    .get(boardId) as { id: number };
  return row.id;
}

/**
 * Boards: the container every card and lane belongs to.
 *
 * A board's own row carries no execution of its own — what runs is a lane or a
 * card — so these routes are the shape of the container plus the graph read the
 * screens draw.
 */
export function registerBoardRoutes(
  app: FastifyInstance,
  deps: BoardRouteDeps,
): void {
  const { graph, database } = deps;
  const clock = deps.clock ?? systemClock;

  app.get("/api/boards", async () => {
    const boards = graph.listBoards().map((board) => ({
      ...board,
      latest_event_id: latestEventId(database, board.id),
    }));
    return { boards };
  });

  app.post("/api/boards", async (request, reply) => {
    const input = parseInput(boardCreateSchema, request.body);
    assertUsableDefault(
      graph,
      deps.platforms,
      input.default_executor_profile_id,
      "worker",
      "default_executor_profile_id",
    );
    assertUsableDefault(
      graph,
      deps.platforms,
      input.default_reviewer_profile_id,
      "reviewer",
      "default_reviewer_profile_id",
    );
    const now = clock();
    const board = database.transaction(() => {
      const created = graph.createBoard({
        id: boardIdSchema.parse(`b_${randomUUID()}`),
        name: input.name,
        goal: input.goal,
        default_executor_profile_id: input.default_executor_profile_id,
        default_reviewer_profile_id: input.default_reviewer_profile_id,
        allow_decompose: input.allow_decompose,
        created_at: now,
        updated_at: now,
      });

      for (const stage of buildBoardStages(
        created.id,
        input.template,
        input.stages,
        now,
      )) {
        graph.createStageNode(stage);
      }

      return created;
    });

    return reply.code(201).send({
      ...board,
      latest_event_id: latestEventId(database, board.id),
    });
  });

  app.patch("/api/boards/:id", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const patch = parseInput(boardPatchSchema, request.body);
    const existing = graph.getBoard(id);
    if (existing === null) {
      throw new HttpError(
        404,
        "BOARD_NOT_FOUND",
        `Board ${id} was not found.`,
        {
          resource: "board",
          id,
        },
      );
    }

    if (patch.default_executor_profile_id !== undefined) {
      assertUsableDefault(
        graph,
        deps.platforms,
        patch.default_executor_profile_id,
        "worker",
        "default_executor_profile_id",
      );
    }
    if (patch.default_reviewer_profile_id !== undefined) {
      assertUsableDefault(
        graph,
        deps.platforms,
        patch.default_reviewer_profile_id,
        "reviewer",
        "default_reviewer_profile_id",
      );
    }

    const updated = graph.updateBoard(id, {
      ...patch,
      updated_at: clock(),
    });

    return {
      ...updated,
      latest_event_id: latestEventId(database, updated.id),
    };
  });

  /**
   * Everything a screen needs to draw a board: its lanes and cards by their
   * canonical names, the edges, the readiness verdict the engine itself would
   * apply, and the newest event id.
   */
  app.get("/api/boards/:id/graph", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const board = graph.getBoard(id);
    if (board === null) {
      throw notFound("board", id);
    }

    const snapshot = deps.loadSnapshot(id);
    const readiness = evaluateAllReadiness(snapshot);
    const ready = readiness.filter((result) => result.ready).length;
    const latestEvent = latestEventId(database, id);

    return {
      board: { ...board, latest_event_id: latestEvent },
      stage_nodes: graph.listStageNodes(id),
      work_nodes: graph.listWorkNodes(id),
      edges: snapshot.edges,
      runs: snapshot.runs,
      interactions: snapshot.interactions,
      latest_event_id: latestEvent,
      readiness,
      readiness_summary: {
        total: readiness.length,
        ready,
        blocked: readiness.length - ready,
      },
    };
  });
}
