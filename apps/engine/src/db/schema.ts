import {
  RUN_STATUS_CLASS,
  actorTypeSchema,
  artifactStatusSchema,
  boardStatusSchema,
  checkStatusSchema,
  commentAuthorSchema,
  edgeTypeSchema,
  interactionStatusSchema,
  interactionTypeSchema,
  nodeKindSchema,
  platformSchema,
  retryabilitySchema,
  runCommandKindSchema,
  runCommandStateSchema,
  runRelationSchema,
  runRoleSchema,
  runStatusSchema,
} from "@work-graph/contracts";
import { sql } from "drizzle-orm";
import { sqlIn, sqlList } from "./sql-enum";
import {
  type AnySQLiteColumn,
  check,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

const ISO_TIMESTAMP_GLOB_SQL = sql.raw(
  "'[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'",
);
// Read from the contracts rather than restated: a status added there is a value
// this database accepts, and one removed stops being insertable in the same edit.
const LIVE_RUN_STATUSES_SQL = sqlList(
  runStatusSchema.options.filter((status) => {
    const statusClass = RUN_STATUS_CLASS[status];
    return statusClass === "pre_start" || statusClass === "active";
  }),
);
const RUN_STATUSES_SQL = sqlList(runStatusSchema.options);
const RUN_COMMAND_KINDS_SQL = sqlList(runCommandKindSchema.options);
const RUN_COMMAND_STATES_SQL = sqlList(runCommandStateSchema.options);

export const providerProfiles = sqliteTable(
  "provider_profiles",
  {
    id: text("id").primaryKey(),
    platform: text("platform").notNull(),
    name: text("name").notNull(),
    configJson: text("config_json").notNull().default("{}"),
    modelsJson: text("models_json").notNull(),
    roleDefaultsJson: text("role_defaults_json").notNull(),
    roleEffortsJson: text("role_efforts_json")
      .notNull()
      .default('{"worker":null,"orchestrator":null,"reviewer":null}'),
    effort: text("effort"),
    capabilitiesJson: text("capabilities_json").notNull().default("{}"),
    toolPermissionsJson: text("tool_permissions_json").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "provider_profiles_platform_check",
      sqlIn(table.platform, platformSchema),
    ),
    check(
      "provider_profiles_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "provider_profiles_updated_at_check",
      sql`${table.updatedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const boards = sqliteTable(
  "boards",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    goal: text("goal").notNull(),
    defaultExecutorProfileId: text("default_executor_profile_id").references(
      () => providerProfiles.id,
      { onDelete: "set null" },
    ),
    // A board may name a reviewer the stages inherit; a stage's own choice wins.
    defaultReviewerProfileId: text("default_reviewer_profile_id").references(
      () => providerProfiles.id,
      { onDelete: "set null" },
    ),
    // The first level of the decomposition grant: a stage left at null follows it.
    allowDecompose: integer("allow_decompose", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    check(
      "boards_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "boards_updated_at_check",
      sql`${table.updatedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const nodes = sqliteTable(
  "nodes",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    kind: text("kind").notNull().default("work"),
    title: text("title").notNull(),
    body: text("body").notNull(),
    workflowState: text("workflow_state").notNull(),
    stageNodeId: text("stage_node_id").references(
      (): AnySQLiteColumn => nodes.id,
    ),
    order: integer("order").notNull().default(0),
    stageJson: text("stage_json"),
    /** Set when a person deleted a card for good; every read hides it. */
    deletedAt: text("deleted_at"),
    executorPlatform: text("executor_platform"),
    executorProfileId: text("executor_profile_id").references(
      () => providerProfiles.id,
      { onDelete: "set null" },
    ),
    modelOverride: text("model_override"),
    reviewerProfileId: text("reviewer_profile_id").references(
      () => providerProfiles.id,
      { onDelete: "set null" },
    ),
    reviewRequired: integer("review_required", { mode: "boolean" })
      .notNull()
      .default(false),
    // Null inherits the stage's policy; a row that sets it overrides that stage.
    allowDecomposeOverride: integer("allow_decompose_override", {
      mode: "boolean",
    }),
    retryPolicyJson: text("retry_policy_json").notNull(),
    workspaceId: text("workspace_id"),
    priority: integer("priority").notNull().default(0),
    acceptanceCriteriaJson: text("acceptance_criteria_json")
      .notNull()
      .default("[]"),
    resultJson: text("result_json"),
    metadataJson: text("metadata_json").notNull().default("{}"),
    parentNodeId: text("parent_node_id"),
    externalRef: text("external_ref"),
    policyVersion: integer("policy_version"),
    lastRunId: integer("last_run_id"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    completedAt: text("completed_at"),
  },
  (table) => [
    index("nodes_board_state_idx").on(table.boardId, table.workflowState),
    index("nodes_board_kind_order_idx").on(
      table.boardId,
      table.kind,
      table.order,
    ),
    // A lane's position is part of the board's meaning, so no two stages of one board
    // may share it. Work nodes keep sharing order 0 inside a stage.
    uniqueIndex("nodes_stage_order_unique")
      .on(table.boardId, table.order)
      .where(sql`kind = 'stage'`),
    index("nodes_stage_node_idx").on(table.stageNodeId),
    index("nodes_parent_idx").on(table.parentNodeId),
    check("nodes_kind_check", sqlIn(table.kind, nodeKindSchema)),
    check(
      "nodes_stage_config_check",
      sql`(${table.kind} = 'stage' and ${table.stageJson} is not null and ${table.stageNodeId} is null) or (${table.kind} = 'work' and ${table.stageJson} is null)`,
    ),
    check(
      "nodes_executor_pair_check",
      sql`(${table.executorPlatform} is null) = (${table.executorProfileId} is null)`,
    ),
    check(
      "nodes_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "nodes_updated_at_check",
      sql`${table.updatedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "nodes_completed_at_check",
      sql`${table.completedAt} is null or ${table.completedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const edges = sqliteTable(
  "edges",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    sourceNodeId: text("source_node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    targetNodeId: text("target_node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    required: integer("required", { mode: "boolean" }).notNull(),
    label: text("label"),
    metadataJson: text("metadata_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("edges_source_target_type_unique").on(
      table.sourceNodeId,
      table.targetNodeId,
      table.type,
    ),
    index("edges_target_type_idx").on(table.targetNodeId, table.type),
    check("edges_type_check", sqlIn(table.type, edgeTypeSchema)),
    check(
      "edges_not_self_check",
      sql`${table.sourceNodeId} <> ${table.targetNodeId}`,
    ),
    check(
      "edges_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const workspaces = sqliteTable(
  "workspaces",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    nodeId: text("node_id").references(() => nodes.id, {
      onDelete: "set null",
    }),
    path: text("path").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("workspaces_node_unique").on(table.nodeId),
    check("workspaces_status_check", sqlIn(table.status, boardStatusSchema)),
    check(
      "workspaces_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "workspaces_updated_at_check",
      sql`${table.updatedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const runs = sqliteTable(
  "runs",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    platform: text("platform").notNull(),
    model: text("model").notNull(),
    executorProfileId: text("executor_profile_id")
      .notNull()
      .references(() => providerProfiles.id),
    policyVersion: integer("policy_version").notNull(),
    role: text("role").notNull(),
    attempt: integer("attempt").notNull(),
    status: text("status").notNull(),
    retryability: text("retryability").notNull(),
    retryReason: text("retry_reason"),
    retryActionsJson: text("retry_actions_json").notNull().default("[]"),
    retryOfRunId: integer("retry_of_run_id"),
    continuationOfRunId: integer("continuation_of_run_id"),
    providerSessionId: text("provider_session_id"),
    providerVersion: text("provider_version"),
    providerProfile: text("provider_profile"),
    providerName: text("provider_name"),
    providerCapabilitiesJson: text("provider_capabilities_json"),
    reviewedRunId: integer("reviewed_run_id"),
    // The lane the run was started from when it was not the running lane, so the
    // card can go back there when the run settles.
    originState: text("origin_state"),
    workspaceId: text("workspace_id"),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: text("lease_expires_at"),
    heartbeatAt: text("heartbeat_at"),
    startedAt: text("started_at"),
    endedAt: text("ended_at"),
    exitReason: text("exit_reason"),
    errorJson: text("error_json"),
    usageJson: text("usage_json"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("runs_one_live_per_node")
      .on(table.nodeId)
      .where(sql`${table.status} in ${LIVE_RUN_STATUSES_SQL}`),
    index("runs_node_created_idx").on(table.nodeId, table.createdAt),
    index("runs_status_lease_idx").on(table.status, table.leaseExpiresAt),
    check("runs_platform_check", sqlIn(table.platform, platformSchema)),
    check("runs_role_check", sqlIn(table.role, runRoleSchema)),
    check("runs_attempt_check", sql`${table.attempt} >= 1`),
    check("runs_status_check", sql`${table.status} in ${RUN_STATUSES_SQL}`),
    check(
      "runs_retryability_check",
      sqlIn(table.retryability, retryabilitySchema),
    ),
    check(
      "runs_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "runs_updated_at_check",
      sql`${table.updatedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "runs_lease_expires_at_check",
      sql`${table.leaseExpiresAt} is null or ${table.leaseExpiresAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "runs_started_at_check",
      sql`${table.startedAt} is null or ${table.startedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "runs_ended_at_check",
      sql`${table.endedAt} is null or ${table.endedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "runs_heartbeat_at_check",
      sql`${table.heartbeatAt} is null or ${table.heartbeatAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    // A run that ended before it started is a clock or a caller that cannot be
    // trusted with either timestamp.
    check(
      "runs_time_order_check",
      sql`${table.startedAt} is null or ${table.endedAt} is null or ${table.startedAt} <= ${table.endedAt}`,
    ),
    // A run never reviews itself, and a reviewer is exactly a run with a subject.
    // The trigger beside these in 0025 fixes the identity columns; this fixes the
    // relation between a run and the one it reads.
    check(
      "runs_reviewed_run_not_self_check",
      sql`${table.reviewedRunId} is null or ${table.reviewedRunId} <> ${table.id}`,
    ),
    check(
      "runs_review_relation_check",
      sql`(${table.role} = 'reviewer') = (${table.reviewedRunId} is not null)`,
    ),
    check(
      "runs_lineage_not_self_check",
      sql`(${table.retryOfRunId} is null or ${table.retryOfRunId} <> ${table.id})
        and (${table.continuationOfRunId} is null or ${table.continuationOfRunId} <> ${table.id})`,
    ),
  ],
);

/**
 * Durable run commands. The SQL CHECKs are the independent trust boundary for
 * the contract in `packages/contracts/src/run-command.ts`: the state/timestamp
 * matrix, the idempotency-key and claim-owner alphabets, `COMMAND_LEASE_EXPIRED`
 * for expired rows, and `RUN_TERMINAL` for abandoned rows. The contract adds the
 * secret gate, which SQL cannot express.
 */
export const runCommands = sqliteTable(
  "run_commands",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    runId: integer("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    kind: text("kind").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    payloadJson: text("payload_json").notNull(),
    state: text("state").notNull().default("accepted"),
    errorCode: text("error_code"),
    claimedAt: text("claimed_at"),
    claimedBy: text("claimed_by"),
    appliedAt: text("applied_at"),
    rejectedAt: text("rejected_at"),
    expiredAt: text("expired_at"),
    abandonedAt: text("abandoned_at"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("run_commands_idempotency_unique").on(
      table.runId,
      table.idempotencyKey,
    ),
    index("run_commands_run_state_idx").on(
      table.runId,
      table.state,
      table.createdAt,
    ),
    index("run_commands_claim_recovery_idx").on(table.state, table.claimedAt),
    check(
      "run_commands_kind_check",
      sql`${table.kind} in ${RUN_COMMAND_KINDS_SQL}`,
    ),
    check(
      "run_commands_state_check",
      sql`${table.state} in ${RUN_COMMAND_STATES_SQL}`,
    ),
    check(
      "run_commands_idempotency_key_check",
      sql`length(${table.idempotencyKey}) between 1 and 128
        and ${table.idempotencyKey} not glob '*[^A-Za-z0-9._:-]*'`,
    ),
    check(
      "run_commands_payload_json_check",
      sql`json_valid(${table.payloadJson})`,
    ),
    check(
      "run_commands_state_times_check",
      sql`(
        (${table.state} = 'accepted'
          and ${table.claimedAt} is null
          and ${table.claimedBy} is null
          and ${table.appliedAt} is null
          and ${table.rejectedAt} is null
          and ${table.expiredAt} is null
          and ${table.abandonedAt} is null
          and ${table.errorCode} is null)
        or (${table.state} = 'claimed'
          and ${table.claimedAt} is not null
          and ${table.claimedBy} is not null
          and ${table.appliedAt} is null
          and ${table.rejectedAt} is null
          and ${table.expiredAt} is null
          and ${table.abandonedAt} is null
          and ${table.errorCode} is null)
        or (${table.state} = 'applied'
          and ${table.claimedAt} is not null
          and ${table.claimedBy} is not null
          and ${table.appliedAt} is not null
          and ${table.rejectedAt} is null
          and ${table.expiredAt} is null
          and ${table.abandonedAt} is null
          and ${table.errorCode} is null)
        or (${table.state} = 'rejected'
          and ${table.claimedAt} is not null
          and ${table.claimedBy} is not null
          and ${table.appliedAt} is null
          and ${table.rejectedAt} is not null
          and ${table.expiredAt} is null
          and ${table.abandonedAt} is null
          and ${table.errorCode} is not null)
        or (${table.state} = 'expired'
          and ${table.claimedAt} is not null
          and ${table.claimedBy} is not null
          and ${table.appliedAt} is null
          and ${table.rejectedAt} is null
          and ${table.expiredAt} is not null
          and ${table.abandonedAt} is null
          and ${table.errorCode} = 'COMMAND_LEASE_EXPIRED')
        or (${table.state} = 'abandoned'
          and ${table.claimedAt} is null
          and ${table.claimedBy} is null
          and ${table.appliedAt} is null
          and ${table.rejectedAt} is null
          and ${table.expiredAt} is null
          and ${table.abandonedAt} is not null
          and ${table.errorCode} = 'RUN_TERMINAL')
      )`,
    ),
    check(
      "run_commands_claimed_by_check",
      sql`${table.claimedBy} is null or (
        length(trim(${table.claimedBy})) between 1 and 256
        and ${table.claimedBy} not glob '*[^A-Za-z0-9._:-]*'
      )`,
    ),
    check(
      "run_commands_error_code_check",
      sql`${table.errorCode} is null or (
        length(${table.errorCode}) between 1 and 64
        and ${table.errorCode} glob '[A-Z]*'
        and ${table.errorCode} not glob '*[^A-Z0-9_]*'
      )`,
    ),
    check(
      "run_commands_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "run_commands_updated_at_check",
      sql`${table.updatedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "run_commands_claimed_at_check",
      sql`${table.claimedAt} is null or ${table.claimedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "run_commands_applied_at_check",
      sql`${table.appliedAt} is null or ${table.appliedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "run_commands_rejected_at_check",
      sql`${table.rejectedAt} is null or ${table.rejectedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "run_commands_expired_at_check",
      sql`${table.expiredAt} is null or ${table.expiredAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "run_commands_abandoned_at_check",
      sql`${table.abandonedAt} is null or ${table.abandonedAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const events = sqliteTable(
  "events",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    // No foreign key on purpose: an audit row outlives the node it describes, and the
    // append-only trigger already refuses to delete it. A cascade here would turn every
    // node deletion into a constraint failure instead of a fact that happened.
    nodeId: text("node_id"),
    // `set null`, for the same reason: the run goes, the statement about it stays.
    // This used to cascade, which meant deleting a card with runs aborted on its own
    // audit trail.
    runId: integer("run_id").references(() => runs.id, {
      onDelete: "set null",
    }),
    type: text("type").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    payloadJson: text("payload_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("events_board_id_idx").on(table.boardId, table.id),
    index("events_run_id_idx").on(table.runId, table.id),
    index("events_node_id_idx").on(table.nodeId, table.id),
    check("events_actor_type_check", sqlIn(table.actorType, actorTypeSchema)),
    check(
      "events_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const interactions = sqliteTable(
  "interactions",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    runId: integer("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    type: text("type").notNull(),
    status: text("status").notNull(),
    requestJson: text("request_json").notNull(),
    responseJson: text("response_json"),
    answeredAt: text("answered_at"),
    approverKind: text("approver_kind"),
    approverRunId: integer("approver_run_id").references(() => runs.id, {
      onDelete: "set null",
    }),
    approverNodeId: text("approver_node_id").references(() => nodes.id, {
      onDelete: "set null",
    }),
    staleAt: text("stale_at"),
    staleReason: text("stale_reason"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("interactions_node_status_idx").on(table.nodeId, table.status),
    index("interactions_run_idx").on(table.runId),
    check("interactions_type_check", sqlIn(table.type, interactionTypeSchema)),
    check(
      "interactions_status_check",
      sqlIn(table.status, interactionStatusSchema),
    ),
    check(
      "interactions_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const artifacts = sqliteTable(
  "artifacts",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    runId: integer("run_id").references(() => runs.id, {
      onDelete: "set null",
    }),
    name: text("name").notNull(),
    path: text("path").notNull(),
    mediaType: text("media_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    status: text("status").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("artifacts_node_name_unique").on(table.nodeId, table.name),
    check("artifacts_size_check", sql`${table.sizeBytes} >= 0`),
    check("artifacts_status_check", sqlIn(table.status, artifactStatusSchema)),
    check(
      "artifacts_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const checkResults = sqliteTable(
  "check_results",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    runId: integer("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    status: text("status").notNull(),
    evidenceJson: text("evidence_json").notNull().default("{}"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("check_results_run_name_unique").on(table.runId, table.name),
    check("check_results_status_check", sqlIn(table.status, checkStatusSchema)),
    check(
      "check_results_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const transitions = sqliteTable(
  "transitions",
  {
    id: integer("id").primaryKey({ autoIncrement: true }),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    runId: integer("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    fromState: text("from_state").notNull(),
    toState: text("to_state").notNull(),
    proposalJson: text("proposal_json").notNull(),
    validationJson: text("validation_json").notNull(),
    actorType: text("actor_type").notNull(),
    actorId: text("actor_id").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("transitions_node_created_idx").on(table.nodeId, table.createdAt),
    check(
      "transitions_actor_type_check",
      sqlIn(table.actorType, actorTypeSchema),
    ),
    check(
      "transitions_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const policyVersions = sqliteTable(
  "policy_versions",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    stageNodeId: text("stage_node_id").references(() => nodes.id, {
      onDelete: "cascade",
    }),
    version: integer("version").notNull(),
    policyJson: text("policy_json").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    // Scoped by stage: a policy version belongs to the stage node it configures, and the
    // column id it used to name is gone. Partial because interstitial rows have no stage.
    uniqueIndex("policy_versions_scope_unique")
      .on(table.boardId, table.stageNodeId, table.version)
      .where(sql`${table.stageNodeId} is not null`),
    check("policy_versions_version_check", sql`${table.version} >= 1`),
    check(
      "policy_versions_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const runRetryLinks = sqliteTable(
  "run_retry_links",
  {
    runId: integer("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    relatedRunId: integer("related_run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    relation: text("relation").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.relation] }),
    check(
      "run_retry_links_not_self_check",
      sql`${table.runId} <> ${table.relatedRunId}`,
    ),
    check(
      "run_retry_links_relation_check",
      sqlIn(table.relation, runRelationSchema),
    ),
  ],
);

/**
 * A card's requests, appended rather than edited into its goal. Append-only by
 * trigger: a request that could be rewritten afterwards would not record what
 * the run was actually told.
 */
export const nodeComments = sqliteTable(
  "node_comments",
  {
    id: text("id").primaryKey(),
    // No foreign key to `nodes` on purpose: a comment is evidence of what was
    // asked, and evidence outlives the row it describes. The append-only trigger
    // already refuses to delete it, so a cascade would only break deletion.
    nodeId: text("node_id").notNull(),
    author: text("author").notNull(),
    body: text("body").notNull(),
    // The run whose answer this entry is, when it is not a person writing. Null
    // for every request; unique when set, so one run writes one summary.
    runId: integer("run_id"),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    index("node_comments_node_idx").on(table.nodeId, table.createdAt),
    uniqueIndex("node_comments_run_idx")
      .on(table.runId)
      .where(sql`${table.runId} is not null`),
    check(
      "node_comments_author_check",
      sqlIn(table.author, commentAuthorSchema),
    ),
    check("node_comments_body_check", sql`length(trim(${table.body})) > 0`),
    check(
      "node_comments_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

/**
 * Every copy of a file a run left. `artifacts` keeps the current row per name; this
 * keeps the history, so a second run that rewrites a file does not make the first
 * run's copy unreadable.
 */
export const artifactVersions = sqliteTable(
  "artifact_versions",
  {
    id: text("id").primaryKey(),
    artifactId: text("artifact_id")
      .notNull()
      .references(() => artifacts.id, { onDelete: "cascade" }),
    nodeId: text("node_id")
      .notNull()
      .references(() => nodes.id, { onDelete: "cascade" }),
    runId: integer("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    path: text("path").notNull(),
    mediaType: text("media_type").notNull(),
    sizeBytes: integer("size_bytes").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("artifact_versions_run_name_idx").on(table.runId, table.name),
    index("artifact_versions_node_name_idx").on(
      table.nodeId,
      table.name,
      table.createdAt,
    ),
    check("artifact_versions_size_check", sql`${table.sizeBytes} >= 0`),
    check(
      "artifact_versions_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

/**
 * Which run's brief carried a comment. One row per comment: the first run to
 * read it owns the read, so a later run says nothing it has already said.
 */
export const nodeQuestions = sqliteTable(
  "node_questions",
  {
    id: text("id").primaryKey(),
    // No foreign key to nodes: a question outlives the card it was asked about.
    nodeId: text("node_id").notNull(),
    body: text("body").notNull(),
    status: text("status").notNull(),
    answer: text("answer"),
    errorJson: text("error_json"),
    platform: text("platform"),
    model: text("model"),
    usageJson: text("usage_json"),
    // The run a question was handed to when the snapshot could not answer it.
    escalatedRunId: integer("escalated_run_id"),
    // The files the person attached, as they were stored for this question.
    attachmentsJson: text("attachments_json"),
    createdAt: text("created_at").notNull(),
    answeredAt: text("answered_at"),
  },
  (table) => [
    index("node_questions_node_idx").on(table.nodeId, table.createdAt),
    uniqueIndex("node_questions_one_open_idx")
      .on(table.nodeId)
      .where(sql`${table.status} in ('queued', 'running')`),
    check(
      "node_questions_status_check",
      sql`${table.status} in ('queued', 'running', 'answered', 'failed', 'cancelled')`,
    ),
    check("node_questions_body_check", sql`length(trim(${table.body})) > 0`),
    check(
      "node_questions_platform_check",
      sql`${table.platform} is null or ${table.platform} in ('hermes', 'claude')`,
    ),
    check(
      "node_questions_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    check(
      "node_questions_answered_at_check",
      sql`${table.answeredAt} is null or ${table.answeredAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
    // The panel parses these back; a row that is not JSON is a row it cannot render.
    check(
      "node_questions_error_json_check",
      sql`${table.errorJson} is null or json_valid(${table.errorJson})`,
    ),
    check(
      "node_questions_usage_json_check",
      sql`${table.usageJson} is null or json_valid(${table.usageJson})`,
    ),
    check(
      "node_questions_attachments_json_check",
      sql`${table.attachmentsJson} is null or json_valid(${table.attachmentsJson})`,
    ),
    // An answered question has an answer and no other state claims one.
    check(
      "node_questions_answer_state_check",
      sql`(${table.status} = 'answered') = (${table.answer} is not null)`,
    ),
  ],
);

export const commentReads = sqliteTable(
  "comment_reads",
  {
    commentId: text("comment_id")
      .primaryKey()
      .references(() => nodeComments.id, { onDelete: "cascade" }),
    runId: integer("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "cascade" }),
    readAt: text("read_at").notNull(),
  },
  (table) => [
    index("comment_reads_run_idx").on(table.runId),
    check(
      "comment_reads_read_at_check",
      sql`${table.readAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

/**
 * A command an operator approved for a whole board. The row is the standing
 * permission itself, which is why it is audited: who gave it, when, and — after
 * revocation — who took it back. A revoked row stays so the history of the
 * permission survives it, and only live rows take part in a match.
 */
export const approvalRules = sqliteTable(
  "approval_rules",
  {
    id: text("id").primaryKey(),
    boardId: text("board_id")
      .notNull()
      .references(() => boards.id, { onDelete: "cascade" }),
    pattern: text("pattern").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: text("created_at").notNull(),
    revokedBy: text("revoked_by"),
    revokedAt: text("revoked_at"),
  },
  (table) => [
    // One live rule per pattern per board: a second identical approval would be
    // a permission recorded twice, and revoking one copy would leave the other.
    uniqueIndex("approval_rules_live_pattern_idx")
      .on(table.boardId, table.pattern)
      .where(sql`${table.revokedAt} is null`),
    index("approval_rules_board_idx").on(table.boardId, table.createdAt),
    check(
      "approval_rules_created_at_check",
      sql`${table.createdAt} glob ${ISO_TIMESTAMP_GLOB_SQL}`,
    ),
  ],
);

export const schema = {
  providerProfiles,
  boards,
  nodes,
  edges,
  workspaces,
  runs,
  runCommands,
  events,
  interactions,
  artifacts,
  checkResults,
  transitions,
  policyVersions,
  runRetryLinks,
  nodeComments,
  commentReads,
  approvalRules,
};
