import {
  stageNodeIdSchema,
  type Column,
  type JsonValue,
  type Run,
  type WorkNode,
} from "@work-graph/contracts";
import { approvalRequired, isTransitionAllowed } from "@work-graph/workflow";
import type { HumanActionRequired } from "./human-action";
import type { SupervisorContext } from "./supervisor";

/** The lane a card sits in while a run is executing. */
export const RUNNING_STATE = "running";

/**
 * Every move the engine makes on its own behalf: the card into Running when a run
 * starts, back to the lane a follow-up came from, and forward along the lane's
 * own `advance_on_complete`. A route or a person proposes a transition too, but
 * that decision is not here — this module only carries out moves the board's
 * policy already allows.
 */

/**
 * A run that ended without settling still leaves two things behind: the card it
 * moved into Running, and a thread that stops at the request.
 *
 * The card goes back to the lane the run was started from — the same move a
 * settled run makes, so a Decision card is not left in Running with nothing to
 * act on. The thread gets the engine's own notice, named by the run and its
 * reason, because "no answer" is information the person reading the card needs.
 */
export function recordRunEnded(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
): void {
  try {
    returnToOrigin(host, run, node, "run_recovery");
    host.comments?.recordRunEnded({
      node_id: run.node_id,
      run_id: run.id,
      reason: run.exit_reason ?? "the run did not settle.",
    });
  } catch (error) {
    host.reportError("record_run_ended", error, run.id);
  }
}

/**
 * The human hand-off, recorded on the card rather than on the run: it is a fact
 * about what the person does next, and a new run makes it stale by naming a
 * different run id. The event is what tells an open board to redraw; the note is
 * what survives a reload.
 */
export function noteHumanAction(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
  handoff: HumanActionRequired,
): void {
  const note = {
    run_id: run.id,
    kind: handoff.kind,
    url: handoff.url,
    host: handoff.host,
    instruction: handoff.instruction,
  };
  try {
    host.inTransaction(() => {
      host.graph.updateWorkNode(node.id, {
        metadata: { ...(node.metadata ?? {}), human_required: note },
        updated_at: host.clock(),
      });
      const event = host.appendEvent(run, node, "node.human_required", note);
      if (event !== null) host.publish(event);
    });
  } catch (error) {
    // Bookkeeping only: the run's answer is already durable, and a card that
    // could not be annotated is still a finished run.
    host.reportError("human_required", error, run.id);
  }
}

/**
 * A follow-up leaves the lane it was decided in while it executes: work is
 * happening, so the card shows in Running rather than in the lane it was
 * approved from. The lane's policy still decides — Decision and Done name
 * Running, and a lane that does not keeps the card where it is.
 *
 * This runs once the brief exists, because the brief is compiled from the lane
 * the run was queued in; moving first would brief the run on the wrong column.
 */
export function enterRunning(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
): void {
  try {
    if (run.origin_state === null || node.stage_node_id === null) return;
    if (node.workflow_state === RUNNING_STATE) return;
    const current = host.graph.getStageColumn(node.stage_node_id);
    if (
      current === null ||
      !isTransitionAllowed(current, node.workflow_state, RUNNING_STATE)
    ) {
      return;
    }
    const target = host.graph
      .listStageColumns(node.board_id)
      .find((column) => column.workflow_state === RUNNING_STATE);
    if (target === undefined || target.id === current.id) return;
    // Starting work is not finishing it: a conditional lane's conditions are
    // about what a run produced, and a run that has not started has produced
    // nothing. Only a lane that asks nobody is entered here.
    if (target.policy.approval_policy !== "none") return;

    host.inTransaction(() => {
      host.runs.recordTransition({
        board_id: node.board_id,
        node_id: node.id,
        run_id: run.id,
        from_state: node.workflow_state,
        to_state: target.workflow_state,
        proposal: {
          node_id: node.id,
          run_id: run.id,
          proposed_state: target.workflow_state,
          summary: `Run ${run.id} is executing, so the card moved to ${target.name}.`,
          evidence: [],
          completed_checks: [],
          unresolved_risks: [],
          approval_request: null,
        },
        validation: { valid: true, issues: [] },
        actor_type: "engine",
        actor_id: "run_lane",
      });
      host.graph.updateWorkNode(node.id, {
        workflow_state: target.workflow_state,
        stage_node_id: stageNodeIdSchema.parse(target.id),
        updated_at: host.clock(),
      });
      const event = host.appendEvent(run, node, "node.transition_accepted", {});
      if (event !== null) host.publish(event);
    });
  } catch (error) {
    host.reportError("enter_running", error, run.id);
  }
}

