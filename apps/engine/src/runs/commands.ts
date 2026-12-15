import {
  nodeIdSchema,
  stageNodeIdSchema,
  RUN_STATUS_CLASS,
  type Column,
  type Event,
  type JsonRecord,
  type WorkNode,
  type Platform,
  type ProviderProfile,
  type RetryPolicy,
  type Run,
  type RunStatus,
} from "@work-graph/contracts";
import { evaluateReadiness } from "@work-graph/graph";
import {
  resolveExecutor as resolveNodeExecutor,
  type RetryClassification,
} from "@work-graph/workflow";
import type { DatabaseHandle } from "../db/client";
import type { GraphRepository } from "../graph/repository";
import { systemClock, type Clock } from "../runtime/clock";
import type { CreateRunInput, RunRepository } from "./repository";

/** The column whose work nobody dispatches by hand. */
const TRIAGE_STATE = "triage";
/** The column a card reaches when it is ready to execute. */
const READY_STATE = "ready";
/** The column a card sits in while a run is executing. */
const RUNNING_STATE = "running";
/** The reasons that mean "wait", not "provision something first". */
const BLOCKING_REASON_CODES = new Set([
  "unsatisfied_block",
  "unsatisfied_parent",
  "blocking_cycle",
]);

export type RunCommandErrorCode =
  | "NODE_NOT_FOUND"
  | "NODE_ARCHIVED"
  | "ACTIVE_RUN_EXISTS"
  | "EXECUTOR_UNAVAILABLE"
  | "RUN_NOT_SETTLED"
  | "RUN_ALREADY_REPLACED"
  | "PLATFORM_NOT_ALLOWED"
  | "MODEL_NOT_ALLOWED"
  | "MODEL_NOT_OFFERED";

export class RunCommandError extends Error {
  constructor(
    readonly code: RunCommandErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "RunCommandError";
  }
}

export interface QueuedRunCommand {
  readonly run: Run;
  readonly events: readonly Event[];
}

interface RunCommandDependencies {
  readonly database: DatabaseHandle;
  readonly runs: RunRepository;
  readonly graph: GraphRepository;
  /** The clock a transition this service records is stamped with. */
  readonly clock?: Clock;
}

export interface RetryOverrides {
  // The request schema parses optional keys with an explicit undefined, so the
  // properties accept it rather than every caller narrowing first.
  readonly platform?: Platform | undefined;
  readonly executor_profile_id?: string | undefined;
  readonly model?: string | undefined;
  /**
   * Start a session of its own instead of resuming the failed run's. A provider
   * session carries the policy it was launched under — a spent turn budget stays
   * spent — so a run that failed on its limits needs a new session to use new ones.
   */
  readonly fresh_session?: boolean | undefined;
}

/** The whole target a retry will run: platform, profile, and the model it runs. */
export interface RetryTarget {
  readonly platform: Platform;
  readonly profile_id: string;
  readonly model: string;
}

/** The four ways a replacement can differ from the run it replaces. */
export type RetryStrategy =
  | "retry_same_configuration"
  | "change_platform"
  | "change_model"
  | "change_profile";

/**
 * What the queued run changes about the runtime, named from the run rather than
 * from the request: a platform-only override also adopts that platform's profile
 * and model, so the label has to be read from the target that was resolved.
 */
export function retryStrategy(failed: Run, target: RetryTarget): RetryStrategy {
  if (target.platform !== failed.platform) return "change_platform";
  if (target.model !== failed.model) return "change_model";
  if (target.profile_id !== failed.executor_profile_id) return "change_profile";
  return "retry_same_configuration";
}

/**
 * A session belongs to the provider that produced it: the platform, the profile,
 * and the model are all part of that identity, so a replacement that changes any
 * of them starts fresh.
 */
export function keepsSession(failed: Run, target: RetryTarget): boolean {
  return retryStrategy(failed, target) === "retry_same_configuration";
}

