import {
  stageNodeIdSchema,
  transitionProposalSchema,
  type Event,
  type JsonRecord,
  type JsonValue,
} from "@work-graph/contracts";
import type { GraphSnapshot } from "@work-graph/graph";
import type { FastifyInstance } from "fastify";
import {
  validateTransition,
  type TransitionValidationResult,
} from "@work-graph/workflow";
import type { EventBroker } from "../../events";
import type { GraphRepository } from "../../graph/repository";
import type { RunRepository } from "../../runs/repository";
import type { CommentRepository } from "../../comments/repository";
import type { WorkflowMetadataRepository } from "../../workflow/repository";
import { HttpError, notFound } from "../errors";
import {
  idParamsSchema,
  parseInput,
  transitionRequestSchema,
} from "../schemas";
import { systemClock, type Clock } from "../../runtime/clock";

export interface TransitionRouteDeps {
  graph: GraphRepository;
  /** Where a timestamp this route writes comes from. */
  readonly clock?: Clock;

  runs: RunRepository;
  workflow: WorkflowMetadataRepository;
  comments: CommentRepository;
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
  /** Work that lands in a lane that dispatches itself is started, as on creation. */
  onSettled?: (nodeId: string) => void;
}

/**
 * Whether entering either lane needs an approval the person's own move supplies.
 * Conditional policy stays conditional: it names a fact, and a fact is not an act.
 */
function approvalNeeded(
  targetColumn: { policy: { approval_policy: string } },
  currentColumn: { policy: { approval_policy: string } },
): boolean {
  return (
    targetColumn.policy.approval_policy === "human_required" ||
    currentColumn.policy.approval_policy === "human_required"
  );
}

function transitionRejection(
  validation: TransitionValidationResult,
  nodeId: string,
  runId: number,
  requiredChecks: readonly string[] = [],
  completedChecks: readonly string[] = [],
  checkResults: readonly {
    name: string;
    status: string;
    node_id: string;
    run_id: number;
  }[] = [],
): {
  accepted: false;
  reason: string;
  details: Record<string, unknown>;
} {
  const firstIssue = validation.issues[0];
  const missingCheck =
    firstIssue?.code === "required_check_missing"
      ? requiredChecks.find(
          (name) =>
            !completedChecks.includes(name) ||
            !checkResults.some(
              (check) =>
                check.name === name &&
                check.node_id === nodeId &&
                check.run_id === runId &&
                check.status === "passed",
            ),
        )
      : undefined;
  return {
    accepted: false,
    reason: firstIssue?.code.toUpperCase() ?? "TRANSITION_REJECTED",
    details:
      missingCheck === undefined
        ? { issues: validation.issues }
        : { check: missingCheck },
  };
}

/**
 * A transition is a proposal the engine validates, never a state change the caller
 * makes: the route reads the board, asks the workflow package whether the move is
 * allowed, records the verdict either way, and only then writes the new state.
 */
