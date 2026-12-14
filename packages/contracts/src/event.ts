import { z, type RefinementCtx } from "zod";
import { edgeTypeSchema } from "./edge";
import { jsonRecordSchema } from "./json";
import { PROVIDER_TOOL_DETAIL_MAX } from "./provider";
import { retryabilitySchema } from "./run";
import { retryPolicySchema } from "./retry";
import { runCommandKindSchema, type RunCommand } from "./run-command";
import {
  boardIdSchema,
  eventIdSchema,
  idSchema,
  interactionIdSchema,
  nodeIdSchema,
  runIdSchema,
  intIdSchema,
  platformSchema,
  timestampSchema,
} from "./scalars";
import { validateNoSecrets } from "./security";

export const actorTypeSchema = z.enum([
  "human",
  "orchestrator",
  "worker",
  "engine",
]);
export type ActorType = z.infer<typeof actorTypeSchema>;

/**
 * Append-only event vocabulary. Providers are normalized into these types;
 * adapters must not invent progress or completion events.
 */
export const eventTypeSchema = z.enum([
  "run.queued",
  "run.started",
  "run.progress",
  "run.paused",
  "run.resumed",
  "run.retry_scheduled",
  "run.retried",
  "run.recovered",
  "run.completed",
  "run.failed",
  "run.cancelled",
  "run.reclaimed",
  // The engine stopped hearing from a provider that is still holding the run:
  // the turn is alive, it is just silent. Not a terminal state — a warning a
  // person and a watchdog can act on.
  "run.stalled",
  "run.review_refused",
  "run.continued",
  "run.command.accepted",
  "run.command.applied",
  "assistant.message.delta",
  "assistant.message.completed",
  "tool.started",
  "tool.finished",
  "file.changed",
  "check.finished",
  "artifact.created",
  "usage.recorded",
  "node.created",
  "node.updated",
  "node.executor_changed",
  "node.reviewer_assigned",
  "node.transition_proposed",
  "node.transition_accepted",
  "node.transition_rejected",
  "node.invalidated",
  "node.reopened",
  "node.deleted",
  "node.human_required",
  "edge.created",
  "edge.removed",
  "policy.versioned",
  "interaction.requested",
  "interaction.answered",
  "interaction.approved",
  "interaction.auto_approved",
  "interaction.rejected",
  "interaction.expired",
  "interaction.cancelled",
  "interaction.stale",
  "question.settled",
  "engine.ready",
  "engine.warning",
  "engine.error",
]);
export type EventType = z.infer<typeof eventTypeSchema>;

type ScopedField = "node_id" | "run_id";

export type EventScope = "run" | "node" | "interaction" | "board";

/**
 * Every event type has exactly one scope. Keying the Record by EventType makes
 * the mapping exhaustive: a new vocabulary entry fails typecheck until it is
 * scoped here.
 */
export const EVENT_SCOPE: Record<EventType, EventScope> = {
  "run.queued": "run",
  "run.started": "run",
  "run.progress": "run",
  "run.paused": "run",
  "run.resumed": "run",
  "run.retry_scheduled": "run",
  "run.retried": "run",
  "run.recovered": "run",
  "run.completed": "run",
  "run.failed": "run",
  "run.cancelled": "run",
  "run.reclaimed": "run",
  "run.stalled": "run",
  // Scoped to the run that earned no reviewer, because that is what a reader
  // looks up when a node finished without a review.
  "run.review_refused": "run",
  // Scoped to the new run: it records the answer that started it, and says the
  // answer arrived after the run it belongs to had ended.
  "run.continued": "run",
  "run.command.accepted": "run",
  "run.command.applied": "run",
  "assistant.message.delta": "board",
  "assistant.message.completed": "board",
  "tool.started": "board",
  "tool.finished": "board",
  "file.changed": "run",
  "check.finished": "run",
  "artifact.created": "run",
  "usage.recorded": "run",
  "node.created": "node",
  "node.updated": "node",
  "node.executor_changed": "node",
  "node.reviewer_assigned": "node",
  "node.transition_proposed": "node",
  "node.transition_accepted": "node",
  "node.transition_rejected": "node",
  "node.invalidated": "node",
  "node.reopened": "node",
  "node.deleted": "node",
  // The run stopped at a step only a person can take, and the card holds it.
  "node.human_required": "node",
  "edge.created": "board",
  "edge.removed": "board",
  "policy.versioned": "board",
  "interaction.requested": "interaction",
  "interaction.answered": "interaction",
  "interaction.approved": "interaction",
  "interaction.auto_approved": "interaction",
  "interaction.rejected": "interaction",
  "interaction.expired": "interaction",
  "interaction.cancelled": "interaction",
  "interaction.stale": "interaction",
  // A question belongs to the card it was asked about, and to nothing else: it has
  // no run, so the board folds it by node and never by run.
  "question.settled": "node",
  "engine.ready": "board",
  "engine.warning": "board",
  "engine.error": "board",
};

