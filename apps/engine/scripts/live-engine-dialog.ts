/**
 * The engine-level dialog gate: one real turn started through the HTTP API, its
 * ask read off the SSE stream, its answer posted back as a durable command, and
 * the run settling on the provider's own terminal record.
 *
 *   pnpm --filter @work-graph/engine exec tsx scripts/live-engine-dialog.ts
 *
 * The provider-level gate (`live-dialog-gate.ts`) proves the transport. This one
 * proves the product path around it: supervisor, interaction persistence, SSE,
 * command acceptance, and the answer reaching the child that asked. It spends one
 * short turn on the cheapest installed model and writes a scratch database,
 * workspace, and data root under the platform temp directory.
 */
import { mkdirSync, mkdtempSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  boardIdSchema,
  columnSchema,
  providerProfileSchema,
  workNodeSchema,
  type Event,
} from "@work-graph/contracts";
import { stageNodeFromColumn } from "../src/graph/board-templates";
import { GraphRepository } from "../src/graph/repository";
import { startEngineServer } from "../src/server";

const NOW = new Date().toISOString();
const MODEL = "claude-haiku-4-5-20251001";
const MARKER = "wg-engine-probe";
const COMMAND = `echo ${MARKER} > wg-engine-probe.txt && cat wg-engine-probe.txt`;

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const address = probe.address();
      if (address === null || typeof address === "string") {
        probe.close();
        reject(new Error("no port"));
        return;
      }
      const { port } = address;
      probe.close(() => resolve(port));
    });
  });
}

/** Yields each decoded SSE event from the engine's stream. */
async function* streamEvents(
  origin: string,
  boardId: string,
  signal: AbortSignal,
): AsyncGenerator<Event> {
  const response = await fetch(
    `${origin}/api/events?board_id=${encodeURIComponent(boardId)}`,
    { headers: { accept: "text/event-stream" }, signal },
  );
  if (!response.body) throw new Error("the event stream had no body");
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
    buffer += decoder.decode(chunk, { stream: true });
    let split = buffer.indexOf("\n\n");
    while (split !== -1) {
      const block = buffer.slice(0, split);
      buffer = buffer.slice(split + 2);
      split = buffer.indexOf("\n\n");
      const data = block
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length).trim())
        .join("");
      if (data !== "") yield JSON.parse(data) as Event;
    }
  }
}

