import type {
  BoardGraph,
  BoardSummary,
  CreateBoardInput,
  CreateEdgeInput,
  CreateNodeInput,
  CreateProviderProfileInput,
  CreateStageInput,
  DetectedPlatform,
  ProviderProfileSummary,
  TransitionInput,
  TransitionResult,
  UpdateBoardInput,
  UpdateNodeInput,
  UpdateProviderProfileInput,
  UpdateStageInput,
} from "./types";
import type {
  ArtifactVersion,
  Comment,
  NodeQuestion,
  QuestionAttachmentInput,
  Run,
  RunRetryRequest,
  WorkNode,
} from "@work-graph/contracts";

export type { RunRetryRequest };

/**
 * What a reader can change about a run that has settled: the three executor
 * fields, plus asking for a session of its own. The type is the engine's retry
 * schema, so `fresh_session` — which the hand-written copy here never carried —
 * cannot go missing again.
 */
export type RunRetryInput = RunRetryRequest;

export interface RunCommandInput {
  kind: "steer" | "interrupt" | "answer";
  idempotency_key: string;
  payload: Record<string, unknown>;
}

/** A steer or an answer: a durable command an executor will apply. */
export interface RunCommandAccepted {
  command: { id: number; state: string };
  event_id: number | null;
}

/**
 * An interrupt: the engine cancels the run itself, so there is no command row to
 * point at. The answer carries two flags and no id, and reading an id off it is a
 * crash rather than a blank line.
 */
export interface RunCancelled {
  accepted: true;
  cancelled: true;
}

export interface StartRunResult {
  run: Run;
  event_id: number;
}

/**
 * One skill this install carries. `source` is the adapter whose skill tree it was
 * read from, so a lane can see which runs would find it.
 */
export interface SkillSummary {
  name: string;
  description: string;
  source: "hermes" | "claude";
}

/** The level the engine's resolution walk stopped at. */
export type ExecutorResolutionLevel = "node" | "stage" | "board" | "profiles";

/**
 * One reason the engine's executor resolution is not ok. `reason` is the short,
 * screen-ready phrase; `message` is the engine's full sentence. A screen
 * restates these rather than composing a cause of its own.
 */
export interface ExecutorResolutionIssue {
  code: string;
  level?: ExecutorResolutionLevel;
  reason?: string;
  message: string;
}

/**
 * The engine's verdict on "can this node start". `platform`, `profile_id` and
 * `model` are what it resolved; `issues` names every level that was empty when
 * `ok` is false.
 */
