import {
  boardIdSchema,
  edgeSchema,
  nodeIdSchema,
  runIdSchema,
  stageNodeIdSchema,
  providerProfileSchema,
  stageNodeSchema,
  timestampSchema,
  workNodeSchema,
  type Column,
  type Edge,
  type ProviderProfile,
  type StageNode,
  type WorkNode,
} from "@work-graph/contracts";
import {
  BlockingCycleError,
  findBlockingCycles,
  type ExecutorResolution,
  type GraphArtifact,
  type GraphSnapshot,
  type GraphWorkspace,
  type ReviewerResolution,
} from "@work-graph/graph";
import {
  and,
  asc,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
} from "drizzle-orm";
import type { DatabaseHandle } from "../db/client";
import {
  mapArtifact,
  mapBoard,
  mapEdge,
  mapInteraction,
  mapProviderProfile,
  mapRun,
  mapStageNode,
  mapStageNodeAsColumn,
  mapWorkNode,
  mapWorkspace,
} from "../db/mappers";
import {
  artifacts,
  boards,
  edges,
  interactions,
  nodes,
  providerProfiles,
  runs,
  workspaces,
} from "../db/schema";
import type { BoardRecord } from "../types";

export interface GraphSnapshotOptions {
  readonly executorResolutions?: ReadonlyMap<string, ExecutorResolution | null>;
  readonly reviewerResolutions?: ReadonlyMap<string, ReviewerResolution | null>;
  readonly canCreateWorkspace?: boolean;
}

export type LoadGraphSnapshotOptions = GraphSnapshotOptions;

type NodeRow = typeof nodes.$inferSelect;

function requireText(value: string, field: string): string {
  if (value.length === 0) {
    throw new Error(`${field} must be a non-empty string`);
  }
  return value;
}

function canonicalTimestamp(value: string, field: string): string {
  const parsed = timestampSchema.safeParse(value);

  if (!parsed.success) {
    throw new Error(`${field} must be an ISO-8601 timestamp`);
  }

  return parsed.data;
}

function normalizeBoardRecord(record: BoardRecord): BoardRecord {
  return {
    ...record,
    id: boardIdSchema.parse(requireText(record.id, "id")),
    name: requireText(record.name, "name"),
    goal: requireText(record.goal, "goal"),
    default_executor_profile_id:
      record.default_executor_profile_id === null
        ? null
        : requireText(
            record.default_executor_profile_id,
            "default_executor_profile_id",
          ),
    default_reviewer_profile_id:
      (record.default_reviewer_profile_id ?? null) === null
        ? null
        : requireText(
            record.default_reviewer_profile_id ?? "",
            "default_reviewer_profile_id",
          ),
    created_at: canonicalTimestamp(record.created_at, "created_at"),
    updated_at: canonicalTimestamp(record.updated_at, "updated_at"),
  };
}

function stageValues(stage: StageNode) {
  return {
    id: stage.id,
    boardId: stage.board_id,
    kind: "stage" as const,
    title: stage.title,
    body: stage.body,
    workflowState: stage.workflow_state,
    stageNodeId: null,
    order: stage.order,
    stageJson: JSON.stringify(stage.stage),
    executorPlatform: null,
    executorProfileId: null,
    modelOverride: null,
    reviewerProfileId: null,
    reviewRequired: false,
    retryPolicyJson: "{}",
    workspaceId: null,
    priority: 0,
    acceptanceCriteriaJson: "[]",
    resultJson: null,
    metadataJson: JSON.stringify(stage.metadata),
    parentNodeId: stage.parent_node_id,
    externalRef: null,
    policyVersion: null,
    lastRunId: null,
    createdAt: stage.created_at,
    updatedAt: stage.updated_at,
    completedAt: null,
  };
}

