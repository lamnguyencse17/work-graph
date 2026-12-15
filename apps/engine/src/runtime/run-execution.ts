import {
  retryPolicySchema,
  type Event,
  type RetryPolicy,
  type Run,
  type WorkNode,
} from "@work-graph/contracts";
import {
  applyClaimedOrRefuse,
  answerRefusal,
  recordInteractionRequest,
} from "./interaction-coordinator";
import type { RunProvider } from "./provider";
import {
  executeProvider,
  type ProviderExecutionInput,
} from "./provider-execution";
import { deliverRunCommands } from "./run-command-delivery";
import { addMilliseconds, cancelActive, settleRun } from "./run-settlement";
import { classifySettlement } from "./settlement";
import { enterRunning } from "./stage-transitions";
import type { ActiveRun, SupervisorContext } from "./supervisor";
import { GitWorktreeError, isGitWorktree } from "./git-worktree";
import {
  createRunWorkspace,
  createWorktreeWorkspace,
  validateRunWorkspace,
} from "./workspace";

/**
 * One run's turn: the workspace it executes in, the provider it drives, the
 * commands delivered while it runs, and the heartbeat that keeps its lease.
 *
 * Nothing here decides the outcome. A turn ends by handing `classifySettlement`
 * what happened and asking `run-settlement` to commit it, so the decision of
 * which state a turn earned lives in one place.
 */

interface PreparedRun {
  readonly node: WorkNode;
  readonly policy: RetryPolicy;
}

export class InvalidQueuedRunError extends Error {
  constructor(
    readonly runId: number,
    message: string,
  ) {
    super(message);
    this.name = "InvalidQueuedRunError";
  }
}

/**
 * Reads the policy snapshot the queued event recorded. A run whose queued event
 * is missing or unreadable never executes: the policy it was admitted under is
 * the only thing that can settle it correctly.
 */
export function prepareQueued(host: SupervisorContext, run: Run): PreparedRun {
  const node = host.requireNode(run.node_id);
  const queued = host.runs
    .listRunEvents(run.id, { limit: 500 })
    .find((event) => event.type === "run.queued");
  if (queued === undefined) {
    throw new InvalidQueuedRunError(
      run.id,
      `Run ${run.id} has no queued policy snapshot.`,
    );
  }
  const snapshot = retryPolicySchema.safeParse(queued.payload.retry_policy);
  if (!snapshot.success) {
    throw new InvalidQueuedRunError(
      run.id,
      `Run ${run.id} has an invalid queued policy snapshot.`,
    );
  }
  return { node, policy: snapshot.data };
}

/** A queued run the loop cannot even prepare is failed, visibly, once. */
export function failInvalidQueued(
  host: SupervisorContext,
  run: Run,
  error: InvalidQueuedRunError,
): boolean {
  try {
    const now = host.clock();
    const node = host.requireNode(run.node_id);
    const write = host.inTransaction(() => {
      const failed = host.queue.failQueued(run.id, now, {
        endedAt: now,
        exitReason: "invalid_queued_run",
        retryability: "non_retriable",
        retryReason: "invalid_queued_run",
        retryActions: [
          { action: "stop", enabled: true, disabled_reason: null },
        ],
        error: {
          code: "invalid_queued_run",
          message: error.message,
          detail: null,
        },
      });
      if (failed === null) return null;
      return {
        run: failed,
        event: host.appendEvent(failed, node, "run.failed", {
          error: { code: "invalid_queued_run", message: error.message },
        }),
      };
    });
    if (write === null) return false;
    host.publish(write.event);
    return true;
  } catch (failure) {
    host.reportError("fail_invalid_queued_run", failure, run.id);
    return false;
  }
}

/**
 * Runs one claimed run to its terminal state: the provider turn, the commands
 * delivered while it executes, and the settlement that follows.
 */
