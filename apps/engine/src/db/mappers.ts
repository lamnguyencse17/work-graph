import { type JsonValue } from "@work-graph/contracts";
import {
  boardIdSchema,
  columnSchema,
  edgeSchema,
  eventSchema,
  interactionSchema,
  jsonRecordSchema,
  nodeResultSchema,
  providerProfileSchema,
  retryPolicySchema,
  runErrorSchema,
  runCommandSchema,
  runSchema,
  stageConfigSchema,
  stageNodeSchema,
  transitionProposalSchema,
  workNodeSchema,
  type Column,
  type Edge,
  type Event,
  type Interaction,
  type ProviderProfile,
  type Run,
  type RunCommand,
  type StageNode,
  type WorkNode,
} from "@work-graph/contracts";
import type { TransitionValidationResult } from "@work-graph/workflow";
import type {
  artifacts,
  artifactVersions,
  boards,
  checkResults,
  edges,
  events,
  interactions,
  nodes,
  policyVersions,
  providerProfiles,
  runCommands,
  runs,
  transitions,
  workspaces,
} from "./schema";
import type {
  ArtifactRecord,
  ArtifactVersionRecord,
  BoardRecord,
  CheckResultRecord,
  PolicyVersionRecord,
  TransitionRecord,
  WorkspaceRecord,
} from "../types";

type Parser<T> = { parse(value: unknown): T };

function parseJson<T>(text: string, parser: Parser<T>): T {
  return parser.parse(JSON.parse(text) as unknown);
}

function parseRawJson(text: string): unknown {
  return JSON.parse(text) as unknown;
}

function parseNullableJson<T>(
  text: string | null,
  parser: Parser<T>,
): T | null {
  return text === null ? null : parseJson(text, parser);
}

function parseCriteria(text: string): string[] {
  const value = JSON.parse(text) as unknown;
  if (
    !Array.isArray(value) ||
    !value.every((entry) => typeof entry === "string")
  ) {
    throw new Error(
      "acceptance_criteria_json must contain an array of strings",
    );
  }
  return value;
}