function workNodeValues(node: WorkNode) {
  return {
    id: node.id,
    boardId: node.board_id,
    kind: "work" as const,
    title: node.title,
    body: node.body,
    workflowState: node.workflow_state,
    stageNodeId: node.stage_node_id,
    order: node.order,
    stageJson: null,
    executorPlatform: node.executor_platform,
    executorProfileId: node.executor_profile_id,
    modelOverride: node.model_override,
    reviewerProfileId: node.reviewer_profile_id,
    reviewRequired: node.review_required,
    allowDecomposeOverride: node.allow_decompose_override,
    retryPolicyJson: JSON.stringify(node.retry_policy),
    workspaceId: node.workspace_id,
    priority: node.priority,
    acceptanceCriteriaJson: JSON.stringify(node.acceptance_criteria),
    resultJson: node.result === null ? null : JSON.stringify(node.result),
    metadataJson: JSON.stringify(node.metadata),
    parentNodeId: node.parent_node_id,
    externalRef: node.external_ref,
    policyVersion: node.policy_version,
    lastRunId: node.last_run_id,
    createdAt: node.created_at,
    updatedAt: node.updated_at,
    completedAt: node.completed_at,
  };
}

export class GraphRepository {
  constructor(private readonly handle: DatabaseHandle) {}

  createBoard(board: BoardRecord): BoardRecord {
    const normalized = normalizeBoardRecord(board);

    this.handle.orm
      .insert(boards)
      .values({
        id: normalized.id,
        name: normalized.name,
        goal: normalized.goal,
        defaultExecutorProfileId: normalized.default_executor_profile_id,
        defaultReviewerProfileId: normalized.default_reviewer_profile_id,
        allowDecompose: normalized.allow_decompose,
        createdAt: normalized.created_at,
        updatedAt: normalized.updated_at,
      })
      .run();

    return this.requireBoard(normalized.id);
  }

  getBoard(id: string): BoardRecord | null {
    const row = this.handle.orm
      .select()
      .from(boards)
      .where(eq(boards.id, id))
      .get();

    return row === undefined ? null : mapBoard(row);
  }

  listBoards(): BoardRecord[] {
    return this.handle.orm
      .select()
      .from(boards)
      .orderBy(asc(boards.createdAt), asc(boards.id))
      .all()
      .map(mapBoard);
  }

  /**
   * Apply a partial edit to a board. The row is re-read through the same
   * normalization create uses, so an empty name or goal is refused here as it
   * would be at creation.
   */
  updateBoard(
    id: string,
    patch: {
      name?: string | undefined;
      goal?: string | undefined;
      default_executor_profile_id?: string | null | undefined;
      default_reviewer_profile_id?: string | null | undefined;
      allow_decompose?: boolean | undefined;
      updated_at: string;
    },
  ): BoardRecord {
    return this.handle.transaction(() => {
      const existing = this.getBoard(id);

      if (existing === null) {
        throw new Error(`Board ${id} not found`);
      }

      const candidate = normalizeBoardRecord({
        ...existing,
        name: patch.name ?? existing.name,
        goal: patch.goal ?? existing.goal,
        default_executor_profile_id:
          patch.default_executor_profile_id === undefined
            ? existing.default_executor_profile_id
            : patch.default_executor_profile_id,
        default_reviewer_profile_id:
          patch.default_reviewer_profile_id === undefined
            ? existing.default_reviewer_profile_id
            : patch.default_reviewer_profile_id,
        allow_decompose: patch.allow_decompose ?? existing.allow_decompose,
        id: boardIdSchema.parse(id),
        created_at: existing.created_at,
        updated_at: patch.updated_at,
      });

      this.handle.orm
        .update(boards)
        .set({
          name: candidate.name,
          goal: candidate.goal,
          defaultExecutorProfileId: candidate.default_executor_profile_id,
          defaultReviewerProfileId: candidate.default_reviewer_profile_id,
          allowDecompose: candidate.allow_decompose,
          updatedAt: candidate.updated_at,
        })
        .where(eq(boards.id, id))
        .run();

      return this.requireBoard(id);
    });
  }

  createProviderProfile(profile: ProviderProfile): ProviderProfile {
    const parsed = providerProfileSchema.parse(profile);

    this.handle.orm
      .insert(providerProfiles)
      .values({
        id: parsed.id,
        platform: parsed.platform,
        name: parsed.name,
        configJson: JSON.stringify(parsed.config),
        modelsJson: JSON.stringify(parsed.models),
        roleDefaultsJson: JSON.stringify(parsed.role_defaults),
        roleEffortsJson: JSON.stringify(parsed.role_efforts),
        effort: parsed.effort,
        capabilitiesJson: JSON.stringify(parsed.capabilities),
        toolPermissionsJson: JSON.stringify(parsed.tool_permissions),
        createdAt: parsed.created_at,
        updatedAt: parsed.updated_at,
      })
      .run();

    return this.requireProviderProfile(parsed.id);
  }

