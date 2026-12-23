import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { FastifyInstance } from "fastify";
import {
  isEnvironmentVariableName,
  type Run,
  type WorkNode,
} from "@work-graph/contracts";
import { closeDatabase, openDatabase, type DatabaseHandle } from "./db/client";
import { EventBroker } from "./events";
import { GraphRepository } from "./graph/repository";
import { buildServer } from "./http/server";
import { RunQueueRepository } from "./runtime/queue";
import { MAX_RUN_BUDGET_SECONDS, type RunProvider } from "./runtime/provider";
import { MAX_TURNS_LIMIT as CLAUDE_MAX_TURNS_LIMIT } from "./providers/claude/provider";
import type { ClaudeRuntimeConfig } from "./providers/claude/factory";
import { RunSupervisor } from "./runtime/supervisor";
import { systemClock } from "./runtime/clock";
import { CommentRepository } from "./comments/repository";
import { appendEngineEvent } from "./graph/engine-state";
import { QuestionRepository } from "./questions/repository";
import { QuestionRunner } from "./questions/runner";
import { RunRepository } from "./runs/repository";
import { RunCommandService } from "./runs/commands";
import { RunCommandRepository } from "./runs/commands-repository";
import { DurableRunCommandService } from "./runs/commands-service";
import { WorkflowMetadataRepository } from "./workflow/repository";
import type { HermesRuntimeConfig } from "./providers/hermes/factory";
import type { OpenAiCompatibleRuntimeConfig } from "./providers/openai-compatible/factory";
import {
  claudeRegistration,
  hermesRegistration,
  openAiCompatibleRegistration,
} from "./providers/adapters";
import { ProviderRegistry } from "./providers/registry";
import {
  createSkillCatalog,
  defaultSkillRoots,
  type SkillRoot,
} from "./skills/catalog";
import {
  BrowserSessionAllocator,
  DEFAULT_BROWSER_CDP_URL,
} from "./http/routes/browser";

export const DEFAULT_ENGINE_HOST = "127.0.0.1";
const DEFAULT_ENGINE_PORT = 4317;
const DEFAULT_WEB_PORT = 4318;

export interface EngineConfig {
  readonly host: typeof DEFAULT_ENGINE_HOST;
  readonly port: number;
  readonly localToken: string | undefined;
  readonly allowedOrigin: string;
  readonly databasePath: string;
  readonly workspaceRoot: string;
  /**
   * The repository a lane with `workspace_mode: "git_worktree"` branches from.
   * Absent by default: isolation is a setting a person makes, and an install
   * that names no repository keeps every lane on the shared workspace.
   */
  readonly worktreeRepoPath?: string | null;
  readonly hermes?: HermesRuntimeConfig;
  readonly claude?: ClaudeRuntimeConfig;
  readonly openai?: OpenAiCompatibleRuntimeConfig;
  /**
   * Where this install keeps its skills, when the defaults are not the answer.
   * The lane form offers what the crawl finds, so a test can point it at a
   * temporary tree.
   */
  readonly skillRoots?: readonly SkillRoot[];
  /**
   * The directory a project-local `.skills/` tree is read from. Absent means only
   * the per-user roots are crawled.
   */
  readonly skillProjectRoot?: string;
  /**
   * The CDP endpoint of the browser a run drives. A human hand-off opens the
   * page there, so the session a person creates is the one the next run reads.
   */
  readonly browserCdpUrl?: string | null;
}

export interface RunningEngineServer {
  readonly app: FastifyInstance;
  readonly database: DatabaseHandle;
  readonly address: string;
  readonly config: EngineConfig;
  readonly supervisor: RunSupervisor;
}

