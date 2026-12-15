import type {
  Platform,
  Event,
  JsonRecord,
  RetryPolicy,
  Run,
  WorkNode,
} from "@work-graph/contracts";
import type { CommentRepository } from "../comments/repository";
import type { DatabaseHandle } from "../db/client";
import type { EventBroker } from "../events";
import type { GraphRepository } from "../graph/repository";
import type { RunQueueRepository } from "../runtime/queue";
import type { RunCommandService } from "../runs/commands";
import type { DurableRunCommandService } from "../runs/commands-service";
import type { RunRepository } from "../runs/repository";
import type { WorkflowMetadataRepository } from "../workflow/repository";
import type { RunProvider } from "./provider";

/**
 * The shapes the supervisor and its collaborators agree on.
 *
 * Kept apart from the loop so a collaborator imports the contract without
 * importing the class that implements it: the run lifecycle is the only module
 * that can start or stop the loop, and everything else reads this to take part.
 */

export interface RunSupervisorOptions {
  database: DatabaseHandle;
  queue: RunQueueRepository;
  runs: RunRepository;
  workflow: WorkflowMetadataRepository;
  graph: GraphRepository;
  runCommands?: RunCommandService;
  durableCommands?: DurableRunCommandService;
  /**
   * Where a run's answer is also written for a person. Absent in a supervisor that
   * has no thread, which is every test that does not care about one.
   */
  comments?: CommentRepository;
  eventBroker: EventBroker;
  workspaceRoot: string;
  /**
   * The repository a lane's `git_worktree` workspace mode branches from. Absent
   * means the mode is unavailable: a lane that opted in fails its run with a
   * message naming the setting, rather than silently sharing a workspace.
   */
  worktreeRepoPath?: string | null;
  /** Where each run's copy of a file is kept, so a version is history. */
  versionsRoot?: string;
  provider?: RunProvider;
  providerFactory?: (input: {
    run: Run;
    node: WorkNode;
  }) => RunProvider | null | Promise<RunProvider | null>;
  owner?: string;
  leaseMs?: number;
  /** Exclusive claim beside the database; without one, foreign leases are not swept. */
  lockPath?: string;
  heartbeatMs?: number;
  maxConcurrency?: number;
  /**
   * One adapter's own concurrency ceiling. A provider saturated at its cap must
   * not consume the engine's whole capacity, or its queue starves every other
   * provider's runs; the composition root reads this from the registry.
   */
  platformConcurrency?: (platform: Platform) => number;
  cancelTimeoutMs?: number;
  commandPollMs?: number;
  commandLeaseMs?: number;
  commandDeliveryTimeoutMs?: number;
  clock?: () => string;
  sleep?: (milliseconds: number) => Promise<void>;
  /**
   * How often an idle loop runs its sweep: expired leases, stale commands, and
   * runs whose provider went silent. It is also the supervisor's own heartbeat —
   * `GET /health` reads how long ago the last one ran.
   */
  idleSweepMs?: number;
  /** How long a run may produce nothing before the sweep says it stalled. */
  stallAfterMs?: number;
  onError?: (error: SupervisorError) => void;
  /**
   * Called after a settlement commits, with the card that settled.
   *
   * A finished run is what moves a card and what unblocks the cards behind it,
   * so the dispatcher has to hear about it: without this, a default board waits
   * for a click between every step the flow was supposed to take itself.
   */
  onSettled?: (nodeId: string) => void;
}

/** A claimed run, and the state this engine holds while it executes. */
export interface ActiveRun {
  readonly runId: number;
  /** The adapter running this run; the concurrency ceiling is per adapter. */
  readonly platform: Platform;
  readonly node: WorkNode;
  readonly policy: RetryPolicy;
  readonly controller: AbortController;
  cancelReason: "cancel" | "stop" | null;
  leaseLost: boolean;
  phase: "preparing" | "executing" | "settling" | "settled" | "detached";
  task?: Promise<void>;
  stopHeartbeat?: () => void;
  heartbeatTask?: Promise<void>;
}

/**
 * What the collaborators may use.
 *
 * The supervisor owns the loop, the claim and the durable state; a collaborator
 * owns one decision inside it. Handing them a context rather than the instance
 * keeps the surface explicit — the run lifecycle is the only module that can
 * start or stop the loop, and everything else is a step it calls.
 */
export interface SupervisorContext {
  readonly database: DatabaseHandle;
  readonly queue: RunQueueRepository;
  readonly runs: RunRepository;
  readonly workflow: WorkflowMetadataRepository;
  readonly graph: GraphRepository;
  readonly comments: CommentRepository | undefined;
  readonly runCommands: RunCommandService;
  readonly durableCommands: DurableRunCommandService;
  readonly eventBroker: EventBroker;
  readonly workspaceRoot: string;
  readonly versionsRoot: string;
  /** Where a `git_worktree` lane branches from; null means the mode is unavailable. */
  readonly worktreeRepoPath: string | null;
  readonly provider: RunProvider;
  readonly providerFactory: RunSupervisorOptions["providerFactory"] | undefined;
  readonly owner: string;
  readonly leaseMs: number;
  readonly heartbeatMs: number;
  readonly commandPollMs: number;
  readonly commandLeaseMs: number;
  readonly commandDeliveryTimeoutMs: number;
  readonly sleep: (milliseconds: number) => Promise<void>;
  readonly onSettled: ((nodeId: string) => void) | undefined;
  clock: () => string;
  inTransaction: <T>(callback: () => T) => T;
  publish: (event: Event) => void;
  appendEvent: (
    run: Run,
    node: WorkNode,
    type: Event["type"],
    payload: JsonRecord,
  ) => Event;
  reportError: (operation: string, error: unknown, runId?: number) => void;
  requireNode: (nodeId: string) => WorkNode;
  enqueue: (runId: number) => void;
}

export interface SupervisorError {
  readonly operation: string;
  readonly runId?: number;
  readonly message: string;
}
