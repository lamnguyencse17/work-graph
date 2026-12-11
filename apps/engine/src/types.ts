import type {
  ActorType,
  Board,
  JsonRecord,
  TransitionProposal,
} from "@work-graph/contracts";
import type { TransitionValidationResult } from "@work-graph/workflow";

/** The contract's board, named as the repository stores it. */
export type BoardRecord = Board;

export interface WorkspaceRecord {
  id: string;
  board_id: string;
  node_id: string | null;
  path: string;
  status: "active" | "paused" | "archived";
  created_at: string;
  updated_at: string;
}

export interface ArtifactRecord {
  id: string;
  board_id: string;
  node_id: string;
  run_id: number | null;
  name: string;
  path: string;
  media_type: string;
  size_bytes: number;
  status: "available" | "unavailable";
  created_at: string;
}

/**
 * One run's copy of a file. `artifacts` keeps the current row per name; this keeps
 * every copy, so a rewrite does not make the earlier one unreadable.
 */
export interface ArtifactVersionRecord {
  id: string;
  artifact_id: string;
  node_id: string;
  run_id: number;
  name: string;
  path: string;
  media_type: string;
  size_bytes: number;
  created_at: string;
}

export interface CheckResultRecord {
  id: string;
  board_id: string;
  node_id: string;
  run_id: number;
  name: string;
  status: "passed" | "failed" | "skipped";
  evidence: JsonRecord;
  created_at: string;
}

export interface TransitionRecord {
  id: number;
  board_id: string;
  node_id: string;
  run_id: number;
  from_state: string;
  to_state: string;
  proposal: TransitionProposal;
  validation: TransitionValidationResult;
  actor_type: ActorType;
  actor_id: string;
  created_at: string;
}

export interface PolicyVersionRecord {
  id: string;
  board_id: string;
  // The column a policy was written for before stages owned their policy. Every row
  // written now carries the stage id here too; the column remains until a migration
  // drops it, so reads keep their shape.
  column_id: string | null;
  version: number;
  policy: JsonRecord;
  created_by: string;
  created_at: string;
}
