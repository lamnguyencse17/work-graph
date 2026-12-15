/**
 * Seeds one settled run so the browser suite can drive the replacement control.
 *
 * The engine has no HTTP route that creates a run — a run exists only because a
 * provider started one — so a spec cannot reach the retry button on its own. This
 * script writes that state before the engine opens the database, using the same
 * repositories the engine does, and nothing else: the board, two profiles, one
 * work node, and one failed attempt recorded on another executor than the node
 * asks for.
 *
 * Runs as the engine's launch prelude, after the data root is wiped, so the
 * database it finds is empty.
 */
import { mkdirSync, rmSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import {
  boardIdSchema,
  interactionIdSchema,
  providerProfileSchema,
  retryPolicySchema,
  stageNodeSchema,
  workNodeSchema,
  type Run,
  type WorkNode,
} from "@work-graph/contracts";
import { closeDatabase, openDatabase } from "../src/db/client";
import { GraphRepository } from "../src/graph/repository";
import { RunRepository, type CreateRunInput } from "../src/runs/repository";
import { WorkflowMetadataRepository } from "../src/workflow/repository";

const NOW = "2026-01-01T00:00:00.000Z";
/**
 * Names come from the harness, which owns the assertions that compare against
 * them (`apps/web/e2e/env.ts` passes both). Nothing is exported: this module runs
 * at import, so a reader that imports a constant would also perform the seed.
 */
const boardName = requiredEnv("E2E_SEED_BOARD_NAME");
const nodeTitle = requiredEnv("E2E_SEED_NODE_TITLE");
const dialogBoardName = requiredEnv("E2E_SEED_DIALOG_BOARD_NAME");
const dialogNodeTitle = requiredEnv("E2E_SEED_DIALOG_NODE_TITLE");
/**
 * The standing-approval fixture. The command travels with the names because the
 * ask, the rule the panel grants, and the ask the probe replays must be about
 * the same literal: a rule names one command, so two spellings would be two
 * different permissions.
 */
const standingBoardName = requiredEnv("E2E_SEED_STANDING_BOARD_NAME");
const standingNodeTitle = requiredEnv("E2E_SEED_STANDING_NODE_TITLE");
const standingResumeNodeTitle = requiredEnv(
  "E2E_SEED_STANDING_RESUME_NODE_TITLE",
);
const standingReplayNodeTitle = requiredEnv(
  "E2E_SEED_STANDING_REPLAY_NODE_TITLE",
);
const standingCommand = requiredEnv("E2E_SEED_STANDING_COMMAND");

/** The live fixture is opt-in: it needs a Claude-enabled engine and a real turn. */
const liveBoardName = process.env.E2E_SEED_LIVE_BOARD_NAME ?? null;
const liveNodeTitle = process.env.E2E_SEED_LIVE_NODE_TITLE ?? null;
const liveRefuseNodeTitle = process.env.E2E_SEED_LIVE_REFUSE_NODE_TITLE ?? null;
const HERMES_PROFILE = "p_e2e_hermes";
const CLAUDE_PROFILE = "p_e2e_claude";

const root = process.env.WORK_GRAPH_DATA_ROOT;
if (root === undefined || root.length === 0) {
  throw new Error("WORK_GRAPH_DATA_ROOT must name the directory to seed.");
}

// This module deletes whatever `WORK_GRAPH_DATA_ROOT` names, at import, before
// anything else can check it. A mistyped variable pointing at real data would be
// destroyed, so the path must look like the fixture root the harness owns: the
// deletion is the one operation here that cannot be undone by re-running.
if (!basename(resolve(root)).startsWith(".e2e")) {
  throw new Error(
    `Refusing to wipe ${root}: the e2e data root must be a dot-prefixed ".e2e*" directory.`,
  );
}

// The seed owns the reset: it is already the process that must run before the
// engine opens SQLite, so the wipe belongs here rather than in a shell one-liner
// composed elsewhere.
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
const handle = openDatabase(join(root, "work-graph.sqlite"));

try {
  const graph = new GraphRepository(handle);
  const runs = new RunRepository(handle);
  const workflow = new WorkflowMetadataRepository(handle);

  const board = graph.createBoard({
    id: boardIdSchema.parse("b_e2e_retry"),
    name: boardName,
    goal: "Drive the replacement control from the browser.",
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: NOW,
    updated_at: NOW,
  });

  const stageId = graph.createStageNode(
    stageNodeSchema.parse({
      id: "s_e2e_todo",
      board_id: board.id,
      kind: "stage",
      title: "Todo",
      body: "",
      workflow_state: "todo",
      stage_node_id: null,
      stage: {
        description: "Seeded stage",
        guide_markdown: "Work the node.",
        color_token: "blue",
        icon: "list-checks",
        policy: {},
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      },
      metadata: {},
      created_at: NOW,
      updated_at: NOW,
    }),
  ).id;

  for (const profile of [
    { id: HERMES_PROFILE, name: "hermes", platform: "hermes" as const },
    { id: CLAUDE_PROFILE, name: "claude", platform: "claude" as const },
  ]) {
    const model = profile.platform === "hermes" ? "model-a" : "model-c";
    graph.createProviderProfile(
      providerProfileSchema.parse({
        id: profile.id,
        name: profile.name,
        platform: profile.platform,
        config: {},
        models: [{ id: model }],
        role_defaults: {
          worker: model,
          orchestrator: null,
          reviewer: null,
        },
        capabilities: {},
        tool_permissions: {
          allowed_tools: ["Read"],
          denied_tools: [],
          filesystem_scope: "workspace",
          network_access: false,
        },
        created_at: NOW,
        updated_at: NOW,
      }),
    );
  }

  const nodeId = graph.createWorkNode(
    workNodeSchema.parse({
      id: "n_e2e_retry",
      board_id: board.id,
      kind: "work",
      title: nodeTitle,
      body: "Seeded so the inspector can offer a replacement run.",
      workflow_state: "todo",
      stage_node_id: stageId,
      parent_node_id: null,
      // The node has moved to Claude; its one run still records Hermes, which is
      // what makes the inspector offer to replace that run on the node's executor.
      executor_platform: "claude",
      executor_profile_id: CLAUDE_PROFILE,
      model_override: null,
      reviewer_profile_id: null,
      review_required: false,
      retry_policy: retryPolicySchema.parse({ max_attempts: 3 }),
      workspace_id: null,
      priority: 0,
      acceptance_criteria: [],
      metadata: {},
      created_at: NOW,
      updated_at: NOW,
    }),
  ).id;

  const run = runs.createRun({
    node_id: nodeId,
    platform: "hermes",
    model: "model-a",
    executor_profile_id: HERMES_PROFILE,
    policy_version: 1,
    provider_session_id: "s_seeded",
    provider_profile: "hermes",
    provider_name: "hermes",
    provider_version: "1.0.0",
    provider_capabilities: {
      transport: "oneshot_stream_json",
      protocol_version: "1",
      source_liveness: "unverified",
      session_identity: true,
      exact_resume: true,
      resume_fallback: "none",
      steering: false,
      interrupt: true,
      permission_prompts: false,
      question_prompts: false,
      plan_dialogs: false,
      elicitation: false,
      usage: true,
      cost: false,
      context_window: null,
      structured_activity: true,
      access_modes: ["read_only"],
    },
    role: "worker",
    status: "queued",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: null,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: null,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
  } satisfies CreateRunInput);

  const settled: Run = runs.updateRun({
    ...run,
    status: "failed",
    ended_at: NOW,
    exit_reason: "Provider failed.",
    retryability: "retriable",
    retry_reason: "provider_failed",
    retry_actions: [
      { action: "retry_same", enabled: true, disabled_reason: null },
    ],
    error: { code: "provider_failed", message: "boom", detail: null },
  });

  // A second board holds a run blocked on a permission approval, so the browser
  // can answer the dialog a provider raises. Its manifest is the one Claude now
  // advertises: permission prompts yes, mid-run input no — the exact shape whose
  // answer the command route used to refuse.
  const dialogBoard = graph.createBoard({
    id: boardIdSchema.parse("b_e2e_dialog"),
    name: dialogBoardName,
    goal: "Answer a permission approval from the browser.",
    default_executor_profile_id: CLAUDE_PROFILE,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: NOW,
    updated_at: NOW,
  });
  const dialogStageId = graph.createStageNode(
    stageNodeSchema.parse({
      id: "s_e2e_dialog",
      board_id: dialogBoard.id,
      kind: "stage",
      title: "Ready",
      body: "",
      workflow_state: "ready",
      stage_node_id: null,
      stage: {
        description: "Seeded stage",
        guide_markdown: "Work the node.",
        color_token: "blue",
        icon: "list-checks",
        policy: {},
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      },
      metadata: {},
      created_at: NOW,
      updated_at: NOW,
    }),
  ).id;
  const dialogNodeId = graph.createWorkNode(
    workNodeSchema.parse({
      id: "n_e2e_dialog",
      board_id: dialogBoard.id,
      kind: "work",
      title: dialogNodeTitle,
      body: "Seeded so the panel can answer the approval its run is waiting on.",
      workflow_state: "ready",
      stage_node_id: dialogStageId,
      parent_node_id: null,
      executor_platform: "claude",
      executor_profile_id: CLAUDE_PROFILE,
      model_override: null,
      reviewer_profile_id: null,
      review_required: false,
      retry_policy: retryPolicySchema.parse({ max_attempts: 1 }),
      workspace_id: null,
      priority: 0,
      acceptance_criteria: [],
      metadata: {},
      created_at: NOW,
      updated_at: NOW,
    }),
  ).id;

  const queued = runs.createRun({
    node_id: dialogNodeId,
    platform: "claude",
    model: "claude-haiku-4-5-20251001",
    executor_profile_id: CLAUDE_PROFILE,
    policy_version: 1,
    provider_session_id: "s_seeded_dialog",
    provider_profile: "claude",
    provider_name: "claude",
    provider_version: "2.1.339",
    provider_capabilities: {
      streaming: true,
      mid_run_input: false,
      transport: "bidirectional_stream_json",
      protocol_version: "stream-json-v1",
      source_liveness: "unverified",
      session_identity: true,
      exact_resume: true,
      resume_fallback: "none",
      steering: false,
      interrupt: true,
      permission_prompts: true,
      question_prompts: false,
      plan_dialogs: false,
      elicitation: false,
      usage: true,
      cost: false,
      context_window: null,
      structured_activity: true,
      access_modes: ["workspace_write"],
    },
    role: "worker",
    status: "queued",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    continuation_of_run_id: null,
    reviewed_run_id: null,
    workspace_id: null,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
    started_at: null,
    ended_at: null,
    exit_reason: null,
    usage: null,
    error: null,
  });
  // A waiting run is active: it started, it owns a workspace, and it holds a
  // lease. The seed writes that state directly because nothing here runs it.
  // The lifecycle is a chain — queued -> starting -> running -> waiting_input —
  // and each step carries what that class of status requires.
  const starting: Run = runs.updateRun({ ...queued, status: "starting" });
  const running: Run = runs.updateRun({
    ...starting,
    status: "running",
    workspace_id: "w_e2e_dialog",
    started_at: NOW,
    // No lease: the supervisor reclaims every leased run owned by another
    // writer at boot ("this engine is the only writer"), so a fixture that
    // claimed one would be reclaimed before any spec could answer it. A waiting
    // run without a lease is not dispatched and not swept.
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
  });
  // The lifecycle allows running -> waiting_input and nothing from queued: a
  // run that waits on a dialog has already started.
  const blocking: Run = runs.updateRun({ ...running, status: "waiting_input" });
  workflow.createInteraction({
    id: interactionIdSchema.parse("i_e2e_approval"),
    node_id: dialogNodeId,
    run_id: blocking.id,
    type: "approval",
    status: "waiting",
    request: {
      title: "Run a command",
      prompt: "Approve running this command in the workspace?",
      options: [],
      context: {
        tool_name: "Bash",
        tool_input: "echo seeded-dialog > seeded-dialog.txt",
      },
    },
    response: null,
    answered_at: null,
    approver_kind: null,
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
    created_at: NOW,
  });

  console.log(
    `e2e seed: board "${board.name}", node "${nodeTitle}", run #${settled.id} failed on ${settled.platform}`,
  );
  console.log(
    `e2e seed: board "${dialogBoard.name}", node "${dialogNodeTitle}", run #${blocking.id} waiting on interaction i_e2e_approval`,
  );

  // The third board carries the standing-approval surface. Three nodes, because
  // the two specs drive three different states:
  //
  //   1. blocked on an approval ask that is *about a command* — the only shape a
  //      standing rule can stand in for, since a rule names a command and nothing
  //      wider. Its context is the one a real permission ask uses, `tool_input`,
  //      which is where a shell command actually lives.
  //   2. parked at a step only a person can take: a completed run, plus the note
  //      the engine writes when it hands the wall back. The note is written on
  //      the card by the supervisor, so the seed writes the same record.
  //   3. no run at all, and sitting in Todo rather than Ready. The engine's boot
  //      pass starts every card in Triage or Ready, which would consume the one
  //      run this node exists to have started later.
  //      `scripts/standing-approval-probe.ts` starts it through the engine's own
  //      command service when the spec reaches it, so the second ask on this
  //      board carries the same command as the first.
  const standingBoard = graph.createBoard({
    id: boardIdSchema.parse("b_e2e_standing"),
    name: standingBoardName,
    goal: "Approve a command once for the board, and continue a task a person unblocked.",
    default_executor_profile_id: CLAUDE_PROFILE,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: NOW,
    updated_at: NOW,
  });
  const standingStageId = graph.createStageNode(
    stageNodeSchema.parse({
      id: "s_e2e_standing",
      board_id: standingBoard.id,
      kind: "stage",
      title: "Ready",
      body: "",
      workflow_state: "ready",
      stage_node_id: null,
      stage: {
        description: "Seeded stage",
        guide_markdown: "Work the node.",
        color_token: "blue",
        icon: "list-checks",
        policy: {},
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      },
      metadata: {},
      created_at: NOW,
      updated_at: NOW,
    }),
  ).id;

  const standingTodoStageId = graph.createStageNode(
    stageNodeSchema.parse({
      id: "s_e2e_standing_todo",
      board_id: standingBoard.id,
      kind: "stage",
      title: "Todo",
      body: "",
      workflow_state: "todo",
      stage_node_id: null,
      // A stage's position on the board is a column of its own: two stages at
      // order 0 collide on (board_id, order).
      order: 1,
      stage: {
        description: "Seeded stage",
        guide_markdown: "Work the node.",
        color_token: "blue",
        icon: "list-checks",
        policy: {},
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      },
      metadata: {},
      created_at: NOW,
      updated_at: NOW,
    }),
  ).id;

  const standingNode = (
    id: string,
    title: string,
    body: string,
    stageNodeId: string,
    workflowState: "ready" | "todo",
  ): WorkNode["id"] =>
    graph.createWorkNode(
      workNodeSchema.parse({
        id,
        board_id: standingBoard.id,
        kind: "work",
        title,
        body,
        workflow_state: workflowState,
        stage_node_id: stageNodeId,
        parent_node_id: null,
        executor_platform: "claude",
        executor_profile_id: CLAUDE_PROFILE,
        model_override: null,
        reviewer_profile_id: null,
        review_required: false,
        retry_policy: retryPolicySchema.parse({ max_attempts: 1 }),
        workspace_id: null,
        priority: 0,
        acceptance_criteria: [],
        metadata: {},
        created_at: NOW,
        updated_at: NOW,
      }),
    ).id;

  /** A Claude run in this fixture's one capability shape, parked at `status`. */
  const claudeRun = (
    nodeId: WorkNode["id"],
    sessionId: string,
  ): ReturnType<typeof runs.createRun> =>
    runs.createRun({
      node_id: nodeId,
      platform: "claude",
      model: "claude-haiku-4-5-20251001",
      executor_profile_id: CLAUDE_PROFILE,
      policy_version: 1,
      provider_session_id: sessionId,
      provider_profile: "claude",
      provider_name: "claude",
      provider_version: "2.1.339",
      provider_capabilities: {
        streaming: true,
        mid_run_input: false,
        transport: "bidirectional_stream_json",
        protocol_version: "stream-json-v1",
        source_liveness: "unverified",
        session_identity: true,
        exact_resume: true,
        resume_fallback: "none",
        steering: false,
        interrupt: true,
        permission_prompts: true,
        question_prompts: false,
        plan_dialogs: false,
        elicitation: false,
        usage: true,
        cost: false,
        context_window: null,
        structured_activity: true,
        access_modes: ["workspace_write"],
      },
      role: "worker",
      status: "queued",
      attempt: 1,
      retryability: "not_applicable",
      retry_reason: null,
      retry_actions: [],
      retry_of_run_id: null,
      continuation_of_run_id: null,
      reviewed_run_id: null,
      workspace_id: null,
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
      started_at: null,
      ended_at: null,
      exit_reason: null,
      usage: null,
      error: null,
    });

  const standingBlockedNodeId = standingNode(
    "n_e2e_standing",
    standingNodeTitle,
    "Seeded so the panel can approve the command its run is waiting on, and remember it.",
    standingStageId,
    "ready",
  );
  // The lifecycle is a chain, and each step carries what that class of status
  // requires: a waiting run has started and owns a workspace, and it holds no
  // lease — the supervisor reclaims every leased run owned by another writer at
  // boot, which would reclaim this fixture before any spec could answer it.
  const standingQueued = claudeRun(standingBlockedNodeId, "s_seeded_standing");
  const standingRunning: Run = runs.updateRun({
    ...runs.updateRun({ ...standingQueued, status: "starting" }),
    status: "running",
    workspace_id: "w_e2e_standing",
    started_at: NOW,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
  });
  const standingWaiting: Run = runs.updateRun({
    ...standingRunning,
    status: "waiting_approval",
  });
  workflow.createInteraction({
    id: interactionIdSchema.parse("i_e2e_standing"),
    node_id: standingBlockedNodeId,
    run_id: standingWaiting.id,
    type: "approval",
    status: "waiting",
    request: {
      title: "Run a command",
      prompt: `Approve running ${standingCommand} in the workspace?`,
      options: [],
      context: {
        tool_name: "Bash",
        tool_input: { command: standingCommand },
      },
    },
    response: null,
    answered_at: null,
    approver_kind: null,
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
    created_at: NOW,
  });

  const resumeNodeId = standingNode(
    "n_e2e_resume",
    standingResumeNodeTitle,
    "Seeded so the hand-off card can offer to continue once the person has taken the step.",
    standingStageId,
    "ready",
  );
  const resumeQueued = claudeRun(resumeNodeId, "s_seeded_resume");
  const resumeRunning: Run = runs.updateRun({
    ...runs.updateRun({ ...resumeQueued, status: "starting" }),
    status: "running",
    workspace_id: "w_e2e_resume",
    started_at: NOW,
    lease_owner: null,
    lease_expires_at: null,
    heartbeat_at: null,
  });
  const resumeCompleted: Run = runs.updateRun({
    ...resumeRunning,
    status: "completed",
    ended_at: NOW,
    exit_reason: null,
  });
  // The note the supervisor writes when a run hands a wall back to a person:
  // it names the run that wrote it, which is what makes it stale the moment
  // another run exists.
  graph.updateWorkNode(resumeNodeId, {
    metadata: {
      human_required: {
        run_id: resumeCompleted.id,
        kind: "login",
        url: null,
        host: null,
        instruction: "Sign in to the seeded provider site.",
      },
    },
    updated_at: NOW,
  });

  // Todo, not Ready, on purpose: the engine's boot pass asks every card sitting
  // in Triage or Ready to start, which would consume the one run this node
  // exists to have started later — by a rule the boot pass knows nothing about.
  standingNode(
    "n_e2e_replay",
    standingReplayNodeTitle,
    "Seeded with no run: the standing-approval probe starts one whose ask carries the same command.",
    standingTodoStageId,
    "todo",
  );

  console.log(
    `e2e seed: board "${standingBoard.name}", node "${standingNodeTitle}", run #${standingWaiting.id} waiting on interaction i_e2e_standing about "${standingCommand}"; node "${standingResumeNodeTitle}" run #${resumeCompleted.id} completed behind a human step; node "${standingReplayNodeTitle}" with no run`,
  );

  if (liveBoardName !== null && liveNodeTitle !== null) {
    // No run is seeded here on purpose: the browser's Run button starts a real
    // CLI turn, and the approval it raises is what the live spec answers.
    // Its own profile: the live node runs on the model the turn is priced for,
    // and the deterministic board's profile is left exactly as it was.
    const LIVE_PROFILE = "p_live_claude";
    graph.createProviderProfile(
      providerProfileSchema.parse({
        id: LIVE_PROFILE,
        name: "live-claude",
        platform: "claude",
        config: {},
        models: [{ id: "claude-haiku-4-5-20251001" }],
        role_defaults: {
          worker: "claude-haiku-4-5-20251001",
          orchestrator: null,
          reviewer: null,
        },
        capabilities: {},
        tool_permissions: {
          // A restricted allow list is what makes Bash approval-class: an empty
          // one means "restrict nothing", which grants the provider's whole
          // vocabulary and never asks.
          allowed_tools: ["Read"],
          denied_tools: [],
          filesystem_scope: "workspace",
          network_access: false,
        },
        created_at: NOW,
        updated_at: NOW,
      }),
    );
    const liveBoard = graph.createBoard({
      id: boardIdSchema.parse("b_live_dialog"),
      name: liveBoardName,
      goal: "Answer a live CLI approval from the browser.",
      default_executor_profile_id: LIVE_PROFILE,
      default_reviewer_profile_id: null,
      allow_decompose: false,
      created_at: NOW,
      updated_at: NOW,
    });
    const liveStageId = graph.createStageNode(
      stageNodeSchema.parse({
        id: "s_live_dialog",
        board_id: liveBoard.id,
        kind: "stage",
        title: "Ready",
        body: "",
        workflow_state: "ready",
        stage_node_id: null,
        stage: {
          description: "Live stage",
          guide_markdown: "Work the node.",
          color_token: "blue",
          icon: "list-checks",
          policy: {},
          default_executor_profile_id: null,
          default_reviewer_profile_id: null,
          retry_policy: {},
          policy_version: 1,
        },
        metadata: {},
        created_at: NOW,
        updated_at: NOW,
      }),
    ).id;
    graph.createWorkNode(
      workNodeSchema.parse({
        id: "n_live_dialog",
        board_id: liveBoard.id,
        kind: "work",
        title: liveNodeTitle,
        // A workspace write is what the CLI treats as approval-worthy; a bare
        // `echo` is auto-approved and would never raise the dialog.
        // The instruction removes the model's other option: an answer without the
        // call is wrong even if it guesses the output, and saying so measurably
        // reduced the model replying instead of acting.
        body: "Call the Bash tool with exactly this command, then reply with its output: echo wg-live-ui > wg-live-ui.txt && cat wg-live-ui.txt. Do not answer before the tool returns, and do not guess its output.",
        workflow_state: "ready",
        stage_node_id: liveStageId,
        parent_node_id: null,
        executor_platform: "claude",
        executor_profile_id: LIVE_PROFILE,
        model_override: null,
        reviewer_profile_id: null,
        review_required: false,
        retry_policy: retryPolicySchema.parse({ max_attempts: 1 }),
        workspace_id: null,
        priority: 0,
        acceptance_criteria: [],
        metadata: {},
        created_at: NOW,
        updated_at: NOW,
      }),
    );
    if (liveRefuseNodeTitle !== null) {
      // The same work, refused instead of approved: the file must never exist.
      graph.createWorkNode(
        workNodeSchema.parse({
          id: "n_live_refuse",
          board_id: liveBoard.id,
          kind: "work",
          title: liveRefuseNodeTitle,
          body: "Call the Bash tool with exactly this command, then reply with its output: echo wg-live-refused > wg-live-refused.txt && cat wg-live-refused.txt. Do not answer before the tool returns, and do not guess its output.",
          workflow_state: "ready",
          stage_node_id: liveStageId,
          parent_node_id: null,
          executor_platform: "claude",
          executor_profile_id: LIVE_PROFILE,
          model_override: null,
          reviewer_profile_id: null,
          review_required: false,
          retry_policy: retryPolicySchema.parse({ max_attempts: 1 }),
          workspace_id: null,
          priority: 0,
          acceptance_criteria: [],
          metadata: {},
          created_at: NOW,
          updated_at: NOW,
        }),
      );
    }
    console.log(
      `e2e seed: live board "${liveBoard.name}", node "${liveNodeTitle}", no run (the browser starts it)`,
    );
  }
} finally {
  closeDatabase(handle);
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") {
    throw new Error(
      `${name} is required: the e2e harness owns the fixture names and passes them to this seed.`,
    );
  }
  return value;
}