  getProviderProfile(id: string): ProviderProfile | null {
    const row = this.handle.orm
      .select()
      .from(providerProfiles)
      .where(eq(providerProfiles.id, id))
      .get();

    return row === undefined ? null : mapProviderProfile(row);
  }

  listProviderProfiles(): ProviderProfile[] {
    return this.handle.orm
      .select()
      .from(providerProfiles)
      .orderBy(asc(providerProfiles.createdAt), asc(providerProfiles.id))
      .all()
      .map(mapProviderProfile);
  }

  updateProviderProfile(profile: ProviderProfile): ProviderProfile {
    const parsed = providerProfileSchema.parse(profile);

    this.handle.orm
      .update(providerProfiles)
      .set({
        platform: parsed.platform,
        name: parsed.name,
        configJson: JSON.stringify(parsed.config),
        modelsJson: JSON.stringify(parsed.models),
        roleDefaultsJson: JSON.stringify(parsed.role_defaults),
        roleEffortsJson: JSON.stringify(parsed.role_efforts),
        effort: parsed.effort,
        capabilitiesJson: JSON.stringify(parsed.capabilities),
        toolPermissionsJson: JSON.stringify(parsed.tool_permissions),
        updatedAt: parsed.updated_at,
      })
      .where(eq(providerProfiles.id, parsed.id))
      .run();

    return this.requireProviderProfile(parsed.id);
  }

  deleteProviderProfile(id: string): boolean {
    const result = this.handle.orm
      .delete(providerProfiles)
      .where(eq(providerProfiles.id, id))
      .run();

    return result.changes > 0;
  }

  /**
   * Every place a profile can be named: a board default, a stage executor or
   * reviewer default, a work-node executor or reviewer override, and the
   * immutable profile reference a run carries. Deleting a profile under any of
   * them would make the record it backs unreadable, so the caller refuses.
   */
  /**
   * Whether any board, stage or node names this profile as its reviewer. A profile
   * that loses the reviewer model while it holds that reference would refuse every
   * review it is meant to run, so the write is refused before the reference breaks.
   */
  isReviewerDefaultAnywhere(profileId: string): boolean {
    const board = this.handle.orm
      .select({ value: count() })
      .from(boards)
      .where(eq(boards.defaultReviewerProfileId, profileId))
      .get();
    if ((board?.value ?? 0) > 0) return true;
    return (
      this.listStageNodes().some(
        (stage) => stage.stage.default_reviewer_profile_id === profileId,
      ) ||
      this.listWorkNodes().some(
        (node) => node.reviewer_profile_id === profileId,
      )
    );
  }

  countProviderProfileReferences(profileId: string): {
    board_count: number;
    stage_count: number;
    node_count: number;
    run_count: number;
  } {
    // A board that names the profile only as its reviewer still depends on it: the FK
    // clears the reviewer on delete, so counting executors alone would let the caller
    // delete a profile and silently unconfigure the board.
    const boardRow = this.handle.orm
      .select({ value: count() })
      .from(boards)
      .where(
        or(
          eq(boards.defaultExecutorProfileId, profileId),
          eq(boards.defaultReviewerProfileId, profileId),
        ),
      )
      .get();
    const runRow = this.handle.orm
      .select({ value: count() })
      .from(runs)
      .where(eq(runs.executorProfileId, profileId))
      .get();
    const stageCount = this.listStageNodes().filter(
      (stage) =>
        stage.stage.default_executor_profile_id === profileId ||
        stage.stage.default_reviewer_profile_id === profileId,
    ).length;
    const nodeCount = this.listWorkNodes().filter(
      (node) =>
        node.executor_profile_id === profileId ||
        node.reviewer_profile_id === profileId,
    ).length;

    return {
      board_count: boardRow?.value ?? 0,
      stage_count: stageCount,
      node_count: nodeCount,
      run_count: runRow?.value ?? 0,
    };
  }