export async function startActive(
  host: SupervisorContext,
  item: ActiveRun,
  initial: Run,
): Promise<void> {
  let run = initial;
  let failed = false;
  let failure: unknown;
  // The adapter's terminal record: what says the provider produced an answer. Null
  // means the stream ended without one, which is a dead provider — settling that as
  // completed would report success for a run nobody finished.
  let terminal: { summary: string } | null = null;
  let stopCommands: () => void = () => {};
  const commandsStopped = new Promise<void>((resolve) => {
    stopCommands = resolve;
  });
  let commandTask: Promise<void> | null = null;
  try {
    if (item.controller.signal.aborted) {
      await cancelActive(host, item);
      return;
    }
    const existing = host.workflow
      .listWorkspaces(item.node.board_id)
      .find((workspace) => workspace.node_id === item.node.id);
    const workspaceMode = laneWorkspaceMode(host, item.node);
    if (existing !== undefined) {
      validateRunWorkspace({
        workspaceRoot: host.workspaceRoot,
        boardId: item.node.board_id,
        nodeId: item.node.id,
        path: existing.path,
      });
      // A lane that opted into isolation must not quietly run in a plain
      // directory: a pruned worktree looks like a workspace on disk, and a run
      // that wrote there would report a diff nobody can compare.
      if (workspaceMode === "git_worktree" && !isGitWorktree(existing.path)) {
        throw new GitWorktreeError(
          "not_a_worktree",
          `The workspace at ${existing.path} is no longer a git worktree, so this lane's workspace_mode cannot be honoured; recreate the workspace or switch the lane back to shared.`,
        );
      }
    }
    const workspace =
      existing ??
      (workspaceMode === "git_worktree"
        ? createWorktreeWorkspace({
            workspaceRoot: host.workspaceRoot,
            boardId: item.node.board_id,
            nodeId: item.node.id,
            runId: run.id,
            now: host.clock(),
            store: host.workflow,
            repoPath: worktreeRepoPath(host),
          })
        : createRunWorkspace({
            workspaceRoot: host.workspaceRoot,
            boardId: item.node.board_id,
            nodeId: item.node.id,
            runId: run.id,
            now: host.clock(),
            store: host.workflow,
          }));
    if (item.controller.signal.aborted) {
      await cancelActive(host, item);
      return;
    }

    let startedEvent!: Event;
    let activated: Run | null;
    try {
      activated = host.inTransaction(() => {
        if (!host.queue.ownsStarting(run.id, host.owner, host.clock())) {
          return null;
        }
        startedEvent = host.appendEvent(run, item.node, "run.started", {});
        const running = host.queue.activate(
          run.id,
          host.owner,
          host.clock(),
          workspace.id,
        );
        if (running === null) {
          throw new LeaseLostError("Run lease expired before activation.");
        }
        return running;
      });
    } catch (error) {
      if (!(error instanceof LeaseLostError)) throw error;
      activated = null;
    }
    if (activated === null) {
      item.leaseLost = true;
      item.controller.abort();
      return;
    }
    run = activated;
    item.phase = "executing";
    host.publish(startedEvent);

    const aborted = new Promise<void>((resolve) => {
      if (item.controller.signal.aborted) {
        resolve();
        return;
      }
      item.controller.signal.addEventListener("abort", () => resolve(), {
        once: true,
      });
    });
    let stopHeartbeat!: () => void;
    const heartbeatStopped = new Promise<void>((resolve) => {
      stopHeartbeat = resolve;
    });
    item.stopHeartbeat = stopHeartbeat;
    item.heartbeatTask = heartbeat(host, item, aborted, heartbeatStopped);

    let resolveProvider!: (provider: RunProvider | null) => void;
    const providerResolved = new Promise<RunProvider | null>((resolve) => {
      resolveProvider = resolve;
    });
    const updates = executeProvider({
      ...providerExecutionFor(host, item, run, workspace.path),
      onProviderResolved: (resolved) => {
        // The brief exists by now, so the run was briefed as the lane it was
        // queued in; the card moves into Running before the provider executes.
        enterRunning(host, run, item.node);
        resolveProvider(resolved);
      },
    });
    commandTask = deliverRunCommands(
      {
        commands: host.durableCommands,
        eventBroker: host.eventBroker,
        owner: host.owner,
        pollMs: host.commandPollMs,
        deliveryTimeoutMs: host.commandDeliveryTimeoutMs,
        sleep: host.sleep,
        admitAnswer: (command) => answerRefusal(host, command),
        applyClaimed: (command) =>
          applyClaimedOrRefuse(host, command, item, run),
        onError: (operation, error, runId) =>
          host.reportError(operation, error, runId),
      },
      {
        run,
        node: item.node,
        provider: providerResolved,
        signal: item.controller.signal,
        aborted,
        stopped: commandsStopped,
        shouldContinue: () =>
          !item.controller.signal.aborted && item.phase === "executing",
      },
    ).catch((error: unknown) => {
      // Delivery must never reject into an unobserved promise: an escape
      // here would surface as an unhandledRejection outside settlement.
      host.reportError("command_delivery", error, item.runId);
    });
    for await (const update of updates) {
      if (update.kind === "lease_lost") {
        item.leaseLost = true;
        item.controller.abort();
        break;
      }
      if (update.kind === "interaction_request") {
        recordInteractionRequest(host, item, update.request);
        continue;
      }
      if (update.kind === "completion") {
        terminal = { summary: update.summary };
        continue;
      }
      host.publish(update.event);
    }
  } catch (error) {
    failed = true;
    failure = error;
  } finally {
    stopCommands();
    if (commandTask !== null) await commandTask;
    // Delivery has ended for this run: any claim it still holds is an
    // unknown outcome, never left claimed behind the sweep's owner exclusion.
    try {
      host.durableCommands.expireOwnedClaims(item.runId, host.owner);
    } catch (error) {
      host.reportError("command_expiry_owned", error, item.runId);
    }
    item.stopHeartbeat?.();
    if (item.heartbeatTask !== undefined) {
      await item.heartbeatTask.catch((error: unknown) => {
        host.reportError("heartbeat_stop", error, item.runId);
      });
    }
  }

  await settleRun(
    host,
    item,
    classifySettlement({
      cancelReason: item.cancelReason,
      aborted: item.controller.signal.aborted,
      leaseLost: item.leaseLost,
      failed,
      failure,
      terminal,
      status: host.runs.getRun(item.runId)?.status ?? null,
    }),
  );
}

