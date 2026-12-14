/**
 * Replays the second ask a board's standing approval has to answer.
 *
 * The deterministic e2e engine runs with no provider adapter attaches — an ask
 * exists only because an adapter raised one — so nothing the browser can reach
 * raises the ask "and it does not ask again" is about. What the engine does with
 * an ask is its own runtime's business, and `apps/engine/test/runtime-supervisor
 * .test.ts` proves it by driving `RunSupervisor` with a scripted provider against
 * its database. This does the same against the database the suite's engine is
 * serving: it starts a run on the standing board's free node through the engine's
 * own command service, lets the supervisor record the approval the scripted
 * provider raises, and stops once a stored rule has answered it. Everything the
 * spec asserts is read back over HTTP from the engine under test: the interaction
 * on the board graph, the durable answer command, and the audit event.
 *
 * It writes only what that engine would also write — the run row, the workspace,
 * the interaction, the command, and the events all go through the same
 * repositories — and it reads the owner claim beside the database instead of
 * taking one: the engine is alive and holds it, so foreign leases are left alone.
 *
 * Prints one JSON line for the spec to read:
 *   {"run_id":7,"interaction_id":"…","status":"approved","responded_by":"…"}
 */
import { join, resolve } from "node:path";
import { type ProviderInteractionPayload } from "@work-graph/contracts";
import { closeDatabase, openDatabase } from "../src/db/client";
import { EventBroker } from "../src/events";
import { GraphRepository } from "../src/graph/repository";
import { RunCommandService } from "../src/runs/commands";
import { RunRepository } from "../src/runs/repository";
import type {
  ProviderCommandInput,
  RunProvider,
} from "../src/runtime/provider";
import { RunQueueRepository } from "../src/runtime/queue";
import { RunSupervisor } from "../src/runtime/supervisor";
import { WorkflowMetadataRepository } from "../src/workflow/repository";

/** The node the seed left without a run, so this process can start the second. */
const NODE_ID = "n_e2e_replay";
/** Names the lease, so a leftover claim is attributable to this probe. */
const OWNER = "probe_standing_approval";
/** How long the probe waits for the rule to answer before giving up. */
const TIMEOUT_MS = 20_000;

const root = process.env.WORK_GRAPH_DATA_ROOT;
if (root === undefined || root.length === 0) {
  throw new Error("WORK_GRAPH_DATA_ROOT must name the seeded directory.");
}
const command = process.env.E2E_STANDING_COMMAND;
if (command === undefined || command.trim().length === 0) {
  throw new Error(
    "E2E_STANDING_COMMAND is required: the ask must carry the command the board's rule names.",
  );
}

const handle = openDatabase(join(resolve(root), "work-graph.sqlite"), {
  migrate: false,
});
const graph = new GraphRepository(handle);
const runs = new RunRepository(handle);
const workflow = new WorkflowMetadataRepository(handle);
const broker = new EventBroker();

/**
 * The adapter half, scripted: it raises one approval about one command and then
 * waits for the answer. A real adapter does the same thing over a CLI's wire
 * protocol; nothing here reads that protocol, and nothing here decides anything —
 * the supervisor does, from the rule the board stored.
 */
const answered = deferred<void>();
const commands: ProviderCommandInput[] = [];
const provider: RunProvider = {
  snapshot: {
    version: "probe_standing_approval_1",
    profile: "probe",
    provider: "probe",
    capabilities: {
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
  },
  async *execute() {
    yield { type: "progress" as const, payload: { step: 1, total: 2 } };
    const ask: ProviderInteractionPayload = {
      provider_request_id: "probe_standing_approval",
      type: "approval",
      request: {
        title: "Run a command",
        prompt: `Approve running ${command} in the workspace?`,
        options: [],
        context: {
          tool_name: "Bash",
          tool_input: { command },
        },
      },
    };
    yield { type: "interaction" as const, payload: ask };
    await answered.promise;
    yield {
      type: "completion" as const,
      payload: { summary: "Probe run completed." },
    };
  },
  sendCommand(input: ProviderCommandInput) {
    commands.push(input);
    if (input.command.kind === "answer") answered.resolve();
  },
};

const supervisor = new RunSupervisor({
  database: handle,
  queue: new RunQueueRepository(handle),
  runs,
  workflow,
  graph,
  eventBroker: broker,
  workspaceRoot: resolve(root, "workspaces"),
  // Read, never taken: the engine under test holds it, so this process may not
  // reclaim another writer's leases.
  lockPath: resolve(root, "engine.owner"),
  provider,
  owner: OWNER,
  maxConcurrency: 1,
  onError: (error) => {
    // A probe that fails silently looks like an engine that did nothing.
    process.stderr.write(`probe: ${error.operation}: ${error.message}\n`);
  },
});

const started = new RunCommandService({
  database: handle,
  runs,
  graph,
}).startManual(NODE_ID);

try {
  await supervisor.start();
  supervisor.enqueue(started.run.id);

  const interaction = await waitForAnswer(started.run.id);
  console.log(
    JSON.stringify({
      run_id: started.run.id,
      interaction_id: interaction.id,
      status: interaction.status,
      responded_by: interaction.response?.responded_by ?? null,
      answer_commands: commands.filter(
        (input) => input.command.kind === "answer",
      ).length,
    }),
  );
} finally {
  await supervisor.stop();
  closeDatabase(handle);
}

/**
 * The one thing this process waits on: the stored rule turning the ask into an
 * answer. A run that failed instead is reported with its reason, because "no
 * interaction" is a different finding from "still waiting".
 */
async function waitForAnswer(runId: number): Promise<{
  readonly id: string;
  readonly status: string;
  readonly response: { readonly responded_by: string } | null;
}> {
  const deadline = Date.now() + TIMEOUT_MS;
  while (Date.now() < deadline) {
    const interaction = workflow.listInteractions({ runId })[0];
    if (interaction !== undefined && interaction.status !== "waiting") {
      return interaction;
    }
    if (interaction === undefined) {
      const run = runs.getRun(runId);
      if (
        run !== null &&
        (run.status === "failed" ||
          run.status === "cancelled" ||
          run.status === "reclaimed")
      ) {
        throw new Error(
          `Run ${runId} ended as ${run.status} before any ask was recorded: ` +
            `${run.error?.message ?? run.exit_reason ?? "no reason recorded"}.`,
        );
      }
    }
    await new Promise<void>((done) => setTimeout(done, 50));
  }
  throw new Error(
    `Run ${runId}'s ask was still waiting after ${TIMEOUT_MS}ms: no stored rule answered it.`,
  );
}

function deferred<T>(): {
  readonly promise: Promise<T>;
  resolve: (value: T) => void;
} {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