  createStageNode(stage: StageNode): StageNode {
    const parsed = stageNodeSchema.parse(stage);

    this.handle.orm.insert(nodes).values(stageValues(parsed)).run();

    return this.requireStageNode(parsed.id);
  }

  getStageNode(id: string): StageNode | null {
    const row = this.requireNodeRow(id);
    return row === null || row.kind !== "stage" ? null : mapStageNode(row);
  }

  listStageNodes(boardId?: string): StageNode[] {
    const rows =
      boardId === undefined
        ? this.handle.orm
            .select()
            .from(nodes)
            .where(eq(nodes.kind, "stage"))
            .orderBy(asc(nodes.order), asc(nodes.id))
            .all()
        : this.handle.orm
            .select()
            .from(nodes)
            .where(and(eq(nodes.boardId, boardId), eq(nodes.kind, "stage")))
            .orderBy(asc(nodes.order), asc(nodes.id))
            .all();

    return rows.map(mapStageNode);
  }

  updateStageNode(stage: StageNode): StageNode;
  updateStageNode(id: string, patch: Partial<StageNode>): StageNode;
  updateStageNode(
    stageOrId: StageNode | string,
    patch?: Partial<StageNode>,
  ): StageNode {
    return this.handle.transaction(() => {
      const id = typeof stageOrId === "string" ? stageOrId : stageOrId.id;
      const existingRow = this.requireNodeRow(id);

      if (existingRow === null || existingRow.kind !== "stage") {
        throw new Error(`stage node ${id} does not exist`);
      }

      const existing = mapStageNode(existingRow);
      const candidate: StageNode =
        typeof stageOrId === "string"
          ? { ...existing, ...patch, id, created_at: existing.created_at }
          : { ...stageOrId, created_at: existing.created_at };
      const parsed = stageNodeSchema.parse(candidate);

      if (parsed.board_id !== existing.board_id) {
        throw new Error("stage node board_id cannot change");
      }

      this.handle.orm
        .update(nodes)
        .set(stageValues(parsed))
        .where(eq(nodes.id, id))
        .run();

      return this.requireStageNode(id);
    });
  }

  /**
   * The workflow package's view of one stage.
   *
   * `Column` is still the shape `@work-graph/workflow` evaluates policy over, and
   * a stage node is the only row behind it: there is no column table and no
   * second model. This projects the stage, it does not store one.
   */
  getStageColumn(id: string): Column | null {
    const row = this.requireNodeRow(id);
    return row === null || row.kind !== "stage"
      ? null
      : mapStageNodeAsColumn(row);
  }

  /** Every stage on the board, projected for the workflow package. */
  listStageColumns(boardId?: string): Column[] {
    const rows =
      boardId === undefined
        ? this.handle.orm
            .select()
            .from(nodes)
            .where(eq(nodes.kind, "stage"))
            .orderBy(asc(nodes.order), asc(nodes.id))
            .all()
        : this.handle.orm
            .select()
            .from(nodes)
            .where(and(eq(nodes.boardId, boardId), eq(nodes.kind, "stage")))
            .orderBy(asc(nodes.order), asc(nodes.id))
            .all();

    return rows.map(mapStageNodeAsColumn);
  }

  createWorkNode(node: WorkNode): WorkNode {
    const parsed = workNodeSchema.parse(node);
    this.assertStageReference(parsed);
    this.assertNodeLastRun(parsed);

    this.handle.orm.insert(nodes).values(workNodeValues(parsed)).run();

    return this.requireWorkNode(parsed.id);
  }

  listWorkNodes(boardId?: string): WorkNode[] {
    const rows =
      boardId === undefined
        ? this.handle.orm
            .select()
            .from(nodes)
            .where(and(eq(nodes.kind, "work"), isNull(nodes.deletedAt)))
            .orderBy(asc(nodes.order), asc(nodes.id))
            .all()
        : this.handle.orm
            .select()
            .from(nodes)
            .where(
              and(
                eq(nodes.boardId, boardId),
                eq(nodes.kind, "work"),
                isNull(nodes.deletedAt),
              ),
            )
            .orderBy(asc(nodes.order), asc(nodes.id))
            .all();

    return rows.map(mapWorkNode);
  }

