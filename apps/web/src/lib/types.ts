import type {
  Board,
  BoardTemplate,
  Column,
  CreateBoardRequest,
  CreateEdgeRequest,
  CreateNodeRequest,
  CreateProviderProfileRequest,
  CreateStageRequest,
  Edge,
  Interaction,
  ProviderProfile,
  ProviderRoleDefaults,
  ProviderRoleEfforts,
  Run,
  StageNode,
  ToolPermissions,
  TransitionRequest,
  UpdateBoardRequest,
  UpdateNodeRequest,
  UpdateProviderProfileRequest,
  UpdateStageRequest,
  WorkNode,
} from "@work-graph/contracts";

/**
 * The request bodies the screen sends are the engine's own schemas, not a
 * parallel copy of them. Four copies had already drifted — a payload that
 * carried `column_id` the engine no longer accepted, a retry that could not ask
 * for a fresh session, a create that omitted `role_efforts`, a `workflow_state`
 * the client required and the engine defaulted.
 */
export type CreateBoardInput = CreateBoardRequest;
export type UpdateBoardInput = UpdateBoardRequest;
export type CreateNodeInput = CreateNodeRequest;
export type CreateStageInput = CreateStageRequest;
export type UpdateNodeInput = UpdateNodeRequest;
export type UpdateStageInput = UpdateStageRequest;
export type CreateEdgeInput = CreateEdgeRequest;
export type TransitionInput = TransitionRequest;
export type CreateProviderProfileInput = CreateProviderProfileRequest;
export type UpdateProviderProfileInput = UpdateProviderProfileRequest;
export type { BoardTemplate };

/** The contract's board, plus the event cursor the list route adds. */
export interface BoardSummary extends Board {
  latest_event_id?: number;
}

export interface BoardGraph {
  board: BoardSummary;
  columns: Column[];
  stage_nodes: StageNode[];
  work_nodes: WorkNode[];
  nodes: WorkNode[];
  edges: Edge[];
  runs: Run[];
  interactions: Interaction[];
  readiness: Array<{
    node_id: string;
    ready: boolean;
    reasons: Array<{
      code: string;
      message: string;
      related_id: string | number | null;
    }>;
  }>;
  latest_event_id: number;
  readiness_summary: { total: number; ready: number; blocked: number };
}

export interface ProviderProfileSummary {
  id: string;
  platform: "hermes" | "claude";
  name: string;
  /** A model, the effort it runs at, and where it comes from. */
  models: Array<{
    id: string;
    effort?: string | null;
    label?: string | null;
    provider?: string | null;
  }>;
  capabilities: ProviderProfile["capabilities"];
  /**
   * The reasoning effort this profile's CLI is launched with. `null` passes no
   * flag and leaves the CLI its own default. A level its platform does not
   * advertise is refused by the engine, never silently dropped.
   */
  effort?: string | null;
  /**
   * Which model serves each role. The engine adds this to the list response so
   * the screen can say whether a profile can run work without a second call.
   */
  role_defaults?: ProviderRoleDefaults;
  /** The level each role runs at; absent means every role uses its model's own. */
  role_efforts?: ProviderRoleEfforts;
  /**
   * Present when the engine returns the whole profile; the edit form prefills
   * from it. A payload that omits it opens on the default tool permissions
   * rather than inventing stored ones.
   */
  tool_permissions?: ToolPermissions;
}

/**
 * What `GET /api/platforms` answered: which platforms this machine can run, the
 * models each one can name, and the reasoning-effort levels its CLI advertises.
 * The form fills itself from this instead of asking a person to type model ids.
 */
export type PlatformModelSource =
  "configured" | "endpoint" | "catalog" | "documented";

export interface DetectedModel {
  id: string;
  source: PlatformModelSource;
  /** The provider that listed the model; null when the source named none. */
  provider: string | null;
}

/**
 * How a platform's binary was located. `not_found` is a real answer with a name in
 * `path` (the bare command), so the note can say which CLI is missing instead of
 * reporting a location that does not exist.
 */
export type BinarySource =
  "path" | "login_shell" | "known_directory" | "not_found";

export interface DetectedPlatform {
  platform: ProviderProfileSummary["platform"];
  binary: { path: string; source: BinarySource };
  models: DetectedModel[];
  effort_levels: string[];
}

export interface InsertNodeOnEdgeInput {
  title: string;
  body: string;
}

export type TransitionResult =
  | {
      accepted: true;
      node: WorkNode;
      event_id: number;
    }
  | {
      accepted: false;
      reason: string;
      details: Record<string, unknown>;
    };
