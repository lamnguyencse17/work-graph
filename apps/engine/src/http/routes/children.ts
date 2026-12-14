import {
  workNodeSchema,
  type Edge,
  type Event,
  type JsonRecord,
} from "@work-graph/contracts";
import type { GraphSnapshot } from "@work-graph/graph";
import { effectiveAllowDecompose } from "@work-graph/workflow";
import type { FastifyInstance } from "fastify";
import { randomUUID } from "node:crypto";
import type { EventBroker } from "../../events";
import type { GraphRepository } from "../../graph/repository";
import type { RunRepository } from "../../runs/repository";
import { HttpError, notFound } from "../errors";
import { childCreateSchema, idParamsSchema, parseInput } from "../schemas";
import { systemClock, type Clock } from "../../runtime/clock";

/**
 * How many children one card may fan out into. A bound is not a policy: it exists
 * so a run that mistakes a card for a backlog cannot turn one review into thirty.
 */
export const MAX_CHILDREN_PER_NODE = 12;

export interface ChildRouteDeps {
  graph: GraphRepository;
  /** Where a timestamp this route writes comes from. */
  readonly clock?: Clock;

  runs: RunRepository;
  loadSnapshot: (boardId: string) => GraphSnapshot;
  persistEvent: (
    type: Event["type"],
    boardId: string,
    payload?: JsonRecord,
    nodeId?: string | null,
    runId?: number | null,
  ) => Parameters<EventBroker["publish"]>[0];
  publishEvent: (event: Parameters<EventBroker["publish"]>[0]) => void;
  transaction: <T>(callback: () => T) => T;
  /** The child is work like any other, so it is dispatched like any other. */
  onSettled?: (nodeId: string) => void;
}

/**
 * A child card, created by the run that picked its parent up.
 *
 * The grant is read here, not in the brief: `allow_decompose` on the card or its
 * stage decides, and a run whose card carries no grant is refused whatever its
 * prompt told it. A child is never itself decomposable, which bounds the fan-out
 * at one level — the same "decompose, don't recurse" rule the pattern came with.
 */
export function registerChildRoutes(
  app: FastifyInstance,
  deps: ChildRouteDeps,
): void {
  const { graph, runs } = deps;
  const clock = deps.clock ?? systemClock;

  app.post("/api/nodes/:id/children", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const input = parseInput(childCreateSchema, request.body);
    const parent = graph.getNode(id);
    if (parent === null) {
      throw notFound("node", id);
    }
    const run = runs.getRun(input.run_id);
    if (run === null) {
      throw notFound("run", input.run_id);
    }
    if (run.node_id !== parent.id) {
      throw new HttpError(
        409,
        "RUN_NODE_MISMATCH",
        `Run ${run.id} belongs to another node, so it cannot split ${parent.id}.`,
      );
    }
    if (parent.stage_node_id === null) {
      throw new HttpError(
        409,
        "STAGE_REQUIRED",
        `Node ${parent.id} is not in a stage, so its policy cannot grant decomposition.`,
        { issues: [{ path: ["node", "stage_node_id"], message: "no stage" }] },
      );
    }
    const stage = graph.getStageColumn(parent.stage_node_id);
    if (stage === null) {
      throw new HttpError(
        500,
        "GRAPH_STATE_INVALID",
        "The node's stage is missing.",
      );
    }
    const boardDefault =
      graph.getBoard(parent.board_id)?.allow_decompose ?? false;
    if (!effectiveAllowDecompose(parent, stage, boardDefault)) {
      throw new HttpError(
        409,
        "DECOMPOSE_NOT_GRANTED",
        `Node ${parent.id} has not been granted decomposition, so it stays one card.`,
        {
          issues: [
            {
              path: ["node", "allow_decompose_override"],
              message: "decomposition is not granted at the node or its stage",
            },
          ],
        },
      );
    }
    const existing = deps
      .loadSnapshot(parent.board_id)
      .edges.filter(
        (edge) =>
          edge.type === "decomposes" && edge.source_node_id === parent.id,
      );
    if (existing.length >= MAX_CHILDREN_PER_NODE) {
      throw new HttpError(
        409,
        "DECOMPOSE_LIMIT",
        `Node ${parent.id} already has ${existing.length} children, which is the most one card may have.`,
      );
    }

    const now = clock();
    const child = workNodeSchema.parse({
      id: `n_${randomUUID()}`,
      board_id: parent.board_id,
      kind: "work",
      title: input.title,
      body: input.body,
      // A child lands beside its parent so the pickup treats it the same way.
      workflow_state: parent.workflow_state,
      stage_node_id: parent.stage_node_id,
      parent_node_id: parent.id,
      executor_platform: null,
      executor_profile_id: null,
      model_override: null,
      reviewer_profile_id: null,
      review_required: false,
      // One level only: a child cannot split itself again.
      allow_decompose_override: false,
      retry_policy: stage.retry_policy,
      workspace_id: null,
      priority: input.priority,
      acceptance_criteria: input.acceptance_criteria,
      result: null,
      metadata: {},
      created_at: now,
      updated_at: now,
      completed_at: null,
      external_ref: null,
      policy_version: null,
      last_run_id: null,
    });

    const write = deps.transaction(() => {
      const created = graph.createWorkNode(child);
      const blocks: Edge = {
        id: `e_${randomUUID()}`,
        board_id: parent.board_id,
        source_node_id: created.id,
        target_node_id: parent.id,
        type: "blocks",
        required: true,
        label: null,
        metadata: {},
        created_at: now,
      };
      const decomposes: Edge = {
        id: `e_${randomUUID()}`,
        board_id: parent.board_id,
        source_node_id: parent.id,
        target_node_id: created.id,
        type: "decomposes",
        required: false,
        label: null,
        metadata: {},
        created_at: now,
      };
      graph.createEdge(blocks);
      graph.createEdge(decomposes);
      // An event that names both a node and a run is bound to that run's node, so
      // the child's creation names only the child, and the two edges — which are
      // the parent's relationship — carry the run that asked for them.
      const nodeCreated = deps.persistEvent(
        "node.created",
        parent.board_id,
        { parent_node_id: parent.id, decomposed_by_run: run.id },
        created.id,
        null,
      );
      const edgeCreated = deps.persistEvent(
        "edge.created",
        parent.board_id,
        {
          edge_id: blocks.id,
          source_node_id: blocks.source_node_id,
          target_node_id: blocks.target_node_id,
          type: blocks.type,
        },
        parent.id,
        run.id,
      );
      return { child: created, events: [nodeCreated, edgeCreated] };
    });
    for (const event of write.events) deps.publishEvent(event);
    deps.onSettled?.(write.child.id);

    return reply.code(201).send(write.child);
  });
}
