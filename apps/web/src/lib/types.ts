import type {
  BoardGraph as ContractBoardGraph,
  BoardSummary as ContractBoardSummary,
  BoardTemplate,
  CreateBoardRequest,
  CreateEdgeRequest,
  CreateNodeRequest,
  CreateProviderProfileRequest,
  CreateStageRequest,
  DetectedPlatform as ContractDetectedPlatform,
  ProviderProfileView,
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

/**
 * The shapes the engine answers with are the contract's own. They used to be
 * hand-written here as well, which is how `ProviderProfileSummary` came to allow
 * a missing `tool_permissions` the route always sends.
 */
export type BoardSummary = ContractBoardSummary;
export type BoardGraph = ContractBoardGraph;
export type ProviderProfileSummary = ProviderProfileView;
export type DetectedPlatform = ContractDetectedPlatform;

/** The two surfaces the client keeps beside the wire shapes: a menu entry and a
 * card placed on an edge that does not exist yet. */
export type PlatformModelSource = DetectedPlatform["models"][number]["source"];
export type DetectedModel = DetectedPlatform["models"][number];
export type BinarySource = DetectedPlatform["binary"]["source"];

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