/**
 * The four optional snapshot fields a run carries forward when it resumes. Held
 * in one place because both run-creating paths must carry the same identity.
 */
function carriedSnapshot(
  source: Run,
  keepsSession: boolean,
): Partial<CreateRunInput> {
  if (!keepsSession) return {};
  return {
    ...(source.provider_version === undefined
      ? {}
      : { provider_version: source.provider_version }),
    ...(source.provider_profile === undefined
      ? {}
      : { provider_profile: source.provider_profile }),
    ...(source.provider_name === undefined
      ? {}
      : { provider_name: source.provider_name }),
    ...(source.provider_capabilities === undefined
      ? {}
      : { provider_capabilities: source.provider_capabilities }),
  };
}

/** A run is settled only when its status class is terminal. */
export function isSettledRun(status: RunStatus): boolean {
  const statusClass = RUN_STATUS_CLASS[status];
  return (
    statusClass === "terminal_success" || statusClass === "terminal_failure"
  );
}

export function retryRunInput(
  failed: Run,
  target: RetryTarget,
  freshSession = false,
): CreateRunInput {
  const keeps = !freshSession && keepsSession(failed, target);
  return {
    node_id: failed.node_id,
    platform: target.platform,
    model: target.model,
    executor_profile_id: target.profile_id,
    policy_version: failed.policy_version,
    provider_session_id: keeps ? failed.provider_session_id : null,
    ...carriedSnapshot(failed, keeps),
    role: failed.role,
    status: "queued",
    attempt: failed.attempt + 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: failed.id,
    continuation_of_run_id: failed.continuation_of_run_id,
    reviewed_run_id: failed.reviewed_run_id,
    workspace_id: null,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: null,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
  };
}

/** The model a profile runs for a role, or null when it names none. */
export function resolveProfileModel(
  profile: ProviderProfile,
  role: "worker" | "orchestrator" | "reviewer",
): string | null {
  const declared = profile.role_defaults[role];
  if (declared !== null) return declared;
  return profile.models[0]?.id ?? null;
}

/** Owns immutable queued-run snapshots and retry lineage for every caller. */
export class RunCommandService {
  private readonly database: DatabaseHandle;
  private readonly runs: RunRepository;
  private readonly graph: GraphRepository;
  private readonly clock: Clock;

  constructor(dependencies: RunCommandDependencies) {
    this.database = dependencies.database;
    this.runs = dependencies.runs;
    this.graph = dependencies.graph;
    this.clock = dependencies.clock ?? systemClock;
  }

  /**
   * A person pressed Run. Identical to a pickup in everything but who asked and
   * which role default names the model, so both doors are one function.
   */
  startManual(nodeId: string): QueuedRunCommand {
    return this.queueRun(nodeId, "worker");
  }

  /**
   * The card is ready to execute, so nobody has to press Run either. The button
   * stays as the on-demand door; this is the automatic one, and it holds the same
   * two refusals a person would see — a blocking card is not started, and a card
   * with no executor is not started. A card that asks for review still runs: the
   * review happens to what the run produced.
   *
   * Answers null when the card is not startable yet, because a card waiting on its
   * dependencies is an ordinary state, not a failed request.
   */
  startAutomatic(nodeId: string): QueuedRunCommand | null {
    const node = this.graph.getNode(nodeId);
    if (node === null || node.workflow_state !== READY_STATE) return null;
    if (this.runs.getLiveRun(nodeId) !== null) return null;
    if (!this.readyToStart(nodeId)) return null;
    try {
      return this.queueRun(nodeId, "worker");
    } catch (error) {
      if (error instanceof RunCommandError) return null;
      throw error;
    }
  }

