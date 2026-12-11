import { commentCreateSchema } from "@work-graph/contracts";
import type { FastifyInstance } from "fastify";
import type { CommentRepository } from "../../comments/repository";
import type { GraphRepository } from "../../graph/repository";
import { HttpError, notFound } from "../errors";
import { idParamsSchema, parseInput } from "../schemas";

export interface CommentRouteDeps {
  readonly graph: GraphRepository;
  readonly comments: CommentRepository;
}

/**
 * A card's requests. Appending is the whole surface: the record is what the
 * engine reads, so there is no edit and no delete to offer.
 */
export function registerCommentRoutes(
  app: FastifyInstance,
  deps: CommentRouteDeps,
): void {
  app.get("/api/nodes/:id/comments", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    if (deps.graph.getNode(id) === null) {
      throw notFound("node", id);
    }
    return { comments: deps.comments.list(id) };
  });

  app.post("/api/nodes/:id/comments", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const input = parseInput(commentCreateSchema, request.body);
    const node = deps.graph.getNode(id);
    if (node === null) {
      throw notFound("node", id);
    }
    if (node.workflow_state === "archived") {
      // An archived card takes no new work, so a request on it would sit forever
      // in a thread no run will ever read.
      throw new HttpError(
        409,
        "NODE_ARCHIVED",
        "This card is archived; unarchive it before adding a request.",
        { node_id: id },
      );
    }
    const comment = deps.comments.create({
      node_id: id,
      author: "human",
      body: input.body,
    });
    return reply.code(201).send({ comment });
  });
}