/**
 * Events in a scope can only be attributed to an entity of that scope, so a
 * run event without a run id would be unattributable. Board-level activity
 * such as assistant, tool, engine, edge, and policy events carries no scope
 * requirement; artifact, check, file, and usage activity is attributed to the
 * run that produced it.
 */
const SCOPE_REQUIREMENTS: Record<EventScope, readonly ScopedField[]> = {
  run: ["run_id"],
  node: ["node_id"],
  interaction: ["node_id", "run_id"],
  board: [],
};

const eventObjectSchema = z
  .object({
    id: eventIdSchema,
    board_id: boardIdSchema,
    node_id: nodeIdSchema.nullable().default(null),
    run_id: runIdSchema.nullable().default(null),
    type: eventTypeSchema,
    actor_type: actorTypeSchema,
    /**
     * Attribution is mandatory: every event names who caused it. Engine work
     * uses the reserved id "engine" rather than an anonymous null.
     */
    actor_id: idSchema,
    /**
     * Payloads are bounded JSON records. Free-form streams and unbounded
     * provider output belong in the raw stream, not in the event.
     */
    payload: jsonRecordSchema.default({}),
    created_at: timestampSchema,
  })
  .strict();

export type Event = z.infer<typeof eventObjectSchema>;

function addScopeIssues(event: Event, ctx: RefinementCtx): void {
  const scope = EVENT_SCOPE[event.type];
  const required = SCOPE_REQUIREMENTS[scope];

  for (const field of required) {
    if (event[field] === null) {
      ctx.addIssue({
        code: "custom",
        message: `is required for ${scope} events`,
        path: [field],
      });
    }
  }
}

/**
 * One sentence a run log can show. Bounded because it is a line for a reader, not
 * a transcript, and exported because the engine composes those sentences and must
 * not hold a copy of the bound that can drift from this one.
 */
export const RUN_PROGRESS_MESSAGE_LIMIT = 280;

const runEventPayloadSchema = z.object({
  platform: platformSchema,
  model: z.string().min(1),
  attempt: intIdSchema.optional(),
  retry_policy: retryPolicySchema.optional(),
  /**
   * One sentence the run log can show. `run.progress` is the event for something
   * the engine decided that the run's own status cannot express — a retry it could
   * not queue, for instance — so the reason travels with the run instead of only
   * reaching the supervisor's error channel.
   */
  message: z.string().min(1).max(RUN_PROGRESS_MESSAGE_LIMIT).optional(),
});

const queuedRunEventPayloadSchema = runEventPayloadSchema.extend({
  attempt: intIdSchema,
  retry_policy: retryPolicySchema,
});

const retryEventPayloadSchema = runEventPayloadSchema.extend({
  retryability: retryabilitySchema,
  strategy: z.string().min(1),
  attempt: intIdSchema.refine((attempt) => attempt >= 2, {
    error: "must be at least 2",
  }),
  prior_run_id: runIdSchema,
});

const completedRunEventPayloadSchema = runEventPayloadSchema.extend({
  summary: z.string().min(1),
});

const failedRunEventPayloadSchema = runEventPayloadSchema.extend({
  error: z.object({
    code: z.string().min(1),
    message: z.string().min(1),
  }),
});

const reviewerAssignedEventPayloadSchema = z.object({
  reviewer_profile_id: idSchema,
  reviewed_run_id: runIdSchema,
});

