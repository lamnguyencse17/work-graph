import { isDeepStrictEqual } from "node:util";
import {
  actorTypeSchema,
  eventSchema,
  EVENT_SCOPE,
  idSchema,
  intIdSchema,
  runSchema,
  runStatusSchema,
  RUN_STATUS_CLASS,
  transitionProposalSchema,
  type Event,
  type Run,
  isRecord,
} from "@work-graph/contracts";
import type { TransitionValidationResult } from "@work-graph/workflow";
import { and, asc, desc, eq, gt, inArray } from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import { mapEvent, mapRun, mapTransition } from "../db/mappers";
import {
  boards,
  events,
  nodes,
  runRetryLinks,
  runs,
  transitions,
} from "../db/schema";
import type { TransitionRecord } from "../types";
import { systemClock, type Clock } from "../runtime/clock";
import { assertRunStatusTransition, LIVE_RUN_STATUSES } from "./lifecycle";

export { RUN_STATUS_TRANSITIONS } from "./lifecycle";

export const EVENT_LIST_DEFAULT_LIMIT = 100;
export const EVENT_LIST_MAX_LIMIT = 500;

/**
 * Identification is required by the run and event schemas, but the database
 * assigns the durable id. This sentinel can never be a stored row id.
 */
const VALIDATION_ROW_ID = Number.MAX_SAFE_INTEGER;

/**
 * `origin_state` is optional on the way in: a run that starts where the card
 * already is (Ready, or the lane a review belongs to) has nothing to return to.
 */
export type CreateRunInput = Omit<Run, "id" | "created_at" | "origin_state"> & {
  readonly origin_state?: string | null;
};
export type AppendEventInput = Omit<Event, "id" | "created_at">;
export type RecordTransitionInput = Omit<TransitionRecord, "id" | "created_at">;

export interface ListEventsOptions {
  readonly boardId: string;
  readonly after?: number;
  readonly limit?: number;
}

export interface ListRunEventsOptions {
  readonly after?: number;
  readonly limit?: number;
}

type RunRow = typeof runs.$inferSelect;
type NodeRow = typeof nodes.$inferSelect;
type RunInsert = typeof runs.$inferInsert;
type TransitionInsert = typeof transitions.$inferInsert;

/** A recorded move, in the shape the output timeline reads it. */
export interface NodeTransition {
  readonly run_id: number;
  readonly from_state: string;
  readonly to_state: string;
  readonly created_at: string;
}
type LineageRelation = "retry_of" | "continuation_of" | "reviewed";

/**
 * A lifecycle event describes the transition that just happened, so it is
 * only truthful against the run status that transition produced.
 */
const RUN_LIFECYCLE_EVENT_STATUS: Partial<
  Record<Event["type"], Run["status"]>
> = {
  "run.queued": "queued",
  "run.started": "starting",
  "run.completed": "completed",
  "run.failed": "failed",
  "run.cancelled": "cancelled",
  "run.reclaimed": "reclaimed",
};

interface LineageLink {
  readonly relatedRunId: number;
  readonly relation: LineageRelation;
}

function runInsertValues(run: Run, updatedAt: string): RunInsert {
  return {
    nodeId: run.node_id,
    platform: run.platform,
    model: run.model,
    executorProfileId: run.executor_profile_id,
    policyVersion: run.policy_version,
    role: run.role,
    attempt: run.attempt,
    status: run.status,
    retryability: run.retryability,
    retryReason: run.retry_reason,
    retryActionsJson: JSON.stringify(run.retry_actions),
    retryOfRunId: run.retry_of_run_id,
    continuationOfRunId: run.continuation_of_run_id,
    providerSessionId: run.provider_session_id,
    ...(run.provider_version === undefined
      ? {}
      : { providerVersion: run.provider_version }),
    ...(run.provider_profile === undefined
      ? {}
      : { providerProfile: run.provider_profile }),
    ...(run.provider_name === undefined
      ? {}
      : { providerName: run.provider_name }),
    ...(run.provider_capabilities === undefined
      ? {}
      : {
          providerCapabilitiesJson: JSON.stringify(run.provider_capabilities),
        }),
    reviewedRunId: run.reviewed_run_id,
    originState: run.origin_state ?? null,
    workspaceId: run.workspace_id,
    leaseOwner: run.lease_owner,
    leaseExpiresAt: run.lease_expires_at,
    heartbeatAt: run.heartbeat_at,
    startedAt: run.started_at,
    endedAt: run.ended_at,
    exitReason: run.exit_reason,
    errorJson: run.error === null ? null : JSON.stringify(run.error),
    usageJson: run.usage === null ? null : JSON.stringify(run.usage),
    createdAt: run.created_at,
    updatedAt,
  };
}