export interface ExecutorResolution {
  ok: boolean;
  platform: ProviderProfileSummary["platform"] | null;
  profile_id: string | null;
  model: string | null;
  issues: ExecutorResolutionIssue[];
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    /**
     * The engine's structured explanation, passed through untouched. The
     * screen renders issue lists and `PROFILE_IN_USE` counts from here; it
     * never invents a cause or a number the engine did not send.
     */
    public readonly details: unknown = null,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api/engine${path}`, {
    ...init,
    headers: {
      accept: "application/json",
      ...(init.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...init.headers,
    },
    cache: "no-store",
  });

  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const error =
      typeof payload === "object" && payload !== null && "error" in payload
        ? (payload.error as {
            code?: unknown;
            message?: unknown;
            details?: unknown;
          })
        : null;
    throw new ApiError(
      response.status,
      typeof error?.code === "string" ? error.code : "REQUEST_FAILED",
      typeof error?.message === "string"
        ? error.message
        : "The request failed.",
      error?.details ?? null,
    );
  }

  return payload as T;
}

function post<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: "POST", body: JSON.stringify(body) });
}

function patch<T>(path: string, body: unknown): Promise<T> {
  return request<T>(path, { method: "PATCH", body: JSON.stringify(body) });
}

export const api = {
  listBoards: () => request<{ boards: BoardSummary[] }>("/boards"),
  createBoard: (input: CreateBoardInput) =>
    post<BoardSummary>("/boards", input),
  updateBoard: (id: string, input: UpdateBoardInput) =>
    patch<BoardSummary>(`/boards/${encodeURIComponent(id)}`, input),
  getGraph: (boardId: string) =>
    request<BoardGraph>(`/boards/${encodeURIComponent(boardId)}/graph`),
  listProviderProfiles: () =>
    request<{ profiles: ProviderProfileSummary[] }>("/provider-profiles"),
  /**
   * The skills installed on this machine, crawled by the engine, so a lane can
   * offer a selection instead of asking a person to type names.
   */
  listSkills: () => request<{ skills: SkillSummary[] }>("/skills"),
  /**
   * Opens a page in the browser a run itself drives. A sign-in hand-off needs
   * the cookie it leaves to be in the profile the next run reads, which is why
   * the engine opens it rather than the window.
   */
  openBrowser: (url: string) =>
    post<{ opened: boolean; url: string }>("/browser/open", { url }),
  /**
   * What this machine can run. One call answers the platform, its models and
   * the effort levels its CLI advertises, so the profile form can fill itself
   * rather than asking a person to type model ids.
   */
  listPlatforms: () => request<{ platforms: DetectedPlatform[] }>("/platforms"),
  createProviderProfile: (input: CreateProviderProfileInput) =>
    post<ProviderProfileSummary>("/provider-profiles", input),
  updateProviderProfile: (id: string, input: UpdateProviderProfileInput) =>
    patch<ProviderProfileSummary>(
      `/provider-profiles/${encodeURIComponent(id)}`,
      input,
    ),
  deleteProviderProfile: (id: string) =>
    request<null>(`/provider-profiles/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),
  createNode: (input: CreateNodeInput) =>
    post<BoardGraph["nodes"][number] | WorkNode>("/nodes", input),
  createStage: (input: CreateStageInput) =>
    post<BoardGraph["stage_nodes"][number]>("/nodes", input),
  /** What a task has produced: each run's answer and the files it left. */
  nodeOutput: (nodeId: string) =>
    request<{
      node_id: string;
      stage: { id: string; name: string } | null;
      runs: {
        run: Run;
        /** The stage this run happened in, not where the card sits now. */
        stage?: { name: string | null };
        answer: { summary: string | null; final_text: string | null };
      }[];
      artifacts: {
        id: string;
        run_id: number | null;
        name: string;
        /** Where the copy sits on disk, so a request can quote the path. */
        path: string;
        media_type: string;
        size_bytes: number;
        status: "available" | "unavailable";
        /** Every run's copy of this name, oldest first; see contracts/artifact. */
        versions: ArtifactVersion[];
      }[];
    }>(`/nodes/${encodeURIComponent(nodeId)}/output`),
  /** The text of one artifact, bounded by the engine's preview limit. */
  artifactContent: (artifactId: string) =>
    request<{
      id: string;
      name: string;
      media_type: string;
      size_bytes: number;
      text: string | null;
      truncated: boolean;
    }>(`/artifacts/${encodeURIComponent(artifactId)}/content`),
  /** One run's copy of an artifact, bounded by the same preview limit. */
  artifactVersionContent: (versionId: string) =>
    request<{
      id: string;
      name: string;
      media_type: string;
      size_bytes: number;
      text: string | null;
      truncated: boolean;
    }>(`/artifact-versions/${encodeURIComponent(versionId)}/content`),
  /** The card's requests, oldest first, with the run that read each one. */
  nodeComments: (nodeId: string) =>
    request<{ comments: Comment[] }>(
      `/nodes/${encodeURIComponent(nodeId)}/comments`,
    ),
  /** A request is appended, never edited: it is the record of what was asked. */
  postComment: (nodeId: string, body: string) =>
    post<{ comment: Comment }>(
      `/nodes/${encodeURIComponent(nodeId)}/comments`,
      { body },
    ),
  /**
   * Questions asked beside the card. Answering one is not a run and not a
   * request: nothing is written to the card, and no run starts.
   */
  nodeQuestions: (nodeId: string) =>
    request<{ questions: NodeQuestion[] }>(
      `/nodes/${encodeURIComponent(nodeId)}/questions`,
    ),
  askQuestion: (
    nodeId: string,
    body: string,
    attachments: readonly QuestionAttachmentInput[] = [],
  ) =>
    post<{ question: NodeQuestion }>(
      `/nodes/${encodeURIComponent(nodeId)}/questions`,
      { body, ...(attachments.length === 0 ? {} : { attachments }) },
    ),
  /** Stops a question that is being answered, so the card can be asked again. */
  cancelQuestion: (questionId: string) =>
    post<{ question: NodeQuestion }>(
      `/questions/${encodeURIComponent(questionId)}/cancel`,
      {},
    ),
  /**
   * Hands a question the snapshot could not answer to a run: the question is
   * recorded as a request, the run is started, and the row keeps the pointer.
   */
  escalateQuestion: (nodeId: string, questionId: string) =>
    post<{ run: Run; question: NodeQuestion }>(
      `/nodes/${encodeURIComponent(nodeId)}/questions/${encodeURIComponent(questionId)}/escalate`,
      {},
    ),
  startRun: (nodeId: string) =>
    post<StartRunResult>(`/nodes/${encodeURIComponent(nodeId)}/runs`, {}),
  /**
   * The engine's own answer to "can this node run". The screen renders this
   * verdict instead of re-deriving the resolution walk.
   */
  executorResolution: (nodeId: string) =>
    request<{ resolution: ExecutorResolution }>(
      `/nodes/${encodeURIComponent(nodeId)}/executor-resolution`,
    ),
  updateStage: (id: string, input: UpdateStageInput) =>
    request<BoardGraph["stage_nodes"][number]>(
      `/stages/${encodeURIComponent(id)}`,
      {
        method: "PATCH",
        body: JSON.stringify(input),
      },
    ),
  updateNode: (id: string, input: UpdateNodeInput) =>
    request<BoardGraph["nodes"][number]>(`/nodes/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  createEdge: (input: CreateEdgeInput) =>
    post<BoardGraph["edges"][number]>("/edges", input),
  deleteEdge: (id: string) =>
    request<{ deleted: boolean; readiness_changed: string[] }>(
      `/edges/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    ),
  /**
   * Deletes a work node or a stage. A task with run history is archived
   * instead: runs are the audit trail and are never deleted.
   */
  deleteNode: (id: string, options: { archive?: boolean } = {}) =>
    request<unknown>(
      `/nodes/${encodeURIComponent(id)}${options.archive === true ? "?archive=true" : ""}`,
      { method: "DELETE" },
    ),
  /**
   * Removes a card for good: it leaves every view and cannot come back. Unlike
   * archiving, which is where finished work rests, this is for a card that should
   * never have existed.
   */
  purgeNode: (id: string) =>
    post<{
      purged: boolean;
      node_id: string;
      run_count: number;
      event_id: number;
    }>(`/nodes/${encodeURIComponent(id)}/purge`, {}),
  transitionNode: (id: string, input: TransitionInput) =>
    post<TransitionResult>(
      `/nodes/${encodeURIComponent(id)}/transitions`,
      input,
    ),
  retryRun: (runId: number, input: RunRetryInput) =>
    post<{ run: Run; event_id: number }>(
      `/runs/${encodeURIComponent(String(runId))}/retry`,
      input,
    ),
  sendRunCommand: (runId: number, input: RunCommandInput) =>
    post<RunCommandAccepted | RunCancelled>(
      `/runs/${encodeURIComponent(String(runId))}/commands`,
      input,
    ),
};
