import { randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import {
  boardIdSchema,
  edgeSchema,
  stageNodeSchema,
  type Event,
  type JsonRecord,
} from "@work-graph/contracts";
import { evaluateAllReadiness, type ReadinessResult } from "@work-graph/graph";
import Fastify, {
  type FastifyInstance,
  type FastifyLoggerOptions,
  type FastifyRequest,
} from "fastify";
import { resolveExecutor } from "@work-graph/workflow";
import { policyVersions } from "../db/schema";
import type { PlatformDetectionOptions } from "../providers/detection";
import type { DatabaseHandle } from "../db/client";
import { EventBroker } from "../events";
import { buildBoardStages } from "../graph/board-templates";
import {
  appendEngineEvent,
  assertStageOrderFree as assertStageOrderFreeIn,
  loadGraphSnapshot as loadGraphSnapshotOf,
} from "../graph/engine-state";
import { GraphRepository } from "../graph/repository";
import { CommentRepository } from "../comments/repository";
import type { QuestionRunner } from "../questions/runner";
import { RunRepository } from "../runs/repository";
import { RunCommandError, RunCommandService } from "../runs/commands";
import { RunCommandRepository } from "../runs/commands-repository";
import { DurableRunCommandService } from "../runs/commands-service";
import { ApprovalRulesRepository } from "../runtime/approval-rules";
import { WorkflowMetadataRepository } from "../workflow/repository";
import {
  engineError,
  HttpError,
  installErrorHandler,
  notFound,
  validationError,
} from "./errors";
import { assertUsableDefault } from "../providers/profile-policy";
import { registerChildRoutes } from "./routes/children";
import { registerNodeRoutes } from "./routes/nodes";
import { registerTransitionRoutes } from "./routes/transitions";
import { registerProfileRoutes } from "./routes/profiles";
import { registerSkillRoutes } from "./routes/skills";
import {
  DEFAULT_BROWSER_CDP_URL,
  registerBrowserRoutes,
} from "./routes/browser";
import type { SkillEntry } from "../skills/catalog";
import { registerArtifactRoutes } from "./routes/artifacts";
import { registerCommentRoutes } from "./routes/comments";
import { registerApprovalRuleRoutes } from "./routes/approval-rules";
import { registerQuestionRoutes } from "./routes/questions";
import {
  boardCreateSchema,
  boardPatchSchema,
  stagePatchSchema,
  edgeCreateSchema,
  idParamsSchema,
  nodeQuestionParamsSchema,
  parseInput,
  runIdParamsSchema,
  runRetrySchema,
  runStartSchema,
} from "./schemas";
import { registerSseRoute } from "./sse";
import { registerRunCommandRoutes } from "./run-commands";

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

function latestEventId(database: DatabaseHandle, boardId: string): number {
  const row = database.sqlite
    .prepare("select coalesce(max(id), 0) as id from events where board_id = ?")
    .get(boardId) as { id: number };
  return row.id;
}

function changedReadiness(
  before: readonly ReadinessResult[],
  after: readonly ReadinessResult[],
): string[] {
  const afterByNode = new Map(after.map((result) => [result.node_id, result]));
  return before
    .filter((result) => {
      const next = afterByNode.get(result.node_id);
      return next === undefined || !isDeepStrictEqual(result, next);
    })
    .map((result) => result.node_id)
    .sort();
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
  const graph = new GraphRepository(database);
  const runs = new RunRepository(database);
  const comments = new CommentRepository(database);
  const workflow = new WorkflowMetadataRepository(database);
  const eventBroker = options.eventBroker ?? new EventBroker();
  const runCommands =
    options.runCommands ?? new RunCommandService({ database, runs, graph });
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
    type: Event["type"],
    boardId: string,
    payload: JsonRecord = {},
    nodeId: string | null = null,
    runId: number | null = null,
  ) => appendEngineEvent(runs, type, boardId, payload, nodeId, runId);
  const assertStageOrderFree = (
    boardId: string,
    order: number,
    exceptStageId: string | null,
  ) => assertStageOrderFreeIn(graph, boardId, order, exceptStageId);
  // This engine provisions a workspace for a run that needs one
  // (`workspaceRoot` is passed to the supervisor unconditionally), so every
  // snapshot it hands the readiness evaluator has to say so. Reporting the default
  // — no creation — made every human move into a lane that runs a card answer
  // GRAPH_NOT_READY, and the card could not leave Intake at all.
  const loadGraphSnapshot = (boardId: string) =>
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

  registerNodeRoutes(app, {
    graph,
    database,
    platforms: options.platforms,
    persistEvent: persistEngineEvent,
    publishEvent: (event) => eventBroker.publish(event),
    transaction: (callback) => database.transaction(callback),
    runs,
    onSettled: dispatchSettled,
  });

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

  registerChildRoutes(app, {
    graph,
    runs,
    loadSnapshot: loadGraphSnapshot,
    persistEvent: persistEngineEvent,
    publishEvent: (event) => eventBroker.publish(event),
    transaction: (callback) => database.transaction(callback),
    onSettled: dispatchSettled,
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

  app.get("/health", async () => ({
    status: "ok",
    engine: "ready",
    version: "dev",
  }));

  app.get("/api/boards", async () => {
    const boards = graph.listBoards().map((board) => ({
      ...board,
      latest_event_id: latestEventId(database, board.id),
    }));
    return { boards };
  });

  app.post("/api/boards", async (request, reply) => {
    const input = parseInput(boardCreateSchema, request.body);
    assertUsableDefault(
      graph,
      options.platforms,
      input.default_executor_profile_id,
      "worker",
      "default_executor_profile_id",
    );
    assertUsableDefault(
      graph,
      options.platforms,
      input.default_reviewer_profile_id,
      "reviewer",
      "default_reviewer_profile_id",
    );
    const now = new Date().toISOString();
    const board = database.transaction(() => {
      const created = graph.createBoard({
        id: boardIdSchema.parse(`b_${randomUUID()}`),
        name: input.name,
        goal: input.goal,
        default_executor_profile_id: input.default_executor_profile_id,
        default_reviewer_profile_id: input.default_reviewer_profile_id,
        allow_decompose: input.allow_decompose,
        created_at: now,
        updated_at: now,
      });

      for (const stage of buildBoardStages(
        created.id,
        input.template,
        input.stages,
        now,
      )) {
        graph.createStageNode(stage);
      }

      return created;
    });

    return reply.code(201).send({
      ...board,
      latest_event_id: latestEventId(database, board.id),
    });
  });

  app.patch("/api/boards/:id", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const patch = parseInput(boardPatchSchema, request.body);
    const existing = graph.getBoard(id);
    if (existing === null) {
      throw new HttpError(
        404,
        "BOARD_NOT_FOUND",
        `Board ${id} was not found.`,
        {
          resource: "board",
          id,
        },
      );
    }

    if (patch.default_executor_profile_id !== undefined) {
      assertUsableDefault(
        graph,
        options.platforms,
        patch.default_executor_profile_id,
        "worker",
        "default_executor_profile_id",
      );
    }
    if (patch.default_reviewer_profile_id !== undefined) {
      assertUsableDefault(
        graph,
        options.platforms,
        patch.default_reviewer_profile_id,
        "reviewer",
        "default_reviewer_profile_id",
      );
    }

    const updated = graph.updateBoard(id, {
      ...patch,
      updated_at: new Date().toISOString(),
    });

    return {
      ...updated,
      latest_event_id: latestEventId(database, updated.id),
    };
  });

  app.get("/api/boards/:id/graph", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const board = graph.getBoard(id);
    if (board === null) {
      throw notFound("board", id);
    }

    const snapshot = loadGraphSnapshot(id);
    const readiness = evaluateAllReadiness(snapshot);
    const ready = readiness.filter((result) => result.ready).length;
    const latestEvent = latestEventId(database, id);

    return {
      board: { ...board, latest_event_id: latestEvent },
      stage_nodes: graph.listStageNodes(id),
      work_nodes: graph.listWorkNodes(id),
      columns: snapshot.columns,
      nodes: snapshot.nodes,
      edges: snapshot.edges,
      runs: snapshot.runs,
      interactions: snapshot.interactions,
      latest_event_id: latestEvent,
      readiness,
      readiness_summary: {
        total: readiness.length,
        ready,
        blocked: readiness.length - ready,
      },
    };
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
      node.stage_node_id === null ? null : graph.getColumn(node.stage_node_id);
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

  /**
   * A question the snapshot could not answer, handed to a run.
   *
   * The question is written into the card's requests first: a run reads those, and a
   * run started without one would not know what it was started for. Then the run is
   * queued through the same path a manual start takes, and the row keeps the pointer
   * so the panel can say where the answer went.
   */
  app.post("/api/nodes/:id/questions/:qid/escalate", async (request, reply) => {
    const { id, qid } = parseInput(nodeQuestionParamsSchema, request.params);
    parseInput(runStartSchema, request.body);
    if (options.questionRunner === undefined) {
      throw new HttpError(
        409,
        "QUESTIONS_UNAVAILABLE",
        "Questions are not enabled on this engine.",
      );
    }
    const node = graph.getNode(id);
    if (node === null) throw notFound("node", id);
    const questions = options.questionRunner.repository;
    const question = questions.get(qid);
    if (question === null || question.node_id !== id) {
      throw notFound("question", qid);
    }
    if (question.status === "queued" || question.status === "running") {
      throw new HttpError(
        409,
        "QUESTION_OPEN",
        "This question is still being answered; stop it before handing it to a run.",
        { node_id: id, question_id: qid },
      );
    }
    let queued;
    try {
      // One transaction: the comment, the run, and the hand-over that links the
      // question to it commit together or not at all. The comment is written
      // first, so a refused start would otherwise leave a card holding a request
      // nobody is answering; the link is written last, so a link that cannot be
      // recorded takes the run with it rather than leaving a question pointing at
      // nothing.
      queued = database.transaction(() => {
        comments.create({
          node_id: id,
          author: "human",
          body: `${question.body}\n\n(A question asked beside the card; this run is started to answer it.)`,
        });
        const started = runCommands.startManual(id);
        const handed = questions.handedTo(qid, started.run.id);
        return { ...started, handed };
      });
    } catch (error) {
      if (!(error instanceof RunCommandError)) throw error;
      throw new HttpError(
        error.code === "NODE_NOT_FOUND" ? 404 : 409,
        error.code,
        error.message,
        error.details,
      );
    }
    for (const event of queued.events) eventBroker.publish(event);
    options.enqueueRun?.(queued.run.id);
    return reply
      .code(201)
      .send({ run: queued.run, question: queued.handed ?? question });
  });

  app.post("/api/nodes/:id/runs", async (request, reply) => {
    const { id } = parseInput(idParamsSchema, request.params);
    parseInput(runStartSchema, request.body);
    let queued;
    try {
      queued = runCommands.startManual(id);
    } catch (error) {
      if (!(error instanceof RunCommandError)) throw error;
      const status = error.code === "NODE_NOT_FOUND" ? 404 : 409;
      throw new HttpError(status, error.code, error.message, error.details);
    }
    for (const event of queued.events) eventBroker.publish(event);
    options.enqueueRun?.(queued.run.id);
    return reply
      .code(201)
      .send({ run: queued.run, event_id: queued.events[0]!.id });
  });

  app.post("/api/runs/:id/retry", async (request, reply) => {
    const { id } = parseInput(runIdParamsSchema, request.params);
    const input = parseInput(runRetrySchema, request.body);
    const failed = runs.getRun(id);
    if (failed === null) {
      throw notFound("run", id);
    }
    let queued;
    try {
      queued = runCommands.replacementFor(failed, input);
    } catch (error) {
      if (!(error instanceof RunCommandError)) throw error;
      // A missing node is a missing resource; everything else the service
      // refuses is a conflict with state the caller can see.
      throw new HttpError(
        error.code === "NODE_NOT_FOUND" ? 404 : 409,
        error.code,
        error.message,
        error.details,
      );
    }
    for (const event of queued.events) eventBroker.publish(event);
    options.enqueueRun?.(queued.run.id);
    return reply
      .code(201)
      .send({ run: queued.run, event_id: queued.events[0]!.id });
  });

  app.post("/api/runs/:id/cancel", async (request) => {
    const { id } = parseInput(runIdParamsSchema, request.params);
    parseInput(runStartSchema, request.body);
    if (options.cancelRun === undefined) {
      throw new HttpError(
        409,
        "RUNTIME_UNAVAILABLE",
        "Run supervisor is unavailable.",
      );
    }
    const cancelled = await options.cancelRun(id);
    if (!cancelled) {
      throw new HttpError(
        409,
        "RUN_NOT_CANCELLABLE",
        "Run is not active or not owned by this engine.",
      );
    }
    return { cancelled: true };
  });

  registerProfileRoutes(app, {
    graph,
    database,
    platforms: options.platforms,
  });

  registerSkillRoutes(app, { skills: options.skills ?? (() => []) });
  registerBrowserRoutes(app, {
    cdpUrl:
      options.browserCdpUrl === undefined
        ? DEFAULT_BROWSER_CDP_URL
        : options.browserCdpUrl,
  });

  app.patch("/api/stages/:id", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const stage = graph.getStageNode(id);
    if (stage === null) {
      throw notFound("stage", id);
    }
    const patch = parseInput(stagePatchSchema, request.body);
    // A patch leaves out the fields it does not change, so each one falls back to
    // the stage it already has rather than to the contract's default.
    const next = {
      title: patch.name ?? stage.title,
      body: patch.description ?? stage.body,
      workflow_state: patch.workflow_state ?? stage.workflow_state,
      order: patch.order ?? stage.order,
      guide_markdown: patch.guide_markdown ?? stage.stage.guide_markdown,
      color_token:
        patch.color_token === undefined
          ? stage.stage.color_token
          : patch.color_token,
      icon: patch.icon === undefined ? stage.stage.icon : patch.icon,
      policy: patch.policy ?? stage.stage.policy,
      retry_policy: patch.retry_policy ?? stage.stage.retry_policy,
      default_executor_profile_id:
        patch.default_executor_profile_id === undefined
          ? stage.stage.default_executor_profile_id
          : patch.default_executor_profile_id,
      default_reviewer_profile_id:
        patch.default_reviewer_profile_id === undefined
          ? stage.stage.default_reviewer_profile_id
          : patch.default_reviewer_profile_id,
    };
    assertUsableDefault(
      graph,
      options.platforms,
      next.default_executor_profile_id,
      "worker",
      "default_executor_profile_id",
      { requirePlatform: false },
    );
    assertUsableDefault(
      graph,
      options.platforms,
      next.default_reviewer_profile_id,
      "reviewer",
      "default_reviewer_profile_id",
      { requirePlatform: false },
    );
    assertStageOrderFree(stage.board_id, next.order, id);

    const now = new Date().toISOString();
    const policyVersion = stage.stage.policy_version + 1;
    const updatedStage = stageNodeSchema.parse({
      ...stage,
      title: next.title,
      body: next.body,
      workflow_state: next.workflow_state,
      order: next.order,
      stage: {
        ...stage.stage,
        description: next.body,
        guide_markdown: next.guide_markdown,
        color_token: next.color_token,
        icon: next.icon,
        policy: next.policy,
        default_executor_profile_id: next.default_executor_profile_id,
        default_reviewer_profile_id: next.default_reviewer_profile_id,
        retry_policy: next.retry_policy,
        policy_version: policyVersion,
      },
      updated_at: now,
    });

    const write = database.transaction(() => {
      const updated = graph.updateStageNode(updatedStage);
      database.orm
        .insert(policyVersions)
        .values({
          id: `pv_${randomUUID()}`,
          boardId: updated.board_id,
          // The stage is the row that owns this policy; the column id it mirrors is
          // this stage's id, kept because older rows were written that way.
          columnId: updated.id,
          stageNodeId: updated.id,
          version: policyVersion,
          policyJson: JSON.stringify(updated.stage.policy),
          createdBy: "user",
          createdAt: now,
        })
        .run();
      const event = persistEngineEvent(
        "node.updated",
        updated.board_id,
        {},
        updated.id,
      );
      return { updated, event };
    });
    eventBroker.publish(write.event);

    return graph.getStageNode(id)!;
  });

  app.post("/api/edges", async (request, reply) => {
    const input = parseInput(edgeCreateSchema, request.body);
    if (graph.getBoard(input.board_id) === null) {
      throw notFound("board", input.board_id);
    }

    const source = graph.getNode(input.source_node_id);
    if (source === null) {
      throw notFound("node", input.source_node_id);
    }
    const target = graph.getNode(input.target_node_id);
    if (target === null) {
      throw notFound("node", input.target_node_id);
    }
    if (
      source.board_id !== input.board_id ||
      target.board_id !== input.board_id
    ) {
      throw validationError("Edge endpoints must belong to the board.", [
        {
          path: ["board_id"],
          message: "Both edge endpoints must belong to board_id.",
        },
      ]);
    }

    const candidate = edgeSchema.parse({
      id: `e_${randomUUID()}`,
      board_id: input.board_id,
      source_node_id: input.source_node_id,
      target_node_id: input.target_node_id,
      type: input.type,
      required: input.required,
      label: input.label,
      metadata: input.metadata,
      created_at: new Date().toISOString(),
    });

    const write = database.transaction(() => {
      const edge = graph.createEdge(candidate);
      const event = persistEngineEvent("edge.created", edge.board_id, {
        edge_id: edge.id,
        source_node_id: edge.source_node_id,
        target_node_id: edge.target_node_id,
        type: edge.type,
      });
      return { edge, event };
    });
    eventBroker.publish(write.event);

    return reply.code(201).send(write.edge);
  });

  app.delete("/api/edges/:id", async (request) => {
    const { id } = parseInput(idParamsSchema, request.params);
    const existing = graph.getEdge(id);
    if (existing === null) {
      throw notFound("edge", id);
    }

    const before = evaluateAllReadiness(loadGraphSnapshot(existing.board_id));
    const write = database.transaction(() => {
      const deleted = graph.deleteEdge(id);
      if (!deleted) {
        throw notFound("edge", id);
      }
      const event = persistEngineEvent("edge.removed", existing.board_id, {
        edge_id: existing.id,
        source_node_id: existing.source_node_id,
        target_node_id: existing.target_node_id,
        type: existing.type,
      });
      return { deleted, event };
    });
    eventBroker.publish(write.event);
    const after = evaluateAllReadiness(loadGraphSnapshot(existing.board_id));

    return {
      deleted: write.deleted,
      readiness_changed: changedReadiness(before, after),
    };
  });

  return app;
}
