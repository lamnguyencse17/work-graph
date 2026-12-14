import type {
  CreateBoardInput,
  CreateEdgeInput,
  CreateNodeInput,
  CreateProviderProfileInput,
  CreateStageInput,
  TransitionInput,
  UpdateBoardInput,
  UpdateNodeInput,
  UpdateProviderProfileInput,
  UpdateStageInput,
} from "./types";
import {
  approvalRuleResponseSchema,
  approvalRulesResponseSchema,
  artifactContentSchema,
  boardGraphResponseSchema,
  boardSummarySchema,
  boardsResponseSchema,
  browserOpenResponseSchema,
  commentResponseSchema,
  commentsResponseSchema,
  deleteEdgeResponseSchema,
  deletedSchema,
  edgeSchema,
  escalationResponseSchema,
  nodeOutputSchema,
  platformsResponseSchema,
  profilesResponseSchema,
  providerProfileViewSchema,
  purgeNodeResponseSchema,
  questionResponseSchema,
  questionsResponseSchema,
  resolutionResponseSchema,
  runCommandResultSchema,
  runResponseSchema,
  skillsResponseSchema,
  stageNodeSchema,
  transitionResultSchema,
  workNodeSchema,
  type ExecutorResolution as ContractExecutorResolution,
  type QuestionAttachmentInput,
  type SkillSummary as ContractSkillSummary,
  type Run,
  type RunRetryRequest,
} from "@work-graph/contracts";
import { z, type ZodType } from "zod";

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

/** The engine's verdict on "can this node start", as the contract defines it. */
export type ExecutorResolution = ContractExecutorResolution;
export type ExecutorResolutionIssue = ExecutorResolution["issues"][number];
export type ExecutorResolutionLevel = NonNullable<
  ExecutorResolution["issues"][number]["level"]
>;
export type SkillSummary = ContractSkillSummary;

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

async function request<S extends ZodType>(
  path: string,
  schema: S,
  init: RequestInit = {},
): Promise<z.output<S>> {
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

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    // The engine answered, but not in the shape this client was built against.
    // Saying so is the point of the schema: the alternative was rendering
    // `undefined` into the screen while every check stayed green.
    throw new ApiError(
      502,
      "MALFORMED_RESPONSE",
      `The engine's answer to ${path} is not the shape this screen reads.`,
      {
        issues: parsed.error.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
        })),
      },
    );
  }
  return parsed.data;
}