function lineageLinks(run: Run): LineageLink[] {
  const links: Array<LineageLink | null> = [
    run.retry_of_run_id === null
      ? null
      : { relatedRunId: run.retry_of_run_id, relation: "retry_of" },
    run.continuation_of_run_id === null
      ? null
      : {
          relatedRunId: run.continuation_of_run_id,
          relation: "continuation_of",
        },
    run.reviewed_run_id === null
      ? null
      : { relatedRunId: run.reviewed_run_id, relation: "reviewed" },
  ];

  return links.filter((link) => link !== null);
}

function mutableRunValues(run: Run, updatedAt: string): Partial<RunInsert> {
  const values = runInsertValues(run, updatedAt);
  return {
    nodeId: values.nodeId,
    executorProfileId: values.executorProfileId,
    policyVersion: values.policyVersion,
    role: values.role,
    attempt: values.attempt,
    status: values.status,
    retryability: values.retryability,
    retryReason: values.retryReason,
    retryActionsJson: values.retryActionsJson,
    retryOfRunId: values.retryOfRunId,
    continuationOfRunId: values.continuationOfRunId,
    providerSessionId: values.providerSessionId,
    ...(values.providerVersion === undefined
      ? {}
      : { providerVersion: values.providerVersion }),
    ...(values.providerProfile === undefined
      ? {}
      : { providerProfile: values.providerProfile }),
    ...(values.providerName === undefined
      ? {}
      : { providerName: values.providerName }),
    ...(values.providerCapabilitiesJson === undefined
      ? {}
      : { providerCapabilitiesJson: values.providerCapabilitiesJson }),
    reviewedRunId: values.reviewedRunId,
    originState: values.originState,
    workspaceId: values.workspaceId,
    leaseOwner: values.leaseOwner,
    leaseExpiresAt: values.leaseExpiresAt,
    heartbeatAt: values.heartbeatAt,
    startedAt: values.startedAt,
    endedAt: values.endedAt,
    exitReason: values.exitReason,
    errorJson: values.errorJson,
    usageJson: values.usageJson,
    updatedAt: values.updatedAt,
  };
}

function normalizedEventLimit(limit: number | undefined): number {
  if (limit === undefined) {
    return EVENT_LIST_DEFAULT_LIMIT;
  }

  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError("Event limit must be a positive integer.");
  }

  return Math.min(limit, EVENT_LIST_MAX_LIMIT);
}

function normalizedEventCursor(after: number | undefined): number | undefined {
  if (after === undefined) {
    return undefined;
  }

  if (!Number.isInteger(after) || after < 0) {
    throw new RangeError("Event cursor must be a non-negative integer.");
  }

  return after;
}

function isTerminalRunStatus(status: Run["status"]): boolean {
  const statusClass = RUN_STATUS_CLASS[status];
  return (
    statusClass === "terminal_success" || statusClass === "terminal_failure"
  );
}

function parseTransitionValidation(
  value: TransitionValidationResult,
): TransitionValidationResult {
  if (
    !isRecord(value) ||
    typeof value.valid !== "boolean" ||
    !Array.isArray(value.issues)
  ) {
    throw new Error(
      "Transition validation must contain a boolean valid field and issues array.",
    );
  }

  for (const issue of value.issues) {
    if (
      !isRecord(issue) ||
      typeof issue.code !== "string" ||
      typeof issue.message !== "string" ||
      !Array.isArray(issue.path)
    ) {
      throw new Error(
        "Transition validation issues require code, message, and path fields.",
      );
    }
  }

  return value;
}

export interface RunRepositoryOptions {
  /**
   * The clock every row this repository writes is stamped with. Injected rather
   * than read from the machine so a run's `created_at`, its lease and the events
   * about it all come from one source — a simulation can make that source move,
   * and two engines cannot disagree about what "now" was.
   */
  readonly clock?: Clock;
}

export class RunRepository {
  private readonly clock: Clock;

  constructor(
    private readonly handle: DatabaseHandle,
    options: RunRepositoryOptions = {},
  ) {
    this.clock = options.clock ?? systemClock;
  }