function parsePort(
  value: string | undefined,
  fallback: number,
  name: string,
): number {
  if (value === undefined || value.length === 0) {
    return fallback;
  }

  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${name} must be an integer between 1 and 65535.`);
  }
  return port;
}

function normalizeOrigin(value: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("LOCAL_ORIGIN must be an absolute HTTP origin.");
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("LOCAL_ORIGIN must use HTTP or HTTPS.");
  }

  return parsed.origin;
}

function emptyToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value;
}

export function loadEngineConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): EngineConfig {
  // A single-user local engine does not need a credential to be started: the
  // operator running it is the operator using it, and asking for a token made the
  // app refuse to launch until someone pasted one in. A token that *is* set still
  // gates the API, so a shared machine can keep the boundary.
  const localToken = emptyToUndefined(
    env.LOCAL_TOKEN ?? env.WORK_GRAPH_LOCAL_TOKEN,
  );

  const port = parsePort(
    env.WORK_GRAPH_ENGINE_PORT ?? env.PORT,
    DEFAULT_ENGINE_PORT,
    "WORK_GRAPH_ENGINE_PORT",
  );
  const webPort = parsePort(
    env.WORK_GRAPH_WEB_PORT,
    DEFAULT_WEB_PORT,
    "WORK_GRAPH_WEB_PORT",
  );
  const allowedOrigin = normalizeOrigin(
    env.LOCAL_ORIGIN ??
      env.WORK_GRAPH_LOCAL_ORIGIN ??
      `http://127.0.0.1:${webPort}`,
  );
  const dataRoot = resolve(
    env.WORK_GRAPH_DATA_ROOT ?? resolve(process.cwd(), ".work-graph"),
  );
  const hermesEnabled = env.WORK_GRAPH_HERMES_ENABLED === "1";
  // Each knob names itself in its own failure: boot validation and provider
  // validation must read the same bound, or a green start hides a run that can
  // never succeed.
  const requireBoundedInt = (
    name: string,
    raw: string | undefined,
    fallback: number,
    max: number,
  ): number => {
    const value = Number(raw ?? String(fallback));
    if (!Number.isSafeInteger(value) || value < 1 || value > max) {
      throw new Error(
        max === Number.MAX_SAFE_INTEGER
          ? `${name} must be a positive integer.`
          : `${name} must be a positive integer no greater than ${max}.`,
      );
    }
    return value;
  };
  const claudeEnabled = env.WORK_GRAPH_CLAUDE_ENABLED === "1";
  // A disabled adapter validates nothing: a stale variable for a provider this
  // process does not run must not stop it booting, and every knob of one adapter
  // is governed by the same switch.
  const claudeMaxTurns = claudeEnabled
    ? requireBoundedInt(
        "WORK_GRAPH_CLAUDE_MAX_TURNS",
        env.WORK_GRAPH_CLAUDE_MAX_TURNS,
        10,
        CLAUDE_MAX_TURNS_LIMIT,
      )
    : 10;
  const claudeRunBudgetSeconds = claudeEnabled
    ? requireBoundedInt(
        "WORK_GRAPH_CLAUDE_RUN_BUDGET_SECONDS",
        env.WORK_GRAPH_CLAUDE_RUN_BUDGET_SECONDS,
        300,
        MAX_RUN_BUDGET_SECONDS,
      )
    : 300;
  const claudeMaxBudgetUsd = claudeEnabled
    ? env.WORK_GRAPH_CLAUDE_MAX_BUDGET_USD === undefined
      ? null
      : Number(env.WORK_GRAPH_CLAUDE_MAX_BUDGET_USD)
    : null;
  if (
    claudeEnabled &&
    claudeMaxBudgetUsd !== null &&
    (!Number.isFinite(claudeMaxBudgetUsd) || claudeMaxBudgetUsd <= 0)
  ) {
    throw new Error(
      "WORK_GRAPH_CLAUDE_MAX_BUDGET_USD must be a positive number of dollars.",
    );
  }
  // A third adapter, configured the same way as the other two: its own enable
  // switch, its own knobs, and nothing validated when it is off.
  const openAiEnabled = env.WORK_GRAPH_OPENAI_ENABLED === "1";
  const openAiBaseUrl = openAiEnabled
    ? (env.WORK_GRAPH_OPENAI_BASE_URL ?? "").trim()
    : "";
  if (openAiEnabled && openAiBaseUrl === "") {
    throw new Error(
      "WORK_GRAPH_OPENAI_BASE_URL must name the endpoint when the OpenAI-compatible adapter is enabled.",
    );
  }
  const openAiRequestTimeoutMs = openAiEnabled
    ? requireBoundedInt(
        "WORK_GRAPH_OPENAI_TIMEOUT_SECONDS",
        env.WORK_GRAPH_OPENAI_TIMEOUT_SECONDS,
        600,
        3_600,
      ) * 1_000
    : 600_000;
  const openAiApiKeyEnv = (env.WORK_GRAPH_OPENAI_API_KEY_ENV ?? "").trim();
  if (
    openAiEnabled &&
    openAiApiKeyEnv !== "" &&
    !isEnvironmentVariableName(openAiApiKeyEnv)
  ) {
    throw new Error(
      "WORK_GRAPH_OPENAI_API_KEY_ENV must name an environment variable, not hold a key.",
    );
  }
  const hermesMaxTurns = hermesEnabled
    ? requireBoundedInt(
        "WORK_GRAPH_HERMES_MAX_TURNS",
        env.WORK_GRAPH_HERMES_MAX_TURNS,
        10,
        Number.MAX_SAFE_INTEGER,
      )
    : 10;
  const hermesRunBudgetSeconds = hermesEnabled
    ? requireBoundedInt(
        "WORK_GRAPH_HERMES_RUN_BUDGET_SECONDS",
        env.WORK_GRAPH_HERMES_RUN_BUDGET_SECONDS,
        300,
        MAX_RUN_BUDGET_SECONDS,
      )
    : 300;
  return {
    host: DEFAULT_ENGINE_HOST,
    port,
    localToken,
    allowedOrigin,
    databasePath: resolve(
      env.WORK_GRAPH_DATABASE_PATH ?? resolve(dataRoot, "work-graph.sqlite"),
    ),
    workspaceRoot: resolve(
      env.WORK_GRAPH_WORKSPACE_ROOT ?? resolve(dataRoot, "workspaces"),
    ),
    // Unset means a lane that opts into `git_worktree` fails with a message
    // naming this variable, instead of running somewhere the person did not pick.
    worktreeRepoPath: emptyToUndefined(env.WORK_GRAPH_WORKTREE_REPO) ?? null,
    ...(claudeEnabled
      ? {
          claude: {
            binary: env.WORK_GRAPH_CLAUDE_BINARY ?? "claude",
            maxTurns: claudeMaxTurns,
            maxBudgetUsd: claudeMaxBudgetUsd,
            runBudgetSeconds: claudeRunBudgetSeconds,
            // An operator who has chosen Claude's automatic permission mode has
            // an approval layer; without it a command tool is withheld.
            unattendedApprovals:
              env.WORK_GRAPH_CLAUDE_UNATTENDED_APPROVALS === "1",
          },
        }
      : {}),
    ...(openAiEnabled
      ? {
          openai: {
            baseUrl: openAiBaseUrl,
            apiKeyEnv: openAiApiKeyEnv === "" ? null : openAiApiKeyEnv,
            requestTimeoutMs: openAiRequestTimeoutMs,
            version: "openai-compatible-v1",
          },
        }
      : {}),
    ...(hermesEnabled
      ? {
          hermes: {
            binary: env.WORK_GRAPH_HERMES_BINARY ?? "hermes",
            profile: env.WORK_GRAPH_HERMES_PROFILE ?? "default",
            toolsets:
              env.WORK_GRAPH_HERMES_TOOLSETS ?? "file,web,browser,skills",
            maxTurns: hermesMaxTurns,
            runBudgetSeconds: hermesRunBudgetSeconds,
            rawRoot: resolve(
              env.WORK_GRAPH_HERMES_RAW_ROOT ??
                resolve(dataRoot, "provider-runs"),
            ),
          },
        }
      : {}),
  };
}