async function json<T>(response: Response): Promise<T> {
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${response.status} ${text.slice(0, 400)}`);
  }
  return JSON.parse(text) as T;
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), "wg-engine-dialog-"));
  const workspaceRoot = join(root, "workspaces");
  mkdirSync(workspaceRoot, { recursive: true });

  const server = await startEngineServer({
    host: "127.0.0.1",
    port: await freePort(),
    localToken: undefined,
    allowedOrigin: `http://127.0.0.1:${await freePort()}`,
    databasePath: join(root, "engine.sqlite"),
    workspaceRoot,
    claude: {
      binary: process.env.WORK_GRAPH_CLAUDE_BINARY ?? "claude",
      maxTurns: 3,
      maxBudgetUsd: 0.75,
      runBudgetSeconds: 180,
      unattendedApprovals: false,
    },
  });
  const origin = server.address;
  const controller = new AbortController();
  try {
    // Seed exactly what the web app would have created: a board, a ready stage,
    // a Claude profile that restricts nothing, and a node that writes a file.
    const graph = new GraphRepository(server.database);
    graph.createBoard({
      id: boardIdSchema.parse("b_engine"),
      name: "Engine dialog gate",
      goal: "Prove an ask crosses SSE and its answer crosses HTTP.",
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      allow_decompose: false,
      created_at: NOW,
      updated_at: NOW,
    });
    const stage = stageNodeFromColumn(
      columnSchema.parse({
        id: "s_engine",
        board_id: "b_engine",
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
    graph.createProviderProfile(
      providerProfileSchema.parse({
        id: "p_engine",
        platform: "claude",
        name: "Engine dialog",
        models: [{ id: MODEL }],
        role_defaults: { worker: MODEL, orchestrator: null, reviewer: null },
        tool_permissions: {
          allowed_tools: [],
          denied_tools: [],
          filesystem_scope: "workspace",
          network_access: false,
        },
        effort: null,
        created_at: NOW,
        updated_at: NOW,
      }),
    );
    const node = graph.createWorkNode(
      workNodeSchema.parse({
        id: "n_engine",
        board_id: "b_engine",
        kind: "work",
        title: "Engine dialog gate",
        body: `Run exactly this command with the Bash tool: ${COMMAND} Then reply with the command's output and nothing else.`,
        workflow_state: "ready",
        stage_node_id: stage.id,
        executor_platform: "claude",
        executor_profile_id: "p_engine",
        retry_policy: {},
        priority: 0,
        created_at: NOW,
        updated_at: NOW,
      }),
    );

    // The stream is open before the run exists, so the ask cannot happen before
    // anyone is listening.
    const events = streamEvents(origin, "b_engine", controller.signal);

    const started = await json<{ run: { id: number } }>(
      await fetch(`${origin}/api/nodes/${node.id}/runs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    const runId = started.run.id;
    console.log(`run ${runId} queued`);

    let interactionId: string | null = null;
    let terminal: Event | null = null;
    const deadline = Date.now() + 150_000;
    for await (const event of events) {
      const payload = event.payload as Record<string, unknown>;
      if (event.run_id === runId) {
        console.log(`  <- ${event.type}`);
      }
      if (
        interactionId === null &&
        event.type === "interaction.requested" &&
        event.run_id === runId
      ) {
        interactionId = String(payload.interaction_id);
        const answered = await fetch(`${origin}/api/runs/${runId}/commands`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            kind: "answer",
            idempotency_key: `gate-${Date.now()}`,
            payload: {
              interaction_id: interactionId,
              response: {
                approved: true,
                answer: null,
                note: null,
                responded_by: "live-engine-gate",
              },
            },
          }),
        });
        const accepted = await json<{ command?: { state?: string } }>(answered);
        console.log(
          `  answered ${interactionId} over HTTP (state ${accepted.command?.state ?? "?"})`,
        );
      }
      if (
        event.run_id === runId &&
        (event.type === "run.completed" ||
          event.type === "run.failed" ||
          event.type === "run.cancelled")
      ) {
        terminal = event;
        break;
      }
      if (Date.now() > deadline)
        throw new Error("the run did not settle in 150 s");
    }

    if (interactionId === null) {
      throw new Error("no interaction was requested over SSE");
    }
    if (terminal === null)
      throw new Error("the run produced no terminal event");

    // The supervisor lays a workspace out as <root>/<board>/<node>/run-<id>.
    const workspacePath = join(
      workspaceRoot,
      node.board_id,
      node.id,
      `run-${runId}`,
    );
    const { existsSync } = await import("node:fs");
    const wrote = existsSync(join(workspacePath, "wg-engine-probe.txt"));
    console.log(`terminal: ${terminal.type}`);
    console.log(`workspace: ${workspacePath}`);
    console.log(`the command wrote its file: ${String(wrote)}`);

    if (terminal.type !== "run.completed") {
      throw new Error(
        `the run settled ${terminal.type}: ${JSON.stringify(terminal.payload).slice(0, 400)}`,
      );
    }
    if (!wrote) {
      throw new Error("the ask was answered but the command left no file");
    }
    console.log(
      "\nPASS: the ask crossed SSE, the answer crossed HTTP, and the answered command ran.",
    );
  } finally {
    controller.abort();
    await server.app.close();
    server.database.close();
  }
}

main().catch((error) => {
  console.error(
    `\nFAIL: ${error instanceof Error ? error.message : String(error)}`,
  );
  process.exitCode = 1;
});