function post<S extends ZodType>(
  path: string,
  schema: S,
  body: unknown,
): Promise<z.output<S>> {
  return request(path, schema, {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function patch<S extends ZodType>(
  path: string,
  schema: S,
  body: unknown,
): Promise<z.output<S>> {
  return request(path, schema, {
    method: "PATCH",
    body: JSON.stringify(body),
  });
}

export const api = {
  listBoards: () => request("/boards", boardsResponseSchema),
  createBoard: (input: CreateBoardInput) =>
    post("/boards", boardSummarySchema, input),
  updateBoard: (id: string, input: UpdateBoardInput) =>
    patch(`/boards/${encodeURIComponent(id)}`, boardSummarySchema, input),
  getGraph: (boardId: string) =>
    request(
      `/boards/${encodeURIComponent(boardId)}/graph`,
      boardGraphResponseSchema,
    ),
  listProviderProfiles: () =>
    request("/provider-profiles", profilesResponseSchema),
  /**
   * The skills installed on this machine, crawled by the engine, so a lane can
   * offer a selection instead of asking a person to type names.
   */
  listSkills: () => request("/skills", skillsResponseSchema),
  /**
   * Opens a page in the browser a run itself drives. A sign-in hand-off needs
   * the cookie it leaves to be in the profile the next run reads, which is why
   * the engine opens it rather than the window.
   */
  openBrowser: (url: string) =>
    post("/browser/open", browserOpenResponseSchema, { url }),
  /**
   * What this machine can run. One call answers the platform, its models and
   * the effort levels its CLI advertises, so the profile form can fill itself
   * rather than asking a person to type model ids.
   */
  listPlatforms: () => request("/platforms", platformsResponseSchema),
  createProviderProfile: (input: CreateProviderProfileInput) =>
    post("/provider-profiles", providerProfileViewSchema, input),
  updateProviderProfile: (id: string, input: UpdateProviderProfileInput) =>
    patch(
      `/provider-profiles/${encodeURIComponent(id)}`,
      providerProfileViewSchema,
      input,
    ),
  deleteProviderProfile: (id: string) =>
    request(`/provider-profiles/${encodeURIComponent(id)}`, deletedSchema, {
      method: "DELETE",
    }),
  createNode: (input: CreateNodeInput) => post("/nodes", workNodeSchema, input),
  createStage: (input: CreateStageInput) =>
    post("/nodes", stageNodeSchema, input),
  /** What a task has produced: each run's answer and the files it left. */
  nodeOutput: (nodeId: string) =>
    request(`/nodes/${encodeURIComponent(nodeId)}/output`, nodeOutputSchema),
  /** The text of one artifact, bounded by the engine's preview limit. */
  artifactContent: (artifactId: string) =>
    request(
      `/artifacts/${encodeURIComponent(artifactId)}/content`,
      artifactContentSchema,
    ),
  /** One run's copy of an artifact, bounded by the same preview limit. */
  artifactVersionContent: (versionId: string) =>
    request(
      `/artifact-versions/${encodeURIComponent(versionId)}/content`,
      artifactContentSchema,
    ),
  /** The card's requests, oldest first, with the run that read each one. */
  nodeComments: (nodeId: string) =>
    request(
      `/nodes/${encodeURIComponent(nodeId)}/comments`,
      commentsResponseSchema,
    ),
  /** A request is appended, never edited: it is the record of what was asked. */
  postComment: (nodeId: string, body: string) =>
    post(
      `/nodes/${encodeURIComponent(nodeId)}/comments`,
      commentResponseSchema,
      { body },
    ),
  /**
   * Questions asked beside the card. Answering one is not a run and not a
   * request: nothing is written to the card, and no run starts.
   */
  nodeQuestions: (nodeId: string) =>
    request(
      `/nodes/${encodeURIComponent(nodeId)}/questions`,
      questionsResponseSchema,
    ),
  askQuestion: (
    nodeId: string,
    body: string,
    attachments: readonly QuestionAttachmentInput[] = [],
  ) =>
    post(
      `/nodes/${encodeURIComponent(nodeId)}/questions`,
      questionResponseSchema,
      { body, ...(attachments.length === 0 ? {} : { attachments }) },
    ),
  /** Stops a question that is being answered, so the card can be asked again. */
  cancelQuestion: (questionId: string) =>
    post(
      `/questions/${encodeURIComponent(questionId)}/cancel`,
      questionResponseSchema,
      {},
    ),
  /**
   * Hands a question the snapshot could not answer to a run: the question is
   * recorded as a request, the run is started, and the row keeps the pointer.
   */
  escalateQuestion: (nodeId: string, questionId: string) =>
    post(
      `/nodes/${encodeURIComponent(nodeId)}/questions/${encodeURIComponent(questionId)}/escalate`,
      escalationResponseSchema,
      {},
    ),
  /**
   * The board's standing approvals. `live` is what takes part in a match;
   * `rules` includes the revoked ones, because a withdrawn permission is still
   * part of the record of what this board was allowed to do.
   */
  approvalRules: (boardId: string) =>
    request(
      `/boards/${encodeURIComponent(boardId)}/approval-rules`,
      approvalRulesResponseSchema,
    ),
  grantApprovalRule: (boardId: string, pattern: string) =>
    post(
      `/boards/${encodeURIComponent(boardId)}/approval-rules`,
      approvalRuleResponseSchema,
      { pattern },
    ),
  revokeApprovalRule: (boardId: string, pattern: string) =>
    post(
      `/boards/${encodeURIComponent(boardId)}/approval-rules/revoke`,
      approvalRuleResponseSchema,
      { pattern },
    ),
  startRun: (nodeId: string) =>
    post(`/nodes/${encodeURIComponent(nodeId)}/runs`, runResponseSchema, {}),
  /**
   * The engine's own answer to "can this node run". The screen renders this
   * verdict instead of re-deriving the resolution walk.
   */
  executorResolution: (nodeId: string) =>
    request(
      `/nodes/${encodeURIComponent(nodeId)}/executor-resolution`,
      resolutionResponseSchema,
    ),
  updateStage: (id: string, input: UpdateStageInput) =>
    request(`/stages/${encodeURIComponent(id)}`, stageNodeSchema, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  updateNode: (id: string, input: UpdateNodeInput) =>
    request(`/nodes/${encodeURIComponent(id)}`, workNodeSchema, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),
  createEdge: (input: CreateEdgeInput) => post("/edges", edgeSchema, input),
  deleteEdge: (id: string) =>
    request(`/edges/${encodeURIComponent(id)}`, deleteEdgeResponseSchema, {
      method: "DELETE",
    }),
  /**
   * Deletes a work node or a stage. A task with run history is archived
   * instead: runs are the audit trail and are never deleted.
   */
  deleteNode: (id: string, options: { archive?: boolean } = {}) =>
    request(
      `/nodes/${encodeURIComponent(id)}${options.archive === true ? "?archive=true" : ""}`,
      z.unknown(),
      { method: "DELETE" },
    ),
  /**
   * Removes a card for good: it leaves every view and cannot come back. Unlike
   * archiving, which is where finished work rests, this is for a card that should
   * never have existed.
   */
  purgeNode: (id: string) =>
    post(`/nodes/${encodeURIComponent(id)}/purge`, purgeNodeResponseSchema, {}),
  transitionNode: (id: string, input: TransitionInput) =>
    post(
      `/nodes/${encodeURIComponent(id)}/transitions`,
      transitionResultSchema,
      input,
    ),
  retryRun: (runId: number, input: RunRetryInput) =>
    post(
      `/runs/${encodeURIComponent(String(runId))}/retry`,
      runResponseSchema,
      input,
    ),
  sendRunCommand: (runId: number, input: RunCommandInput) =>
    post(
      `/runs/${encodeURIComponent(String(runId))}/commands`,
      runCommandResultSchema,
      input,
    ),
};