  updateWorkNode(node: WorkNode): WorkNode;
  updateWorkNode(id: string, patch: Partial<WorkNode>): WorkNode;
  updateWorkNode(
    nodeOrId: WorkNode | string,
    patch?: Partial<WorkNode>,
  ): WorkNode {
    return this.handle.transaction(() => {
      const id = typeof nodeOrId === "string" ? nodeOrId : nodeOrId.id;
      const existingRow = this.requireNodeRow(id);

      if (existingRow === null || existingRow.kind !== "work") {
        throw new Error(`work node ${id} does not exist`);
      }

      const existing = mapWorkNode(existingRow);
      const candidate: WorkNode =
        typeof nodeOrId === "string"
          ? {
              ...existing,
              ...patch,
              id: nodeIdSchema.parse(id),
              created_at: existing.created_at,
            }
          : { ...nodeOrId, created_at: existing.created_at };
      const parsed = workNodeSchema.parse(candidate);
      this.assertStageReference(parsed);
      this.assertNodeLastRun(parsed);

      this.handle.orm
        .update(nodes)
        .set(workNodeValues(parsed))
        .where(eq(nodes.id, id))
        .run();

      return this.requireWorkNode(id);
    });
  }

  moveNode(id: string, stageNodeId: string | null): WorkNode {
    return this.updateWorkNode(id, {
      stage_node_id:
        stageNodeId === null ? null : stageNodeIdSchema.parse(stageNodeId),
    });
  }

  getNode(id: string): WorkNode | null {
    const row = this.requireNodeRow(id);
    return row === null || row.kind !== "work" ? null : mapWorkNode(row);
  }

  /**
   * Only the work a board places in a stage. A node with no stage is still a node —
   * `listWorkNodes` returns it — so the filter lives in this name, not in the type.
   */
  listPlacedNodes(boardId?: string): WorkNode[] {
    const rows =
      boardId === undefined
        ? this.handle.orm
            .select()
            .from(nodes)
            .where(
              and(
                eq(nodes.kind, "work"),
                isNotNull(nodes.stageNodeId),
                isNull(nodes.deletedAt),
              ),
            )
            .orderBy(asc(nodes.createdAt), asc(nodes.id))
            .all()
        : this.handle.orm
            .select()
            .from(nodes)
            .where(
              and(
                eq(nodes.boardId, boardId),
                eq(nodes.kind, "work"),
                isNotNull(nodes.stageNodeId),
                isNull(nodes.deletedAt),
              ),
            )
            .orderBy(asc(nodes.createdAt), asc(nodes.id))
            .all();

    return rows.map(mapWorkNode);
  }

  createEdge(edge: Edge): Edge {
    const parsed = edgeSchema.parse(edge);

    return this.handle.transaction(() => {
      const source = this.getNode(parsed.source_node_id);
      const target = this.getNode(parsed.target_node_id);

      if (source === null || target === null) {
        throw new Error("Both edge endpoints must be work nodes");
      }

      if (
        source.board_id !== parsed.board_id ||
        target.board_id !== parsed.board_id
      ) {
        throw new Error("Edge endpoints must belong to the same board");
      }

      this.handle.orm
        .insert(edges)
        .values({
          id: parsed.id,
          boardId: parsed.board_id,
          sourceNodeId: parsed.source_node_id,
          targetNodeId: parsed.target_node_id,
          type: parsed.type,
          required: parsed.required,
          label: parsed.label,
          metadataJson: JSON.stringify(parsed.metadata),
          createdAt: parsed.created_at,
        })
        .run();

      const boardNodes = this.listWorkNodes(parsed.board_id);
      const boardEdges = this.listEdges(parsed.board_id);
      const cycles = findBlockingCycles(boardNodes, boardEdges);

      if (cycles.length > 0) {
        throw new BlockingCycleError(cycles);
      }

      return this.requireEdge(parsed.id);
    });
  }

  getEdge(id: string): Edge | null {
    const row = this.handle.orm
      .select()
      .from(edges)
      .where(eq(edges.id, id))
      .get();

    return row === undefined ? null : mapEdge(row);
  }