  createRun(input: CreateRunInput): Run {
    return this.handle.transaction(() => {
      const timestamp = this.clock();
      const candidate = runSchema.parse({
        ...input,
        id: VALIDATION_ROW_ID,
        created_at: timestamp,
      });
      const lineage = lineageLinks(candidate);
      this.validateLineage(candidate, lineage);

      const inserted = this.handle.orm
        .insert(runs)
        .values(runInsertValues(candidate, timestamp))
        .run();
      const runId = Number(inserted.lastInsertRowid);

      for (const link of lineage) {
        this.handle.orm
          .insert(runRetryLinks)
          .values({ runId, ...link })
          .run();
      }

      this.handle.orm
        .update(nodes)
        .set({ lastRunId: runId })
        .where(eq(nodes.id, candidate.node_id))
        .run();

      return this.requireStoredRun(runId);
    });
  }

  /**
   * What a run concluded, when it completed. Switching providers mid-node is the
   * reason this exists: the next adapter should inherit the last attempt's
   * finding, not only the fact that it ended.
   */
  completionSummary(runId: number): string | null {
    const row = this.handle.orm
      .select()
      .from(events)
      .where(and(eq(events.runId, runId), eq(events.type, "run.completed")))
      .orderBy(desc(events.id))
      .limit(1)
      .get();
    if (row === undefined) return null;
    const payload = mapEvent(row).payload as { readonly summary?: unknown };
    return typeof payload.summary === "string" ? payload.summary : null;
  }

  /**
   * Every move this node has made, oldest first. A run's own stage is read from
   * this timeline: the node's state when the run started, not where it ended up.
   */
  listTransitions(nodeId: string): NodeTransition[] {
    const rows = this.handle.orm
      .select({
        runId: transitions.runId,
        fromState: transitions.fromState,
        toState: transitions.toState,
        createdAt: transitions.createdAt,
      })
      .from(transitions)
      .where(eq(transitions.nodeId, nodeId))
      .orderBy(transitions.createdAt, transitions.id)
      .all();
    return rows.map((row) => ({
      run_id: row.runId,
      from_state: row.fromState,
      to_state: row.toState,
      created_at: row.createdAt,
    }));
  }

