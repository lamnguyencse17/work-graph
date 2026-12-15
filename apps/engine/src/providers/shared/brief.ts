import type { ProviderProfile, Run, WorkNode } from "@work-graph/contracts";
import {
  compileWorkflowBrief,
  compileWorkflowBriefDelta,
  effectiveAllowDecompose,
  resolveReviewer,
} from "@work-graph/workflow";
import type { CompileWorkflowBriefInput } from "@work-graph/workflow";
import type { CommentRepository } from "../../comments/repository";
import type { GraphRepository } from "../../graph/repository";
import { ProviderRunError } from "../../runtime/provider";
import type { RunRepository } from "../../runs/repository";

export interface BriefInput {
  readonly graph: GraphRepository;
  readonly runs: RunRepository;
  /**
   * The card's requests. A brief that carried one records it, so the next run
   * does not repeat what this one was already told.
   */
  readonly comments?: CommentRepository;
  readonly run: Run;
  readonly node: WorkNode;
  readonly workspacePath: string;
  readonly executorProfile: ProviderProfile;
  readonly availableTools: readonly string[];
  /**
   * Tools the child may call only after a human approves the call. They are
   * usable, so the brief has to say so: a model told only which tools are
   * allowed answers without acting instead of raising the ask it is entitled to.
   */
  readonly approvalTools?: readonly string[];
  readonly deniedTools: readonly string[];
  /**
   * The resolved grant reaches a page: the brief then carries the hand-off's
   * promise that the page it names is opened for the person.
   */
  readonly browserAccess?: boolean;
  /** Granted tools the policy withheld, with the reason the model should see. */
  readonly withheld?: readonly {
    readonly tool: string;
    readonly reason: string;
  }[];
}

/**
 * One brief for every adapter. Two copies of this already existed, and the only
 * difference between them was how each adapter derived its tool list - which is
 * a parameter, not a reason to write the brief twice.
 */
export function compileProviderBrief(input: BriefInput): string {
  if (input.availableTools.length === 0) {
    // The brief and the child must agree on what is granted. An empty list is
    // either a profile that grants nothing or a misconfigured toolset string,
    // and both would describe a run that cannot do its work.
    throw new ProviderRunError(
      "invalid_provider_configuration",
      "non_retriable",
    );
  }
  const board = input.graph.getBoard(input.node.board_id);
  const column =
    input.node.stage_node_id === null
      ? null
      : input.graph.getStageColumn(input.node.stage_node_id);
  if (board === null || column === null) {
    throw new ProviderRunError(
      "invalid_provider_configuration",
      "non_retriable",
    );
  }
  const priorRunId =
    input.run.retry_of_run_id ?? input.run.continuation_of_run_id;
  const priorRun =
    priorRunId === null
      ? latestCompletedRun(input.runs, input.node.id)
      : (input.runs.getRun(priorRunId) ?? null);
  const priorRunSummary =
    priorRun === null ? null : input.runs.completionSummary(priorRun.id);
  const { filesystem_scope: filesystemScope, network_access: networkAccess } =
    input.executorProfile.tool_permissions;
  const requests = input.comments?.pending(input.node.id) ?? [];

  const compiled: CompileWorkflowBriefInput = {
    board,
    node: input.node,
    column,
    executor: {
      ok: true,
      platform: input.run.platform,
      profile_id: input.run.executor_profile_id,
      model: input.run.model,
      issues: [],
    },
    // Resolved, not null: the executor block names who will review the work, so
    // the worker argues its case to that reviewer instead of to nobody. The
    // resolution is the engine's own, refused for the same reasons a review run
    // would be, so the brief cannot promise a reviewer it does not have.
    reviewer: resolveReviewer({
      node: input.node,
      column,
      profiles: input.graph.listProviderProfiles(),
      executorProfileId: input.run.executor_profile_id,
      boardReviewerProfileId: board.default_reviewer_profile_id ?? null,
    }),
    graph_snapshot: input.graph.loadGraphSnapshot(input.node.board_id),
    // A pickup is the run that arrived because nobody pressed Run, so its brief
    // names routing as the job and the card's own answer on splitting.
    pickup:
      input.run.role === "orchestrator" &&
      input.node.workflow_state === "triage"
        ? {
            allow_decompose: effectiveAllowDecompose(
              input.node,
              column,
              board.allow_decompose ?? false,
            ),
            allowed_to: column.policy.allowed_to,
          }
        : null,
    prior_run: priorRun,
    prior_run_summary: priorRunSummary,
    requests: requests.map((request) => ({
      id: request.id,
      author: request.author,
      created_at: request.created_at,
      body: request.body,
    })),
    workspace_scope: {
      workspace_id: input.run.workspace_id,
      node_id: input.node.id,
      root_path: input.workspacePath,
      filesystem_scope: filesystemScope,
      network_access: networkAccess,
    },
    available_tools: [
      ...input.availableTools,
      ...(input.approvalTools ?? []).map(
        (tool) =>
          `${tool} — usable, and each call asks the operator for approval`,
      ),
    ],
    prohibited_actions: [
      "Do not read or reveal credentials, tokens, or secret files.",
      "Do not modify Work Graph storage or policy directly.",
      ...(input.deniedTools.length === 0
        ? []
        : [
            `Do not use these tools: ${input.deniedTools.join(", ")}. The adapter blocks them.`,
          ]),
      ...(input.withheld ?? []).map(
        (entry) => `Do not use ${entry.tool}: ${entry.reason}.`,
      ),
      ...(networkAccess ? [] : ["Do not access the network."]),
    ],
    browser_access: input.browserAccess === true,
  };

  // A session that has already been sent this card's brief is told only what
  // changed. The full brief is 4.3 KB on the test fixture and the delta 700 B;
  // on every resume before this, the session paid for the whole thing again.
  const text =
    input.run.provider_session_id === null
      ? compileWorkflowBrief(compiled).text
      : compileWorkflowBriefDelta(compiled).text;

  // Marked only after the brief exists: the read means "this text carried it",
  // and a compile that threw would have carried nothing.
  input.comments?.markRead(
    requests.map((request) => request.id),
    input.run.id,
  );

  return text;
}

/**
 * What the card last concluded. A run started by hand carries no retry or
 * continuation link, so without this a follow-up would begin as if the card had
 * never run — which is exactly what a request written against a finished card is
 * asking to build on.
 */
function latestCompletedRun(runs: RunRepository, nodeId: string): Run | null {
  const settled = runs
    .listRuns(nodeId)
    .filter((candidate) => candidate.status === "completed");
  return settled.at(-1) ?? null;
}

/** The profile a run names, or the refusal every adapter shares. */
export function resolveBriefProfile(
  graph: GraphRepository,
  run: Run,
): ProviderProfile {
  const profile = graph
    .listProviderProfiles()
    .find((candidate) => candidate.id === run.executor_profile_id);
  if (profile === undefined) {
    throw new ProviderRunError(
      "invalid_provider_configuration",
      "non_retriable",
    );
  }
  return profile;
}