  listEdges(boardId?: string): Edge[] {
    const rows =
      boardId === undefined
        ? this.handle.orm
            .select()
            .from(edges)
            .orderBy(asc(edges.createdAt), asc(edges.id))
            .all()
        : this.handle.orm
            .select()
            .from(edges)
            .where(eq(edges.boardId, boardId))
            .orderBy(asc(edges.createdAt), asc(edges.id))
            .all();

    return rows.map(mapEdge);
  }

  deleteEdge(edgeOrId: Edge | string): boolean {
    const id = typeof edgeOrId === "string" ? edgeOrId : edgeOrId.id;
    const result = this.handle.orm.delete(edges).where(eq(edges.id, id)).run();

    return result.changes > 0;
  }

  /** Work nodes that name this stage as theirs, regardless of their state. */
  countWorkNodesInStage(stageNodeId: string): number {
    const row = this.handle.orm
      .select({ value: count() })
      .from(nodes)
      .where(
        and(
          eq(nodes.kind, "work"),
          eq(nodes.stageNodeId, stageNodeId),
          isNull(nodes.deletedAt),
        ),
      )
      .get();

    return row?.value ?? 0;
  }

  /** Remove a stage node row. Work nodes must be gone first; the FK enforces it. */
  deleteStageNode(id: string): boolean {
    const row = this.requireNodeRow(id);

    if (row === null || row.kind !== "stage") {
      return false;
    }

    return this.deleteNode(id);
  }

  /**
   * Remove a node row. Runs, artifacts, events, interactions and check results
   * cascade with it, which is exactly why the HTTP layer refuses to delete a
   * node whose audit trail would disappear.
   */
  deleteNode(id: string): boolean {
    const result = this.handle.orm.delete(nodes).where(eq(nodes.id, id)).run();

    return result.changes > 0;
  }

  loadGraphSnapshot(
    boardId: string,
    options: GraphSnapshotOptions = {},
  ): GraphSnapshot {
    return this.handle.transaction(() => {
      const boardNodes = this.listPlacedNodes(boardId);
      const boardWorkNodes = this.listWorkNodes(boardId);
      const boardNodeIds = new Set<string>(
        boardWorkNodes.map((node) => node.id),
      );
      const boardRuns =
        boardNodeIds.size === 0
          ? []
          : this.handle.orm
              .select()
              .from(runs)
              .where(inArray(runs.nodeId, [...boardNodeIds]))
              .orderBy(asc(runs.id))
              .all();
      const mappedRuns = boardRuns.map(mapRun);
      const boardInteractions = this.handle.orm
        .select()
        .from(interactions)
        .where(eq(interactions.boardId, boardId))
        .orderBy(asc(interactions.id))
        .all()
        .map(mapInteraction);
      const graphArtifacts: GraphArtifact[] = [];
      const artifactRows = this.handle.orm
        .select()
        .from(artifacts)
        .where(eq(artifacts.boardId, boardId))
        .orderBy(asc(artifacts.id))
        .all();

      for (const row of artifactRows) {
        const mapped = mapArtifact(row);

        if (mapped.run_id === null) {
          continue;
        }

        graphArtifacts.push({
          id: mapped.id,
          node_id: nodeIdSchema.parse(mapped.node_id),
          run_id: runIdSchema.parse(mapped.run_id),
          available: mapped.status === "available",
        });
      }

      const graphWorkspaces: GraphWorkspace[] = this.handle.orm
        .select()
        .from(workspaces)
        .where(eq(workspaces.boardId, boardId))
        .orderBy(asc(workspaces.id))
        .all()
        .map((row) => {
          const mapped = mapWorkspace(row);
          return {
            id: mapped.id,
            node_id:
              mapped.node_id === null
                ? null
                : nodeIdSchema.parse(mapped.node_id),
            available: mapped.status === "active",
          };
        });

      const executorResolutions =
        options.executorResolutions === undefined
          ? new Map<string, ExecutorResolution | null>()
          : new Map(
              [...options.executorResolutions].filter(([nodeId]) =>
                boardNodeIds.has(nodeId),
              ),
            );
      const reviewerResolutions =
        options.reviewerResolutions === undefined
          ? new Map<string, ReviewerResolution | null>()
          : new Map(
              [...options.reviewerResolutions].filter(([nodeId]) =>
                boardNodeIds.has(nodeId),
              ),
            );

      return {
        nodes: boardNodes,
        work_nodes: boardWorkNodes,
        edges: this.listEdges(boardId),
        columns: this.listStageColumns(boardId),
        runs: mappedRuns,
        interactions: boardInteractions,
        artifacts: graphArtifacts,
        workspaces: graphWorkspaces,
        executor_resolutions: executorResolutions,
        reviewer_resolutions: reviewerResolutions,
        can_create_workspace: options.canCreateWorkspace ?? false,
      };
    });
  }

