import {
  boardIdSchema,
  nodeIdSchema,
  runIdSchema,
  type Event,
  type JsonRecord,
} from "@work-graph/contracts";
import type {
  ExecutorResolution,
  GraphSnapshot,
  ReviewerResolution,
} from "@work-graph/graph";
import { resolveExecutor, resolveReviewer } from "@work-graph/workflow";
import { notFound, validationError } from "../http/errors";
import type { GraphRepository, LoadGraphSnapshotOptions } from "./repository";

/**
 * What the engine derives before any route answers: the snapshot every handler reads
 * through, the audit event every write appends, and the stage-order rule every stage
 * write shares.
 *
 * These lived inside `buildServer` as closures over the repositories, which put the
 * API's invariants in the function that assembles Fastify. They are graph and run
 * concerns: they take their repositories as arguments, they never touch a request,
 * and a second surface (a CLI, a worker) can call them without an HTTP layer.
 */

/** The shape an engine event is appended in: an event before it has an id. */
export type AppendEventInput = Omit<Event, "id" | "created_at">;

export interface EventAppender {
  /**
   * Typed from the contract rather than restated here: a second copy of the input
   * shape drifts the moment the contract brands an id, and the drift showed up as
   * the appender quietly widening to `unknown`.
   */
  appendEvent(event: AppendEventInput): Event;
}

/** The one shape an engine-authored event is written in. */
export function appendEngineEvent<A extends EventAppender>(
  runs: A,
  type: Event["type"],
  boardId: string,
  payload: JsonRecord = {},
  nodeId: string | null = null,
  runId: number | null = null,
): ReturnType<A["appendEvent"]> {
  return runs.appendEvent({
    // The concrete appender's return type is what the caller gets back.
    // The brand enters here: this is the one place an audit event is built from
    // plain ids, so the parse is the boundary rather than a cast at every caller.
    board_id: boardIdSchema.parse(boardId),
    node_id: nodeId === null ? null : nodeIdSchema.parse(nodeId),
    run_id: runId === null ? null : runIdSchema.parse(runId),
    type,
    actor_type: "engine",
    actor_id: "engine",
    payload,
  }) as ReturnType<A["appendEvent"]>;
}

/**
 * A stage's order is a lane's position, so it has to be unique per board. The unique
 * index would refuse the write, but its error names a column; this names the position
 * the person picked and what already holds it.
 */
export function assertStageOrderFree(
  graph: GraphRepository,
  boardId: string,
  order: number,
  exceptStageId: string | null,
): void {
  const taken = graph
    .listStageNodes(boardId)
    .find((stage) => stage.order === order && stage.id !== exceptStageId);
  if (taken === undefined) return;
  throw validationError(`Order ${order} is already taken on this board.`, [
    {
      path: ["order"],
      message: `Stage ${taken.id} ("${taken.title}") already occupies order ${order}.`,
    },
  ]);
}

/**
 * The board as every route reads it: the stored graph plus, per placed work node, the
 * executor and reviewer the resolution walk picks. The UI renders this verdict instead
 * of re-deriving it, so the two can never disagree.
 */
export function loadGraphSnapshot(
  graph: GraphRepository,
  boardId: string,
  options: LoadGraphSnapshotOptions = {},
): GraphSnapshot {
  const board = graph.getBoard(boardId);
  if (board === null) {
    throw notFound("board", boardId);
  }

  const initial = graph.loadGraphSnapshot(boardId, options);
  const profiles = graph.listProviderProfiles();
  const columnsById = new Map(
    initial.columns.map((column) => [column.id, column]),
  );
  const executorResolutions = new Map<string, ExecutorResolution | null>();
  const reviewerResolutions = new Map<string, ReviewerResolution | null>();

  for (const node of initial.nodes) {
    const column =
      node.stage_node_id === null
        ? undefined
        : columnsById.get(node.stage_node_id);
    if (column === undefined) {
      continue;
    }

    const executor = resolveExecutor({
      node,
      column,
      board,
      profiles,
      role: "worker",
    });
    executorResolutions.set(
      node.id,
      executor.ok &&
        executor.platform !== null &&
        executor.profile_id !== null &&
        executor.model !== null
        ? {
            platform: executor.platform,
            profile_id: executor.profile_id,
            model: executor.model,
            available: true,
          }
        : null,
    );

    const reviewer = resolveReviewer({
      node,
      column,
      profiles,
      executorProfileId: executor.profile_id,
      boardReviewerProfileId: board.default_reviewer_profile_id ?? null,
    });
    reviewerResolutions.set(
      node.id,
      reviewer.ok && reviewer.profile_id !== null
        ? {
            profile_id: reviewer.profile_id,
            available: true,
            separate: reviewer.profile_id !== executor.profile_id,
          }
        : null,
    );
  }

  return {
    ...initial,
    executor_resolutions: executorResolutions,
    reviewer_resolutions: reviewerResolutions,
  };
}