/**
 * Puts the card back in the lane the follow-up was started from, so a run that
 * happened on a Decision card does not leave the card in Running. The move out
 * of Running follows Running's own policy, and a lane that does not name the
 * origin keeps the card where it is rather than stranding it.
 *
 * Answers the node as it now stands, because whatever runs next reads its lane.
 */
export function returnToOrigin(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
  actor: "run_lane" | "run_recovery" = "run_lane",
): WorkNode {
  try {
    // The card moved into Running after this snapshot was taken, so the lane it
    // is in now is read from the graph rather than from the claim-time node.
    const live = host.graph.getNode(node.id) ?? node;
    if (run.origin_state === null || live.stage_node_id === null) return live;
    const current = host.graph.getStageColumn(live.stage_node_id);
    if (current === null || current.workflow_state !== RUNNING_STATE) {
      return live;
    }
    if (!isTransitionAllowed(current, RUNNING_STATE, run.origin_state)) {
      return live;
    }
    const target = host.graph
      .listStageColumns(live.board_id)
      .find((column) => column.workflow_state === run.origin_state);
    if (target === undefined || target.id === current.id) return live;

    host.inTransaction(() => {
      host.runs.recordTransition({
        board_id: live.board_id,
        node_id: live.id,
        run_id: run.id,
        from_state: RUNNING_STATE,
        to_state: target.workflow_state,
        proposal: {
          node_id: node.id,
          run_id: run.id,
          proposed_state: target.workflow_state,
          summary:
            actor === "run_recovery"
              ? `Run ${run.id} ended without an answer, so the card returned to ${target.name}.`
              : `Run ${run.id} settled, so the card returned to ${target.name}.`,
          evidence: [],
          completed_checks: [],
          unresolved_risks: [],
          approval_request: null,
        },
        validation: { valid: true, issues: [] },
        actor_type: "engine",
        actor_id: actor,
      });
      host.graph.updateWorkNode(live.id, {
        workflow_state: target.workflow_state,
        stage_node_id: stageNodeIdSchema.parse(target.id),
        updated_at: host.clock(),
      });
      const event = host.appendEvent(run, live, "node.transition_accepted", {});
      if (event !== null) host.publish(event);
    });
    return (
      host.graph.getNode(live.id) ?? {
        ...live,
        workflow_state: target.workflow_state,
        stage_node_id: stageNodeIdSchema.parse(target.id),
      }
    );
  } catch (error) {
    host.reportError("return_to_origin", error, run.id);
    return node;
  }
}

/**
 * A finished card leaves intake. The lane names its successor in policy, so
 * the move is the board's own decision rather than the model's — which is why
 * this runs after the completion is durable and only moves where the lane
 * already allows, never past an approval the target demands.
 */
export function advanceOnComplete(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
): void {
  try {
    if (node.stage_node_id === null) return;
    const current = host.graph.getStageColumn(node.stage_node_id);
    const targetState = current?.policy.advance_on_complete ?? null;
    if (current === null || targetState === null) return;
    if (!current.policy.allowed_to.includes(targetState)) return;
    const target = host.graph
      .listStageColumns(node.board_id)
      .find((column) => column.workflow_state === targetState);
    if (target === undefined || target.id === current.id) return;
    if (!engineMayEnter(host, target, run, node)) {
      noteAdvancePending(host, run, node, current, target);
      return;
    }

    const now = host.clock();
    host.inTransaction(() => {
      host.runs.recordTransition({
        board_id: node.board_id,
        node_id: node.id,
        run_id: run.id,
        from_state: node.workflow_state,
        to_state: target.workflow_state,
        proposal: {
          node_id: node.id,
          run_id: run.id,
          proposed_state: target.workflow_state,
          summary: `Advanced by the ${current.name} column after run ${run.id} completed.`,
          evidence: [],
          completed_checks: [],
          unresolved_risks: [],
          approval_request: null,
        },
        validation: { valid: true, issues: [] },
        actor_type: "engine",
        actor_id: "column_policy",
      });
      host.graph.updateWorkNode(node.id, {
        workflow_state: target.workflow_state,
        stage_node_id: stageNodeIdSchema.parse(target.id),
        updated_at: now,
      });
      const event = host.appendEvent(run, node, "node.transition_accepted", {});
      if (event !== null) host.publish(event);
    });
  } catch (error) {
    host.reportError("advance_on_complete", error, run.id);
  }
}