  /**
   * A card is startable unless something blocks it. The graph answers that with
   * readiness, but readiness also counts provisioning no lane requires — a board
   * with workspace creation switched off reports every card as not ready, and the
   * manual door has never consulted that. So the blocking codes decide here:
   * an unsatisfied `blocks` source, or a cycle that can never satisfy one.
   */
  private readyToStart(nodeId: string): boolean {
    const node = this.graph.getNode(nodeId);
    if (node === null) return false;
    const readiness = evaluateReadiness(
      this.graph.loadGraphSnapshot(node.board_id),
      nodeId,
    );
    return !readiness.reasons.some((reason) =>
      BLOCKING_REASON_CODES.has(reason.code),
    );
  }

  /**
   * The card landed in triage and nobody has to press anything. The engine queues
   * the specifier's run itself: the triage stage's executor, running at its
   * orchestrator model, whose job is to fill the card in and propose a move.
   *
   * Answers null rather than throwing when the card cannot be picked up yet — no
   * specifier configured, no model resolved, a run already live — because a card
   * waiting for its executor is an ordinary state, not a failed request.
   */
  startPickup(nodeId: string): QueuedRunCommand | null {
    const node = this.graph.getNode(nodeId);
    if (node === null || node.workflow_state !== TRIAGE_STATE) return null;
    if (this.runs.getLiveRun(nodeId) !== null) return null;
    try {
      return this.queueRun(nodeId, "orchestrator");
    } catch (error) {
      if (error instanceof RunCommandError) return null;
      throw error;
    }
  }

