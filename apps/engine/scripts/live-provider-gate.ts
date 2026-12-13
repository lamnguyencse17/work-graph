/**
 * The live provider gate: one real turn against a real CLI.
 *
 * Every adapter test in this repository drives a fake binary, which proves the parser
 * and says nothing about the installed provider. Phase 7's exit is conditioned on "the
 * capabilities the installed version actually proves", so this script spends one real
 * turn per platform and reports what came back:
 *
 *   pnpm --filter @work-graph/engine exec tsx scripts/live-provider-gate.ts --platform hermes
 *   pnpm --filter @work-graph/engine exec tsx scripts/live-provider-gate.ts --platform claude
 *
 * It writes a scratch database and workspace under the platform temp directory, seeds
 * a board, a stage, a profile, one work node and one queued run, then drives the
 * adapter directly. Nothing is billed twice: a failed assertion is reported, not
 * retried.
 *
 * It reads the operator's real profile for Hermes and the real `claude` binary, so it
 * is a gate an operator runs, not a test the suite runs.
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  boardIdSchema,
  columnSchema,
  providerProfileSchema,
  workNodeSchema,
  type Run,
  type RunProviderOutput,
  type WorkNode,
} from "@work-graph/contracts";
import { closeDatabase, openDatabase } from "../src/db/client";
import { stageNodeFromColumn } from "../src/graph/board-templates";
import { GraphRepository } from "../src/graph/repository";
import { createClaudeProviderFactory } from "../src/providers/claude/factory";
import { createHermesProviderFactory } from "../src/providers/hermes/factory";
import { RunRepository, type CreateRunInput } from "../src/runs/repository";
import type { RunProvider } from "../src/runtime/provider";

const NOW = "2026-12-02T00:00:00.000Z";

type Platform = "hermes" | "claude";

function platformsFromArgs(): Platform[] {
  const index = process.argv.indexOf("--platform");
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (value === "both") return ["hermes", "claude"];
  if (value !== "hermes" && value !== "claude") {
    throw new Error(
      "Pass --platform hermes, --platform claude, or --platform both.",
    );
  }
  return [value];
}

async function main(): Promise<void> {
  // `both` runs one platform after the other rather than in parallel: each spends a
  // real turn on a real account, and a failure should stop before the second one.
  for (const platform of platformsFromArgs()) {
    await runPlatform(platform);
  }
}

async function runPlatform(platform: Platform): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), `wg-live-${platform}-`));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });

  const database = openDatabase(join(root, "live.sqlite"));
  try {
    const graph = new GraphRepository(database);
    const runs = new RunRepository(database);

    graph.createBoard({
      id: boardIdSchema.parse("b_live"),
      name: `Live ${platform} gate`,
      goal: "Prove the installed provider answers one turn.",
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      allow_decompose: false,
      created_at: NOW,
      updated_at: NOW,
    });
    const stage = stageNodeFromColumn(
      columnSchema.parse({
        id: "s_live",
        board_id: "b_live",
        name: "Ready",
        description: "",
        guide_markdown: "Do the work.",
        order: 0,
        color_token: null,
        icon: null,
        workflow_state: "ready",
        policy: {},
        retry_policy: {},
        policy_version: 1,
      }),
      0,
      NOW,
    );
    graph.createStageNode(stage);

    const profile = providerProfileSchema.parse({
      id: "p_live",
      platform,
      name: `Live ${platform}`,
      models: [{ id: modelFor(platform) }],
      role_defaults: {
        worker: modelFor(platform),
        orchestrator: null,
        reviewer: null,
      },
      tool_permissions: {
        // A read is the cheapest thing that still proves the grant reaches the CLI.
        allowed_tools: platform === "claude" ? ["Read"] : [],
        denied_tools: [],
        filesystem_scope: "workspace",
        network_access: false,
      },
      effort: null,
      created_at: NOW,
      updated_at: NOW,
    });
    graph.createProviderProfile(profile);

    const node = graph.createWorkNode(
      workNodeSchema.parse({
        id: "n_live",
        board_id: "b_live",
        kind: "work",
        title: "Live gate turn",
        body: [
          "Answer in one short sentence.",
          "Do not read files, do not run commands, do not write anything.",
          "Reply with exactly: LIVE GATE OK",
        ].join(" "),
        workflow_state: "ready",
        stage_node_id: stage.id,
        executor_platform: platform,
        executor_profile_id: profile.id,
        retry_policy: {},
        priority: 0,
        created_at: NOW,
        updated_at: NOW,
      }),
    );

    const run = runs.createRun(runInput(platform, node));

    const provider = await buildProvider(
      platform,
      { graph, runs },
      run,
      node,
      root,
    );
    if (provider === null) {
      throw new Error(`The ${platform} factory declined a ${platform} run.`);
    }

    const summary = await drive(platform, provider, run, workspace);
    report(platform, summary);
  } finally {
    closeDatabase(database);
  }
}

function modelFor(platform: Platform): string {
  return platform === "claude"
    ? "claude-haiku-4-5-20251001"
    : "deepseek-v4.1-flash";
}

function runInput(platform: Platform, node: WorkNode): CreateRunInput {
  return {
    node_id: node.id,
    platform,
    model: modelFor(platform),
    executor_profile_id: "p_live",
    policy_version: 1,
    provider_session_id: null,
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
  };
}

async function buildProvider(
  platform: Platform,
  dependencies: { graph: GraphRepository; runs: RunRepository },
  run: Run,
  node: WorkNode,
  root: string,
): Promise<RunProvider | null> {
  if (platform === "hermes") {
    // The operator's own profile: the gate is about the installed version, not about
    // a profile this script invents.
    const factory = createHermesProviderFactory(dependencies, {
      binary: process.env.WORK_GRAPH_HERMES_BINARY ?? "hermes",
      profile: process.env.WORK_GRAPH_HERMES_PROFILE ?? "default",
      toolsets: process.env.WORK_GRAPH_HERMES_TOOLSETS ?? "file",
      maxTurns: 1,
      runBudgetSeconds: 300,
      rawRoot: join(root, "raw"),
    });
    return factory({ run, node });
  }

  const factory = createClaudeProviderFactory(dependencies, {
    binary: process.env.WORK_GRAPH_CLAUDE_BINARY ?? "claude",
    maxTurns: 1,
    maxBudgetUsd: null,
    runBudgetSeconds: 300,
    unattendedApprovals: false,
  });
  return factory({ run, node });
}

interface Summary {
  readonly deltas: number;
  readonly streamed: string;
  readonly messages: string[];
  readonly tools: string[];
  readonly session: string | null;
  readonly usage: unknown;
  readonly completion: unknown;
  readonly interactions: number;
}

async function drive(
  platform: Platform,
  provider: RunProvider,
  run: Run,
  workspace: string,
): Promise<Summary> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 300_000);
  let deltas = 0;
  const streamedParts: string[] = [];
  const messages: string[] = [];
  const tools: string[] = [];
  let session: string | null = null;
  let usage: unknown = null;
  let completion: unknown = null;
  let interactions = 0;

  try {
    const stream: AsyncIterable<RunProviderOutput> = provider.execute({
      run,
      workspacePath: workspace,
      signal: controller.signal,
    });
    for await (const output of stream) {
      if (process.env.LIVE_GATE_VERBOSE === "1") {
        // The gate is also the place a mismatch between the adapter's parser and the
        // installed CLI shows up, so what arrived is printed before it is judged.
        console.log(
          `  <- ${output.type} ${JSON.stringify(output.payload).slice(0, 200)}`,
        );
      }
      switch (output.type) {
        case "assistant.message.delta":
          deltas += 1;
          streamedParts.push(output.payload.text);
          break;
        case "assistant.message.completed":
          messages.push(output.payload.text);
          break;
        case "tool.started":
          tools.push(output.payload.tool_name);
          break;
        case "session":
          session = output.payload.session_id;
          break;
        case "usage.recorded":
          usage = output.payload;
          break;
        case "completion":
          completion = output.payload;
          break;
        case "interaction":
          interactions += 1;
          // The gate asks for nothing that needs an answer; a dialog here is a
          // capability the prompt did not request, so it is reported, not answered.
          break;
        default:
          break;
      }
    }
  } finally {
    clearTimeout(timer);
  }

  if (completion === null) {
    throw new Error(
      `${platform}: the stream ended without a completion record — ${deltas} deltas, ${messages.length} messages.`,
    );
  }
  const streamed = streamedParts.join("");
  if (messages.length === 0 && deltas === 0) {
    throw new Error(
      `${platform}: the provider completed without one token of answer text.`,
    );
  }
  return {
    deltas,
    streamed,
    messages,
    tools,
    session,
    usage,
    completion,
    interactions,
  };
}

function report(platform: Platform, summary: Summary): void {
  // A provider may answer as completed messages, as deltas, or both; what the gate
  // asks is that the installed CLI produced answer text at all.
  const text = (summary.messages.join("\n") || summary.streamed).trim();
  console.log(`\n== ${platform} live gate`);
  console.log(`completion: ${JSON.stringify(summary.completion)}`);
  console.log(`session: ${summary.session ?? "(none reported)"}`);
  console.log(`deltas: ${summary.deltas} (${summary.streamed.length} chars)`);
  console.log(
    `tools: ${summary.tools.length === 0 ? "(none)" : summary.tools.join(", ")}`,
  );
  console.log(`interactions: ${summary.interactions}`);
  console.log(
    `usage: ${summary.usage === null ? "(none reported)" : JSON.stringify(summary.usage)}`,
  );
  console.log(`answer: ${text.length > 240 ? `${text.slice(0, 240)}…` : text}`);
  console.log(`\nPASS: ${platform} answered one live turn.`);
}

main().catch((error) => {
  // The adapter's own classification is the useful part: it says which stage of the
  // turn failed and what the provider did, which a bare message discards.
  const detail =
    error !== null && typeof error === "object"
      ? JSON.stringify({
          name: (error as { constructor?: { name?: string } }).constructor
            ?.name,
          message: (error as { message?: string }).message,
          ...(error as Record<string, unknown>),
        })
      : String(error);
  console.error(`\nFAIL: ${detail}`);
  process.exitCode = 1;
});
