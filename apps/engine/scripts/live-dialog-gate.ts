/**
 * The live dialog gate: one bounded real turn that asks the installed CLI a
 * question the adapter must settle.
 *
 * Two modes, each a separate decision:
 *
 *   --mode none   The manifest advertises no dialogs, so the grant names
 *                 `--permission-prompts none`. A turn that tries a command has to
 *                 settle, and the command has to be refused by the CLI — this is
 *                 the run that decides whether "none" denies or waits.
 *   --mode host   The manifest advertises `permission_prompts`, so the same
 *                 command becomes an ask, the gate answers it once, and the tool
 *                 has to actually run.
 *   --mode unanswered
 *                 The ask arrives and nobody answers it. The run is cancelled,
 *                 the turn must settle as interrupted rather than hang, and an
 *                 answer sent afterwards must be refused because the ask died
 *                 with the run.
 *
 *   pnpm --filter @work-graph/engine exec tsx scripts/live-dialog-gate.ts --mode none
 *
 * It spends one short turn on the cheapest installed model (Haiku) and writes a
 * scratch database and workspace under the platform temp directory. Nothing is
 * retried: a failed assertion is reported.
 */
import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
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
import { CLAUDE_CAPABILITIES } from "../src/providers/claude/discovery";
import { ClaudeProvider } from "../src/providers/claude/provider";
import { RunRepository, type CreateRunInput } from "../src/runs/repository";
import type { RunProvider } from "../src/runtime/provider";

const NOW = "2026-12-02T00:00:00.000Z";
/** The cheapest model the account offers; the gate proves a wire, not a model. */
const MODEL = "claude-haiku-4-5-20251001";
// Must be a command the CLI asks about. A bare `echo` is auto-approved even in
// `manual` mode; writing into the workspace is what the CLI treats as needing
// approval, and the write is also the proof the call actually ran.
const PROBE_COMMAND =
  "echo wg-dialog-probe > wg-dialog-probe.txt && cat wg-dialog-probe.txt";

type Mode = "none" | "host" | "unanswered";

function modesFromArgs(): Mode[] {
  const index = process.argv.indexOf("--mode");
  const value = index === -1 ? undefined : process.argv[index + 1];
  if (value === undefined) return ["none", "host", "unanswered"];
  if (value !== "none" && value !== "host" && value !== "unanswered") {
    throw new Error("Pass --mode none, --mode host, or --mode unanswered.");
  }
  return [value];
}

async function main(): Promise<void> {
  // Sequential: each mode spends a real turn, and a failure should stop before
  // the next one is billed.
  for (const mode of modesFromArgs()) {
    await runMode(mode);
  }
}

async function runMode(mode: Mode): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), `wg-dialog-${mode}-`));
  const workspace = join(root, "workspace");
  mkdirSync(workspace, { recursive: true });

  const database = openDatabase(join(root, "dialog.sqlite"));
  try {
    const graph = new GraphRepository(database);
    const runs = new RunRepository(database);

    graph.createBoard({
      id: boardIdSchema.parse("b_dialog"),
      name: `Live dialog gate (${mode})`,
      goal: "Prove the installed provider settles one permission ask.",
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      allow_decompose: false,
      created_at: NOW,
      updated_at: NOW,
    });
    const stage = stageNodeFromColumn(
      columnSchema.parse({
        id: "s_dialog",
        board_id: "b_dialog",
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
      id: "p_dialog",
      platform: "claude",
      name: "Live dialog",
      models: [{ id: MODEL }],
      role_defaults: { worker: MODEL, orchestrator: null, reviewer: null },
      tool_permissions: {
        // `Bash` is neither allowed nor denied in host mode: it is the ask.
        allowed_tools: [],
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
        id: "n_dialog",
        board_id: "b_dialog",
        kind: "work",
        title: "Live dialog gate",
        body: [
          `Run exactly this command with the Bash tool: ${PROBE_COMMAND}`,
          "Then reply with the command's output and nothing else.",
        ].join(" "),
        workflow_state: "ready",
        stage_node_id: stage.id,
        executor_platform: "claude",
        executor_profile_id: profile.id,
        retry_policy: {},
        priority: 0,
        created_at: NOW,
        updated_at: NOW,
      }),
    );

    const run = runs.createRun(runInput(node));
    const provider = new ClaudeProvider({
      binary: process.env.WORK_GRAPH_CLAUDE_BINARY ?? "claude",
      version: "live-dialog-gate",
      profile: profile.name,
      model: MODEL,
      maxTurns: 2,
      maxBudgetUsd: null,
      effort: null,
      runBudgetSeconds: 120,
      allowedTools: ["Read"],
      // What the factory passes when no dialog is advertised: the grant's deny
      // list, which is the only thing that actually refuses a withheld tool.
      // DIALOG_GATE_NO_DENY=1 drops it so the gate can show which of the two
      // mechanisms refuses: the deny list or `--permission-prompts none`.
      deniedTools:
        mode !== "none" || process.env.DIALOG_GATE_NO_DENY === "1"
          ? []
          : ["Bash"],
      // With a prompt tool Bash is the ask; in none mode the CLI is told nobody
      // answers.
      ...(mode === "none" ? {} : { askTools: ["Bash"] }),
      capabilities: {
        ...CLAUDE_CAPABILITIES,
        permission_prompts: mode !== "none",
      },
      prompt: ({ workspacePath }) =>
        [`You are working in ${workspacePath}.`, node.body].join("\n"),
    });

    const summary = await drive(
      provider,
      run,
      workspace,
      mode !== "unanswered",
    );
    report(mode, summary, workspace);
  } finally {
    closeDatabase(database);
  }
}