/**
 * Invalidation must name the ancestor that forced the rework and why, so a
 * downstream node can never go quiet without traceable evidence. The reason is
 * non-blank because whitespace carries no evidence.
 */
/**
 * A card a person removed for good: it was created in error, not worked and
 * finished, so it does not belong in the archived lane where done work rests.
 * The trail stays, because a run's record outlives the card it ran for.
 */
export const nodeDeletedEventPayloadSchema = z.object({
  run_count: z.number().int().nonnegative(),
  reason: z.string().refine((reason) => reason.trim().length > 0, {
    error: "must not be blank",
  }),
});

/**
 * A run stopped at a step only a person can take, and named it. The URL is a
 * display value: the card renders it as text and the browser route accepts only
 * http(s), so nothing that reads this payload fetches it. The instruction is the
 * model's sentence, shown as text and bounded by the parser.
 */
export const nodeHumanRequiredEventPayloadSchema = z.object({
  run_id: z.number().int().positive(),
  kind: z.enum([
    "login",
    "mfa",
    "captcha",
    "consent",
    "payment",
    "upload",
    "other",
  ]),
  url: z.string().min(1).max(2048).nullable(),
  host: z.string().min(1).max(255).nullable(),
  instruction: z.string().max(300),
});

export const invalidatedEventPayloadSchema = z.object({
  ancestor_node_id: nodeIdSchema,
  reason: z.string().refine((reason) => reason.trim().length > 0, {
    error: "must not be blank",
  }),
});

const interactionEventPayloadSchema = z.object({
  interaction_id: interactionIdSchema,
});

const edgeEventPayloadSchema = z.object({
  edge_id: idSchema,
  source_node_id: nodeIdSchema,
  target_node_id: nodeIdSchema,
  type: edgeTypeSchema,
});

const artifactCreatedEventPayloadSchema = z.object({
  artifact_id: idSchema,
  node_id: nodeIdSchema,
  run_id: intIdSchema,
});

/**
 * Check outcomes mirror the terminal check evidence vocabulary so an event
 * and its transition evidence cannot disagree about what counts as a result.
 */
/** The verdict a check left: it ran and passed, ran and failed, or did not run. */
export const checkStatusSchema = z.enum(["passed", "failed", "skipped"]);
export type CheckStatus = z.infer<typeof checkStatusSchema>;

const checkFinishedEventPayloadSchema = z.object({
  name: z.string().min(1),
  status: checkStatusSchema,
  node_id: idSchema,
  run_id: intIdSchema,
});

const fileChangedEventPayloadSchema = z.object({
  path: z.string().min(1),
  node_id: idSchema,
  run_id: intIdSchema,
});

const usageRecordSchema = z.record(z.string().min(1), z.number());

const usageRecordedEventPayloadSchema = z.object({
  usage: usageRecordSchema,
  /**
   * Which turn of the run this figure belongs to. A provider may report the same
   * turn more than once — Anthropic's stream carries `message_start`,
   * `message_delta`, an `assistant` message and a terminal `result`, and those
   * overlap rather than add — so a reader needs to know which records describe one
   * attempt. Absent means the provider has no turns to distinguish.
   */
  turn: z.number().int().min(1).optional(),
});

const toolEventPayloadSchema = z.object({
  tool_name: z.string().min(1),
  tool_call_id: z.string().min(1).max(256).optional(),
  /**
   * What the call is doing, in the provider's own words: the command line, the
   * search pattern, the path. Bounded by the adapter that reads it, because this
   * is a line in a console rather than a transcript.
   */
  detail: z.string().min(1).max(PROVIDER_TOOL_DETAIL_MAX).optional(),
});

/**
 * A command event names the durable command and the state it reached. It
 * carries no executor identity and no payload copy: acceptance is not
 * execution, and the command row remains the single source of its state. Each
 * event type pins its own state, so an accepted event cannot claim the command
 * was applied.
 */
const commandEventPayloadShape = {
  command_id: intIdSchema,
  kind: runCommandKindSchema,
};

const acceptedCommandEventPayloadSchema = z
  .object({
    ...commandEventPayloadShape,
    state: z.literal("accepted"),
  })
  .strict();

const appliedCommandEventPayloadSchema = z
  .object({
    ...commandEventPayloadShape,
    state: z.literal("applied"),
  })
  .strict();

