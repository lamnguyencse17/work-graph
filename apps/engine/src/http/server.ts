import { timingSafeEqual } from "node:crypto";
import type { GraphSnapshot } from "@work-graph/graph";
import Fastify, {
  type FastifyInstance,
  type FastifyLoggerOptions,
  type FastifyRequest,
} from "fastify";
import { resolveExecutor } from "@work-graph/workflow";
import type { PlatformDetectionOptions } from "../providers/detection";
import type { DatabaseHandle } from "../db/client";
import { EventBroker } from "../events";
import {
  appendEngineEvent,
  loadGraphSnapshot as loadGraphSnapshotOf,
} from "../graph/engine-state";
import { GraphRepository } from "../graph/repository";
import { CommentRepository } from "../comments/repository";
import type { QuestionRunner } from "../questions/runner";
import { RunRepository } from "../runs/repository";
import { RunCommandService } from "../runs/commands";
import { RunCommandRepository } from "../runs/commands-repository";
import { DurableRunCommandService } from "../runs/commands-service";
import { ApprovalRulesRepository } from "../runtime/approval-rules";
import { WorkflowMetadataRepository } from "../workflow/repository";
import {
  engineError,
  HttpError,
  installErrorHandler,
  notFound,
} from "./errors";
import { registerBoardRoutes } from "./routes/boards";
import { registerStageRoutes } from "./routes/stages";
import { registerRunRoutes } from "./routes/runs";
import { registerEdgeRoutes } from "./routes/edges";
import { registerChildRoutes } from "./routes/children";
import { registerNodeRoutes } from "./routes/nodes";
import { registerTransitionRoutes } from "./routes/transitions";
import { registerProfileRoutes } from "./routes/profiles";
import { registerSkillRoutes } from "./routes/skills";
import {
  DEFAULT_BROWSER_CDP_URL,
  registerBrowserRoutes,
  type BrowserSessionAllocator,
} from "./routes/browser";
import type { SkillEntry } from "../skills/catalog";
import type { ProviderRegistry } from "../providers/registry";
import { registerArtifactRoutes } from "./routes/artifacts";
import { registerCommentRoutes } from "./routes/comments";
import { registerApprovalRuleRoutes } from "./routes/approval-rules";
import { registerQuestionRoutes } from "./routes/questions";
import { idParamsSchema, parseInput } from "./schemas";
import { registerSseRoute } from "./sse";
import { registerRunCommandRoutes } from "./run-commands";
import { registerHealthRoutes } from "./routes/health";
import { systemClock, type Clock } from "../runtime/clock";
import type { SupervisorHealth } from "../runtime/supervisor";

/**
 * What the composition root may call on the app.
 *
 * The dispatcher is decorated here and called from `server.ts`, so the two
 * halves of the hand-off — a settlement asking for the next run, and the boot
 * pass that starts cards already sitting in a lane — are typed instead of
 * reached through a cast.
 */
declare module "fastify" {
  interface FastifyInstance {
    /** Asks for the card's own run, then for the cards it unblocked. */
    dispatchSettled: (nodeId: string) => void;
    /** One pass over every board, before any run exists. */
    dispatchPending: () => void;
  }
}

const JSON_BODY_LIMIT = 1_048_576;
const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export interface BuildServerOptions {
  readonly database: DatabaseHandle;
  readonly localToken: string | undefined;
  readonly allowedOrigin: string;
  readonly eventBroker?: EventBroker;
  readonly runCommands?: RunCommandService;
  readonly durableCommands?: DurableRunCommandService;
  readonly enqueueRun?: (runId: number) => void;
  readonly cancelRun?: (runId: number) => Promise<boolean>;
  /**
   * What `GET /api/platforms` may report: which adapters this process runs and
   * where to look. A disabled platform is absent, never an empty entry.
   */
  readonly platforms?: PlatformDetectionOptions;
  /**
   * The adapters this process runs. `GET /api/platforms` probes these and
   * nothing else, and a profile's effort level is checked against the descriptor
   * of the platform it names.
   */
  readonly providers?: ProviderRegistry;
  /**
   * Per-run browser endpoints. Absent means only the shared operator endpoint
   * exists, which is what a server without adapters has.
   */
  readonly browserSessions?: BrowserSessionAllocator;
  /**
   * Answers side questions. Absent means the surface is off — a build without a
   * provider cannot answer one, and saying so beats a route that always fails.
   */
  readonly questionRunner?: QuestionRunner;
  /**
   * The skills installed on this machine, for the lane form to offer. Absent
   * means the surface reports none, which is honest for a build with no roots.
   */
  readonly skills?: () => readonly SkillEntry[];
  /**
   * The CDP endpoint of the browser a run drives. A human hand-off opens the
   * page there, so the session a person creates is the one the next run sees.
   * `null` disables the hand-off's button rather than pointing it elsewhere.
   */
  readonly browserCdpUrl?: string | null;
  /**
   * Where every timestamp this server writes comes from. Injected so a test can
   * pin a board's `created_at` and so a run created by a route agrees with the
   * clock its supervisor leases it under.
   */
  readonly clock?: Clock;
  /**
   * This process's supervisor, read per request so `/health` reports the loop as
   * it is now rather than as it was when the app was built. Absent means this
   * server runs no work, which the route reports as no supervisor at all.
   */
  readonly supervisorHealth?: () => SupervisorHealth | null;
  /** How long a supervisor may go without a sweep before `/health` says so. */
  readonly sweepStaleMs?: number;
  /** How long a run may be silent before `/health` counts it as stalled. */
  readonly stallAfterMs?: number;
  /** The write-ahead log size at which `/health` reports the engine unhealthy. */
  readonly walBytesLimit?: number;
  readonly logger?: FastifyLoggerOptions | false;
}