export function registerTransitionRoutes(
  app: FastifyInstance,
  deps: TransitionRouteDeps,
): void {
  const { graph, runs, workflow, comments } = deps;
  const clock = deps.clock ?? systemClock;

  app.post("/api/nodes/:id/transitions", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const input = parseInput(transitionRequestSchema, request.body);
    const node = graph.getNode(id);
    if (node === null) {
      throw notFound("node", id);
    }
    if (node.stage_node_id === null) {
      // Work the board owns and no lane holds has no current column to leave, so a
      // proposal against it is refused as a workflow state rather than reported as
      // engine corruption. The run-start path answers the same shape with 409.
      throw new HttpError(
        409,
        "STAGE_REQUIRED",
        `Node ${id} is not in a stage, so it has no state to transition from.`,
        { issues: [{ path: ["node", "stage_node_id"], message: "no stage" }] },
      );
    }

    const run = runs.getRun(input.run_id);
    if (run === null) {
      throw notFound("run", input.run_id);
    }
    const board = graph.getBoard(node.board_id);
    if (board === null) {
      throw notFound("board", node.board_id);
    }

    const proposal = transitionProposalSchema.parse({
      node_id: id,
      run_id: input.run_id,
      proposed_state: input.proposed_state,
      summary: input.summary,
      evidence: input.evidence,
      completed_checks: input.completed_checks,
      unresolved_risks: input.unresolved_risks,
      approval_request: input.approval_request,
    });

    const outcome = deps.transaction(() => {
      const snapshot = deps.loadSnapshot(node.board_id);
      const currentColumn = snapshot.columns.find(
        (column) => column.id === node.stage_node_id,
      );
      const targetColumn = snapshot.columns.find(
        (column) => column.workflow_state === proposal.proposed_state,
      );

      if (currentColumn === undefined) {
        throw new HttpError(
          500,
          "GRAPH_STATE_INVALID",
          "The node's current column is missing.",
        );
      }

      if (targetColumn === undefined) {
        const validation: TransitionValidationResult = {
          valid: false,
          issues: [
            {
              code: "transition_not_allowed",
              message: `No column exists for proposed state ${proposal.proposed_state}.`,
              path: ["proposal", "proposed_state"],
            },
          ],
        };
        return transitionRejection(validation, node.id, run.id);
      }

      const checkResults = workflow.listCheckResults(run.id).map((check) => ({
        name: check.name,
        status: check.status,
        node_id: check.node_id,
        run_id: check.run_id,
      }));
      // What the card itself holds, which is what an exit criterion names. These
      // routes are the person's surface — the engine's own moves never come
      // through HTTP — so the actor is the human at the board, and the run the
      // proposal names is the evidence behind the move rather than a live owner.
      const facts = new Map<string, JsonValue>([
        [
          "review_decision_recorded",
          node.last_run_id !== null &&
            comments.hasAnswerForRun(node.last_run_id),
        ],
        [
          "completion_evidence_recorded",
          workflow
            .listArtifacts({ nodeId: node.id })
            .some((artifact) => artifact.status === "available"),
        ],
      ]);
      // The person dragging the card is the approval a human-required lane asks
      // for; a proposal that carries none gets theirs, recorded as theirs, rather
      // than being refused for lacking a request the person cannot make twice.
      const approvedProposal =
        proposal.approval_request === null &&
        approvalNeeded(targetColumn, currentColumn)
          ? {
              ...proposal,
              approval_request: {
                approver: "human" as const,
                reason: "Moved by the person at the board.",
              },
            }
          : proposal;
      const validation = validateTransition({
        proposal: approvedProposal,
        node,
        run,
        currentColumn,
        targetColumn,
        graph: snapshot,
        board,
        profiles: graph.listProviderProfiles(),
        facts,
        actor: "human",
        targetWipCount: snapshot.nodes.filter(
          (candidate) =>
            candidate.stage_node_id === targetColumn.id &&
            candidate.id !== node.id,
        ).length,
        artifacts: workflow
          .listArtifacts({ nodeId: node.id })
          .flatMap((artifact) =>
            artifact.run_id === null
              ? []
              : [
                  {
                    id: artifact.id,
                    name: artifact.name,
                    node_id: artifact.node_id,
                    run_id: artifact.run_id,
                    available: artifact.status === "available",
                  },
                ],
          ),
        checks: checkResults,
      });

      if (!validation.valid) {
        return transitionRejection(
          validation,
          node.id,
          run.id,
          [
            ...new Set([
              ...currentColumn.policy.required_checks,
              ...targetColumn.policy.required_checks,
            ]),
          ],
          proposal.completed_checks,
          checkResults,
        );
      }

      const now = clock();
      runs.recordTransition({
        board_id: node.board_id,
        node_id: node.id,
        run_id: run.id,
        from_state: node.workflow_state,
        to_state: targetColumn.workflow_state,
        proposal,
        validation,
        actor_type: "human",
        actor_id: "human",
      });
      const updated = graph.updateWorkNode(node.id, {
        workflow_state: targetColumn.workflow_state,
        stage_node_id: stageNodeIdSchema.parse(targetColumn.id),
        updated_at: now,
      });
      const event = deps.persistEvent(
        "node.transition_accepted",
        node.board_id,
        {},
        node.id,
        run.id,
      );

      return { accepted: true as const, node: updated, event };
    });
    if (!outcome.accepted) return outcome;
    deps.publishEvent(outcome.event);
    deps.onSettled?.(outcome.node.id);

    return {
      accepted: outcome.accepted,
      node: outcome.node,
      event_id: outcome.event.id,
    };
  });
}