/**
 * One construction site per command event type. Each builder pins the state,
 * so an acceptance payload cannot be passed where an applied payload is due.
 */
export function acceptedCommandEventPayload(
  command: Pick<RunCommand, "id" | "kind">,
): {
  command_id: number;
  kind: RunCommand["kind"];
  state: "accepted";
} {
  return { command_id: command.id, kind: command.kind, state: "accepted" };
}

export function appliedCommandEventPayload(
  command: Pick<RunCommand, "id" | "kind">,
): {
  command_id: number;
  kind: RunCommand["kind"];
  state: "applied";
} {
  return { command_id: command.id, kind: command.kind, state: "applied" };
}

/**
 * Exhaustive payload contract for every event type. `null` means the event
 * carries no fields beyond the bounded JSON record. Keying the Record by
 * EventType makes the contract exhaustive: a new vocabulary entry fails
 * typecheck until its payload contract is declared here.
 */
export const EVENT_PAYLOAD_SCHEMA: Record<EventType, z.ZodType | null> = {
  "run.queued": queuedRunEventPayloadSchema,
  "run.started": runEventPayloadSchema,
  "run.progress": runEventPayloadSchema,
  "run.paused": runEventPayloadSchema,
  "run.resumed": runEventPayloadSchema,
  "run.retry_scheduled": retryEventPayloadSchema,
  "run.retried": retryEventPayloadSchema,
  "run.recovered": runEventPayloadSchema,
  "run.completed": completedRunEventPayloadSchema,
  "run.failed": failedRunEventPayloadSchema,
  "run.cancelled": runEventPayloadSchema,
  "run.reclaimed": runEventPayloadSchema,
  "run.stalled": runEventPayloadSchema.extend({
    /** How long the run had been silent when the sweep noticed. */
    silent_for_ms: z.number().int().nonnegative(),
    /** The phase it was silent in, so a reader knows what was quiet. */
    phase: z.enum(["preparing", "executing", "settling"]),
  }),
  "run.continued": z.object({
    continuation_of_run_id: z.number().int().positive(),
    interaction_id: z.string().min(1),
    answer: z.string().min(1).max(4000),
    note: z.string().max(4000).nullable(),
    responded_by: z.string().min(1),
    // Always true: a continuation exists because the answer came too late for
    // the run that asked. The field is explicit so a reader can tell a human
    // their answer arrived after the fact instead of implying it was on time.
    late_answer: z.literal(true),
  }),
  "run.review_refused": z.object({
    code: z.enum(["REVIEWER_NOT_SEPARATE", "REVIEWER_UNRESOLVED"]),
    issues: z.array(z.string()).max(16),
  }),
  "run.command.accepted": acceptedCommandEventPayloadSchema,
  "run.command.applied": appliedCommandEventPayloadSchema,
  "assistant.message.delta": null,
  "assistant.message.completed": null,
  "tool.started": toolEventPayloadSchema,
  "tool.finished": toolEventPayloadSchema,
  "file.changed": fileChangedEventPayloadSchema,
  "check.finished": checkFinishedEventPayloadSchema,
  "artifact.created": artifactCreatedEventPayloadSchema,
  "usage.recorded": usageRecordedEventPayloadSchema,
  "node.created": null,
  "node.updated": null,
  "node.executor_changed": null,
  "node.reviewer_assigned": reviewerAssignedEventPayloadSchema,
  "node.transition_proposed": null,
  "node.transition_accepted": null,
  "node.transition_rejected": null,
  "node.invalidated": invalidatedEventPayloadSchema,
  "node.reopened": null,
  "node.deleted": nodeDeletedEventPayloadSchema,
  "node.human_required": nodeHumanRequiredEventPayloadSchema,
  "edge.created": edgeEventPayloadSchema,
  "edge.removed": edgeEventPayloadSchema,
  "policy.versioned": null,
  "interaction.requested": interactionEventPayloadSchema,
  "interaction.answered": interactionEventPayloadSchema,
  "interaction.approved": interactionEventPayloadSchema,
  "interaction.auto_approved": interactionEventPayloadSchema,
  "interaction.rejected": interactionEventPayloadSchema,
  "interaction.expired": interactionEventPayloadSchema,
  "interaction.cancelled": interactionEventPayloadSchema,
  "interaction.stale": interactionEventPayloadSchema,
  // The row is the answer; the event is the signal to read it. Carrying the text
  // here would put a second copy of it on the wire, and a long answer would then
  // have to be bounded twice.
  "question.settled": z
    .object({
      question_id: z.string().min(1).max(200),
      status: z.enum(["answered", "failed", "cancelled"]),
    })
    .strict(),
  "engine.ready": null,
  "engine.warning": null,
  "engine.error": null,
};