  private requireBoard(id: string): BoardRecord {
    const board = this.getBoard(id);

    if (board === null) {
      throw new Error(`Board ${id} not found`);
    }

    return board;
  }

  private requireProviderProfile(id: string): ProviderProfile {
    const profile = this.getProviderProfile(id);

    if (profile === null) {
      throw new Error(`Provider profile ${id} not found`);
    }

    return profile;
  }

  private requireStageNode(id: string): StageNode {
    const stage = this.getStageNode(id);

    if (stage === null) {
      throw new Error(`Stage node ${id} not found`);
    }

    return stage;
  }

  private requireWorkNode(id: string): WorkNode {
    const node = this.getNode(id);

    if (node === null) {
      throw new Error(`Work node ${id} not found`);
    }

    return node;
  }

  private requireNode(id: string): WorkNode {
    const node = this.getNode(id);

    if (node === null) {
      throw new Error(`Node ${id} not found`);
    }

    return node;
  }

  private requireNodeRow(id: string): NodeRow | null {
    // A card a person deleted for good is gone from every read: it has no row to
    // map, so its routes answer 404 and no snapshot carries it.
    return (
      this.handle.orm
        .select()
        .from(nodes)
        .where(and(eq(nodes.id, id), isNull(nodes.deletedAt)))
        .get() ?? null
    );
  }

  /**
   * Hides a card for good. The row and its events stay — a run's record outlives
   * the card it ran for — and every read filters it out, so the card cannot be
   * found, run, or drawn again.
   */
  purgeWorkNode(id: string, deletedAt: string): WorkNode | null {
    const row = this.handle.orm
      .select()
      .from(nodes)
      .where(and(eq(nodes.id, id), isNull(nodes.deletedAt)))
      .get();

    if (row === undefined || row.kind !== "work") return null;

    this.handle.orm
      .update(nodes)
      .set({ deletedAt })
      .where(eq(nodes.id, id))
      .run();

    return mapWorkNode(row);
  }

  private requireEdge(id: string): Edge {
    const edge = this.getEdge(id);

    if (edge === null) {
      throw new Error(`Edge ${id} not found`);
    }

    return edge;
  }

  private assertNodeLastRun(node: WorkNode): void {
    if (node.last_run_id === null) {
      return;
    }

    const run = this.handle.orm
      .select()
      .from(runs)
      .where(eq(runs.id, node.last_run_id))
      .get();

    if (run === undefined) {
      throw new Error(`Run ${node.last_run_id} not found`);
    }

    if (run.nodeId !== node.id) {
      throw new Error(
        `last_run_id ${node.last_run_id} belongs to node ${run.nodeId}`,
      );
    }
  }

  private assertStageReference(node: WorkNode): void {
    if (node.stage_node_id === null) {
      return;
    }

    const stage = this.handle.orm
      .select()
      .from(nodes)
      .where(eq(nodes.id, node.stage_node_id))
      .get();

    if (stage === undefined) {
      throw new Error(`Stage ${node.stage_node_id} not found`);
    }

    if (stage.kind !== "stage") {
      throw new Error(`Node ${node.stage_node_id} is not a stage`);
    }

    if (stage.boardId !== node.board_id) {
      throw new Error("Node board_id must be the same board as its stage");
    }
  }
}

export function createGraphRepository(handle: DatabaseHandle): GraphRepository {
  return new GraphRepository(handle);
}

export default GraphRepository;
