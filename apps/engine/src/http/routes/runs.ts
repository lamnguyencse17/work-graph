import type { Event } from "@work-graph/contracts";
import type { FastifyInstance } from "fastify";
import type { CommentRepository } from "../../comments/repository";
import type { GraphRepository } from "../../graph/repository";
import type { QuestionRepository } from "../../questions/repository";
import { RunCommandError, type RunCommandService } from "../../runs/commands";
import type { RunRepository } from "../../runs/repository";
import { HttpError, notFound } from "../errors";
import {
  idParamsSchema,
  nodeQuestionParamsSchema,
  parseInput,
  runIdParamsSchema,
  runRetrySchema,
  runStartSchema,
} from "../schemas";

export interface RunRouteDeps {
  graph: GraphRepository;
  runs: RunRepository;
  runCommands: RunCommandService;
  comments: CommentRepository;
  /** The question store the escalation route hands a question to. */
  questions: QuestionRepository | undefined;
  transaction: <T>(callback: () => T) => T;
  publishEvent: (event: Event) => void;
  enqueueRun: ((runId: number) => void) | undefined;
  cancelRun: ((runId: number) => Promise<boolean>) | undefined;
}

/**
 * Starting, retrying and cancelling runs.
 *
 * Every start goes through `RunCommandService`, which is where the policy that
 * decides whether a card may run at all lives: a route that assembled a run
 * itself would be a second answer to that question.
 */
export function registerRunRoutes(
  app: FastifyInstance,
  deps: RunRouteDeps,
): void {
  const { graph, runs, runCommands } = deps;

  /**
   * A question the snapshot could not answer, handed to a run.
   *
   * The question is written into the card's requests first: a run reads those, and a
   * run started without one would not know what it was started for. Then the run is
   * queued through the same path a manual start takes, and the row keeps the pointer
   * so the panel can say where the answer went.
   */
  app.post("/api/nodes/:id/questions/:qid/escalate", async (request, reply) => {
    const { id, qid } = parseInput(nodeQuestionParamsSchema, request.params);
    parseInput(runStartSchema, request.body);
    const questions = deps.questions;
    if (questions === undefined) {
      throw new HttpError(
        409,
        "QUESTIONS_UNAVAILABLE",
        "Questions are not enabled on this engine.",
      );
    }
    const node = graph.getNode(id);
    if (node === null) throw notFound("node", id);
    const question = questions.get(qid);
    if (question === null || question.node_id !== id) {
      throw notFound("question", qid);
    }
    if (question.status === "queued" || question.status === "running") {
      throw new HttpError(
        409,
        "QUESTION_OPEN",
        "This question is still being answered; stop it before handing it to a run.",
        { node_id: id, question_id: qid },
      );
    }
    let queued;
    try {
      // One transaction: the comment, the run, and the hand-over that links the
      // question to it commit together or not at all. The comment is written
      // first, so a refused start would otherwise leave a card holding a request
      // nobody is answering; the link is written last, so a link that cannot be
      // recorded takes the run with it rather than leaving a question pointing at
      // nothing.
      queued = deps.transaction(() => {
        deps.comments.create({
          node_id: id,
          author: "human",
          body: `${question.body}\n\n(A question asked beside the card; this run is started to answer it.)`,
        });
        const started = runCommands.startManual(id);
        const handed = questions.handedTo(qid, started.run.id);
        return { ...started, handed };
      });
    } catch (error) {
      if (!(error instanceof RunCommandError)) throw error;
      throw new HttpError(
        error.code === "NODE_NOT_FOUND" ? 404 : 409,
        error.code,
        error.message,
        error.details,
      );
    }
    for (const event of queued.events) deps.publishEvent(event);
    deps.enqueueRun?.(queued.run.id);
    return reply
      .code(201)
      .send({ run: queued.run, question: queued.handed ?? question });
  });

  app.post("/api/nodes/:id/runs", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    parseInput(runStartSchema, request.body);
    let queued;
    try {
      queued = runCommands.startManual(id);
    } catch (error) {
      if (!(error instanceof RunCommandError)) throw error;
      const status = error.code === "NODE_NOT_FOUND" ? 404 : 409;
      throw new HttpError(status, error.code, error.message, error.details);
    }
    for (const event of queued.events) deps.publishEvent(event);
    deps.enqueueRun?.(queued.run.id);
    return reply
      .code(201)
      .send({ run: queued.run, event_id: queued.events[0]!.id });
  });

  app.post("/api/runs/:id/retry", async (request, reply) => {
    const { id } = parseInput(runIdParamsSchema, request.params);
    const input = parseInput(runRetrySchema, request.body);
    const failed = runs.getRun(id);
    if (failed === null) {
      throw notFound("run", id);
    }
    let queued;
    try {
      queued = runCommands.replacementFor(failed, input);
    } catch (error) {
      if (!(error instanceof RunCommandError)) throw error;
      // A missing node is a missing resource; everything else the service
      // refuses is a conflict with state the caller can see.
      throw new HttpError(
        error.code === "NODE_NOT_FOUND" ? 404 : 409,
        error.code,
        error.message,
        error.details,
      );
    }
    for (const event of queued.events) deps.publishEvent(event);
    deps.enqueueRun?.(queued.run.id);
    return reply
      .code(201)
      .send({ run: queued.run, event_id: queued.events[0]!.id });
  });

  app.post("/api/runs/:id/cancel", async (request) => {
    const { id } = parseInput(runIdParamsSchema, request.params);
    parseInput(runStartSchema, request.body);
    if (deps.cancelRun === undefined) {
      throw new HttpError(
        409,
        "RUNTIME_UNAVAILABLE",
        "Run supervisor is unavailable.",
      );
    }
    const cancelled = await deps.cancelRun(id);
    if (!cancelled) {
      throw new HttpError(
        409,
        "RUN_NOT_CANCELLABLE",
        "Run is not active or not owned by this engine.",
      );
    }
    return { cancelled: true };
  });
}