function addPayloadIssues(
  schema: z.ZodType,
  event: Event,
  ctx: RefinementCtx,
): void {
  const result = schema.safeParse(event.payload);

  if (result.success) {
    return;
  }

  for (const issue of result.error.issues) {
    ctx.addIssue({
      code: "custom",
      message: issue.message,
      path: ["payload", ...issue.path],
    });
  }
}

/**
 * A retry must point backwards: the prior run is a different run, and the
 * attempt counter proves the retry is not replaying the first attempt.
 */
function addRetryPayloadIssues(event: Event, ctx: RefinementCtx): void {
  const result = retryEventPayloadSchema.safeParse(event.payload);

  if (!result.success) {
    return;
  }

  if (event.run_id !== null && result.data.prior_run_id === event.run_id) {
    ctx.addIssue({
      code: "custom",
      message: "must name a run other than the current run",
      path: ["payload", "prior_run_id"],
    });
  }
}

/**
 * An invalidated node must be reworked because a different node changed, so a
 * node cannot cite itself as its own ancestor.
 */
function addInvalidationPayloadIssues(event: Event, ctx: RefinementCtx): void {
  const result = invalidatedEventPayloadSchema.safeParse(event.payload);

  if (!result.success) {
    return;
  }

  if (
    event.node_id !== null &&
    result.data.ancestor_node_id === event.node_id
  ) {
    ctx.addIssue({
      code: "custom",
      message: "must name a node other than the invalidated node",
      path: ["payload", "ancestor_node_id"],
    });
  }
}

type PayloadRelationCheck = (event: Event, ctx: RefinementCtx) => void;

/**
 * Cross-field payload rules that compare a payload with its envelope
 * attribution. Entries are optional because every other payload is
 * self-contained once its fields are present.
 */
const EVENT_PAYLOAD_RELATION_CHECK: Partial<
  Record<EventType, PayloadRelationCheck>
> = {
  "run.retry_scheduled": addRetryPayloadIssues,
  "run.retried": addRetryPayloadIssues,
  "node.invalidated": addInvalidationPayloadIssues,
};

/**
 * A non-record payload has already failed bounded-JSON validation, so payload
 * field checks would only repeat that failure at a different path.
 */
function isPayloadRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function addPayloadContractIssues(event: Event, ctx: RefinementCtx): void {
  if (!isPayloadRecord(event.payload)) {
    return;
  }

  const schema = EVENT_PAYLOAD_SCHEMA[event.type];

  if (schema !== null) {
    addPayloadIssues(schema, event, ctx);
  }

  EVENT_PAYLOAD_RELATION_CHECK[event.type]?.(event, ctx);
}

/**
 * Engine attribution is bidirectional: engine work is reserved for the engine
 * actor, and the reserved engine id cannot be claimed by any other actor type.
 */
function addActorAttributionIssues(event: Event, ctx: RefinementCtx): void {
  if (event.actor_type === "engine" && event.actor_id !== "engine") {
    ctx.addIssue({
      code: "custom",
      message: "engine events require actor_id engine",
      path: ["actor_id"],
    });
  }

  if (event.actor_id === "engine" && event.actor_type !== "engine") {
    ctx.addIssue({
      code: "custom",
      message: "actor_id engine requires actor_type engine",
      path: ["actor_type"],
    });
  }
}

export const eventSchema = eventObjectSchema.superRefine((event, ctx) => {
  validateNoSecrets(event.payload, ctx, ["payload"]);
  addScopeIssues(event, ctx);
  addPayloadContractIssues(event, ctx);
  addActorAttributionIssues(event, ctx);
});