class LeaseLostError extends Error {}

/**
 * Where a node's run does its work, read from its lane.
 *
 * A node with no lane is a board-level card and keeps the shared workspace. The
 * lane's policy is the only source: there is no board default, so a board that
 * never opted in cannot be isolated by accident.
 */
function laneWorkspaceMode(
  host: SupervisorContext,
  node: WorkNode,
): "shared" | "git_worktree" {
  if (node.stage_node_id === null) return "shared";
  const lane = host.graph.getStageColumn(node.stage_node_id);
  return lane?.policy.workspace_mode ?? "shared";
}

/**
 * The repository a worktree branch is cut from. Absent configuration is a
 * refusal, not a fallback: a lane that asked for isolation and silently got a
 * shared directory would be worse than a run that failed with a reason.
 */
function worktreeRepoPath(host: SupervisorContext): string {
  if (host.worktreeRepoPath === null) {
    throw new GitWorktreeError(
      "not_a_repository",
      "This lane's workspace_mode is git_worktree, but the engine has no WORK_GRAPH_WORKTREE_REPO configured, so there is no repository to branch from.",
    );
  }
  return host.worktreeRepoPath;
}

function providerExecutionFor(
  host: SupervisorContext,
  item: ActiveRun,
  run: Run,
  workspacePath: string,
): ProviderExecutionInput {
  return {
    run,
    node: item.node,
    workspacePath,
    signal: item.controller.signal,
    shouldContinue: () =>
      !item.controller.signal.aborted &&
      !item.leaseLost &&
      item.cancelReason === null &&
      item.phase === "executing",
    fallback: host.provider,
    providerFactory: host.providerFactory,
    persistSnapshot: (snapshot) =>
      host.queue.setProviderSnapshotOwned(
        run.id,
        host.owner,
        host.clock(),
        snapshot,
      ),
    persistSession: (sessionId) =>
      host.queue.setProviderSessionOwned(
        run.id,
        host.owner,
        host.clock(),
        sessionId,
      ),
    clearIdentity: () =>
      host.queue.clearProviderIdentityOwned(run.id, host.owner, host.clock()),
    appendEvent: (type, payload) =>
      host.inTransaction(() => {
        if (!host.queue.touchOwnedRunning(run.id, host.owner, host.clock())) {
          return null;
        }
        return host.appendEvent(run, item.node, type, payload);
      }),
  };
}

async function heartbeat(
  host: SupervisorContext,
  item: ActiveRun,
  aborted: Promise<void>,
  stopped: Promise<void>,
): Promise<void> {
  try {
    while (!item.controller.signal.aborted) {
      const tick = await Promise.race([
        host.sleep(host.heartbeatMs).then(() => "tick" as const),
        stopped.then(() => "stopped" as const),
        aborted.then(() => "aborted" as const),
      ]);
      if (tick !== "tick" || item.controller.signal.aborted) return;
      const now = host.clock();
      if (
        !host.queue.renew(
          item.runId,
          host.owner,
          now,
          addMilliseconds(now, host.leaseMs),
        )
      ) {
        item.leaseLost = true;
        item.controller.abort();
        return;
      }
    }
  } catch (error) {
    host.reportError("heartbeat", error, item.runId);
    item.leaseLost = true;
    item.controller.abort();
  }
}