function isApiPath(url: string | undefined): boolean {
  if (url === undefined) return false;
  return url === "/api" || url.startsWith("/api/");
}

function validateOrigin(request: FastifyRequest, allowedOrigin: string): void {
  if (!MUTATING_METHODS.has(request.method)) {
    return;
  }

  const origin = request.headers.origin;
  if (origin === undefined) {
    return;
  }

  if (typeof origin !== "string" || origin !== allowedOrigin) {
    throw new HttpError(403, "ORIGIN_REJECTED", "Origin is not allowed.");
  }
}

/**
 * One pass over the board at boot. Without it, "auto unless blocked" would only be
 * true for cards that move after the upgrade: the cards already sitting in a lane
 * would wait for a person, which is the very thing the dispatch exists to stop.
 */
export function dispatchPendingNodes(
  graph: GraphRepository,
  dispatch: (nodeId: string) => void,
  lastRunAt: (nodeId: string) => string | null,
): void {
  for (const board of graph.listBoards()) {
    for (const node of graph.listWorkNodes(board.id)) {
      if (node.kind !== "work") continue;
      if (node.workflow_state !== "triage" && node.workflow_state !== "ready") {
        continue;
      }
      // A card that was already tried and has not moved since is not asked again:
      // opening the app is not a retry button, and a provider that refuses this
      // card would refuse it every launch.
      const tried = lastRunAt(node.id);
      if (tried !== null && tried >= node.updated_at) continue;
      dispatch(node.id);
    }
  }
}