/**
 * The engine may move a card on its own only into a lane that asks nobody. A
 * lane that demands approval is entered by a person's proposal.
 *
 * A conditional lane is the one case the engine can settle itself, and only
 * from facts it holds: the checks the run recorded and the artifacts it left.
 * A condition the run cannot satisfy stays a person's decision — the card
 * parks rather than the engine guessing at an approval nobody gave.
 */
function engineMayEnter(
  host: SupervisorContext,
  target: Column,
  run: Run,
  node: WorkNode,
): boolean {
  switch (target.policy.approval_policy) {
    case "none":
      return true;
    case "conditional":
      // The lane names a condition as well as requirements, and both have to
      // hold: a run that met every check still waits when the lane's own
      // condition is the thing that asks for a person.
      return (
        runSatisfies(host, target, run, node) &&
        !approvalRequired(target, conditionalFacts(host, node))
      );
    case "human_required":
    case "reviewer_required":
      return false;
  }
}

/**
 * What this card can say about itself, in the vocabulary a lane's condition
 * names. These are the same two facts the transition route builds, because a
 * condition has to mean the same thing whether the engine or a person is
 * reading it — two vocabularies would let a card be advanced here and refused
 * there.
 */
function conditionalFacts(
  host: SupervisorContext,
  node: WorkNode,
): Map<string, JsonValue> {
  const facts = new Map<string, JsonValue>();
  const lastRun = node.last_run_id;
  facts.set(
    "review_decision_recorded",
    typeof lastRun === "number" &&
      host.comments?.hasAnswerForRun(lastRun) === true,
  );
  facts.set(
    "completion_evidence_recorded",
    host.workflow
      .listArtifacts({ nodeId: node.id })
      .some((artifact) => artifact.status === "available"),
  );
  return facts;
}

/**
 * Whether this run met the conditions the lane names. Every required check
 * must have passed — a skipped check is not a passed one, and a check the run
 * never ran is not evidence of anything — and every required artifact must
 * exist for this run.
 */
function runSatisfies(
  host: SupervisorContext,
  target: Column,
  run: Run,
  node: WorkNode,
): boolean {
  const passed = new Set(
    host.workflow
      .listCheckResults(run.id)
      .filter((check) => check.status === "passed")
      .map((check) => check.name),
  );
  if (!target.policy.required_checks.every((name) => passed.has(name))) {
    return false;
  }

  const produced = new Set(
    host.workflow
      .listArtifacts({ nodeId: node.id })
      .filter(
        (artifact) =>
          artifact.run_id === run.id && artifact.status === "available",
      )
      .map((artifact) => artifact.name),
  );
  return target.policy.required_artifacts.every((name) => produced.has(name));
}

/**
 * The lane names a next step, and that step asks a person — so the engine stops.
 * A card that reads as stuck is the failure this prevents: the note says which
 * lane is waiting, and the card shows it until the person moves the card.
 */
function noteAdvancePending(
  host: SupervisorContext,
  run: Run,
  node: WorkNode,
  current: { readonly id: string; readonly name: string },
  target: {
    readonly id: string;
    readonly name: string;
    readonly workflow_state: string;
  },
): void {
  try {
    host.graph.updateWorkNode(node.id, {
      metadata: {
        ...(node.metadata ?? {}),
        advance_pending: {
          run_id: run.id,
          from_stage: current.id,
          from_title: current.name,
          to_state: target.workflow_state,
          to_stage: target.id,
          to_title: target.name,
          reason: "approval_required",
        },
      },
      updated_at: host.clock(),
    });
  } catch (error) {
    // Bookkeeping only: a card that could not be annotated must not turn a
    // finished run into a failed one.
    host.reportError("advance_pending", error, run.id);
  }
}
