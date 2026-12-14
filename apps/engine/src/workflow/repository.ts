import { isDeepStrictEqual } from "node:util";
import {
  interactionSchema,
  interactionStatusSchema,
  jsonRecordSchema,
  type Interaction,
  type InteractionStatus,
  type JsonRecord,
} from "@work-graph/contracts";
import { and, asc, eq, isNull, type SQL } from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import {
  mapArtifact,
  mapArtifactVersion,
  mapCheckResult,
  mapInteraction,
  mapPolicyVersion,
  mapWorkspace,
} from "../db/mappers";
import {
  artifacts,
  artifactVersions,
  boards,
  checkResults,
  edges,
  interactions,
  nodes,
  policyVersions,
  runs,
  workspaces,
} from "../db/schema";
import type {
  ArtifactRecord,
  ArtifactVersionRecord,
  CheckResultRecord,
  PolicyVersionRecord,
  WorkspaceRecord,
} from "../types";

const ISO_TIMESTAMP_INPUT =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const WORKSPACE_STATUSES = ["active", "paused", "archived"] as const;
const ARTIFACT_STATUSES = ["available", "unavailable"] as const;
const CHECK_STATUSES = ["passed", "failed", "skipped"] as const;

const INTERACTION_TRANSITIONS: Record<
  InteractionStatus,
  readonly InteractionStatus[]
> = {
  waiting: ["answered", "approved", "rejected", "expired", "cancelled"],
  answered: [],
  approved: ["stale"],
  rejected: ["stale"],
  expired: [],
  cancelled: [],
  stale: [],
};

const DECIDED_INTERACTION_STATUSES: ReadonlySet<InteractionStatus> = new Set([
  "approved",
  "rejected",
  "stale",
]);

export interface ListInteractionsOptions {
  readonly nodeId?: string;
  readonly runId?: number;
  readonly status?: InteractionStatus;
}

export interface ListArtifactsOptions {
  readonly nodeId?: string;
  readonly runId?: number;
}

export interface InteractionChanges {
  readonly node_id?: string;
  readonly run_id?: number;
  readonly type?: Interaction["type"];
  readonly status?: InteractionStatus;
  readonly request?: Interaction["request"];
  readonly response?: Interaction["response"];
  readonly answered_at?: Interaction["answered_at"];
  readonly approver_kind?: Interaction["approver_kind"];
  readonly approver_run_id?: Interaction["approver_run_id"];
  readonly approver_node_id?: Interaction["approver_node_id"];
  readonly stale_at?: Interaction["stale_at"];
  readonly stale_reason?: Interaction["stale_reason"];
}

export interface WorkspaceChanges {
  readonly board_id?: string;
  readonly node_id?: string | null;
  readonly path?: string;
  readonly status?: WorkspaceRecord["status"];
  readonly updated_at?: string;
}

export interface ArtifactChanges {
  readonly board_id?: string;
  readonly node_id?: string;
  readonly run_id?: number | null;
  readonly name?: string;
  readonly path?: string;
  readonly media_type?: string;
  readonly size_bytes?: number;
  readonly status?: ArtifactRecord["status"];
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function requireNonNegativeInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new Error(`${field} must be a non-negative integer`);
  }
  return value;
}

function requirePositiveInteger(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error(`${field} must be a positive integer`);
  }
  return value;
}

function normalizeTimestamp(value: string, field: string): string {
  if (typeof value !== "string" || !ISO_TIMESTAMP_INPUT.test(value)) {
    throw new Error(`${field} must be an ISO-8601 timestamp with an offset`);
  }

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error(`${field} must be a valid timestamp`);
  }
  return parsed.toISOString();
}

function requireStatus<Status extends string>(
  value: string,
  allowed: readonly Status[],
  field: string,
): Status {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`${field} must be one of: ${allowed.join(", ")}`);
  }
  return value as Status;
}

function requireJsonRecord(value: unknown, field: string): JsonRecord {
  try {
    return jsonRecordSchema.parse(value);
  } catch {
    throw new Error(`${field} must be a bounded JSON object`);
  }
}

