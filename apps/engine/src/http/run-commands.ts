import {
  runCommandKindSchema,
  runCommandSubmissionSchema,
  acceptedCommandEventPayload,
  type Event,
  type JsonRecord,
  type RunCommand,
} from "@work-graph/contracts";
import type { FastifyInstance } from "fastify";
import type { GraphRepository } from "../graph/repository";
import { LIVE_RUN_STATUSES } from "../runs/lifecycle";
import type { RunRepository } from "../runs/repository";
import {
  DurableRunCommandError,
  type DurableRunCommandService,
} from "../runs/commands-service";
import type { WorkflowMetadataRepository } from "../workflow/repository";
import { HttpError, notFound, validationError } from "./errors";
import { parseInput, runIdParamsSchema } from "./schemas";

export interface RunCommandRouteOptions {
  readonly runs: Pick<RunRepository, "getRun">;
  readonly graph: Pick<GraphRepository, "getNode">;
  readonly workflow: Pick<WorkflowMetadataRepository, "getInteraction">;
  readonly durableCommands: DurableRunCommandService;
  readonly cancelRun?: (runId: number) => Promise<boolean>;
  readonly persistEvent: (
    type: Event["type"],
    boardId: string,
    payload: JsonRecord,
    nodeId: string | null,
    runId: number | null,
  ) => Event;
  readonly publishEvent: (event: Event) => void;
  readonly transaction: <T>(callback: () => T) => T;
}

/**
 * A command is accepted, not executed. Interrupt maps onto the existing
 * cancellation path and never creates a durable row; steer and answer persist
 * first and reach a provider only when an executor claims them.
 */
export function registerRunCommandRoutes(
  app: FastifyInstance,
  options: RunCommandRouteOptions,
): void {
  app.get("/api/runs/:id/commands", async (request) => {
    const { id } = parseInput(runIdParamsSchema, request.params);
    if (options.runs.getRun(id) === null) {
      throw notFound("run", id);
    }
    return { commands: options.durableCommands.listForRun(id) };
  });

  app.post("/api/runs/:id/commands", async (request, reply) => {
    const { id } = parseInput(runIdParamsSchema, request.params);
    const body = request.body;
    if (typeof body !== "object" || body === null || Array.isArray(body)) {
      throw validationError("Command body must be a JSON object.", [
        { path: [], message: "Command body must be a JSON object." },
      ]);
    }
    const run = options.runs.getRun(id);
    if (run === null) {
      throw notFound("run", id);
    }

    const kind = (body as { kind?: unknown }).kind;
    if (typeof kind !== "string") {
      throw validationError("Command kind is required.", [
        { path: ["kind"], message: "Command kind is required." },
      ]);
    }
    if (!runCommandKindSchema.safeParse(kind).success) {
      throw new HttpError(
        409,
        "COMMAND_UNSUPPORTED",
        "Command kind is not supported.",
      );
    }
    const parsed = runCommandSubmissionSchema.safeParse(body);
    if (!parsed.success) {
      throw new HttpError(
        400,
        "COMMAND_INVALID",
        "Command payload is invalid.",
        {
          issues: parsed.error.issues,
        },
      );
    }
    const submission = parsed.data;

    if (submission.kind === "interrupt") {
      if (options.cancelRun === undefined) {
        throw new HttpError(
          409,
          "RUNTIME_UNAVAILABLE",
          "Run supervisor is unavailable.",
        );
      }
      const cancelled = await options.cancelRun(id);
      if (!cancelled) {
        throw new HttpError(
          409,
          "RUN_NOT_CANCELLABLE",
          "Run is not active or not owned by this engine.",
        );
      }
      return { accepted: true, cancelled: true };
    }

    // `provider_capabilities` becomes immutable the moment the run's provider
    // snapshot is written, so a stored command's capability cannot change.
    //
    // Steering is mid-run input: it edits a turn that is already running, so the
    // capability that gates it is `mid_run_input`. An answer is not: it resolves
    // a dialog the run is blocked on, and the capability for that is a dialog the
    // adapter advertised — which the interaction check below reads directly. A
    // print-mode Claude run blocks on a permission ask while advertising no
    // mid-run input at all, so gating answers here would refuse the only surface
    // that can unblock it.
    if (
      submission.kind === "steer" &&
      run.provider_capabilities?.mid_run_input !== true
    ) {
      throw new HttpError(
        409,
        "COMMAND_UNSUPPORTED",
        "Run does not accept mid-run input.",
        { capability: "mid_run_input" },
      );
    }

    if (submission.kind === "answer") {
      const interaction = options.workflow.getInteraction(
        submission.payload.interaction_id,
      );
      if (interaction === null) {
        throw notFound("interaction", submission.payload.interaction_id);
      }
      // An expired dialog is answerable once its run has ended: the answer can no
      // longer resolve the dialog, so the supervisor settles it as the input that
      // continues the work. While the run is still live the answer belongs to a
      // turn that has stopped waiting, and taking it would apply it to nothing.
      const expiredAfterRun =
        interaction.status === "expired" &&
        !LIVE_RUN_STATUSES.includes(run.status);
      if (
        interaction.run_id !== id ||
        (interaction.status !== "waiting" && !expiredAfterRun)
      ) {
        throw new HttpError(
          409,
          "COMMAND_INTERACTION_MISMATCH",
          "Interaction is not waiting on this run.",
          {
            interaction_id: interaction.id,
            run_id: id,
            status: interaction.status,
          },
        );
      }
    }

    const node = options.graph.getNode(run.node_id);
    if (node === null) {
      throw notFound("node", run.node_id);
    }

    let outcome: {
      readonly command: RunCommand;
      readonly created: boolean;
      readonly event: Event | null;
    };
    try {
      outcome = options.transaction(() => {
        const submitted = options.durableCommands.submit(id, submission);
        if (submission.kind === "answer" && submitted.created) {
          // The duplicate fence reads the transaction it just wrote to, so two
          // submissions cannot both observe "no pending answer". A replay of the
          // same `idempotency_key` arrives with `created: false` and is not a
          // second answer, so it must not be refused here — otherwise a client
          // retrying after a timeout cannot tell a lost response from a rejected
          // answer.
          const alreadyPending = options.durableCommands
            .listForRun(id)
            .some(
              (command) =>
                command.id !== submitted.command.id &&
                command.kind === "answer" &&
                (command.state === "accepted" ||
                  command.state === "claimed" ||
                  command.state === "applied") &&
                command.payload.interaction_id ===
                  submission.payload.interaction_id,
            );
          if (alreadyPending) {
            throw new HttpError(
              409,
              "COMMAND_INTERACTION_MISMATCH",
              "Interaction already has a pending answer.",
              {
                interaction_id: submission.payload.interaction_id,
                run_id: id,
              },
            );
          }
        }
        const event: Event | null = submitted.created
          ? options.persistEvent(
              "run.command.accepted",
              node.board_id,
              acceptedCommandEventPayload(submitted.command),
              node.id,
              id,
            )
          : null;
        return { ...submitted, event };
      });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (!(error instanceof DurableRunCommandError)) throw error;
      const status =
        error.code === "COMMAND_RUN_MISSING"
          ? 404
          : error.code === "COMMAND_INVALID"
            ? 400
            : 409;
      throw new HttpError(
        status,
        error.code,
        error.message,
        error.details ?? {},
      );
    }
    if (outcome.event !== null) options.publishEvent(outcome.event);

    return reply.code(outcome.created ? 201 : 200).send({
      command: outcome.command,
      event_id: outcome.event === null ? null : outcome.event.id,
    });
  });
}