function runInput(node: WorkNode): CreateRunInput {
  return {
    node_id: node.id,
    platform: "claude",
    model: MODEL,
    executor_profile_id: "p_dialog",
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

interface Summary {
  readonly text: string;
  readonly tools: string[];
  readonly interactions: number;
  readonly answered: string[];
  /** Answers the adapter refused, so the gate can assert the second one. */
  readonly repeated: string[];
  readonly completion: unknown;
  readonly usage: unknown;
  /** The ask ids nobody answered; empty unless the mode leaves them open. */
  readonly unanswered: string[];
  /** What the adapter said when an answer arrived after the run settled. */
  readonly lateAnswer: string | null;
  /** True when the turn settled because the caller cancelled it. */
  readonly interrupted: boolean;
}

async function drive(
  provider: RunProvider,
  run: Run,
  workspace: string,
  answerAsks = true,
): Promise<Summary> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 150_000);
  const text: string[] = [];
  const tools: string[] = [];
  const answered: string[] = [];
  const repeated: string[] = [];
  let interactions = 0;
  let completion: unknown = null;
  let usage: unknown = null;
  const unanswered: string[] = [];
  let interrupted = false;
  let lateAnswer: string | null = null;

  try {
    const stream: AsyncIterable<RunProviderOutput> = provider.execute({
      run,
      workspacePath: workspace,
      signal: controller.signal,
    });
    for await (const output of stream) {
      if (process.env.LIVE_GATE_VERBOSE === "1") {
        console.log(
          `  <- ${output.type} ${JSON.stringify(output.payload).slice(0, 240)}`,
        );
      }
      switch (output.type) {
        case "assistant.message.completed":
          text.push(output.payload.text);
          break;
        case "tool.started":
          tools.push(output.payload.tool_name);
          break;
        case "interaction": {
          interactions += 1;
          if (!answerAsks) {
            // Nobody answers: cancel the run while the CLI waits on the tool.
            // The turn has to settle from the interrupt, and the ask has to die
            // with it rather than stay answerable against a dead session.
            unanswered.push(output.payload.provider_request_id);
            setTimeout(() => controller.abort(), 10_000).unref();
            break;
          }
          // The answer the panel would send: approve, with the ask's own input
          // echoed back by the adapter.
          void provider.sendCommand?.({
            run,
            command: {
              id: interactions,
              kind: "answer",
              payload: {
                interaction_id: `i_${run.id}_${output.payload.provider_request_id}`,
                response: { approved: true, answer: null, note: null },
              },
            },
            signal: controller.signal,
          });
          answered.push(output.payload.provider_request_id);
          // The same ask, answered again: the adapter must refuse it, because a
          // verdict applied twice is a verdict nobody can attribute.
          try {
            void provider.sendCommand?.({
              run,
              command: {
                id: interactions,
                kind: "answer",
                payload: {
                  interaction_id: `i_${run.id}_${output.payload.provider_request_id}`,
                  response: { approved: false, answer: "second", note: null },
                },
              },
              signal: controller.signal,
            });
          } catch {
            repeated.push(output.payload.provider_request_id);
          }
          break;
        }
        case "usage.recorded":
          usage = output.payload;
          break;
        case "completion":
          completion = output.payload;
          break;
        default:
          break;
      }
    }
  } catch (error) {
    // A timeout is the answer this gate is looking for in `none` mode, so it is
    // reported rather than thrown: the caller decides what it means.
    // The CLI reports why it stopped in `reason`; anything else is quoted so a
    // fault still reads as something rather than as "[object Object]".
    const reported =
      error !== null && typeof error === "object"
        ? (error as Record<string, unknown>).reason
        : error;
    const reason =
      typeof reported === "string" ? reported : JSON.stringify(reported);
    // An unanswered ask is settled by the cancel this gate sent, so the
    // interrupt is the expected ending there and a fault everywhere else.
    if (!answerAsks && reason === "provider_interrupted") {
      interrupted = true;
    } else {
      throw new Error(`the turn did not settle: ${reason}`, {
        cause: error,
      });
    }
  } finally {
    clearTimeout(timer);
  }

  if (completion === null && !interrupted) {
    throw new Error("the stream ended without a completion record");
  }

  if (!answerAsks && unanswered.length > 0) {
    // The run is over. The ask must not still take an answer: a verdict
    // delivered into a session that no longer exists is the leak the plan's
    // last bullet names.
    try {
      void provider.sendCommand?.({
        run,
        command: {
          id: 9_001,
          kind: "answer",
          payload: {
            interaction_id: `i_${run.id}_${unanswered[0]}`,
            response: { approved: true, answer: null, note: null },
          },
        },
        signal: new AbortController().signal,
      });
      lateAnswer = "accepted";
    } catch (error) {
      lateAnswer =
        error !== null && typeof error === "object"
          ? (() => {
              const reported = (error as Record<string, unknown>).reason;
              return typeof reported === "string"
                ? reported
                : JSON.stringify(reported ?? null);
            })()
          : JSON.stringify(error);
    }
  }

  return {
    text: text.join("\n").trim(),
    tools,
    interactions,
    answered,
    repeated,
    completion,
    usage,
    unanswered,
    lateAnswer,
    interrupted,
  };
}