export function mapStageNode(row: typeof nodes.$inferSelect): StageNode {
  if (row.stageJson === null) {
    throw new Error(`stage node ${row.id} has no stage configuration`);
  }

  return stageNodeSchema.parse({
    id: row.id,
    board_id: row.boardId,
    kind: "stage",
    title: row.title,
    body: row.body,
    workflow_state: row.workflowState,
    stage_node_id: null,
    parent_node_id: row.parentNodeId,
    order: row.order,
    stage: parseJson(row.stageJson, stageConfigSchema),
    metadata: parseJson(row.metadataJson, jsonRecordSchema),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}

export function mapWorkNode(row: typeof nodes.$inferSelect): WorkNode {
  return workNodeSchema.parse({
    id: row.id,
    board_id: row.boardId,
    kind: "work",
    title: row.title,
    body: row.body,
    workflow_state: row.workflowState,
    stage_node_id: row.stageNodeId,
    order: row.order,
    executor_platform: row.executorPlatform,
    executor_profile_id: row.executorProfileId,
    model_override: row.modelOverride,
    reviewer_profile_id: row.reviewerProfileId,
    review_required: row.reviewRequired,
    allow_decompose_override: row.allowDecomposeOverride ?? null,
    retry_policy: parseJson(row.retryPolicyJson, retryPolicySchema),
    workspace_id: row.workspaceId,
    priority: row.priority,
    acceptance_criteria: parseCriteria(row.acceptanceCriteriaJson),
    result: parseNullableJson(row.resultJson, nodeResultSchema),
    metadata: parseJson(row.metadataJson, jsonRecordSchema),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
    completed_at: row.completedAt,
    parent_node_id: row.parentNodeId,
    external_ref: row.externalRef,
    policy_version: row.policyVersion,
    last_run_id: row.lastRunId,
  });
}

export function mapStageNodeAsColumn(row: typeof nodes.$inferSelect): Column {
  const stage = mapStageNode(row);

  return columnSchema.parse({
    id: stage.id,
    board_id: stage.board_id,
    name: stage.title,
    description: stage.stage.description,
    guide_markdown: stage.stage.guide_markdown,
    order: stage.order,
    color_token: stage.stage.color_token,
    icon: stage.stage.icon,
    workflow_state: stage.workflow_state,
    policy: stage.stage.policy,
    default_executor_profile_id: stage.stage.default_executor_profile_id,
    default_reviewer_profile_id: stage.stage.default_reviewer_profile_id,
    retry_policy: stage.stage.retry_policy,
    policy_version: stage.stage.policy_version,
  });
}

export function mapEdge(row: typeof edges.$inferSelect): Edge {
  return edgeSchema.parse({
    id: row.id,
    board_id: row.boardId,
    source_node_id: row.sourceNodeId,
    target_node_id: row.targetNodeId,
    type: row.type,
    required: row.required,
    label: row.label,
    metadata: parseJson(row.metadataJson, jsonRecordSchema),
    created_at: row.createdAt,
  });
}

export function mapRun(row: typeof runs.$inferSelect): Run {
  return runSchema.parse({
    id: row.id,
    node_id: row.nodeId,
    platform: row.platform,
    model: row.model,
    executor_profile_id: row.executorProfileId,
    policy_version: row.policyVersion,
    provider_session_id: row.providerSessionId,
    ...(row.providerVersion === null
      ? {}
      : { provider_version: row.providerVersion }),
    ...(row.providerProfile === null
      ? {}
      : { provider_profile: row.providerProfile }),
    ...(row.providerName === null ? {} : { provider_name: row.providerName }),
    ...(row.providerCapabilitiesJson === null
      ? {}
      : {
          provider_capabilities: parseJson(
            row.providerCapabilitiesJson,
            jsonRecordSchema,
          ),
        }),
    role: row.role,
    status: row.status,
    attempt: row.attempt,
    retryability: row.retryability,
    retry_reason: row.retryReason,
    retry_actions: parseJson(row.retryActionsJson, {
      parse: (value) => {
        if (!Array.isArray(value)) {
          throw new Error("retry_actions_json must contain an array");
        }
        return value as readonly JsonValue[];
      },
    }),
    retry_of_run_id: row.retryOfRunId,
    continuation_of_run_id: row.continuationOfRunId,
    reviewed_run_id: row.reviewedRunId,
    origin_state: row.originState ?? null,
    workspace_id: row.workspaceId,
    lease_owner: row.leaseOwner,
    lease_expires_at: row.leaseExpiresAt,
    heartbeat_at: row.heartbeatAt,
    started_at: row.startedAt,
    ended_at: row.endedAt,
    exit_reason: row.exitReason,
    usage: parseNullableJson(row.usageJson, jsonRecordSchema),
    error: parseNullableJson(row.errorJson, runErrorSchema),
    created_at: row.createdAt,
  });
}

export function mapRunCommand(
  row: typeof runCommands.$inferSelect,
): RunCommand {
  return runCommandSchema.parse({
    id: row.id,
    run_id: row.runId,
    kind: row.kind,
    idempotency_key: row.idempotencyKey,
    payload: parseRawJson(row.payloadJson),
    state: row.state,
    error_code: row.errorCode,
    claimed_at: row.claimedAt,
    claimed_by: row.claimedBy,
    applied_at: row.appliedAt,
    rejected_at: row.rejectedAt,
    expired_at: row.expiredAt,
    abandoned_at: row.abandonedAt,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}

export function mapEvent(row: typeof events.$inferSelect): Event {
  return eventSchema.parse({
    id: row.id,
    board_id: row.boardId,
    node_id: row.nodeId,
    run_id: row.runId,
    type: row.type,
    actor_type: row.actorType,
    actor_id: row.actorId,
    payload: parseJson(row.payloadJson, jsonRecordSchema),
    created_at: row.createdAt,
  });
}

export function mapInteraction(
  row: typeof interactions.$inferSelect,
): Interaction {
  return interactionSchema.parse({
    id: row.id,
    node_id: row.nodeId,
    run_id: row.runId,
    type: row.type,
    status: row.status,
    request: parseJson(row.requestJson, {
      parse: (value) => value,
    }),
    response: parseNullableJson(row.responseJson, { parse: (value) => value }),
    answered_at: row.answeredAt,
    approver_kind: row.approverKind,
    approver_run_id: row.approverRunId,
    approver_node_id: row.approverNodeId,
    stale_at: row.staleAt,
    stale_reason: row.staleReason,
    created_at: row.createdAt,
  });
}

export function mapProviderProfile(
  row: typeof providerProfiles.$inferSelect,
): ProviderProfile {
  return providerProfileSchema.parse({
    id: row.id,
    platform: row.platform,
    name: row.name,
    config: parseJson(row.configJson, jsonRecordSchema),
    models: parseJson(row.modelsJson, { parse: (value) => value }),
    role_defaults: parseJson(row.roleDefaultsJson, { parse: (value) => value }),
    role_efforts: parseJson(row.roleEffortsJson, { parse: (value) => value }),
    effort: row.effort,
    capabilities: parseJson(row.capabilitiesJson, jsonRecordSchema),
    tool_permissions: parseJson(row.toolPermissionsJson, {
      parse: (value) => value,
    }),
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  });
}

export function mapBoard(row: typeof boards.$inferSelect): BoardRecord {
  return {
    id: boardIdSchema.parse(row.id),
    name: row.name,
    goal: row.goal,
    default_executor_profile_id: row.defaultExecutorProfileId,
    default_reviewer_profile_id: row.defaultReviewerProfileId,
    allow_decompose: row.allowDecompose,
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export function mapWorkspace(
  row: typeof workspaces.$inferSelect,
): WorkspaceRecord {
  return {
    id: row.id,
    board_id: row.boardId,
    node_id: row.nodeId,
    path: row.path,
    status: row.status as WorkspaceRecord["status"],
    created_at: row.createdAt,
    updated_at: row.updatedAt,
  };
}

export function mapArtifact(
  row: typeof artifacts.$inferSelect,
): ArtifactRecord {
  return {
    id: row.id,
    board_id: row.boardId,
    node_id: row.nodeId,
    run_id: row.runId,
    name: row.name,
    path: row.path,
    media_type: row.mediaType,
    size_bytes: row.sizeBytes,
    status: row.status as ArtifactRecord["status"],
    created_at: row.createdAt,
  };
}

export function mapArtifactVersion(
  row: typeof artifactVersions.$inferSelect,
): ArtifactVersionRecord {
  return {
    id: row.id,
    artifact_id: row.artifactId,
    node_id: row.nodeId,
    run_id: row.runId,
    name: row.name,
    path: row.path,
    media_type: row.mediaType,
    size_bytes: row.sizeBytes,
    created_at: row.createdAt,
  };
}

export function mapCheckResult(
  row: typeof checkResults.$inferSelect,
): CheckResultRecord {
  return {
    id: row.id,
    board_id: row.boardId,
    node_id: row.nodeId,
    run_id: row.runId,
    name: row.name,
    status: row.status as CheckResultRecord["status"],
    evidence: parseJson(row.evidenceJson, jsonRecordSchema),
    created_at: row.createdAt,
  };
}

function mapValidation(text: string): TransitionValidationResult {
  const value = JSON.parse(text) as unknown;
  if (
    typeof value !== "object" ||
    value === null ||
    !("valid" in value) ||
    typeof value.valid !== "boolean" ||
    !("issues" in value) ||
    !Array.isArray(value.issues)
  ) {
    throw new Error(
      "validation_json must contain a transition validation result",
    );
  }
  return value as TransitionValidationResult;
}

export function mapTransition(
  row: typeof transitions.$inferSelect,
): TransitionRecord {
  return {
    id: row.id,
    board_id: row.boardId,
    node_id: row.nodeId,
    run_id: row.runId,
    from_state: row.fromState,
    to_state: row.toState,
    proposal: parseJson(row.proposalJson, transitionProposalSchema),
    validation: mapValidation(row.validationJson),
    actor_type: row.actorType as TransitionRecord["actor_type"],
    actor_id: row.actorId,
    created_at: row.createdAt,
  };
}

export function mapPolicyVersion(
  row: typeof policyVersions.$inferSelect,
): PolicyVersionRecord {
  return {
    id: row.id,
    board_id: row.boardId,
    stage_node_id: row.stageNodeId,
    version: row.version,
    policy: parseJson(row.policyJson, jsonRecordSchema),
    created_by: row.createdBy,
    created_at: row.createdAt,
  };
}