  getRun(id: number): Run | null {
    const row = this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.id, id))
      .get();
    return row === undefined ? null : mapRun(row);
  }

  /**
   * Every run this one continues, walked from `continuation_of` links. The
   * chain is read, never inferred from attempts or timestamps.
   */
  listContinuationAncestors(runId: number): Run[] {
    const ancestors: Run[] = [];
    let current = this.getRun(runId)?.continuation_of_run_id ?? null;
    while (current !== null && ancestors.length < 16) {
      const ancestor = this.getRun(current);
      if (ancestor === null) break;
      ancestors.push(ancestor);
      current = ancestor.continuation_of_run_id;
    }
    return ancestors;
  }

  /** Runs that already continue this one, so a run continues at most once. */
  listContinuationChildren(runId: number): Run[] {
    return this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.continuationOfRunId, runId))
      .orderBy(asc(runs.id))
      .all()
      .map(mapRun);
  }

  /** The review run a run earned, if one was created for it. */
  findReviewRun(reviewedRunId: number): Run | null {
    const row = this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.reviewedRunId, reviewedRunId))
      .limit(1)
      .get();
    return row === undefined ? null : mapRun(row);
  }

  listRuns(nodeId: string): Run[] {
    return this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.nodeId, nodeId))
      .orderBy(asc(runs.id))
      .all()
      .map(mapRun);
  }

  getLiveRun(nodeId: string): Run | null {
    const row = this.handle.orm
      .select()
      .from(runs)
      .where(
        and(eq(runs.nodeId, nodeId), inArray(runs.status, LIVE_RUN_STATUSES)),
      )
      .orderBy(asc(runs.id))
      .get();
    return row === undefined ? null : mapRun(row);
  }

  updateRun(run: Run): Run {
    return this.handle.transaction(() => {
      const stored = this.handle.orm
        .select()
        .from(runs)
        .where(eq(runs.id, run.id))
        .get();

      if (stored === undefined) {
        throw new Error(`Run ${run.id} not found.`);
      }

      assertRunStatusTransition(
        runStatusSchema.parse(stored.status),
        run.status,
      );

      if (run.platform !== stored.platform) {
        throw new Error("Run platform is immutable.");
      }

      if (run.model !== stored.model) {
        throw new Error("Run model is immutable.");
      }

      const immutableFields = [
        ["node_id", run.node_id, stored.nodeId],
        [
          "executor_profile_id",
          run.executor_profile_id,
          stored.executorProfileId,
        ],
        ["policy_version", run.policy_version, stored.policyVersion],
        ["role", run.role, stored.role],
        ["attempt", run.attempt, stored.attempt],
        ["retry_of_run_id", run.retry_of_run_id, stored.retryOfRunId],
        [
          "continuation_of_run_id",
          run.continuation_of_run_id,
          stored.continuationOfRunId,
        ],
        ["reviewed_run_id", run.reviewed_run_id, stored.reviewedRunId],
        ["origin_state", run.origin_state, stored.originState],
      ] as const;

      for (const [field, nextValue, storedValue] of immutableFields) {
        if (nextValue !== storedValue) {
          throw new Error(`Run ${field} is immutable.`);
        }
      }

      if (
        stored.providerSessionId !== null &&
        run.provider_session_id !== stored.providerSessionId
      ) {
        throw new Error("Run provider session is immutable once recorded.");
      }

      const storedSnapshotPresent =
        stored.providerVersion !== null ||
        stored.providerProfile !== null ||
        stored.providerName !== null ||
        stored.providerCapabilitiesJson !== null;
      if (storedSnapshotPresent) {
        const storedCapabilities =
          stored.providerCapabilitiesJson === null
            ? undefined
            : (JSON.parse(stored.providerCapabilitiesJson) as unknown);
        const snapshotMatches =
          run.provider_version === stored.providerVersion &&
          run.provider_profile === stored.providerProfile &&
          run.provider_name === stored.providerName &&
          isDeepStrictEqual(run.provider_capabilities, storedCapabilities);
        if (!snapshotMatches) {
          throw new Error("Run provider runtime snapshot is immutable.");
        }
      }

      const parsed = runSchema.parse(run);
      this.handle.orm
        .update(runs)
        .set(mutableRunValues(parsed, this.clock()))
        .where(eq(runs.id, parsed.id))
        .run();

      return this.requireStoredRun(parsed.id);
    });
  }

  appendEvent(input: AppendEventInput): Event {
    return this.handle.transaction(() => {
      const timestamp = this.clock();
      const candidate = eventSchema.parse({
        ...input,
        id: VALIDATION_ROW_ID,
        created_at: timestamp,
      });
      this.validateEventBinding(candidate);
      const inserted = this.handle.orm
        .insert(events)
        .values({
          boardId: candidate.board_id,
          nodeId: candidate.node_id,
          runId: candidate.run_id,
          type: candidate.type,
          actorType: candidate.actor_type,
          actorId: candidate.actor_id,
          payloadJson: JSON.stringify(candidate.payload),
          createdAt: candidate.created_at,
        })
        .run();
      const eventId = Number(inserted.lastInsertRowid);
      const row = this.handle.orm
        .select()
        .from(events)
        .where(eq(events.id, eventId))
        .get();

      if (row === undefined) {
        throw new Error(`Event ${eventId} was not persisted.`);
      }

      return mapEvent(row);
    });
  }

  listEvents(options: ListEventsOptions): Event[] {
    const limit = normalizedEventLimit(options.limit);
    const after = normalizedEventCursor(options.after);
    const conditions = [eq(events.boardId, options.boardId)];

    if (after !== undefined) {
      conditions.push(gt(events.id, after));
    }

    return this.handle.orm
      .select()
      .from(events)
      .where(and(...conditions))
      .orderBy(asc(events.id))
      .limit(limit)
      .all()
      .map(mapEvent);
  }

  listRunEvents(runId: number, options: ListRunEventsOptions = {}): Event[] {
    const limit = normalizedEventLimit(options.limit);
    const after = normalizedEventCursor(options.after);
    const conditions = [eq(events.runId, runId)];

    if (after !== undefined) {
      conditions.push(gt(events.id, after));
    }

    return this.handle.orm
      .select()
      .from(events)
      .where(and(...conditions))
      .orderBy(asc(events.id))
      .limit(limit)
      .all()
      .map(mapEvent);
  }

  /**
   * Every usage record the run holds, in order. This is a targeted query rather
   * than a page of `listRunEvents`: usage arrives late in a stream, most runs
   * produce far more than a page of events before it, and a defaulted page limit
   * silently reported a prefix of the spend as the whole of it.
   */
  listUsageEvents(runId: number): Event[] {
    const id = intIdSchema.parse(runId);
    return this.handle.orm
      .select()
      .from(events)
      .where(and(eq(events.runId, id), eq(events.type, "usage.recorded")))
      .orderBy(asc(events.id))
      .all()
      .map(mapEvent);
  }

  recordTransition(input: RecordTransitionInput): TransitionRecord {
    return this.handle.transaction(() => {
      const boardId = idSchema.parse(input.board_id);
      const nodeId = idSchema.parse(input.node_id);
      const runId = intIdSchema.parse(input.run_id);
      const fromState = idSchema.parse(input.from_state);
      const toState = idSchema.parse(input.to_state);
      const proposal = transitionProposalSchema.parse(input.proposal);
      const validation = parseTransitionValidation(input.validation);
      const actorType = actorTypeSchema.parse(input.actor_type);
      const actorId = idSchema.parse(input.actor_id);
      const timestamp = this.clock();

      const board = this.handle.orm
        .select({ id: boards.id })
        .from(boards)
        .where(eq(boards.id, boardId))
        .get();
      if (board === undefined) {
        throw new Error(`Board ${boardId} does not exist.`);
      }

      const node = this.requireNodeRow(nodeId);
      if (node.boardId !== boardId) {
        throw new Error(`Node ${nodeId} does not belong to board ${boardId}.`);
      }

      const run = this.requireRunRow(runId);
      if (run.nodeId !== nodeId) {
        throw new Error(`Run ${runId} does not belong to node ${nodeId}.`);
      }

      // A run that has ended cannot propose a move; the engine recording where the
      // card goes back to is a different fact, and it is allowed for exactly one
      // case: a reclaimed run returning to the lane it was started from. Anything
      // else terminal is refused, so a settled run can never move a card.
      const recovery =
        actorType === "engine" &&
        actorId === "run_recovery" &&
        run.status === "reclaimed" &&
        run.originState !== null &&
        toState === run.originState;
      // A person may record a move against the run they are moving on: that run is
      // settled, and the move is theirs, not a proposal the run is making.
      const person = actorType === "human";
      const statusClass = RUN_STATUS_CLASS[runStatusSchema.parse(run.status)];
      // Queued and starting are not settled: the engine records where a run that has
      // not begun will park, which is how a follow-up leaves Decision for Ready.
      const notSettled =
        statusClass === "pre_start" || statusClass === "active";
      if (!notSettled) {
        if (!recovery && !person) {
          throw new Error(
            `Run ${runId} is settled; only a run that has not ended may record a transition.`,
          );
        }
      }

      if (node.lastRunId !== runId) {
        throw new Error(
          `Node ${nodeId} last_run_id ${node.lastRunId ?? "null"} must match run ${runId}.`,
        );
      }

      if (node.workflowState !== fromState) {
        throw new Error(
          `Node ${nodeId} current workflow state ${node.workflowState} does not match from_state ${fromState}.`,
        );
      }

      if (proposal.node_id !== nodeId) {
        throw new Error(
          "Transition proposal node_id must match the transition node.",
        );
      }

      if (proposal.run_id !== runId) {
        throw new Error(
          "Transition proposal run_id must match the transition run.",
        );
      }

      if (proposal.proposed_state !== toState) {
        throw new Error(
          "Transition proposal proposed_state must match to_state.",
        );
      }

      const inserted = this.handle.orm
        .insert(transitions)
        .values({
          boardId,
          nodeId,
          runId,
          fromState,
          toState,
          proposalJson: JSON.stringify(proposal),
          validationJson: JSON.stringify(validation),
          actorType,
          actorId,
          createdAt: timestamp,
        } satisfies TransitionInsert)
        .run();
      const transitionId = Number(inserted.lastInsertRowid);
      const row = this.handle.orm
        .select()
        .from(transitions)
        .where(eq(transitions.id, transitionId))
        .get();

      if (row === undefined) {
        throw new Error(`Transition ${transitionId} was not persisted.`);
      }

      return mapTransition(row);
    });
  }

  private validateEventBinding(event: Event): void {
    const board = this.handle.orm
      .select({ id: boards.id })
      .from(boards)
      .where(eq(boards.id, event.board_id))
      .get();

    if (board === undefined) {
      throw new Error(`Board ${event.board_id} does not exist.`);
    }

    let node: NodeRow | undefined;
    if (event.node_id !== null) {
      node = this.requireNodeRow(event.node_id);
      if (node.boardId !== event.board_id) {
        throw new Error(
          `Node ${node.id} does not belong to board ${event.board_id}.`,
        );
      }
    }

    const scope = EVENT_SCOPE[event.type];
    if (scope === "run" && node === undefined) {
      throw new Error(
        `Event ${event.type} requires node_id for its run scope.`,
      );
    }

    let run: RunRow | undefined;
    if (event.run_id !== null) {
      run = this.requireRunRow(event.run_id);

      if (node !== undefined) {
        if (run.nodeId !== node.id) {
          throw new Error(`Run ${run.id} does not belong to node ${node.id}.`);
        }
      } else {
        const runNode = this.requireNodeRow(run.nodeId);
        if (runNode.boardId !== event.board_id) {
          throw new Error(
            `Run ${run.id} does not belong to board ${event.board_id}.`,
          );
        }
      }
    }

    if (scope === "interaction" && (node === undefined || run === undefined)) {
      throw new Error(`Event ${event.type} requires node_id and run_id.`);
    }

    const expectedStatus = RUN_LIFECYCLE_EVENT_STATUS[event.type];
    if (expectedStatus === undefined) {
      return;
    }

    if (run === undefined) {
      throw new Error(`Event ${event.type} requires run_id.`);
    }

    const currentStatus = runStatusSchema.parse(run.status);
    if (currentStatus !== expectedStatus) {
      throw new Error(
        `Event ${event.type} requires run status ${expectedStatus}; run ${run.id} is ${currentStatus}.`,
      );
    }
  }

  private requireNodeRow(id: string): NodeRow {
    const row: NodeRow | undefined = this.handle.orm
      .select()
      .from(nodes)
      .where(eq(nodes.id, id))
      .get();

    if (row === undefined) {
      throw new Error(`Node ${id} does not exist.`);
    }

    return row;
  }

  private requireRunRow(id: number): RunRow {
    const row: RunRow | undefined = this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.id, id))
      .get();

    if (row === undefined) {
      throw new Error(`Run ${id} does not exist.`);
    }

    return row;
  }

  private validateLineage(
    candidate: Run,
    lineage: readonly LineageLink[],
  ): void {
    for (const link of lineage) {
      const row: RunRow | undefined = this.handle.orm
        .select()
        .from(runs)
        .where(eq(runs.id, link.relatedRunId))
        .get();

      if (row === undefined) {
        throw new Error(
          `Related run ${link.relatedRunId} for ${link.relation} does not exist.`,
        );
      }

      if (link.relation === "reviewed") {
        if (row.role === "reviewer") {
          throw new Error(
            `Related run ${link.relatedRunId} for reviewed must not itself be a reviewer run.`,
          );
        }

        if (row.nodeId !== candidate.node_id) {
          throw new Error(
            `Related run ${link.relatedRunId} for reviewed must belong to the same node.`,
          );
        }
        if (row.executorProfileId === candidate.executor_profile_id) {
          throw new Error(
            `Related run ${link.relatedRunId} for reviewed must use a different executor profile.`,
          );
        }

        continue;
      }

      if (row.nodeId !== candidate.node_id) {
        throw new Error(
          `Related run ${link.relatedRunId} for ${link.relation} must belong to the same node.`,
        );
      }

      if (row.attempt >= candidate.attempt) {
        throw new Error(
          `Related run ${link.relatedRunId} for ${link.relation} must have a lower attempt than ${candidate.attempt}.`,
        );
      }

      const relatedStatus = runStatusSchema.parse(row.status);

      if (
        link.relation === "retry_of" &&
        RUN_STATUS_CLASS[relatedStatus] !== "terminal_failure"
      ) {
        throw new Error(
          `Related run ${link.relatedRunId} for retry_of must have a terminal failure status.`,
        );
      }

      if (
        link.relation === "continuation_of" &&
        !isTerminalRunStatus(relatedStatus)
      ) {
        throw new Error(
          `Related run ${link.relatedRunId} for continuation_of must have a terminal status.`,
        );
      }
    }
  }

  private requireStoredRun(id: number): Run {
    const row: RunRow | undefined = this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.id, id))
      .get();

    if (row === undefined) {
      throw new Error(`Run ${id} was not persisted.`);
    }

    return mapRun(row);
  }
}