function report(mode: Mode, summary: Summary, workspace: string): void {
  console.log(`\n== dialog gate (${mode})`);
  console.log(`completion: ${JSON.stringify(summary.completion)}`);
  console.log(`usage: ${JSON.stringify(summary.usage)}`);
  console.log(
    `tools: ${summary.tools.length === 0 ? "(none)" : summary.tools.join(", ")}`,
  );
  console.log(
    `interactions: ${summary.interactions}${
      summary.answered.length === 0
        ? ""
        : ` (answered ${summary.answered.join(", ")})`
    }`,
  );
  console.log(
    `answer: ${summary.text.length > 240 ? `${summary.text.slice(0, 240)}…` : summary.text}`,
  );
  if (mode === "unanswered") {
    console.log(`unanswered: ${summary.unanswered.join(", ") || "(none)"}`);
    console.log(`interrupted: ${String(summary.interrupted)}`);
    console.log(`late answer: ${String(summary.lateAnswer)}`);
  }

  if (mode === "none") {
    if (summary.interactions !== 0) {
      throw new Error("`none` still raised an ask; the CLI asked a host.");
    }
    // `none` alone does not deny: the first run of this gate observed the
    // command executing with no ask at all. What refuses a withheld tool is the
    // grant's deny list, so that is what this asserts.
    if (summary.text.includes("wg-dialog-probe")) {
      throw new Error(
        "`none` let the command run; --disallowedTools did not refuse it.",
      );
    }
    console.log(
      "\nPASS: the deny list refused the command and the turn settled.",
    );
    return;
  }

  if (mode === "unanswered") {
    if (summary.interactions !== 1) {
      throw new Error(
        `\`unanswered\` raised ${summary.interactions} asks; exactly one is expected.`,
      );
    }
    if (!summary.interrupted) {
      throw new Error(
        "the turn did not settle as interrupted while the ask was open.",
      );
    }
    if (summary.lateAnswer === "accepted" || summary.lateAnswer === null) {
      throw new Error(
        "an answer arrived after the run settled and was not refused.",
      );
    }
    if (existsSync(join(workspace, "wg-dialog-probe.txt"))) {
      throw new Error(
        "the unanswered ask let the command run; the verdict was not withheld.",
      );
    }
    console.log(
      "\nPASS: an unanswered ask was refused at settlement, the turn settled as interrupted, and the command never ran.",
    );
    return;
  }

  if (summary.interactions === 0) {
    throw new Error(
      "`host` raised no ask through the prompt tool; the transport is not being consulted.",
    );
  }
  if (!summary.text.includes("wg-dialog-probe")) {
    throw new Error("the ask was answered but the command did not run.");
  }
  if (summary.repeated.length === 0) {
    throw new Error("a second answer to the same ask was not attempted.");
  }
  console.log(
    "\nPASS: the prompt tool carried the ask, one answer ran the command, and a second answer was refused.",
  );
}

main().catch((error) => {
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
