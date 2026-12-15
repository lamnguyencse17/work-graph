import {
  nodeIdSchema,
  runIdSchema,
  type Event,
  type Run,
  type WorkNode,
} from "@work-graph/contracts";
import { planReviewRun } from "../runs/review";
import type { SupervisorContext } from "./supervisor";

/**
 * The review a completed run earns.
 *
 * Review planning is deliberately outside the terminal transaction: planning
 * parses every node, profile, and edge on the board, and creating a run
 * validates lineage, so a malformed row anywhere would otherwise roll back a
 * finished run and lose its work. A review that cannot be created is reported,
 * and the completed run stands.
 */
export function settleReview(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
): void {
  try {
    host.inTransaction(() => {
      for (const event of planReviewEvents(host, run, node)) {
        host.publish(event);
      }
    });
  } catch (error) {
    host.reportError("review_plan", error, run.id);
  }
}

/**
 * The review a completed run earns, or the reason it earned none. A run that
 * already has a review never earns a second one.
 */
function planReviewEvents(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
): Event[] {
  if (run.status !== "completed" || run.role !== "worker") return [];
  if (host.runs.findReviewRun(run.id) !== null) return [];

  const snapshot = host.graph.loadGraphSnapshot(node.board_id);
  const column = snapshot.columns.find(
    (candidate) => candidate.id === node.stage_node_id,
  );
  if (column === undefined) return [];

  const plan = planReviewRun({
    run,
    node,
    column,
    profiles: host.graph.listProviderProfiles(),
    boardReviewerProfileId:
      host.graph.getBoard(node.board_id)?.default_reviewer_profile_id ?? null,
  });

  if (plan.kind === "none") return [];
  if (plan.kind === "refused") {
    return [
      host.appendEvent(run, node, "run.review_refused", {
        code: plan.code,
        issues: [...plan.issues],
      }),
    ];
  }

  const review = host.runs.createRun({
    ...plan.input,
    node_id: nodeIdSchema.parse(plan.input.node_id),
    provider_session_id: null,
    role: "reviewer",
    status: "queued",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    reviewed_run_id: runIdSchema.parse(plan.input.reviewed_run_id),
    continuation_of_run_id: null,
    workspace_id: null,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: null,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
  });
  return [
    host.runs.appendEvent({
      board_id: node.board_id,
      node_id: node.id,
      run_id: review.id,
      type: "run.queued",
      actor_type: "engine",
      actor_id: "engine",
      // The queued payload is the same shape every queued run announces, so a
      // reader learns the platform, model, and retry policy it will run under.
      payload: {
        platform: review.platform,
        model: review.model,
        attempt: review.attempt,
        retry_policy: node.retry_policy,
      },
    }),
  ];
}
