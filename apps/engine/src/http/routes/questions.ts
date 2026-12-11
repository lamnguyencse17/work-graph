import {
  QUESTION_ATTACHMENT_BYTES,
  QUESTION_ATTACHMENT_LIMIT,
  questionCreateSchema,
} from "@work-graph/contracts";
import type { FastifyInstance } from "fastify";
import type { GraphRepository } from "../../graph/repository";
import {
  QuestionOpenError,
  type QuestionRepository,
} from "../../questions/repository";
import type { QuestionRunner } from "../../questions/runner";
import { HttpError, notFound } from "../errors";
import { idParamsSchema, parseInput } from "../schemas";

export interface QuestionRouteDeps {
  readonly graph: GraphRepository;
  readonly questions: QuestionRepository;
  readonly runner: QuestionRunner;
}

/**
 * Questions asked beside a card.
 *
 * Answering one is not a run and not a request: nothing is written to the card, no
 * run row appears, and the brief compiler never reads this table. The answer comes
 * back on the row, so the panel shows it beside the question that asked.
 */
/**
 * Four images at six megabytes arrive as base64, which is a third larger again,
 * plus the text. The engine's default 1 MiB JSON limit would refuse the second
 * screenshot before the contract could say why, so the ask carries its own bound.
 */
const ASK_BODY_LIMIT =
  Math.ceil((QUESTION_ATTACHMENT_LIMIT * QUESTION_ATTACHMENT_BYTES * 4) / 3) +
  65_536;

export function registerQuestionRoutes(
  app: FastifyInstance,
  deps: QuestionRouteDeps,
): void {
  app.get("/api/nodes/:id/questions", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    if (deps.graph.getNode(id) === null) throw notFound("node", id);
    return { questions: deps.questions.list(id) };
  });

  app.post(
    "/api/nodes/:id/questions",
    { bodyLimit: ASK_BODY_LIMIT },
    async (request, reply) => {
      const { id } = parseInput(idParamsSchema, request.params);
      const input = parseInput(questionCreateSchema, request.body);
      const node = deps.graph.getNode(id);
      if (node === null) throw notFound("node", id);
      if (node.workflow_state === "archived") {
        // Nothing on an archived card is read by anyone, and an answer nobody reads
        // is a model spend with no reader.
        throw new HttpError(
          409,
          "NODE_ARCHIVED",
          "This card is archived; unarchive it before asking a question.",
          { node_id: id },
        );
      }
      let question;
      try {
        question = deps.questions.create({ node_id: id, body: input.body });
      } catch (error) {
        if (error instanceof QuestionOpenError) {
          // One answer at a time: two in flight would both be written against the
          // same snapshot and the panel can only show one.
          throw new HttpError(
            409,
            "QUESTION_OPEN",
            "A question on this card is still being answered.",
            { node_id: id },
          );
        }
        throw error;
      }
      // The files are written before the answer starts: the snapshot the model is
      // handed names them, and on an answerer that takes images the bytes are read
      // from exactly this directory.
      const stored = deps.runner.storeAttachments(
        question.id,
        input.attachments,
      );
      if (stored.length > 0) {
        deps.questions.attached(question.id, stored);
        question = deps.questions.get(question.id) ?? question;
      }
      deps.runner.start(node, question);
      // The row as it was accepted. Re-reading it here would race the runner, which
      // marks it running immediately, and the answer is always the stored row anyway.
      return reply.code(202).send({ question });
    },
  );

  app.post("/api/questions/:id/cancel", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const question = deps.questions.get(id);
    if (question === null) throw notFound("question", id);
    // The row is settled here and only here: an engine that has no controller for
    // this question still ends it, otherwise a cancel that arrives after a restart
    // would leave the card refusing every question behind an open row.
    deps.runner.cancel(id);
    return { question: deps.questions.cancelled(id) ?? question };
  });
}