export class WorkflowMetadataRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  createInteraction(interaction: Interaction): Interaction {
    return this.handle.transaction(() => {
      const parsed = this.validateInteraction(
        interaction,
        interaction.created_at,
      );
      const node = this.requireNode(parsed.node_id);
      this.requireRunForNode(parsed.run_id, parsed.node_id);
      this.assertApproverBinding(parsed, node.boardId);

      this.handle.orm
        .insert(interactions)
        .values({
          id: parsed.id,
          boardId: node.boardId,
          nodeId: parsed.node_id,
          runId: parsed.run_id,
          type: parsed.type,
          status: parsed.status,
          requestJson: JSON.stringify(parsed.request),
          responseJson:
            parsed.response === null ? null : JSON.stringify(parsed.response),
          answeredAt: parsed.answered_at,
          approverKind: parsed.approver_kind,
          approverRunId: parsed.approver_run_id,
          approverNodeId: parsed.approver_node_id,
          staleAt: parsed.stale_at,
          staleReason: parsed.stale_reason,
          createdAt: parsed.created_at,
        })
        .run();

      return this.requireInteraction(parsed.id);
    });
  }

  getInteraction(id: string): Interaction | null {
    const row = this.findInteractionRow(requireText(id, "id"));
    return row === undefined ? null : mapInteraction(row);
  }

  listInteractions(options: ListInteractionsOptions = {}): Interaction[] {
    const conditions: SQL[] = [];

    if (options.nodeId !== undefined) {
      conditions.push(
        eq(interactions.nodeId, requireText(options.nodeId, "nodeId")),
      );
    }
    if (options.runId !== undefined) {
      conditions.push(
        eq(interactions.runId, requirePositiveInteger(options.runId, "runId")),
      );
    }
    if (options.status !== undefined) {
      conditions.push(
        eq(
          interactions.status,
          requireStatus(
            options.status,
            interactionStatusSchema.options,
            "status",
          ),
        ),
      );
    }

    const condition = conditions.length === 0 ? undefined : and(...conditions);
    let query = this.handle.orm.select().from(interactions).$dynamic();

    if (condition !== undefined) {
      query = query.where(condition);
    }

    return query
      .orderBy(asc(interactions.createdAt), asc(interactions.id))
      .all()
      .map(mapInteraction);
  }

  updateInteraction(interaction: Interaction): Interaction;
  updateInteraction(id: string, changes: InteractionChanges): Interaction;
  updateInteraction(
    interactionOrId: Interaction | string,
    changes?: InteractionChanges,
  ): Interaction {
    return this.handle.transaction(() => {
      const existing = this.findInteractionRow(
        typeof interactionOrId === "string"
          ? requireText(interactionOrId, "id")
          : interactionOrId.id,
      );

      if (existing === undefined) {
        throw new Error(
          `interaction ${typeof interactionOrId === "string" ? interactionOrId : interactionOrId.id} does not exist`,
        );
      }

      const stored = mapInteraction(existing);
      const candidate =
        typeof interactionOrId === "string"
          ? { ...stored, ...changes }
          : interactionOrId;
      const parsed = this.validateInteraction(candidate, existing.createdAt);

      if (
        parsed.node_id !== existing.nodeId ||
        parsed.run_id !== existing.runId
      ) {
        throw new Error("interaction node_id and run_id are immutable");
      }

      if (!isDeepStrictEqual(parsed.request, stored.request)) {
        throw new Error("interaction request is immutable");
      }

      if (!INTERACTION_TRANSITIONS[stored.status].includes(parsed.status)) {
        throw new Error(
          `interaction cannot transition from ${stored.status} to ${parsed.status}`,
        );
      }

      if (DECIDED_INTERACTION_STATUSES.has(stored.status)) {
        const decidedFields = [
          ["response", parsed.response, stored.response],
          ["answered_at", parsed.answered_at, stored.answered_at],
          ["approver_kind", parsed.approver_kind, stored.approver_kind],
          ["approver_run_id", parsed.approver_run_id, stored.approver_run_id],
          [
            "approver_node_id",
            parsed.approver_node_id,
            stored.approver_node_id,
          ],
        ] as const;

        if (
          decidedFields.some(
            ([, nextValue, storedValue]) =>
              !isDeepStrictEqual(nextValue, storedValue),
          )
        ) {
          throw new Error(
            "interaction decided response and approver are immutable",
          );
        }
      }

      this.assertApproverBinding(parsed, existing.boardId);

      this.handle.orm
        .update(interactions)
        .set({
          type: parsed.type,
          status: parsed.status,
          requestJson: JSON.stringify(parsed.request),
          responseJson:
            parsed.response === null ? null : JSON.stringify(parsed.response),
          answeredAt: parsed.answered_at,
          approverKind: parsed.approver_kind,
          approverRunId: parsed.approver_run_id,
          approverNodeId: parsed.approver_node_id,
          staleAt: parsed.stale_at,
          staleReason: parsed.stale_reason,
        })
        .where(eq(interactions.id, parsed.id))
        .run();

      return this.requireInteraction(parsed.id);
    });
  }

  createWorkspace(workspace: WorkspaceRecord): WorkspaceRecord {
    return this.handle.transaction(() => {
      const parsed = this.validateWorkspace(workspace, workspace.created_at);

      this.handle.orm
        .insert(workspaces)
        .values({
          id: parsed.id,
          boardId: parsed.board_id,
          nodeId: parsed.node_id,
          path: parsed.path,
          status: parsed.status,
          createdAt: parsed.created_at,
          updatedAt: parsed.updated_at,
        })
        .run();

      return this.requireWorkspace(parsed.id);
    });
  }

  getWorkspace(id: string): WorkspaceRecord | null {
    const row = this.findWorkspaceRow(requireText(id, "id"));
    return row === undefined ? null : mapWorkspace(row);
  }

  listWorkspaces(boardId: string): WorkspaceRecord[] {
    return this.handle.orm
      .select()
      .from(workspaces)
      .where(eq(workspaces.boardId, requireText(boardId, "boardId")))
      .orderBy(asc(workspaces.createdAt), asc(workspaces.id))
      .all()
      .map(mapWorkspace);
  }

  updateWorkspace(workspace: WorkspaceRecord): WorkspaceRecord;
  updateWorkspace(id: string, changes: WorkspaceChanges): WorkspaceRecord;
  updateWorkspace(
    workspaceOrId: WorkspaceRecord | string,
    changes?: WorkspaceChanges,
  ): WorkspaceRecord {
    return this.handle.transaction(() => {
      const existing = this.findWorkspaceRow(
        typeof workspaceOrId === "string"
          ? requireText(workspaceOrId, "id")
          : workspaceOrId.id,
      );

      if (existing === undefined) {
        throw new Error(
          `workspace ${typeof workspaceOrId === "string" ? workspaceOrId : workspaceOrId.id} does not exist`,
        );
      }

      const candidate =
        typeof workspaceOrId === "string"
          ? { ...mapWorkspace(existing), ...changes }
          : workspaceOrId;
      const parsed = this.validateWorkspace(candidate, existing.createdAt);

      this.handle.orm
        .update(workspaces)
        .set({
          boardId: parsed.board_id,
          nodeId: parsed.node_id,
          path: parsed.path,
          status: parsed.status,
          updatedAt: parsed.updated_at,
        })
        .where(eq(workspaces.id, parsed.id))
        .run();

      return this.requireWorkspace(parsed.id);
    });
  }

  createArtifact(artifact: ArtifactRecord): ArtifactRecord {
    return this.handle.transaction(() => {
      const parsed = this.validateArtifact(artifact);

      this.handle.orm
        .insert(artifacts)
        .values({
          id: parsed.id,
          boardId: parsed.board_id,
          nodeId: parsed.node_id,
          runId: parsed.run_id,
          name: parsed.name,
          path: parsed.path,
          mediaType: parsed.media_type,
          sizeBytes: parsed.size_bytes,
          status: parsed.status,
          createdAt: parsed.created_at,
        })
        .run();

      return this.requireArtifact(parsed.id);
    });
  }

  getArtifact(id: string): ArtifactRecord | null {
    const row = this.findArtifactRow(requireText(id, "id"));
    return row === undefined ? null : mapArtifact(row);
  }

  listArtifacts(options: ListArtifactsOptions = {}): ArtifactRecord[] {
    const conditions: SQL[] = [];

    if (options.nodeId !== undefined) {
      conditions.push(
        eq(artifacts.nodeId, requireText(options.nodeId, "nodeId")),
      );
    }
    if (options.runId !== undefined) {
      conditions.push(
        eq(artifacts.runId, requirePositiveInteger(options.runId, "runId")),
      );
    }

    const condition = conditions.length === 0 ? undefined : and(...conditions);
    let query = this.handle.orm.select().from(artifacts).$dynamic();

    if (condition !== undefined) {
      query = query.where(condition);
    }

    return query
      .orderBy(asc(artifacts.createdAt), asc(artifacts.id))
      .all()
      .map(mapArtifact);
  }

  /**
   * Records one run's copy of a file. Idempotent on (run, name): a re-registration
   * updates that run's entry instead of adding a second version of the same copy.
   */
  recordArtifactVersion(version: ArtifactVersionRecord): ArtifactVersionRecord {
    // The row is written by the engine from a file it just read, so this is a
    // guard against a blank id or a negative size, not a second validator.
    const parsed: ArtifactVersionRecord = {
      id: requireText(version.id, "id"),
      artifact_id: requireText(version.artifact_id, "artifact_id"),
      node_id: requireText(version.node_id, "node_id"),
      run_id: requirePositiveInteger(version.run_id, "run_id"),
      name: requireText(version.name, "name"),
      path: requireText(version.path, "path"),
      media_type: requireText(version.media_type, "media_type"),
      size_bytes: Math.max(0, Math.trunc(version.size_bytes)),
      created_at: version.created_at,
    };
    this.handle.orm
      .insert(artifactVersions)
      .values({
        id: parsed.id,
        artifactId: parsed.artifact_id,
        nodeId: parsed.node_id,
        runId: parsed.run_id,
        name: parsed.name,
        path: parsed.path,
        mediaType: parsed.media_type,
        sizeBytes: parsed.size_bytes,
        createdAt: parsed.created_at,
      })
      .onConflictDoUpdate({
        target: [artifactVersions.runId, artifactVersions.name],
        set: {
          path: parsed.path,
          mediaType: parsed.media_type,
          sizeBytes: parsed.size_bytes,
          artifactId: parsed.artifact_id,
        },
      })
      .run();
    return parsed;
  }

  /** Every copy of every file on a card, oldest first. */
  listArtifactVersions(nodeId: string): ArtifactVersionRecord[] {
    return this.handle.orm
      .select()
      .from(artifactVersions)
      .where(eq(artifactVersions.nodeId, requireText(nodeId, "nodeId")))
      .orderBy(asc(artifactVersions.createdAt), asc(artifactVersions.id))
      .all()
      .map(mapArtifactVersion);
  }

  getArtifactVersion(id: string): ArtifactVersionRecord | null {
    const row = this.handle.orm
      .select()
      .from(artifactVersions)
      .where(eq(artifactVersions.id, requireText(id, "id")))
      .get();
    return row === undefined ? null : mapArtifactVersion(row);
  }

  updateArtifact(artifact: ArtifactRecord): ArtifactRecord;
  updateArtifact(id: string, changes: ArtifactChanges): ArtifactRecord;
  updateArtifact(
    artifactOrId: ArtifactRecord | string,
    changes?: ArtifactChanges,
  ): ArtifactRecord {
    return this.handle.transaction(() => {
      const existing = this.findArtifactRow(
        typeof artifactOrId === "string"
          ? requireText(artifactOrId, "id")
          : artifactOrId.id,
      );

      if (existing === undefined) {
        throw new Error(
          `artifact ${typeof artifactOrId === "string" ? artifactOrId : artifactOrId.id} does not exist`,
        );
      }

      const candidate =
        typeof artifactOrId === "string"
          ? { ...mapArtifact(existing), ...changes }
          : artifactOrId;
      const parsed = this.validateArtifact(candidate, existing.createdAt);

      this.handle.orm
        .update(artifacts)
        .set({
          boardId: parsed.board_id,
          nodeId: parsed.node_id,
          runId: parsed.run_id,
          name: parsed.name,
          path: parsed.path,
          mediaType: parsed.media_type,
          sizeBytes: parsed.size_bytes,
          status: parsed.status,
        })
        .where(eq(artifacts.id, parsed.id))
        .run();

      return this.requireArtifact(parsed.id);
    });
  }

  createCheckResult(checkResult: CheckResultRecord): CheckResultRecord {
    return this.handle.transaction(() => {
      const parsed = this.validateCheckResult(checkResult);

      this.handle.orm
        .insert(checkResults)
        .values({
          id: parsed.id,
          boardId: parsed.board_id,
          nodeId: parsed.node_id,
          runId: parsed.run_id,
          name: parsed.name,
          status: parsed.status,
          evidenceJson: JSON.stringify(parsed.evidence),
          createdAt: parsed.created_at,
        })
        .run();

      return this.requireCheckResult(parsed.id);
    });
  }

  getCheckResult(id: string): CheckResultRecord | null {
    const row = this.findCheckResultRow(requireText(id, "id"));
    return row === undefined ? null : mapCheckResult(row);
  }

  listCheckResults(runId: number): CheckResultRecord[] {
    return this.handle.orm
      .select()
      .from(checkResults)
      .where(eq(checkResults.runId, requirePositiveInteger(runId, "runId")))
      .orderBy(asc(checkResults.createdAt), asc(checkResults.id))
      .all()
      .map(mapCheckResult);
  }

  createPolicyVersion(policyVersion: PolicyVersionRecord): PolicyVersionRecord {
    return this.handle.transaction(() => {
      const parsed = this.validatePolicyVersion(policyVersion);
      const duplicate = this.handle.orm
        .select({ id: policyVersions.id })
        .from(policyVersions)
        .where(
          and(
            eq(policyVersions.boardId, parsed.board_id),
            parsed.stage_node_id === null
              ? isNull(policyVersions.stageNodeId)
              : eq(policyVersions.stageNodeId, parsed.stage_node_id),
            eq(policyVersions.version, parsed.version),
          ),
        )
        .get();

      if (duplicate !== undefined) {
        throw new Error(
          `policy version ${parsed.version} already exists for this board and stage scope`,
        );
      }

      this.handle.orm
        .insert(policyVersions)
        .values({
          id: parsed.id,
          boardId: parsed.board_id,
          stageNodeId: parsed.stage_node_id,
          version: parsed.version,
          policyJson: JSON.stringify(parsed.policy),
          createdBy: parsed.created_by,
          createdAt: parsed.created_at,
        })
        .run();

      return this.requirePolicyVersion(parsed.id);
    });
  }

  getPolicyVersion(id: string): PolicyVersionRecord | null {
    const row = this.findPolicyVersionRow(requireText(id, "id"));
    return row === undefined ? null : mapPolicyVersion(row);
  }

  /**
   * The versions written for a board, or — when a stage is named — for that stage.
   * `null` names the board-wide versions, which are the ones no stage scopes.
   */
  listPolicyVersions(
    boardId: string,
    stageNodeId?: string | null,
  ): PolicyVersionRecord[] {
    const conditions: SQL[] = [
      eq(policyVersions.boardId, requireText(boardId, "boardId")),
    ];

    if (stageNodeId === null) {
      conditions.push(isNull(policyVersions.stageNodeId));
    } else if (stageNodeId !== undefined) {
      conditions.push(
        eq(policyVersions.stageNodeId, requireText(stageNodeId, "stageNodeId")),
      );
    }

    return this.handle.orm
      .select()
      .from(policyVersions)
      .where(and(...conditions))
      .orderBy(asc(policyVersions.version), asc(policyVersions.id))
      .all()
      .map(mapPolicyVersion);
  }

  private validateInteraction(
    interaction: unknown,
    createdAt: string,
  ): Interaction {
    const candidate =
      typeof interaction === "object" && interaction !== null
        ? {
            ...(interaction as Record<string, unknown>),
            created_at: normalizeTimestamp(createdAt, "created_at"),
          }
        : interaction;

    return interactionSchema.parse(candidate);
  }

  private assertApproverBinding(
    interaction: Interaction,
    boardId: string,
  ): void {
    if (interaction.approver_node_id !== null) {
      const approverNode = this.requireNode(interaction.approver_node_id);
      if (approverNode.boardId !== boardId) {
        throw new Error(
          "approver_node_id must belong to the interaction's board",
        );
      }
    }

    if (interaction.approver_run_id !== null) {
      const approverRun = this.requireRun(interaction.approver_run_id);
      if (approverRun.role !== "reviewer") {
        throw new Error(
          "approver_run_id must name a run with the reviewer role",
        );
      }

      if (approverRun.reviewedRunId !== interaction.run_id) {
        throw new Error(
          "approver_run_id reviewed_run_id must match the interaction run_id",
        );
      }

      if (approverRun.nodeId !== interaction.approver_node_id) {
        throw new Error(
          "approver_run_id must belong to the node named by approver_node_id",
        );
      }

      const approverNode = this.requireNode(approverRun.nodeId);
      if (approverNode.boardId !== boardId) {
        throw new Error(
          "approver_run_id must belong to the interaction's board",
        );
      }
    }
  }

  private validateWorkspace(
    workspace: WorkspaceRecord,
    createdAt: string,
  ): WorkspaceRecord {
    const id = requireText(workspace.id, "id");
    const boardId = requireText(workspace.board_id, "board_id");
    this.requireBoard(boardId);

    const nodeId =
      workspace.node_id === null
        ? null
        : requireText(workspace.node_id, "node_id");
    if (nodeId !== null) {
      const node = this.requireNode(nodeId);
      if (node.boardId !== boardId) {
        throw new Error("workspace node_id must belong to its board_id");
      }
    }

    return {
      id,
      board_id: boardId,
      node_id: nodeId,
      path: requireText(workspace.path, "path"),
      status: requireStatus(workspace.status, WORKSPACE_STATUSES, "status"),
      created_at: normalizeTimestamp(createdAt, "created_at"),
      updated_at: normalizeTimestamp(workspace.updated_at, "updated_at"),
    };
  }

  private validateArtifact(
    artifact: ArtifactRecord,
    createdAt: string = artifact.created_at,
  ): ArtifactRecord {
    const id = requireText(artifact.id, "id");
    const boardId = requireText(artifact.board_id, "board_id");
    this.requireBoard(boardId);

    const nodeId = requireText(artifact.node_id, "node_id");
    const node = this.requireNode(nodeId);
    if (node.boardId !== boardId) {
      throw new Error("artifact node_id must belong to its board_id");
    }

    const runId =
      artifact.run_id === null
        ? null
        : requirePositiveInteger(artifact.run_id, "run_id");
    if (runId !== null) {
      const run = this.requireRun(runId);
      if (run.nodeId !== nodeId) {
        throw new Error("artifact run_id must belong to its node_id");
      }
    }

    return {
      id,
      board_id: boardId,
      node_id: nodeId,
      run_id: runId,
      name: requireText(artifact.name, "name"),
      path: requireText(artifact.path, "path"),
      media_type: requireText(artifact.media_type, "media_type"),
      size_bytes: requireNonNegativeInteger(artifact.size_bytes, "size_bytes"),
      status: requireStatus(artifact.status, ARTIFACT_STATUSES, "status"),
      created_at: normalizeTimestamp(createdAt, "created_at"),
    };
  }

  private validateCheckResult(
    checkResult: CheckResultRecord,
  ): CheckResultRecord {
    const id = requireText(checkResult.id, "id");
    const boardId = requireText(checkResult.board_id, "board_id");
    this.requireBoard(boardId);

    const nodeId = requireText(checkResult.node_id, "node_id");
    const node = this.requireNode(nodeId);
    if (node.boardId !== boardId) {
      throw new Error("check result node_id must belong to its board_id");
    }

    const runId = requirePositiveInteger(checkResult.run_id, "run_id");
    const run = this.requireRun(runId);
    if (run.nodeId !== nodeId) {
      throw new Error("check result run_id must belong to its node_id");
    }

    return {
      id,
      board_id: boardId,
      node_id: nodeId,
      run_id: runId,
      name: requireText(checkResult.name, "name"),
      status: requireStatus(checkResult.status, CHECK_STATUSES, "status"),
      evidence: requireJsonRecord(checkResult.evidence, "evidence"),
      created_at: normalizeTimestamp(checkResult.created_at, "created_at"),
    };
  }

  private validatePolicyVersion(
    policyVersion: PolicyVersionRecord,
  ): PolicyVersionRecord {
    const id = requireText(policyVersion.id, "id");
    const boardId = requireText(policyVersion.board_id, "board_id");
    this.requireBoard(boardId);

    const stageNodeId =
      policyVersion.stage_node_id === null
        ? null
        : requireText(policyVersion.stage_node_id, "stage_node_id");
    if (stageNodeId !== null) {
      if (this.requireStageBoard(stageNodeId) !== boardId) {
        throw new Error(
          "policy version stage_node_id must belong to its board_id",
        );
      }
    }

    return {
      id,
      board_id: boardId,
      stage_node_id: stageNodeId,
      version: requirePositiveInteger(policyVersion.version, "version"),
      policy: requireJsonRecord(policyVersion.policy, "policy"),
      created_by: requireText(policyVersion.created_by, "created_by"),
      created_at: normalizeTimestamp(policyVersion.created_at, "created_at"),
    };
  }

  private requireBoard(boardId: string): void {
    const row = this.handle.orm
      .select({ id: boards.id })
      .from(boards)
      .where(eq(boards.id, boardId))
      .get();
    if (row === undefined) {
      throw new Error(`board ${boardId} does not exist`);
    }
  }

  private requireNode(nodeId: string): typeof nodes.$inferSelect {
    const row = this.handle.orm
      .select()
      .from(nodes)
      .where(eq(nodes.id, nodeId))
      .get();
    if (row === undefined) {
      throw new Error(`node ${nodeId} does not exist`);
    }
    return row;
  }

  private requireEdge(edgeId: string): typeof edges.$inferSelect {
    const row = this.handle.orm
      .select()
      .from(edges)
      .where(eq(edges.id, edgeId))
      .get();
    if (row === undefined) {
      throw new Error(`edge ${edgeId} does not exist`);
    }
    return row;
  }

  private requireRun(runId: number): typeof runs.$inferSelect {
    const row = this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.id, runId))
      .get();
    if (row === undefined) {
      throw new Error(`run ${runId} does not exist`);
    }
    return row;
  }

  private requireRunForNode(
    runId: number,
    nodeId: string,
  ): typeof runs.$inferSelect {
    const run = this.requireRun(runId);
    if (run.nodeId !== nodeId) {
      throw new Error("interaction run_id must belong to its node_id");
    }
    return run;
  }

  /**
   * The board a stage belongs to. There is no column table: the stage node row is
   * the only storage for a stage's policy, so a policy version's scope is read
   * from it directly.
   */
  private requireStageBoard(stageNodeId: string): string {
    const row = this.handle.orm
      .select({ boardId: nodes.boardId, kind: nodes.kind })
      .from(nodes)
      .where(eq(nodes.id, stageNodeId))
      .get();
    if (row === undefined || row.kind !== "stage") {
      throw new Error(`stage ${stageNodeId} does not exist`);
    }
    return row.boardId;
  }

  private findInteractionRow(
    id: string,
  ): typeof interactions.$inferSelect | undefined {
    return this.handle.orm
      .select()
      .from(interactions)
      .where(eq(interactions.id, id))
      .get();
  }

  private requireInteraction(id: string): Interaction {
    const row = this.findInteractionRow(id);
    if (row === undefined) {
      throw new Error(`interaction ${id} does not exist`);
    }
    return mapInteraction(row);
  }

  private findWorkspaceRow(
    id: string,
  ): typeof workspaces.$inferSelect | undefined {
    return this.handle.orm
      .select()
      .from(workspaces)
      .where(eq(workspaces.id, id))
      .get();
  }

  private requireWorkspace(id: string): WorkspaceRecord {
    const row = this.findWorkspaceRow(id);
    if (row === undefined) {
      throw new Error(`workspace ${id} does not exist`);
    }
    return mapWorkspace(row);
  }

  private findArtifactRow(
    id: string,
  ): typeof artifacts.$inferSelect | undefined {
    return this.handle.orm
      .select()
      .from(artifacts)
      .where(eq(artifacts.id, id))
      .get();
  }

  private requireArtifact(id: string): ArtifactRecord {
    const row = this.findArtifactRow(id);
    if (row === undefined) {
      throw new Error(`artifact ${id} does not exist`);
    }
    return mapArtifact(row);
  }

  private findCheckResultRow(
    id: string,
  ): typeof checkResults.$inferSelect | undefined {
    return this.handle.orm
      .select()
      .from(checkResults)
      .where(eq(checkResults.id, id))
      .get();
  }

  private requireCheckResult(id: string): CheckResultRecord {
    const row = this.findCheckResultRow(id);
    if (row === undefined) {
      throw new Error(`check result ${id} does not exist`);
    }
    return mapCheckResult(row);
  }

  private findPolicyVersionRow(
    id: string,
  ): typeof policyVersions.$inferSelect | undefined {
    return this.handle.orm
      .select()
      .from(policyVersions)
      .where(eq(policyVersions.id, id))
      .get();
  }

  private requirePolicyVersion(id: string): PolicyVersionRecord {
    const row = this.findPolicyVersionRow(id);
    if (row === undefined) {
      throw new Error(`policy version ${id} does not exist`);
    }
    return mapPolicyVersion(row);
  }
}

export function createWorkflowMetadataRepository(
  handle: DatabaseHandle,
): WorkflowMetadataRepository {
  return new WorkflowMetadataRepository(handle);
}