  private queueRun(
    nodeId: string,
    role: "worker" | "orchestrator",
  ): QueuedRunCommand {
    return this.database.transaction(() => {
      const node = this.graph.getNode(nodeId);
      if (node === null) {
        throw new RunCommandError(
          "NODE_NOT_FOUND",
          `Node ${nodeId} not found.`,
        );
      }
      // An archived card is not work: running it would park a run in a lane the
      // card has left, and the operator would see an internal error instead of a
      // refusal. Restoring the card is the way back in.
      if (node.workflow_state === "archived") {
        throw new RunCommandError(
          "NODE_ARCHIVED",
          `Node ${nodeId} is archived; restore it before running it.`,
        );
      }
      if (this.runs.getLiveRun(nodeId) !== null) {
        throw new RunCommandError(
          "ACTIVE_RUN_EXISTS",
          "Node already has an active run.",
        );
      }
      if (node.stage_node_id === null) {
        throw new RunCommandError(
          "EXECUTOR_UNAVAILABLE",
          "Node has no workflow column.",
          {
            issues: [
              {
                code: "executor_profile_missing",
                message: "The node has no stage to inherit an executor from.",
                level: "stage",
                reason: "node has no stage",
              },
            ],
          },
        );
      }
      const column = this.graph.getStageColumn(node.stage_node_id);
      const board = this.graph.getBoard(node.board_id);
      if (column === null || board === null) {
        const issues = [
          ...(column === null
            ? [
                {
                  code: "executor_profile_missing" as const,
                  message: "The node's stage no longer exists.",
                  level: "stage" as const,
                  reason: "stage not found",
                },
              ]
            : []),
          ...(board === null
            ? [
                {
                  code: "executor_profile_missing" as const,
                  message: "The node's board no longer exists.",
                  level: "board" as const,
                  reason: "board not found",
                },
              ]
            : []),
        ];
        throw new RunCommandError(
          "EXECUTOR_UNAVAILABLE",
          "Node execution context is unavailable.",
          { issues },
        );
      }
      const executor = resolveNodeExecutor({
        node,
        column,
        board,
        profiles: this.graph.listProviderProfiles(),
        role,
      });
      if (
        !executor.ok ||
        executor.platform === null ||
        executor.profile_id === null ||
        executor.model === null
      ) {
        throw new RunCommandError(
          "EXECUTOR_UNAVAILABLE",
          "Node executor is not resolved.",
          { issues: executor.issues },
        );
      }

      const previous = this.runs.listRuns(nodeId).at(-1);
      const retriesFailure =
        previous !== undefined &&
        RUN_STATUS_CLASS[previous.status] === "terminal_failure";
      const canResume =
        retriesFailure &&
        previous.platform === executor.platform &&
        previous.model === executor.model &&
        previous.executor_profile_id === executor.profile_id &&
        previous.provider_session_id !== null;
      // A follow-up started on a card that sits somewhere else (Decision, Done) is
      // still work on that card. The lane it came from is recorded so the card can
      // go back to it when the run settles; a card already in Ready or Running has
      // nowhere to return to.
      const originState =
        role === "worker" &&
        node.workflow_state !== READY_STATE &&
        node.workflow_state !== RUNNING_STATE
          ? node.workflow_state
          : null;

      const run = this.runs.createRun({
        node_id: nodeIdSchema.parse(nodeId),
        platform: executor.platform,
        model: executor.model,
        executor_profile_id: executor.profile_id,
        policy_version: column.policy_version,
        provider_session_id: canResume ? previous.provider_session_id : null,
        ...(previous === undefined ? {} : carriedSnapshot(previous, canResume)),
        role,
        status: "queued",
        attempt: retriesFailure ? previous.attempt + 1 : 1,
        retryability: "not_applicable",
        retry_reason: null,
        retry_actions: [],
        retry_of_run_id: retriesFailure ? previous.id : null,
        continuation_of_run_id: null,
        reviewed_run_id: null,
        origin_state: originState,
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
      const events = [this.queuedEvent(run, node, node.retry_policy)];
      // Nothing has picked the run up yet, so the card waits in Ready where a
      // person can see it is waiting for an executor — where the lane allows it.
      const parked = this.parkInReady(run, node, column);
      if (parked !== null) events.push(parked);
      return { run, events };
    });
  }

  /**
   * Moves a queued follow-up back to Ready, because the card is waiting for an
   * executor rather than being decided on. The lane's own policy decides whether
   * that move is allowed: a card in Decision keeps its place, since Decision's
   * policy does not name Ready, and moves only when the run is executing.
   */
  private parkInReady(run: Run, node: WorkNode, column: Column): Event | null {
    if (run.origin_state === null) return null;
    if (!column.policy.allowed_to.includes(READY_STATE)) return null;
    const target = this.graph
      .listStageColumns(node.board_id)
      .find((candidate) => candidate.workflow_state === READY_STATE);
    if (target === undefined || target.id === column.id) return null;

    this.runs.recordTransition({
      board_id: node.board_id,
      node_id: node.id,
      run_id: run.id,
      from_state: node.workflow_state,
      to_state: target.workflow_state,
      proposal: {
        node_id: node.id,
        run_id: run.id,
        proposed_state: target.workflow_state,
        summary: `Parked in ${target.name} while run ${run.id} waits for an executor.`,
        evidence: [],
        completed_checks: [],
        unresolved_risks: [],
        approval_request: null,
      },
      validation: { valid: true, issues: [] },
      actor_type: "engine",
      actor_id: "queue_lane",
    });
    this.graph.updateWorkNode(node.id, {
      workflow_state: target.workflow_state,
      stage_node_id: stageNodeIdSchema.parse(target.id),
      updated_at: this.clock(),
    });
    return this.appendEvent(run, node, "node.transition_accepted", {});
  }

  /**
   * Validate and queue the replacement an operator asked for. The route parses
   * and sends; every decision about which pair is coherent, which model the run
   * adopts, and whether the run may be replaced at all lives behind
   * `retryFailed`, so this door cannot drift from the supervisor's.
   */
  replacementFor(failed: Run, input: RetryOverrides): QueuedRunCommand {
    return this.retryFailed(
      failed,
      this.retryPolicyFor(failed),
      { retryability: "not_applicable", reason: null, retry_actions: [] },
      input,
    );
  }

  /**
   * The executor the replacement run will carry, and the only place the three
   * coherence checks live: the profile exists, it belongs to the platform, and it
   * offers the model. Every door into a retry reaches the run through this, so a
   * run is never created naming an executor no adapter can start.
   *
   * Call it after `assertReplaceable`, never before: a run that cannot be
   * replaced at all should hear that, not a complaint about the target it named.
   */
  private resolveRetryTarget(
    failed: Run,
    overrides: RetryOverrides,
  ): RetryTarget {
    const platform = overrides.platform ?? failed.platform;
    const profiles = this.graph.listProviderProfiles();
    const named =
      overrides.executor_profile_id === undefined
        ? null
        : (profiles.find(
            (candidate) => candidate.id === overrides.executor_profile_id,
          ) ?? null);
    if (overrides.executor_profile_id !== undefined && named === null) {
      throw new RunCommandError(
        "EXECUTOR_UNAVAILABLE",
        "The selected executor profile does not exist.",
      );
    }
    // The pair is what the factory keys on, so a profile that belongs to another
    // platform is not a target for this one.
    if (named !== null && named.platform !== platform) {
      throw new RunCommandError(
        "EXECUTOR_UNAVAILABLE",
        "The selected executor profile is not available for that platform.",
      );
    }
    // The run's own profile comes first: a caller that names no profile is asking
    // to keep the executor, not to be moved to whichever profile of that platform
    // happens to come first. Only a caller that names the platform may move.
    const kept =
      profiles.find(
        (candidate) =>
          candidate.id === failed.executor_profile_id &&
          candidate.platform === platform,
      ) ?? null;
    // A platform fallback has to land on a profile that can run a worker at all:
    // the first row for a platform is not necessarily one with a model to offer.
    const firstOnPlatform =
      overrides.platform === undefined
        ? null
        : (profiles.find(
            (candidate) =>
              candidate.platform === platform &&
              resolveProfileModel(candidate, "worker") !== null,
          ) ?? null);
    const profile = named ?? kept ?? firstOnPlatform;
    if (profile === null) {
      throw new RunCommandError(
        "EXECUTOR_UNAVAILABLE",
        overrides.platform === undefined
          ? "The run's executor profile is no longer configured."
          : `No executor profile is configured for ${platform}.`,
      );
    }
    // A run that keeps its platform and its profile keeps its model too: naming
    // only the platform asks to keep the executor, not to reset its model.
    const keepsRuntime =
      platform === failed.platform && profile.id === failed.executor_profile_id;
    const model =
      overrides.model ??
      (keepsRuntime ? failed.model : resolveProfileModel(profile, "worker"));
    if (model === null) {
      throw new RunCommandError(
        "EXECUTOR_UNAVAILABLE",
        `Profile ${profile.name} names no model for this role.`,
      );
    }
    // Carrying the previous provider's model onto another provider would name a
    // model that provider does not offer; resolving it here keeps that from
    // reaching the adapter.
    if (!profile.models.some((candidate) => candidate.id === model)) {
      throw new RunCommandError(
        "MODEL_NOT_OFFERED",
        `${profile.name} does not offer ${model}.`,
      );
    }
    return { platform, profile_id: profile.id, model };
  }

  /**
   * The three reasons a run cannot be replaced, in the order a caller should
   * hear them. Both doors — the operator's request and the supervisor's
   * automatic retry — reach this, so both answer with the same refusals. It runs
   * before the target is resolved: a run that cannot be replaced at all hears
   * that, whatever executor the request named.
   */
  private assertReplaceable(failed: Run): void {
    if (!isSettledRun(failed.status)) {
      throw new RunCommandError(
        "RUN_NOT_SETTLED",
        `Run ${failed.id} is ${failed.status}; only a settled run can be replaced.`,
      );
    }
    // The same invariant startManual upholds, enforced for every caller: a node
    // never has two live runs, whichever path asked for the second.
    if (this.runs.getLiveRun(failed.node_id) !== null) {
      throw new RunCommandError(
        "ACTIVE_RUN_EXISTS",
        "Node already has an active run.",
      );
    }
    if (
      this.runs
        .listRuns(failed.node_id)
        .some((other) => other.retry_of_run_id === failed.id)
    ) {
      throw new RunCommandError(
        "RUN_ALREADY_REPLACED",
        `Run ${failed.id} already has a replacement.`,
      );
    }
  }

  /**
   * A policy that names the platforms or models it allows is a real bound, and
   * it holds on every door into a retry — the operator's and the supervisor's.
   * Recording it in the event while accepting a run outside it would make the
   * audit trail claim a rule nothing applied, so this checks the target that will
   * actually be queued, not the partial override that was requested.
   */
  private assertPolicyAllows(policy: RetryPolicy, target: RetryTarget): void {
    if (
      policy.allowed_platforms.length > 0 &&
      !policy.allowed_platforms.includes(target.platform)
    ) {
      throw new RunCommandError(
        "PLATFORM_NOT_ALLOWED",
        `The node's retry policy allows ${policy.allowed_platforms.join(", ")}, not ${target.platform}.`,
      );
    }
    if (
      policy.allowed_models.length > 0 &&
      !policy.allowed_models.includes(target.model)
    ) {
      throw new RunCommandError(
        "MODEL_NOT_ALLOWED",
        `The node's retry policy allows ${policy.allowed_models.join(", ")}, not ${target.model}.`,
      );
    }
  }

  retryFailed(
    failed: Run,
    policy: RetryPolicy,
    classification: RetryClassification,
    overrides: RetryOverrides = {},
  ): QueuedRunCommand {
    return this.database.transaction(() => {
      this.assertReplaceable(failed);
      // The target is resolved here, once, at the only door that creates a run:
      // the route cannot skip the checks by asking differently, and neither can
      // the supervisor.
      const target = this.resolveRetryTarget(failed, overrides);
      this.assertPolicyAllows(policy, target);
      // The work node, not the projection: a run can outlive its node's stage,
      // and the policy lives on the work row.
      const node = this.graph.getNode(failed.node_id);
      if (node === null) {
        throw new RunCommandError(
          "NODE_NOT_FOUND",
          `Node ${failed.node_id} not found.`,
        );
      }
      const run = this.runs.createRun(
        retryRunInput(failed, target, overrides.fresh_session === true),
      );
      // The event describes the run that was queued, not the request that asked
      // for it: a platform-only override also picks that platform's profile and
      // model, and the audit trail must say so.
      const scheduled = this.appendEvent(run, node, "run.retry_scheduled", {
        retryability: classification.retryability,
        strategy: retryStrategy(failed, target),
        attempt: run.attempt,
        prior_run_id: failed.id,
        retry_policy: policy,
      });
      const queued = this.queuedEvent(run, node, policy);
      return { run, events: [scheduled, queued] };
    });
  }

  private retryPolicyFor(failed: Run): RetryPolicy {
    const node = this.graph.getNode(failed.node_id);
    if (node === null) {
      throw new RunCommandError(
        "NODE_NOT_FOUND",
        `Node ${failed.node_id} not found.`,
      );
    }
    return node.retry_policy;
  }

  private queuedEvent(
    run: Run,
    node: Pick<WorkNode, "id" | "board_id">,
    policy: RetryPolicy,
  ): Event {
    return this.appendEvent(run, node, "run.queued", {
      attempt: run.attempt,
      retry_policy: policy,
    });
  }

  private appendEvent(
    run: Run,
    node: Pick<WorkNode, "id" | "board_id">,
    type: Event["type"],
    payload: JsonRecord,
  ): Event {
    return this.runs.appendEvent({
      board_id: node.board_id,
      node_id: node.id,
      run_id: run.id,
      type,
      actor_type: "engine",
      actor_id: "engine",
      payload: {
        ...payload,
        platform: run.platform,
        model: run.model,
        attempt: run.attempt,
      },
    });
  }
}
