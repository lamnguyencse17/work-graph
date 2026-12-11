import type {
  ApprovalRequest,
  Board,
  Column,
  Edge,
  Interaction,
  ProviderProfile,
  ProviderRoleDefaults,
  ProviderRoleEfforts,
  Run,
  StageNode,
  ToolPermissions,
  TransitionEvidence,
  WorkNode,
} from "@work-graph/contracts";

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

export interface CreateProviderProfileInput {
  platform: ProviderProfileSummary["platform"];
  name: string;
  models: Array<{
    id: string;
    effort?: string | null;
    label?: string | null;
    provider?: string | null;
  }>;
  role_defaults: ProviderRoleDefaults;
  role_efforts?: ProviderRoleEfforts;
  tool_permissions: ToolPermissions;
  effort?: string | null;
  config?: Record<string, unknown>;
  capabilities?: Record<string, boolean>;
}

/** PATCH edits a profile's settings; its platform is fixed at creation. */
export type UpdateProviderProfileInput = Partial<
  Pick<
    CreateProviderProfileInput,
    "name" | "models" | "role_defaults" | "tool_permissions" | "effort"
  >
>;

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

export interface UpdateBoardInput {
  name?: string;
  goal?: string;
  default_executor_profile_id?: string | null;
  default_reviewer_profile_id?: string | null;
  allow_decompose?: boolean;
}

export type BoardTemplate = "default" | "scratch";

/**
 * A board starts either from the six-stage template or from scratch, where
 * scratch means one `done` stage that stands for the definition of done. The
 * engine seeds that stage; the screen only states the choice.
 */
export interface CreateBoardInput {
  name: string;
  goal: string;
  template?: BoardTemplate;
  stages?: Array<{ name: string; workflow_state?: string }>;
  default_executor_profile_id?: string | null;
}

export interface CreateNodeInput {
  board_id: string;
  /** A task is a work node; the engine defaults to `work` when omitted. */
  kind?: "work" | "stage";
  column_id?: string;
  stage_node_id?: string | null;
  workflow_state: string;
  title: string;
  body?: string;
  executor_platform?: WorkNode["executor_platform"];
  executor_profile_id?: string | null;
  model_override?: string | null;
  reviewer_profile_id?: string | null;
  review_required?: boolean;
  acceptance_criteria?: string[];
}

export interface InsertNodeOnEdgeInput {
  title: string;
  body: string;
}

export interface CreateStageInput {
  board_id: string;
  kind: "stage";
  title: string;
  body?: string;
  workflow_state: string;
  stage: StageNode["stage"];
}

export interface UpdateStageInput {
  name: string;
  description: string;
  guide_markdown: string;
  order: number;
  workflow_state: string;
  policy: Column["policy"];
  default_executor_profile_id: string | null;
  default_reviewer_profile_id: string | null;
  retry_policy: Column["retry_policy"];
}

export interface UpdateNodeInput {
  title?: string;
  body?: string;
  priority?: number;
  acceptance_criteria?: string[];
  executor_platform?: WorkNode["executor_platform"];
  executor_profile_id?: string | null;
  model_override?: string | null;
  reviewer_profile_id?: string | null;
  review_required?: boolean;
  allow_decompose_override?: boolean | null;
  retry_policy?: WorkNode["retry_policy"];
  metadata?: Record<string, unknown>;
}

export interface CreateEdgeInput {
  board_id: string;
  source_node_id: string;
  target_node_id: string;
  type: Edge["type"];
  required: boolean;
  label?: string;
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

export interface TransitionInput {
  run_id: number;
  proposed_state: string;
  summary: string;
  evidence?: TransitionEvidence[];
  completed_checks?: string[];
  unresolved_risks?: string[];
  approval_request?: ApprovalRequest | null;
}