export function buildServer(options: BuildServerOptions): FastifyInstance {
  if (options.localToken !== undefined && options.localToken.length === 0) {
    throw new Error("localToken must be a non-empty string when set.");
  }
  if (options.allowedOrigin.length === 0) {
    throw new Error("allowedOrigin must be a non-empty string.");
  }

  const database = options.database;
  const clock = options.clock ?? systemClock;
  const graph = new GraphRepository(database);
  const runs = new RunRepository(database, { clock });
  const comments = new CommentRepository(database, { clock });
  const workflow = new WorkflowMetadataRepository(database);
  const eventBroker = options.eventBroker ?? new EventBroker();
  const runCommands =
    options.runCommands ??
    new RunCommandService({ database, runs, graph, clock });
  const durableCommands =
    options.durableCommands ??
    new DurableRunCommandService({
      commands: new RunCommandRepository(database),
      runs,
    });
  const logger =
    options.logger === false
      ? false
      : {
          ...(options.logger ?? { level: "info" as const }),
          redact: {
            paths: ["req.headers.authorization", "req.headers.cookie"],
            censor: "[REDACTED]",
          },
        };
  const app = Fastify({ logger, bodyLimit: JSON_BODY_LIMIT });

  installErrorHandler(app);
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send(
      engineError(404, "NOT_FOUND", "Route was not found.", {
        resource: "route",
      }),
    ),
  );

  app.addHook("onRequest", async (request) => {
    // The Origin check is the cross-site boundary and it does not depend on the
    // token. A token is optional: this engine is loopback-only and single-user,
    // so most installs run without one. Leaving the origin check inside that
    // branch meant a tokenless engine accepted a POST from any page the person
    // had open, and executed it as itself — which is the whole CSRF surface.
    if (isApiPath(request.routeOptions.url)) {
      validateOrigin(request, options.allowedOrigin);
    }

    // No token configured means no bearer boundary to enforce.
    if (options.localToken === undefined) {
      return;
    }
    if (!isApiPath(request.routeOptions.url)) {
      return;
    }

    const authorization = request.headers.authorization;
    if (
      typeof authorization !== "string" ||
      !/^Bearer\s+/i.test(authorization)
    ) {
      throw new HttpError(
        401,
        "AUTH_REQUIRED",
        "A LOCAL_TOKEN bearer credential is required.",
      );
    }

    const supplied = Buffer.from(
      authorization.slice(authorization.indexOf(" ") + 1),
    );
    const expected = Buffer.from(options.localToken);
    const valid =
      supplied.length > 0 &&
      supplied.length === expected.length &&
      timingSafeEqual(supplied, expected);

    if (!valid) {
      throw new HttpError(401, "AUTH_INVALID", "Bearer credential is invalid.");
    }

    validateOrigin(request, options.allowedOrigin);
  });

  // The engine's shared reads and writes take their repositories as arguments; these
  // bindings exist so each handler reads as `loadGraphSnapshot(id)`.
  const persistEngineEvent = (
    type: Parameters<typeof appendEngineEvent>[1],
    boardId: string,
    payload: Parameters<typeof appendEngineEvent>[3] = {},
    nodeId: string | null = null,
    runId: number | null = null,
  ) => appendEngineEvent(runs, type, boardId, payload, nodeId, runId);
  // This engine provisions a workspace for a run that needs one
  // (`workspaceRoot` is passed to the supervisor unconditionally), so every
  // snapshot it hands the readiness evaluator has to say so. Reporting the default
  // — no creation — made every human move into a lane that runs a card answer
  // GRAPH_NOT_READY, and the card could not leave Intake at all.
  const loadGraphSnapshot = (boardId: string): GraphSnapshot =>
    loadGraphSnapshotOf(graph, boardId, { canCreateWorkspace: true });

  /**
   * Work that lands in triage is picked up by the engine, not by a person. The
   * pickup is an ordinary queued run whose role default makes it the specifier,
   * and a card whose executor is not resolvable simply stays where it is.
   */
  const dispatchOne = (nodeId: string): void => {
    // One door for both lanes: triage is picked up by the specifier, a ready card
    // is started by its executor. Each service answers null when the card is not
    // dispatchable yet, and the Run button stays as the on-demand route.
    const queued =
      runCommands.startPickup(nodeId) ?? runCommands.startAutomatic(nodeId);
    if (queued === null) return;
    for (const event of queued.events) eventBroker.publish(event);
    options.enqueueRun?.(queued.run.id);
  };

  const dispatchSettled = (nodeId: string): void => {
    dispatchOne(nodeId);
    // A card that finished is what a blocked card was waiting for, so the cards
    // it blocks are asked again in the same pass — otherwise "auto unless
    // blocked" would mean "auto unless it was ever blocked".
    const node = graph.getNode(nodeId);
    if (node === null || node.workflow_state !== "done") return;
    const snapshot = loadGraphSnapshot(node.board_id);
    for (const edge of snapshot.edges) {
      if (edge.type !== "blocks" || edge.source_node_id !== nodeId) continue;
      dispatchOne(edge.target_node_id);
    }
  };

  // Splitting a card is a write the picking-up run asks for, so it is a route of
  // its own: the grant, the bound and the edge wiring are decided in one place.
  // The boot pass reads the same two lanes the hook does; it is exposed rather
  // than run here so tests keep their own starting point.
  // A settlement asks the dispatcher directly, so a card the flow just moved
  // into Ready — or a card the finished one was blocking — starts without a
  // click. Late-bound like the boot pass, for the same reason.
  app.decorate("dispatchSettled", dispatchSettled);
  app.decorate("dispatchPending", () =>
    dispatchPendingNodes(graph, dispatchSettled, (nodeId) =>
      runs
        .listRuns(nodeId)
        .reduce<string | null>(
          (latest, run) =>
            latest === null || run.created_at > latest
              ? run.created_at
              : latest,
          null,
        ),
    ),
  );

  registerBoardRoutes(app, {
    graph,
    database,
    platforms: options.platforms,
    loadSnapshot: loadGraphSnapshot,
    clock,
  });

  registerStageRoutes(app, {
    graph,
    database,
    platforms: options.platforms,
    persistEvent: persistEngineEvent,
    publishEvent: (event) => eventBroker.publish(event),
    clock,
  });

  registerRunRoutes(app, {
    graph,
    runs,
    runCommands,
    comments,
    questions: options.questionRunner?.repository,
    transaction: (callback) => database.transaction(callback),
    publishEvent: (event) => eventBroker.publish(event),
    enqueueRun: options.enqueueRun,
    cancelRun: options.cancelRun,
  });

  registerEdgeRoutes(app, {
    graph,
    database,
    loadSnapshot: loadGraphSnapshot,
    persistEvent: persistEngineEvent,
    publishEvent: (event) => eventBroker.publish(event),
    clock,
  });

  registerNodeRoutes(app, {
    graph,
    database,
    platforms: options.platforms,
    persistEvent: persistEngineEvent,
    publishEvent: (event) => eventBroker.publish(event),
    transaction: (callback) => database.transaction(callback),
    runs,
    onSettled: dispatchSettled,
    clock,
  });

  registerChildRoutes(app, {
    graph,
    runs,
    loadSnapshot: loadGraphSnapshot,
    persistEvent: persistEngineEvent,
    publishEvent: (event) => eventBroker.publish(event),
    transaction: (callback) => database.transaction(callback),
    onSettled: dispatchSettled,
    clock,
  });

  registerTransitionRoutes(app, {
    graph,
    runs,
    workflow,
    comments,
    loadSnapshot: loadGraphSnapshot,
    persistEvent: persistEngineEvent,
    publishEvent: (event) => eventBroker.publish(event),
    transaction: (callback) => database.transaction(callback),
    onSettled: dispatchSettled,
    clock,
  });

  registerSseRoute(app, {
    database,
    eventBroker,
    getBoard: (id) => graph.getBoard(id),
  });

  registerRunCommandRoutes(app, {
    runs,
    graph,
    workflow,
    durableCommands,
    ...(options.cancelRun === undefined
      ? {}
      : { cancelRun: options.cancelRun }),
    persistEvent: persistEngineEvent,
    publishEvent: (event) => eventBroker.publish(event),
    transaction: (callback) => database.transaction(callback),
  });

  registerHealthRoutes(app, {
    database,
    eventBroker,
    ...(options.supervisorHealth === undefined
      ? {}
      : { supervisor: options.supervisorHealth }),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
    ...(options.sweepStaleMs === undefined
      ? {}
      : { sweepStaleMs: options.sweepStaleMs }),
    ...(options.stallAfterMs === undefined
      ? {}
      : { stallAfterMs: options.stallAfterMs }),
    ...(options.walBytesLimit === undefined
      ? {}
      : { walBytesLimit: options.walBytesLimit }),
  });

  /**
   * The engine's own answer to "can this node start, and if not, which level is empty".
   * The screen renders this rather than re-deriving the walk: two implementations of the
   * same rules drifted once already, enabling Run on work the engine then refused.
   */
  app.get("/api/nodes/:id/executor-resolution", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const node = graph.getNode(id);
    if (node === null) {
      throw notFound("node", id);
    }
    const column =
      node.stage_node_id === null
        ? null
        : graph.getStageColumn(node.stage_node_id);
    const board = graph.getBoard(node.board_id);
    if (column === null || board === null) {
      throw new HttpError(
        409,
        "EXECUTOR_UNAVAILABLE",
        "Node execution context is unavailable.",
        {
          issues: [
            {
              level: "stage",
              code: "executor_profile_missing",
              reason: "the node has no stage",
            },
          ],
        },
      );
    }
    return {
      resolution: resolveExecutor({
        node,
        column,
        board,
        profiles: graph.listProviderProfiles(),
        role: "worker",
      }),
    };
  });

  registerArtifactRoutes(app, { graph, workflow, runs });
  registerCommentRoutes(app, { graph, comments });
  registerApprovalRuleRoutes(app, {
    graph,
    rules: new ApprovalRulesRepository(database),
  });
  if (options.questionRunner !== undefined) {
    registerQuestionRoutes(app, {
      graph,
      questions: options.questionRunner.repository,
      runner: options.questionRunner,
    });
  }

  registerProfileRoutes(app, {
    graph,
    database,
    platforms: options.platforms,
    clock,
    ...(options.providers === undefined
      ? {}
      : { providers: options.providers }),
  });

  registerSkillRoutes(app, { skills: options.skills ?? (() => []) });
  registerBrowserRoutes(app, {
    ...(options.browserSessions === undefined
      ? {}
      : { sessions: options.browserSessions }),
    cdpUrl:
      options.browserCdpUrl === undefined
        ? DEFAULT_BROWSER_CDP_URL
        : options.browserCdpUrl,
  });

  return app;
}