export async function startEngineServer(
  config: EngineConfig = loadEngineConfig(),
): Promise<RunningEngineServer> {
  await mkdir(dirname(config.databasePath), { recursive: true });
  const database = openDatabase(config.databasePath);
  const eventBroker = new EventBroker();
  // One clock for the process: the rows a route writes, the runs a supervisor
  // leases, and the events about them all have to agree about what "now" was.
  const clock = systemClock;
  const graph = new GraphRepository(database);
  const runs = new RunRepository(database, { clock });
  const comments = new CommentRepository(database, { clock });
  const questions = new QuestionRepository(database, { clock });
  const workflow = new WorkflowMetadataRepository(database);
  const queue = new RunQueueRepository(database, clock);
  const runCommands = new RunCommandService({ database, runs, graph, clock });
  // A question is answered by the card's own executor over a snapshot, never by a
  // run: no run row, no lease, no brief. The configs are the same ones the run
  // factory uses, so the answer comes from the binary an ordinary run would use.
  const questionRunner = new QuestionRunner({
    graph,
    runs,
    workflow,
    questions,
    workspaceRoot: config.workspaceRoot,
    clock,
    ...(config.hermes === undefined ? {} : { hermes: config.hermes }),
    ...(config.claude === undefined ? {} : { claude: config.claude }),
    // The answer is already in the row when this runs: the event tells a screen
    // that there is something new to read, and never carries the text itself.
    notify: ({ boardId, nodeId, questionId, status }) => {
      const event = appendEngineEvent(
        runs,
        "question.settled",
        boardId,
        { question_id: questionId, status },
        nodeId,
      );
      eventBroker.publish(event);
    },
    onError: (error) => {
      app?.log.error({ question: error }, "Work graph question error");
    },
  });
  // A row left queued or running by an engine that is gone would block this card's
  // next question through the partial unique index, so boot releases it and says so.
  // Only the engine that owns the install may do this, and which engine that is is
  // only known once the claim is taken, so the call sites are all after `start()`.
  const abandonStaleQuestions = (): void => {
    for (const questionId of questions.abandonOpen()) {
      const row = questions.get(questionId);
      if (row === null) continue;
      const node = graph.getNode(row.node_id);
      if (node === null) continue;
      eventBroker.publish(
        appendEngineEvent(
          runs,
          "question.settled",
          node.board_id,
          { question_id: questionId, status: "failed" },
          node.id,
        ),
      );
    }
  };
  // One instance for both the HTTP command route and the supervisor: a submit
  // wakes the supervisor through it, and two instances would leave the wake
  // firing on an object the route never touches.
  const durableCommands = new DurableRunCommandService({
    commands: new RunCommandRepository(database),
    runs,
    clock,
  });
  // The skills installed on this machine: read from disk for the lane form, and
  // read again per run so a named skill is only sent when this install has it.
  const skillCatalog = createSkillCatalog(
    config.skillRoots ?? defaultSkillRoots(undefined, config.skillProjectRoot),
  );
  // One registry, built from the adapters this process is configured to run.
  // This block is the whole registration surface: a provider is an adapter
  // module, and nothing else in the tree names a platform.
  const providers = new ProviderRegistry();
  if (config.hermes !== undefined) {
    providers.register(
      hermesRegistration(
        { graph, runs, comments, skills: skillCatalog },
        config.hermes,
      ),
    );
  }
  if (config.claude !== undefined) {
    providers.register(
      claudeRegistration({ graph, runs, comments }, config.claude),
    );
  }
  if (config.openai !== undefined) {
    providers.register(
      openAiCompatibleRegistration({ graph, runs, comments }, config.openai),
    );
  }
  let supervisor: RunSupervisor | undefined;
  let app: FastifyInstance | undefined;

  try {
    app = buildServer({
      database,
      localToken: config.localToken,
      allowedOrigin: config.allowedOrigin,
      eventBroker,
      runCommands,
      durableCommands,
      questionRunner,
      clock,
      supervisorHealth: () => supervisor?.health ?? null,
      enqueueRun: (runId) => supervisor?.enqueue(runId),
      cancelRun: async (runId) => (await supervisor?.cancel(runId)) ?? false,
      // Only an adapter this process runs is reported; a disabled one is absent
      // rather than an entry that cannot start a run.
      // A disabled adapter is absent rather than an entry that cannot start a run.
      providers,
      platforms: {
        enabled: providers.platforms(),
        ...(config.hermes === undefined
          ? {}
          : { hermesBinary: config.hermes.binary }),
        ...(config.claude === undefined
          ? {}
          : { claudeBinary: config.claude.binary }),
        ...(config.openai === undefined
          ? {}
          : { endpointBaseUrl: config.openai.baseUrl }),
      },
      // Crawled once per five seconds: the lane form reads it when it opens, and
      // every run reads it to keep only names this install actually has.
      skills: skillCatalog,
      // Where a human hand-off opens the page: the browser a run itself
      // drives, so the session the person creates is the one the next run reads.
      browserCdpUrl:
        config.browserCdpUrl === undefined
          ? DEFAULT_BROWSER_CDP_URL
          : config.browserCdpUrl,
      // A browser-enabled run drives its own browser, on its own ephemeral port
      // and profile, rather than sharing the operator's session.
      browserSessions: new BrowserSessionAllocator(
        resolve(dirname(config.databasePath), "browser-profiles"),
      ),
    });
    // Composed once: each factory answers only for its own platform and returns
    // null otherwise, so a Claude node never gets a Hermes provider. Building them
    // per run would also re-probe the installed CLI on every run.
    // The registry answers for a run's platform and refuses one nothing
    // registered. Composed once: each factory answers only for its own platform,
    // so a Claude node never gets a Hermes provider, and building them per run
    // would re-probe an installed CLI on every turn.
    const providerFactory = async (input: {
      run: Run;
      node: WorkNode;
    }): Promise<RunProvider> => providers.create(input);

    supervisor = new RunSupervisor({
      database,
      queue,
      runs,
      workflow,
      graph,
      runCommands,
      durableCommands,
      // The run's answer is also written into the card's thread, beside the request
      // that produced it; `pending` reads human entries only, so it is never quoted
      // back to the next run as an instruction.
      comments,
      eventBroker,
      workspaceRoot: config.workspaceRoot,
      versionsRoot: resolve(config.workspaceRoot, "..", "artifact-versions"),
      worktreeRepoPath: config.worktreeRepoPath ?? null,
      lockPath: resolve(dirname(config.databasePath), "engine.owner"),
      providerFactory,
      clock,
      // Each adapter's own ceiling, read from the registry: a saturated provider
      // must not consume the engine's capacity and starve the others.
      platformConcurrency: (platform) =>
        providers.get(platform)?.descriptor.max_concurrency ?? 1,
      onError: (error) => {
        app?.log.error({ supervisor: error }, "Work graph supervisor error");
      },
      // Late-bound: the dispatcher is decorated on the app inside buildServer,
      // which has already run. The decoration is typed on the Fastify instance,
      // so this is a plain call rather than a cast to a shape nobody declares.
      onSettled: (nodeId) => {
        app?.dispatchSettled(nodeId);
      },
    });
    app.addHook("onClose", async () => {
      await supervisor?.stop();
      // Before the database closes: a question in flight writes its own row, and
      // a close that runs first turns that write into an error nobody reads.
      await questionRunner?.stop();
      // The server opened this handle, so closing the server closes it: a caller
      // that only closes the app still releases the SQLite file. Windows refuses to
      // delete or replace a database another handle holds, so a leaked one turns a
      // shutdown into a directory that cannot be removed. Closing twice is safe.
      closeDatabase(database);
    });
    // Listen before recovery, not after. The port is what makes "one engine per install"
    // true, and a launch that cannot bind has to fail before it touches another engine's
    // leases — otherwise a double launch reclaims live runs and then exits on EADDRINUSE.
    const address = await app.listen({ host: config.host, port: config.port });
    // Cards already sitting in a lane when the engine comes up are the same case as
    // cards that arrive, so they are asked once, at boot.
    app.dispatchPending();
    await supervisor.start();
    // After the claim, not before: a launch that lost it must not fail a question
    // the owning engine is still answering.
    if (supervisor.ownsDatabase) abandonStaleQuestions();
    return { app, database, address, config, supervisor };
  } catch (error) {
    await supervisor?.stop();
    await app?.close();
    closeDatabase(database);
    throw error;
  }
}

async function main(): Promise<void> {
  const running = await startEngineServer();
  let stopping = false;

  const stop = async (): Promise<void> => {
    if (stopping) {
      return;
    }
    stopping = true;
    await running.app.close();
    closeDatabase(running.database);
  };

  process.once("SIGINT", () => void stop());
  process.once("SIGTERM", () => void stop());
  running.app.log.info(
    { address: running.address },
    "Work graph engine is listening on loopback",
  );
}

const isMain =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
  main().catch((error: unknown) => {
    console.error(
      error instanceof Error
        ? error.message
        : "Work graph engine failed to start.",
    );
    process.exitCode = 1;
  });
}
