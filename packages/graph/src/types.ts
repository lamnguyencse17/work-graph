import type {
  Column,
  Edge,
  Interaction,
  NodeId,
  Platform,
  Run,
  RunId,
  WorkNode,
} from "@work-graph/contracts";

/**
 * The graph works on work nodes. A node knows the stage it sits in
 * (`stage_node_id`), which is the only placement the model has.
 */
export type GraphNode = WorkNode;

/** A durable artifact reduced to the facts readiness needs. */
export interface GraphArtifact {
  id: string;
  node_id: NodeId;
  run_id: RunId;
  available: boolean;
}

/** A workspace reduced to assignment and availability. */
export interface GraphWorkspace {
  id: string;
  node_id: NodeId | null;
  available: boolean;
}

/** Resolved executor configuration for one node. Null means intentionally unassigned. */
export interface ExecutorResolution {
  platform: Platform;
  profile_id: string;
  model: string;
  available: boolean;
}

/** Resolved reviewer configuration for one node. */
export interface ReviewerResolution {
  profile_id: string | null;
  available: boolean;
  separate: boolean;
}

/**
 * Complete deterministic input for graph queries. The engine owns persistence;
 * this package only evaluates the supplied snapshot and never mutates it.
 */
export interface GraphSnapshot {
  nodes: readonly WorkNode[];
  /** Canonical work nodes, including interstitial work, when supplied. */
  work_nodes?: readonly WorkNode[];
  edges: readonly Edge[];
  columns: readonly Column[];
  runs: readonly Run[];
  interactions: readonly Interaction[];
  artifacts: readonly GraphArtifact[];
  workspaces: readonly GraphWorkspace[];
  executor_resolutions: ReadonlyMap<string, ExecutorResolution | null>;
  reviewer_resolutions: ReadonlyMap<string, ReviewerResolution | null>;
  can_create_workspace: boolean;
}

export interface BlockingCycle {
  node_ids: readonly string[];
  edge_ids: readonly string[];
}

export interface CriticalPath {
  node_ids: readonly string[];
  total_weight: number;
}

export type ReadinessReasonCode =
  | "node_not_found"
  | "workflow_policy_disallows_entry"
  | "blocking_cycle"
  | "unsatisfied_block"
  | "unsatisfied_parent"
  | "active_run"
  | "unresolved_interaction"
  | "executor_unresolved"
  | "executor_unavailable"
  | "executor_mismatch"
  | "reviewer_unresolved"
  | "reviewer_unavailable"
  | "reviewer_not_separate"
  | "workspace_unavailable";

export interface ReadinessReason {
  code: ReadinessReasonCode;
  message: string;
  related_id: string | number | null;
}

export interface ReadinessResult {
  node_id: string;
  ready: boolean;
  reasons: readonly ReadinessReason[];
}

export interface InvalidationPlan {
  root_node_id: string;
  reason: string;
  node_ids: readonly string[];
  active_run_ids: readonly number[];
  artifact_ids_to_revoke: readonly string[];
}
