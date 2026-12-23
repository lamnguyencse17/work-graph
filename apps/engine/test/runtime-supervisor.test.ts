import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  retryPolicySchema,
  type Event,
  type ProviderInteractionPayload,
  type RetryPolicy,
} from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DatabaseHandle } from "../src/db/client";
import { closeDatabase, openDatabase } from "../src/db/client";
import { EventBroker } from "../src/events";
import { CommentRepository } from "../src/comments/repository";
import { GraphRepository } from "../src/graph/repository";
import { RunQueueRepository } from "../src/runtime/queue";
import { HERMES_TIER2_CAPABILITIES } from "../src/providers/hermes/discovery";
import {
  ProviderRunError,
  type ProviderCommandInput,
  type RunProvider,
  type RunProviderOutput,
} from "../src/runtime/provider";
import { RunCommandError, type RunCommandService } from "../src/runs/commands";
import { RunSupervisor } from "../src/runtime/supervisor";
import { acquireOwnerLock } from "../src/runtime/owner-lock";
import { ApprovalRulesRepository } from "../src/runtime/approval-rules";
import { SimulatedProvider } from "../src/runtime/simulated-provider";
import { RunCommandRepository } from "../src/runs/commands-repository";
import { linkDirectory } from "./support/symlink";
import { DurableRunCommandService } from "../src/runs/commands-service";
import { RunRepository, type CreateRunInput } from "../src/runs/repository";
import { WorkflowMetadataRepository } from "../src/workflow/repository";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-29T00:00:00.000Z";
const BOARD_ID = "b_primary";
const COLUMN_ID = "c_todo";
const NODE_ID = "n_primary";
const PROFILE_ID = "profile_primary";
const OWNER = "engine_test";
const DEFAULT_POLICY: RetryPolicy = retryPolicySchema.parse({
  max_attempts: 2,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
});

type ProviderInput = Parameters<RunProvider["execute"]>[0];
type SupervisorOptions = ConstructorParameters<typeof RunSupervisor>[0];

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

class ManualClock {
  now = CREATED_AT;
  readonly sleepers: Array<{ at: number; resolve: () => void }> = [];

  clock = (): string => this.now;

  sleep = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => {
      this.sleepers.push({
        at: new Date(this.now).getTime() + milliseconds,
        resolve,
      });
    });

  advance(milliseconds: number): void {
    const target = new Date(this.now).getTime() + milliseconds;
    for (;;) {
      const due = this.sleepers
        .filter((sleeper) => sleeper.at <= target)
        .sort((left, right) => left.at - right.at)[0];
      if (due === undefined) break;
      this.sleepers.splice(this.sleepers.indexOf(due), 1);
      this.now = new Date(due.at).toISOString();
      due.resolve();
    }
    this.now = new Date(target).toISOString();
  }
}

class GateProvider implements RunProvider {
  readonly entered = deferred();
  readonly inputs: ProviderInput[] = [];
  readonly error: Error | null;

  constructor(error: Error | null = null) {
    this.error = error;
  }

  async *execute(input: ProviderInput): AsyncIterable<RunProviderOutput> {
    this.inputs.push(input);
    yield {
      type: "progress",
      payload: { step: 1, total: 1, message: "Provider entered." },
    };
    this.entered.resolve();
    await new Promise<void>((resolve) => {
      if (input.signal.aborted) {
        resolve();
        return;
      }
      input.signal.addEventListener("abort", () => resolve(), { once: true });
    });
    if (input.signal.aborted) return;
    if (this.error !== null) throw this.error;
    yield { type: "assistant.message.delta", payload: { text: "Finished." } };
    // A live provider ends its stream with a terminal record; without one the run
    // has no result to record and settles as failed.
    yield { type: "completion", payload: { summary: "Finished." } };
  }
}

class FailingProvider implements RunProvider {
  constructor(private readonly error: Error) {}

  execute(): AsyncIterable<RunProviderOutput> {
    const error = this.error;
    return {
      [Symbol.asyncIterator]() {
        return {
          next: async (): Promise<never> => {
            throw error;
          },
        };
      },
    };
  }
}

/**
 * A run that met a step only a person can take: it finished its turn by naming
 * the step, which is the one thing an adapter with no dialog channel can do.
 */
class HumanActionProvider implements RunProvider {
  constructor(private readonly line: string) {}

  execute(): AsyncIterable<RunProviderOutput> {
    const line = this.line;
    return {
      async *[Symbol.asyncIterator]() {
        yield {
          type: "assistant.message.delta",
          payload: { text: "The report page asked for a sign-in." },
        };
        yield {
          type: "completion",
          payload: {
            summary: `The report page asked for a sign-in.\n${line}`,
          },
        };
      },
    };
  }
}

/**
 * One turn's figures as the adapters actually report them: the same tokens more
 * than once, from overlapping records, and only the last of them complete. A
 * fixture that emitted one record per turn proved the arithmetic was associative
 * while the real shape was triple counted.
 */
class UsageProvider implements RunProvider {
  constructor(private readonly turns = 1) {}

  execute(): AsyncIterable<RunProviderOutput> {
    const turns = this.turns;
    return {
      async *[Symbol.asyncIterator]() {
        for (let turn = 1; turn <= turns; turn += 1) {
          yield {
            type: "usage.recorded",
            payload: { usage: { input_tokens: 26739 }, turn },
          };
          yield { type: "assistant.message.delta", payload: { text: "ready" } };
          yield {
            type: "usage.recorded",
            payload: { usage: { output_tokens: 111 }, turn },
          };
          yield {
            type: "usage.recorded",
            payload: {
              usage: {
                input_tokens: 26739,
                output_tokens: 111,
                total_tokens: 26850,
              },
              turn,
            },
          };
        }
        yield { type: "completion", payload: { summary: "ready" } };
      },
    };
  }
}

/** A provider with no turns to distinguish, like Hermes's single terminal record. */
class SingleUsageProvider implements RunProvider {
  constructor(private readonly padding = 0) {}

  execute(): AsyncIterable<RunProviderOutput> {
    const padding = this.padding;
    return {
      async *[Symbol.asyncIterator]() {
        for (let index = 0; index < padding; index += 1) {
          yield {
            type: "assistant.message.delta",
            payload: { text: `step ${index}` },
          };
        }
        yield {
          type: "usage.recorded",
          payload: { usage: { input_tokens: 4, output_tokens: 2 } },
        };
        yield { type: "completion", payload: { summary: "step" } };
      },
    };
  }
}

class SessionProvider implements RunProvider {
  async *execute(): AsyncIterable<RunProviderOutput> {
    yield { type: "session", payload: { session_id: "session-1" } };
    yield {
      type: "assistant.message.delta",
      payload: { text: "Session bound." },
    };
    yield { type: "completion", payload: { summary: "Session bound." } };
  }
}

/** Completes on release, so a test can act while the provider is still running. */
class GatedCompletionProvider implements RunProvider {
  readonly entered = deferred();
  readonly gate = deferred();
  settled = false;

  async *execute(): AsyncIterable<RunProviderOutput> {
    try {
      this.entered.resolve();
      await this.gate.promise;
      yield { type: "completion", payload: { summary: "Done." } };
    } finally {
      this.settled = true;
    }
  }

  sendCommand(_input: ProviderCommandInput): void | Promise<void> {
    // The fixture answers nothing; the seam only needs the method to exist.
  }
}

class ReclaimingProvider implements RunProvider {
  readonly entered = deferred();
  readonly releaseGate = deferred();
  settled = false;

  async *execute(): AsyncIterable<RunProviderOutput> {
    try {
      yield { type: "progress", payload: { text: "before-reclaim" } };
      this.entered.resolve();
      await this.releaseGate.promise;
      yield { type: "progress", payload: { text: "after-reclaim" } };
    } finally {
      this.settled = true;
    }
  }
}

class CapacityProbeProvider implements RunProvider {
  readonly firstEntered = deferred();
  readonly inputs: ProviderInput[] = [];
  private calls = 0;

  async *execute(input: ProviderInput): AsyncIterable<RunProviderOutput> {
    this.inputs.push(input);
    this.calls += 1;
    if (this.calls === 1) {
      this.firstEntered.resolve();
      await new Promise<void>(() => {});
    }
    yield* new SimulatedProvider().execute(input);
  }
}

/** Holds every turn open, recording which platform it was asked to run. */
class PlatformGateProvider implements RunProvider {
  readonly platforms: string[] = [];

  async *execute(input: ProviderInput): AsyncIterable<RunProviderOutput> {
    this.platforms.push(input.run.platform);
    yield {
      type: "progress",
      payload: { step: 1, total: 1, message: "Provider entered." },
    };
    await new Promise<void>((resolve) => {
      if (input.signal.aborted) {
        resolve();
        return;
      }
      input.signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }
}

class HangingProvider implements RunProvider {
  readonly entered = deferred();

  async *execute(): AsyncIterable<RunProviderOutput> {
    this.entered.resolve();
    await new Promise<void>(() => {});
    yield* [];
  }
}

/** A live provider that accepts mid-run input, holding the run open. */
class SteeringProvider implements RunProvider {
  readonly entered = deferred();
  readonly commands: ProviderCommandInput[] = [];

  async *execute(input: ProviderInput): AsyncIterable<RunProviderOutput> {
    yield {
      type: "progress",
      payload: { step: 1, total: 1, message: "Waiting for input." },
    };
    this.entered.resolve();
    await new Promise<void>((resolve) => {
      if (input.signal.aborted) {
        resolve();
        return;
      }
      input.signal.addEventListener("abort", () => resolve(), { once: true });
    });
  }

  sendCommand(input: ProviderCommandInput): void | Promise<void> {
    this.commands.push(input);
  }
}

/** A steering provider that records the delivery and then fails it. */
class ThrowingSteerProvider extends SteeringProvider {
  calls = 0;

  override sendCommand(): void {
    this.calls += 1;
    throw new Error("Provider refused the write.");
  }
}

/** A steering provider whose delivery stays in flight until released. */
class BlockingSteerProvider extends SteeringProvider {
  readonly blocked = deferred();
  readonly released = deferred();

  override sendCommand(input: ProviderCommandInput): Promise<void> {
    // The base implementation resolves without side effects; the fixture only
    // needs it invoked so the delivery path runs as it does in production.
    void super.sendCommand(input);
    this.blocked.resolve();
    return this.released.promise;
  }
}

class ForgedOutputProvider implements RunProvider {
  async *execute(): AsyncIterable<RunProviderOutput> {
    yield {
      type: "node.updated",
      payload: {},
    } as unknown as RunProviderOutput;
  }
}

const directories: string[] = [];
const supervisors: RunSupervisor[] = [];
let handle: DatabaseHandle;
let runs: RunRepository;
let queue: RunQueueRepository;
let graph: GraphRepository;
let workflow: WorkflowMetadataRepository;
let broker: EventBroker;
let clock: ManualClock;
let workspaceRoot: string;
let published: Event[];

function insertNode(id: string, policy: RetryPolicy = DEFAULT_POLICY): void {
  handle.sqlite
    .prepare(
      `insert into nodes (id, board_id, title, body, workflow_state, stage_node_id, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      BOARD_ID,
      `Node ${id}`,
      "Test node",
      "todo",
      COLUMN_ID,
      JSON.stringify(policy),
      CREATED_AT,
      CREATED_AT,
    );
}

function insertStage(id: string, state: string, order: number): void {
  handle.sqlite
    .prepare(
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, 'stage', ?, '', ?, ?, ?, '{}', ?, ?)`,
    )
    .run(
      id,
      BOARD_ID,
      state,
      state,
      order,
      JSON.stringify({
        description: "Ready",
        guide_markdown: "Ready",
        color_token: null,
        icon: null,
        policy: { allowed_from: [state], allowed_to: ["todo"] },
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      }),
      CREATED_AT,
      CREATED_AT,
    );
}

function setColumnPolicy(
  columnId: string,
  policy: Record<string, unknown>,
): void {
  const row = handle.sqlite
    .prepare("select stage_json from nodes where id = ?")
    .get(columnId) as { stage_json: string };
  const stage = JSON.parse(row.stage_json) as Record<string, unknown>;
  handle.sqlite
    .prepare("update nodes set stage_json = ? where id = ?")
    .run(JSON.stringify({ ...stage, policy }), columnId);
}

function runInput(nodeId = NODE_ID): CreateRunInput {
  return {
    node_id: ids.nodeId(nodeId),
    platform: "hermes",
    model: "model-a",
    executor_profile_id: PROFILE_ID,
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

function createRun(nodeId = NODE_ID, policy: RetryPolicy = DEFAULT_POLICY) {
  const run = runs.createRun(runInput(nodeId));
  appendQueuedSnapshot(run.id, policy);
  return run;
}

function makeSupervisor(
  provider?: RunProvider,
  overrides: Partial<SupervisorOptions> = {},
): RunSupervisor {
  const supervisor = new RunSupervisor({
    database: handle,
    queue,
    runs,
    workflow,
    graph,
    eventBroker: broker,
    workspaceRoot,
    ...(provider === undefined ? {} : { provider }),
    owner: OWNER,
    clock: clock.clock,
    sleep: clock.sleep,
    ...overrides,
  });
  supervisors.push(supervisor);
  return supervisor;
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error("Condition did not become true.");
}

function makeDurableCommands(): DurableRunCommandService {
  return new DurableRunCommandService({
    commands: new RunCommandRepository(handle),
    runs,
    clock: clock.clock,
  });
}

function commandEvents(runId: number, type: string): Event[] {
  return runs.listRunEvents(runId).filter((event) => event.type === type);
}

function eventTypes(runId: number): string[] {
  return runs.listRunEvents(runId).map((event) => event.type);
}

function appendQueuedSnapshot(runId: number, policy: RetryPolicy): Event {
  const run = runs.getRun(runId)!;
  const event = runs.appendEvent({
    board_id: ids.boardId(BOARD_ID),
    node_id: run.node_id,
    run_id: run.id,
    type: "run.queued",
    actor_type: "engine",
    actor_id: "engine",
    payload: {
      platform: run.platform,
      model: run.model,
      attempt: run.attempt,
      retry_policy: policy,
    },
  });
  broker.publish(event);
  return event;
}

beforeEach(() => {
  const directory = mkdtempSync(
    join(tmpdir(), "work-graph-supervisor-"),
  );
  directories.push(directory);
  workspaceRoot = join(directory, "workspaces");
  clock = new ManualClock();
  handle = openDatabase(join(directory, "work-graph.sqlite"));
  handle.sqlite
    .prepare(
      "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .run(
      PROFILE_ID,
      "hermes",
      "Primary",
      // Contract-shaped: the graph repository parses profiles strictly, and a
      // planner that reads them cannot work from a string model list.
      '[{"id":"model-a"}]',
      "{}",
      '{"allowed_tools":[],"denied_tools":[],"filesystem_scope":"workspace","network_access":false}',
      CREATED_AT,
      CREATED_AT,
    );
  handle.sqlite
    .prepare(
      "insert into boards (id, name, goal, created_at, updated_at) values (?, ?, ?, ?, ?)",
    )
    .run(BOARD_ID, "Primary", "Test board", CREATED_AT, CREATED_AT);
  handle.sqlite
    .prepare(
      `insert into nodes (id, board_id, kind, title, body, workflow_state, "order", stage_json, retry_policy_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      COLUMN_ID,
      BOARD_ID,
      "stage",
      "Todo",
      "",
      "todo",
      0,
      JSON.stringify({
        description: "Start here.",
        guide_markdown: "Start here.",
        color_token: null,
        icon: null,
        policy: { allowed_from: ["todo"], allowed_to: ["ready"] },
        default_executor_profile_id: null,
        default_reviewer_profile_id: null,
        retry_policy: {},
        policy_version: 1,
      }),
      "{}",
      CREATED_AT,
      CREATED_AT,
    );
  insertNode(NODE_ID);
  runs = new RunRepository(handle);
  queue = new RunQueueRepository(handle, clock.clock);
  graph = new GraphRepository(handle);
  workflow = new WorkflowMetadataRepository(handle);
  broker = new EventBroker();
  published = [];
  broker.subscribe(BOARD_ID, {
    enqueue(event) {
      published.push(event);
      return true;
    },
    close() {},
  });
});

afterEach(async () => {
  await Promise.allSettled(supervisors.splice(0).map((item) => item.stop()));
  vi.restoreAllMocks();
  closeDatabase(handle);
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

describe("SimulatedProvider", () => {
  it("emits a bounded progress stream and finishes", async () => {
    const run = createRun();
    const output: RunProviderOutput[] = [];
    for await (const item of new SimulatedProvider().execute({
      run,
      workspacePath: workspaceRoot,
      signal: new AbortController().signal,
    })) {
      output.push(item);
    }

    expect(output.map((item) => item.type)).toEqual([
      "progress",
      "progress",
      "progress",
      "assistant.message.delta",
      "assistant.message.delta",
      "completion",
    ]);
    expect(output[0]!.payload).toEqual({
      step: 1,
      total: 3,
      message: "Prepared workspace.",
    });
    expect(output[3]!.payload).toEqual({ text: "Simulated " });
    expect(output[4]!.payload).toEqual({ text: "run completed." });
  });

  it("stops before emitting when the signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    const stream = new SimulatedProvider().execute({
      run: createRun(),
      workspacePath: workspaceRoot,
      signal: controller.signal,
    });

    await expect(stream[Symbol.asyncIterator]().next()).rejects.toThrow();
  });
});

describe("RunSupervisor", () => {
  it("completes with the default provider, a workspace, and durable published events", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    const stored = runs.getRun(queued.id)!;
    expect(stored).toMatchObject({
      status: "completed",
      workspace_id: `w_${queued.id}`,
      started_at: CREATED_AT,
      ended_at: CREATED_AT,
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
      error: null,
    });
    const workspace = workflow.getWorkspace(stored.workspace_id!)!;
    expect(workspace.path).toBe(
      join(realpathSync(workspaceRoot), BOARD_ID, NODE_ID, `run-${queued.id}`),
    );
    expect(existsSync(workspace.path)).toBe(true);
    expect(eventTypes(queued.id)).toEqual([
      "run.queued",
      "run.started",
      "run.progress",
      "run.progress",
      "run.progress",
      "assistant.message.delta",
      "assistant.message.delta",
      "run.completed",
    ]);
    expect(runs.listRunEvents(queued.id)[0]!.payload).toMatchObject({
      attempt: 1,
      retry_policy: DEFAULT_POLICY,
    });
    for (const event of runs.listRunEvents(queued.id)) {
      expect(event.payload.attempt).toBe(1);
    }
    expect(published.map((event) => event.id)).toEqual(
      runs.listRunEvents(queued.id).map((event) => event.id),
    );
  });

  it("writes the run's answer into the card's thread, once", async () => {
    const comments = new CommentRepository(handle);
    const queued = createRun();
    const supervisor = makeSupervisor(undefined, { comments });
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    const thread = comments.list(NODE_ID);
    const answer = thread.filter((comment) => comment.run_id === queued.id);
    expect(answer).toHaveLength(1);
    expect(answer[0]?.author).toBe("agent");
    // The summary the run ended on, not a paraphrase: the thread says what the run
    // said, and the request it answered stays beside it.
    expect(answer[0]?.body.length).toBeGreaterThan(0);
    // An answer is not a request: the next brief must not carry it.
    expect(comments.pending(NODE_ID)).toEqual([]);
  });

  it("hands a human step to the card and keeps the marker out of the thread", async () => {
    const comments = new CommentRepository(handle);
    const queued = createRun();
    const supervisor = makeSupervisor(
      new HumanActionProvider(
        "HUMAN_REQUIRED mfa https://app.example.com/signin?next=%2Freports — enter the code from the authenticator app",
      ),
      { comments },
    );
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    // The run finished its turn, so it is completed: a step only a person can take
    // is not a failure, it is a wall the engine cannot get past by itself.
    expect(runs.getRun(queued.id)?.status).toBe("completed");
    expect(runs.completionSummary(queued.id)).toBe(
      "The report page asked for a sign-in.",
    );
    // The card carries the hand-off, and its fields are the ones the route and
    // the panel read: the run that wrote it, the kind, the page, and the sentence.
    expect(graph.getNode(NODE_ID)?.metadata).toMatchObject({
      human_required: {
        run_id: queued.id,
        kind: "mfa",
        url: "https://app.example.com/signin?next=%2Freports",
        host: "app.example.com",
        instruction: "enter the code from the authenticator app",
      },
    });
    expect(eventTypes(queued.id)).toContain("node.human_required");
    // The sentinel is a protocol, not prose: a person reads the card, not the
    // marker, and the thread quotes the answer without it.
    expect(
      comments
        .list(NODE_ID)
        .some((comment) => comment.body.includes("HUMAN_REQUIRED")),
    ).toBe(false);
  });

  it("moves a finished card to the state its lane names", async () => {
    insertStage("c_ready", "ready", 1);
    const queued = createRun();
    setColumnPolicy(COLUMN_ID, {
      allowed_from: ["todo"],
      allowed_to: ["ready"],
      advance_on_complete: "ready",
    });
    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    // The lane is a step, not a destination: a card that finished its work in it
    // leaves, and the move is recorded as the board's own decision.
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("ready");
    expect(eventTypes(queued.id)).toContain("node.transition_accepted");
  });

  it("stops a finished card at a lane that asks a person", async () => {
    insertStage("c_ready", "ready", 1);
    const queued = createRun();
    setColumnPolicy(COLUMN_ID, {
      allowed_from: ["todo"],
      allowed_to: ["ready"],
      advance_on_complete: "ready",
    });
    // The lane the card would advance into asks for a reviewer, so the move is a
    // person's to make. The engine entering anyway would be the approval it exists
    // to require being skipped.
    setColumnPolicy("c_ready", {
      allowed_from: ["todo", "ready"],
      allowed_to: ["ready"],
      approval_policy: "reviewer_required",
    });
    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("todo");
    expect(eventTypes(queued.id)).not.toContain("node.transition_accepted");
    // The card must not read as stuck: the note names the lane that is waiting,
    // and the card shows it until a person moves the card.
    expect(graph.getNode(NODE_ID)?.metadata).toMatchObject({
      advance_pending: {
        run_id: queued.id,
        from_stage: COLUMN_ID,
        to_state: "ready",
        reason: "approval_required",
      },
    });
  });

  it("advances a finished card into a conditional lane the run satisfied", async () => {
    insertStage("c_ready", "ready", 1);
    const queued = createRun();
    setColumnPolicy(COLUMN_ID, {
      allowed_from: ["todo"],
      allowed_to: ["ready"],
      advance_on_complete: "ready",
    });
    // The lane asks nothing of a person; it asks for evidence, and this run has it.
    setColumnPolicy("c_ready", {
      allowed_from: ["todo", "ready"],
      allowed_to: ["ready"],
      approval_policy: "conditional",
      // A condition that is not asking for anyone: the run's evidence is what
      // the lane required, so there is nothing left for a person to add.
      approval_condition: {
        fact: "review_decision_recorded",
        operator: "eq",
        value: true,
      },
      required_checks: ["pnpm test"],
    });
    workflow.createCheckResult({
      id: "chk_1",
      board_id: BOARD_ID,
      node_id: NODE_ID,
      run_id: queued.id,
      name: "pnpm test",
      status: "passed",
      evidence: {},
      created_at: CREATED_AT,
    });

    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    // The condition is the approval: a person's drag would have added nothing.
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("ready");
    expect(eventTypes(queued.id)).toContain("node.transition_accepted");
    expect(graph.getNode(NODE_ID)?.metadata?.advance_pending).toBeUndefined();
  });

  it("parks a finished card in a conditional lane whose check did not pass", async () => {
    insertStage("c_ready", "ready", 1);
    const queued = createRun();
    setColumnPolicy(COLUMN_ID, {
      allowed_from: ["todo"],
      allowed_to: ["ready"],
      advance_on_complete: "ready",
    });
    setColumnPolicy("c_ready", {
      allowed_from: ["todo", "ready"],
      allowed_to: ["ready"],
      approval_policy: "conditional",
      // A condition that is not asking for anyone: the run's evidence is what
      // the lane required, so there is nothing left for a person to add.
      approval_condition: {
        fact: "review_decision_recorded",
        operator: "eq",
        value: true,
      },
      required_checks: ["pnpm test"],
    });
    // A failing check is not evidence the lane's condition was met, and a
    // skipped one would not be either: only a pass advances the card.
    workflow.createCheckResult({
      id: "chk_1",
      board_id: BOARD_ID,
      node_id: NODE_ID,
      run_id: queued.id,
      name: "pnpm test",
      status: "failed",
      evidence: {},
      created_at: CREATED_AT,
    });

    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("todo");
    expect(eventTypes(queued.id)).not.toContain("node.transition_accepted");
    expect(graph.getNode(NODE_ID)?.metadata).toMatchObject({
      advance_pending: { run_id: queued.id, to_state: "ready" },
    });
  });

  it("parks a conditional lane whose condition is asking for a person", async () => {
    insertStage("c_ready", "ready", 1);
    const queued = createRun();
    setColumnPolicy(COLUMN_ID, {
      allowed_from: ["todo"],
      allowed_to: ["ready"],
      advance_on_complete: "ready",
    });
    // Every required check passed, but the lane's condition is the fact that a
    // review decision exists — and none was recorded, so the met condition is
    // the one that asks for a person. Requirements alone must not open the lane.
    setColumnPolicy("c_ready", {
      allowed_from: ["todo", "ready"],
      allowed_to: ["ready"],
      approval_policy: "conditional",
      approval_condition: {
        fact: "review_decision_recorded",
        operator: "eq",
        value: false,
      },
      required_checks: ["pnpm test"],
    });
    workflow.createCheckResult({
      id: "chk_1",
      board_id: BOARD_ID,
      node_id: NODE_ID,
      run_id: queued.id,
      name: "pnpm test",
      status: "passed",
      evidence: {},
      created_at: CREATED_AT,
    });

    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("todo");
    expect(eventTypes(queued.id)).not.toContain("node.transition_accepted");
  });

  it("carries a follow-up into Running and puts it back where it started", async () => {
    // A card in Decision is work in progress while its follow-up executes: the
    // lane says where the card stands, and Running is where a live run stands.
    insertStage("c_review", "review", 1);
    insertStage("c_running", "running", 2);
    graph.updateWorkNode(NODE_ID, {
      workflow_state: "review",
      stage_node_id: ids.stageId("c_review"),
    });
    setColumnPolicy("c_review", {
      allowed_from: ["review"],
      allowed_to: ["review", "running", "done"],
    });
    setColumnPolicy("c_running", {
      allowed_from: ["running"],
      allowed_to: ["running", "review", "done"],
    });
    const queued = runs.createRun({ ...runInput(), origin_state: "review" });
    appendQueuedSnapshot(queued.id, DEFAULT_POLICY);

    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    // Back in Decision, where the person has to approve the move: a run does not
    // decide what happens to the card it ran on.
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("review");
    expect(graph.getNode(NODE_ID)?.stage_node_id).toBe("c_review");
  });

  it("tells the dispatcher when a settlement hands the card to Ready", async () => {
    // A finished run that moves its card into Ready is asking for the next step
    // to be taken. Without this callback the flow stops at every step and waits
    // for a click, which is the thing the default board does itself.
    insertStage("c_ready", "ready", 1);
    const queued = createRun();
    setColumnPolicy(COLUMN_ID, {
      allowed_from: ["todo"],
      allowed_to: ["ready"],
      advance_on_complete: "ready",
    });
    const settled: string[] = [];
    const supervisor = makeSupervisor(undefined, {
      onSettled: (nodeId) => settled.push(nodeId),
    });

    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    expect(settled).toEqual([NODE_ID]);
  });

  it("does not dispatch a card a settled run parked in Review", async () => {
    // Review is where a person decides. Asking the dispatcher here would start a
    // run on a card that is waiting for a human, and the reviewer's turn would
    // race it.
    insertStage("c_review", "review", 1);
    const queued = createRun();
    setColumnPolicy(COLUMN_ID, {
      allowed_from: ["todo"],
      allowed_to: ["review"],
      advance_on_complete: "review",
    });
    const settled: string[] = [];
    const supervisor = makeSupervisor(undefined, {
      onSettled: (nodeId) => settled.push(nodeId),
    });

    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    expect(settled).toEqual([]);
  });

  it("publishes nothing a rolled-back settlement raised", async () => {
    // The card's move is raised inside the settlement's transaction, before the
    // terminal write. If that write fails, the rows roll back — and an event
    // already sent to the stream would describe a transition that never
    // committed, which the client cannot un-read.
    insertStage("c_ready", "ready", 1);
    createRun();
    setColumnPolicy(COLUMN_ID, {
      allowed_from: ["todo"],
      allowed_to: ["ready"],
      advance_on_complete: "ready",
    });
    let failing = true;
    const realFinish = queue.finishOwned.bind(queue);
    const finish = vi
      .spyOn(queue, "finishOwned")
      .mockImplementation((...args: Parameters<typeof realFinish>) => {
        if (failing) throw new Error("terminal write failed");
        return realFinish(...args);
      });

    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => finish.mock.calls.length > 0);
    await new Promise<void>((resolve) => setImmediate(resolve));

    // The transaction rolled back: the card kept its place and nothing about
    // the transition was announced.
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("todo");
    expect(
      published.filter((event) => event.type === "node.transition_accepted"),
    ).toHaveLength(0);

    failing = false;
    await supervisor.stop();
    finish.mockRestore();
  });

  it("does not move the card when the lease that would settle it is gone", async () => {
    // The terminal write is fenced on the lease, but the card's move was not:
    // a supervisor that lost its lease mid-flight could return the card to its
    // origin lane for a settlement it is not allowed to record. The move is the
    // visible half, and recovery of another engine would then be settling a run
    // whose card already moved.
    insertStage("c_review", "review", 1);
    insertStage("c_running", "running", 2);
    graph.updateWorkNode(NODE_ID, {
      workflow_state: "review",
      stage_node_id: ids.stageId("c_review"),
    });
    setColumnPolicy("c_review", {
      allowed_from: ["review"],
      allowed_to: ["review", "running", "done"],
    });
    setColumnPolicy("c_running", {
      allowed_from: ["running"],
      allowed_to: ["running", "review", "done"],
    });
    const queued = runs.createRun({ ...runInput(), origin_state: "review" });
    appendQueuedSnapshot(queued.id, DEFAULT_POLICY);
    const provider = new GatedCompletionProvider();

    const supervisor = makeSupervisor(provider);
    await supervisor.start();
    await provider.entered.promise;
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("running");
    // Another engine now owns the run: this one may not settle it.
    runs.updateRun({
      ...runs.getRun(queued.id)!,
      lease_owner: "engine_other",
    });
    provider.gate.resolve();
    await waitFor(() => provider.settled);
    // The settlement attempt has run by now; a lost lease settles nothing, so the
    // run is left for recovery rather than declared finished here.
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("running");
    expect(graph.getNode(NODE_ID)?.stage_node_id).toBe("c_running");
    expect(runs.getRun(queued.id)?.status).not.toBe("completed");
    await supervisor.stop();
  });

  it("shows the card in Running while the provider is executing", async () => {
    insertStage("c_review", "review", 1);
    insertStage("c_running", "running", 2);
    graph.updateWorkNode(NODE_ID, {
      workflow_state: "review",
      stage_node_id: ids.stageId("c_review"),
    });
    setColumnPolicy("c_review", {
      allowed_from: ["review"],
      allowed_to: ["review", "running", "done"],
    });
    setColumnPolicy("c_running", {
      allowed_from: ["running"],
      allowed_to: ["running", "review", "done"],
    });
    const queued = runs.createRun({ ...runInput(), origin_state: "review" });
    appendQueuedSnapshot(queued.id, DEFAULT_POLICY);

    const provider = new GateProvider();
    const supervisor = makeSupervisor(provider);
    await supervisor.start();
    await provider.entered.promise;

    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("running");
    await supervisor.stop();
    // Cancelling settles the run, and the card comes back with it.
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("review");
    expect(runs.getRun(queued.id)?.status).toBe("cancelled");
  });

  it("leaves the card where it is when the lane does not name Running", async () => {
    const queued = runs.createRun({ ...runInput(), origin_state: "todo" });
    appendQueuedSnapshot(queued.id, DEFAULT_POLICY);

    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    // The test lane's policy allows only "todo": the card keeps its place, and no
    // move is invented for it.
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("todo");
  });

  it("discards provider output after another engine reclaims the lease", async () => {
    const queued = createRun();
    const provider = new ReclaimingProvider();
    const supervisor = makeSupervisor(provider, {
      sleep: () => new Promise<void>(() => {}),
    });
    await supervisor.start();
    await provider.entered.promise;
    clock.advance(30_000);
    queue.reclaimExpired(clock.now, 10);
    const reclaimed = runs.getRun(queued.id)!;
    runs.appendEvent({
      board_id: ids.boardId(BOARD_ID),
      node_id: ids.nodeId(NODE_ID),
      run_id: queued.id,
      type: "run.reclaimed",
      actor_type: "engine",
      actor_id: "engine",
      payload: {
        platform: reclaimed.platform,
        model: reclaimed.model,
        attempt: reclaimed.attempt,
      },
    });
    provider.releaseGate.resolve();
    await waitFor(() => provider.settled);

    expect(eventTypes(queued.id)).toEqual([
      "run.queued",
      "run.started",
      "run.progress",
      "run.reclaimed",
    ]);
    expect(runs.getRun(queued.id)?.status).toBe("reclaimed");
    await supervisor.stop();
  });

  it("rolls back run.started when activation loses the lease", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor();
    const activate = vi.spyOn(queue, "activate").mockReturnValue(null);
    await supervisor.start();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(activate).toHaveBeenCalled();
    expect(eventTypes(queued.id)).toEqual(["run.queued"]);
    expect(runs.getRun(queued.id)?.status).not.toBe("running");
    await supervisor.stop();
    activate.mockRestore();
  });

  it("fails a retriable provider error without retrying when auto_retry is off", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(
      new FailingProvider(
        new ProviderRunError("temporary_failure", "retriable"),
      ),
    );
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    expect(runs.getRun(queued.id)).toMatchObject({
      status: "failed",
      retryability: "retriable",
      retry_reason: "retry_same_configuration",
      error: { code: "temporary_failure", message: "temporary_failure" },
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });
    expect(runs.listRuns(NODE_ID)).toHaveLength(1);
    expect(eventTypes(queued.id)).toEqual([
      "run.queued",
      "run.started",
      "run.failed",
    ]);
  });

  it("uses the queued policy snapshot and stops retries at max_attempts with linked lineage", async () => {
    const snapshot = retryPolicySchema.parse({
      ...DEFAULT_POLICY,
      max_attempts: 2,
      auto_retry: true,
      allowed_platforms: ["hermes"],
      allowed_models: ["model-a"],
    });
    const queued = createRun(NODE_ID, snapshot);
    graph.updateWorkNode(NODE_ID, {
      retry_policy: retryPolicySchema.parse({
        ...snapshot,
        max_attempts: 9,
      }),
    });
    const supervisor = makeSupervisor(
      new FailingProvider(
        new ProviderRunError("temporary_failure", "retriable"),
      ),
    );
    await supervisor.start();
    await waitFor(() => {
      const lineage = runs.listRuns(NODE_ID);
      return lineage.length === 2 && lineage[1]!.status === "failed";
    });
    await supervisor.stop();

    const lineage = runs.listRuns(NODE_ID);
    expect(
      lineage.map((run) => [run.id, run.attempt, run.retry_of_run_id]),
    ).toEqual([
      [queued.id, 1, null],
      [lineage[1]!.id, 2, queued.id],
    ]);
    expect(lineage[1]!).toMatchObject({
      status: "failed",
      retryability: "non_retriable",
      retry_reason: "max_attempts_reached",
      workspace_id: lineage[0]!.workspace_id,
    });
    expect(eventTypes(lineage[1]!.id)).toEqual([
      "run.retry_scheduled",
      "run.queued",
      "run.started",
      "run.failed",
    ]);
    expect(runs.listRunEvents(lineage[1]!.id)[0]!.payload).toMatchObject({
      retryability: "retriable",
      strategy: "retry_same_configuration",
      attempt: 2,
      prior_run_id: queued.id,
    });
    expect(runs.listRunEvents(lineage[1]!.id)[1]!.payload).toMatchObject({
      attempt: 2,
      retry_policy: snapshot,
    });
    expect(runs.listRuns(NODE_ID)).toHaveLength(2);
  });

  it("records on the run why an automatic retry could not be queued", async () => {
    // The queued snapshot is the policy the supervisor reads, so the run is
    // created with the one that asks for a retry.
    const snapshot = retryPolicySchema.parse({
      ...DEFAULT_POLICY,
      max_attempts: 2,
      auto_retry: true,
    });
    const queued = createRun(NODE_ID, snapshot);
    // The one thing that can refuse an automatic retry is resolving its target —
    // a profile that no longer names the model, typically. Without this event the
    // run said "retriable" and nothing said why no successor followed.
    const refusing = {
      retryFailed: () => {
        throw new RunCommandError(
          "MODEL_NOT_OFFERED",
          "The executor profile no longer offers this model.",
        );
      },
    } as unknown as RunCommandService;
    const supervisor = makeSupervisor(
      new FailingProvider(
        new ProviderRunError("temporary_failure", "retriable"),
      ),
      { runCommands: refusing },
    );
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    const [progress] = commandEvents(queued.id, "run.progress");
    expect(progress?.payload).toMatchObject({
      message:
        "Automatic retry not queued: The executor profile no longer offers this model.",
    });
    // The run keeps its own terminal record: the refusal is explained, not
    // promoted to a failure of the settlement.
    expect(runs.getRun(queued.id)).toMatchObject({
      status: "failed",
      retryability: "retriable",
    });
    expect(runs.listRuns(NODE_ID)).toHaveLength(1);
  });

  it("writes the usage the provider reported onto the settled run", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(new UsageProvider());
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    // The tokens were already durable as events; the run's own field is what the
    // board and the inspector read, and nothing used to write it.
    expect(runs.getRun(queued.id)?.usage).toEqual({
      input_tokens: 26739,
      output_tokens: 111,
      total_tokens: 26850,
    });
    // Three overlapping records for one turn, counted once.
    expect(commandEvents(queued.id, "usage.recorded")).toHaveLength(3);
  });

  it("counts a record with no turn as the run's only attempt", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(new SingleUsageProvider());
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    expect(runs.getRun(queued.id)?.usage).toEqual({
      input_tokens: 4,
      output_tokens: 2,
    });
  });

  it("reads usage past a page of the run's events", async () => {
    const queued = createRun();
    // Usage arrives at the end of a stream, and a run produces far more than the
    // event page size before it gets there.
    const supervisor = makeSupervisor(new SingleUsageProvider(150));
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    expect(runs.getRun(queued.id)?.usage).toEqual({
      input_tokens: 4,
      output_tokens: 2,
    });
  });

  it("adds turns together without adding each turn's own records", async () => {
    const queued = createRun();
    // Claude reports each turn's usage three times over: keeping the last record
    // lost two turns, and summing every record tripled one.
    const supervisor = makeSupervisor(new UsageProvider(3));
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    expect(runs.getRun(queued.id)?.usage).toEqual({
      input_tokens: 80217,
      output_tokens: 333,
      total_tokens: 80550,
    });
    expect(commandEvents(queued.id, "usage.recorded")).toHaveLength(9);
  });

  it("does not retry an explicitly non-retriable provider error", async () => {
    graph.updateWorkNode(NODE_ID, {
      retry_policy: retryPolicySchema.parse({
        ...DEFAULT_POLICY,
        auto_retry: true,
      }),
    });
    const queued = createRun();
    const supervisor = makeSupervisor(
      new FailingProvider(
        new ProviderRunError("permission_denied", "non_retriable"),
      ),
    );
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    expect(runs.getRun(queued.id)).toMatchObject({
      status: "failed",
      retryability: "non_retriable",
      retry_reason: "permission_denied",
    });
    expect(runs.listRuns(NODE_ID)).toHaveLength(1);
  });

  it.each([
    {
      name: "platform",
      policy: retryPolicySchema.parse({
        ...DEFAULT_POLICY,
        auto_retry: true,
        allowed_platforms: ["claude"],
      }),
      classification: "retriable_with_changes",
    },
    {
      name: "model",
      policy: retryPolicySchema.parse({
        ...DEFAULT_POLICY,
        auto_retry: true,
        allowed_models: ["model-b"],
      }),
      classification: "retriable_with_changes",
    },
    {
      name: "human approval",
      policy: retryPolicySchema.parse({
        ...DEFAULT_POLICY,
        auto_retry: true,
        requires_human_approval: true,
      }),
      classification: "retriable_with_changes",
    },
  ])(
    "does not auto-retry when the $name gate rejects the same configuration",
    async ({ policy, classification }) => {
      graph.updateWorkNode(NODE_ID, { retry_policy: policy });
      const queued = createRun(NODE_ID, policy);
      const supervisor = makeSupervisor(
        new FailingProvider(
          new ProviderRunError("temporary_failure", "retriable"),
        ),
      );
      await supervisor.start();
      await waitFor(() => runs.getRun(queued.id)?.status === "failed");
      await supervisor.stop();

      expect(runs.getRun(queued.id)?.retryability).toBe(classification);
      expect(runs.listRuns(NODE_ID)).toHaveLength(1);
    },
  );

  it("fails closed instead of adopting mutable policy for a missing queue snapshot", async () => {
    const queued = runs.createRun(runInput());
    graph.updateWorkNode(NODE_ID, {
      retry_policy: retryPolicySchema.parse({
        ...DEFAULT_POLICY,
        max_attempts: 9,
      }),
    });
    const supervisor = makeSupervisor();
    await supervisor.start();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(runs.getRun(queued.id)).toMatchObject({
      status: "failed",
      retryability: "non_retriable",
      retry_reason: "invalid_queued_run",
    });
    expect(eventTypes(queued.id)).toEqual(["run.failed"]);
    await supervisor.stop();
  });

  it("fails a batch of invalid queued rows without starving a valid row behind it", async () => {
    insertNode("n_second");
    insertNode("n_third");
    const firstInvalid = runs.createRun(runInput());
    const secondInvalid = runs.createRun(runInput("n_second"));
    const valid = createRun("n_third");
    const supervisor = makeSupervisor();
    await supervisor.start();
    await waitFor(() => runs.getRun(valid.id)?.status === "completed");

    expect(runs.getRun(firstInvalid.id)?.status).toBe("failed");
    expect(runs.getRun(secondInvalid.id)?.status).toBe("failed");
    expect(eventTypes(firstInvalid.id)).toEqual(["run.failed"]);
    expect(eventTypes(secondInvalid.id)).toEqual(["run.failed"]);
    await supervisor.stop();
  });

  it("reports a terminal settlement failure instead of swallowing it", async () => {
    const failure = new Error("terminal settlement unavailable");
    const errors: Array<{
      operation: string;
      runId?: number;
      message: string;
    }> = [];
    const queued = createRun();
    vi.spyOn(queue, "finishOwned").mockImplementation(() => {
      throw failure;
    });
    const supervisor = makeSupervisor(new FailingProvider(failure), {
      onError: (error) => errors.push(error),
    });
    await supervisor.start();
    await waitFor(() =>
      errors.some(
        (error) =>
          error.operation === "settle_run" && error.runId === queued.id,
      ),
    );

    expect(errors).toContainEqual({
      operation: "settle_run",
      runId: queued.id,
      message: failure.message,
    });
    expect(runs.getRun(queued.id)?.status).toBe("running");
    await supervisor.stop();
  });

  it("reports a settlement rejection during bounded shutdown", async () => {
    const failure = new Error("shutdown settlement unavailable");
    const errors: Array<{
      operation: string;
      runId?: number;
      message: string;
    }> = [];
    const queued = createRun();
    const provider = new HangingProvider();
    const supervisor = makeSupervisor(provider, {
      cancelTimeoutMs: 10,
      onError: (error) => errors.push(error),
    });
    await supervisor.start();
    await provider.entered.promise;
    vi.spyOn(queue, "finishOwned").mockImplementation(() => {
      throw failure;
    });

    // The cancel deadline is the injected sleep, not a wall clock: advancing the
    // virtual clock is what fires it, so this bound costs no real time.
    const stopping = supervisor.stop();
    clock.advance(10);
    await stopping;
    expect(errors).toContainEqual({
      operation: "stop_settle",
      runId: queued.id,
      message: failure.message,
    });
  });

  it("persists provider session identity without emitting a session event", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(new SessionProvider());
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");

    expect(runs.getRun(queued.id)).toMatchObject({
      status: "completed",
      provider_session_id: "session-1",
    });
    expect(eventTypes(queued.id)).toEqual([
      "run.queued",
      "run.started",
      "assistant.message.delta",
      "run.completed",
    ]);
    await supervisor.stop();
  });

  it("rejects a provider event type outside the normalized output contract", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(new ForgedOutputProvider());
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");

    expect(runs.getRun(queued.id)).toMatchObject({
      status: "failed",
      retryability: "non_retriable",
      retry_reason: "invalid_provider_output",
    });
    expect(eventTypes(queued.id)).toEqual([
      "run.queued",
      "run.started",
      "run.failed",
    ]);
    await supervisor.stop();
  });

  it("rejects a reused workspace replaced by an escaping symlink", async () => {
    const workspacePath = join(workspaceRoot, BOARD_ID, NODE_ID, "run-1");
    mkdirSync(workspacePath, { recursive: true });
    workflow.createWorkspace({
      id: "w_1",
      board_id: BOARD_ID,
      node_id: NODE_ID,
      path: workspacePath,
      status: "active",
      created_at: CREATED_AT,
      updated_at: CREATED_AT,
    });
    const outside = join(workspaceRoot, "..", "outside");
    mkdirSync(outside);
    rmSync(workspacePath, { recursive: true });
    linkDirectory(outside, workspacePath);
    const provider = new GateProvider();
    const queued = createRun();
    const supervisor = makeSupervisor(provider);
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");

    expect(provider.inputs).toEqual([]);
    expect(runs.getRun(queued.id)?.status).toBe("failed");
    await supervisor.stop();
  });

  it("bounds cancellation when a provider ignores its abort signal", async () => {
    const queued = createRun();
    const provider = new HangingProvider();
    const supervisor = makeSupervisor(provider, { cancelTimeoutMs: 10 });
    await supervisor.start();
    await provider.entered.promise;

    const cancellation = supervisor.cancel(queued.id);
    clock.advance(10);
    await expect(cancellation).resolves.toBe(true);
    expect(runs.getRun(queued.id)?.status).toBe("cancelled");
    await supervisor.stop();
  });

  it("does not let a saturated provider starve another provider's queued run", async () => {
    // Two cards for the saturated provider were queued first, so age alone would
    // fill both engine slots with work that cannot start.
    insertNode("n_hermes_first");
    insertNode("n_hermes_second");
    insertNode("n_claude");
    createRun("n_hermes_first");
    createRun("n_hermes_second");
    const other = runs.createRun({
      ...runInput("n_claude"),
      platform: "claude",
    });
    appendQueuedSnapshot(other.id, DEFAULT_POLICY);

    const provider = new PlatformGateProvider();
    const supervisor = makeSupervisor(provider, {
      maxConcurrency: 2,
      platformConcurrency: (platform) => (platform === "hermes" ? 1 : 1),
    });
    await supervisor.start();
    await waitFor(() => provider.platforms.length >= 2);

    // One Hermes run and one Claude run, not two Hermes runs.
    expect([...provider.platforms].sort()).toEqual(["claude", "hermes"]);
    expect(runs.getRun(other.id)?.status).not.toBe("queued");
    await supervisor.stop();
  });

  it("releases scheduler capacity when a cancelled provider never settles", async () => {
    insertNode("n_second");
    const first = createRun();
    const second = createRun("n_second");
    const provider = new CapacityProbeProvider();
    const supervisor = makeSupervisor(provider, {
      maxConcurrency: 1,
      cancelTimeoutMs: 10,
    });
    await supervisor.start();
    await provider.firstEntered.promise;

    const cancellation = supervisor.cancel(first.id);
    clock.advance(10);
    await expect(cancellation).resolves.toBe(true);
    await waitFor(() => runs.getRun(second.id)?.status === "completed");

    expect(provider.inputs).toHaveLength(2);
    expect(runs.getRun(first.id)?.status).toBe("cancelled");
    await supervisor.stop();
  });

  it("bounds shutdown when a provider never settles", async () => {
    const queued = createRun();
    const provider = new HangingProvider();
    const supervisor = makeSupervisor(provider, { cancelTimeoutMs: 10 });
    await supervisor.start();
    await provider.entered.promise;

    const stopping = supervisor.stop();
    clock.advance(10);
    await expect(stopping).resolves.toBeUndefined();
    expect(runs.getRun(queued.id)?.status).toBe("cancelled");
  });

  it("cancels an active run, aborts its provider, and persists cancellation", async () => {
    const queued = createRun();
    const provider = new GateProvider();
    const supervisor = makeSupervisor(provider);
    await supervisor.start();
    await provider.entered.promise;

    await expect(supervisor.cancel(queued.id)).resolves.toBe(true);
    expect(provider.inputs[0]!.signal.aborted).toBe(true);
    expect(runs.getRun(queued.id)).toMatchObject({
      status: "cancelled",
      retryability: "non_retriable",
      retry_reason: "operator_cancelled",
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });
    expect(eventTypes(queued.id).at(-1)).toBe("run.cancelled");
    await expect(supervisor.cancel(queued.id)).resolves.toBe(false);
    await supervisor.stop();
  });

  it("cancels a queued run before it can be claimed", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(new GateProvider());

    await expect(supervisor.cancel(queued.id)).resolves.toBe(true);
    await supervisor.start();
    await supervisor.stop();

    expect(runs.getRun(queued.id)?.status).toBe("cancelled");
    expect(runs.getRun(queued.id)?.workspace_id).toBeNull();
    expect(workflow.listWorkspaces(BOARD_ID)).toEqual([]);
    expect(eventTypes(queued.id)).toEqual(["run.queued", "run.cancelled"]);
    expect(queue.listQueued(10)).toEqual([]);
  });

  it("renews an owned lease on the injected heartbeat clock", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(
      {
        async *execute(input: ProviderInput) {
          yield {
            type: "progress",
            payload: { step: 1, total: 1, message: "Waiting." },
          };
          await Promise.race([
            clock.sleep(50),
            new Promise<void>((resolve) => {
              if (input.signal.aborted) {
                resolve();
                return;
              }
              input.signal.addEventListener("abort", () => resolve(), {
                once: true,
              });
            }),
          ]);
          if (input.signal.aborted) return;
          yield { type: "assistant.message.delta", payload: { text: "Done." } };
          yield { type: "completion", payload: { summary: "Done." } };
        },
      },
      { leaseMs: 100, heartbeatMs: 25 },
    );
    await supervisor.start();
    // The heartbeat and the provider each register a wait on this clock. Both
    // register before any advance, so their absolute deadlines are exact.
    const base = new Date(CREATED_AT).getTime();
    await waitFor(() =>
      clock.sleepers.some((sleeper) => sleeper.at === base + 25),
    );
    await waitFor(() =>
      clock.sleepers.some((sleeper) => sleeper.at === base + 50),
    );
    clock.advance(25);
    await waitFor(
      () => runs.getRun(queued.id)?.heartbeat_at === "2026-11-29T00:00:00.025Z",
    );

    expect(runs.getRun(queued.id)).toMatchObject({
      status: "running",
      lease_owner: OWNER,
      lease_expires_at: "2026-11-29T00:00:00.125Z",
      heartbeat_at: "2026-11-29T00:00:00.025Z",
    });
    clock.advance(25);
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();
    expect(runs.getRun(queued.id)?.lease_owner).toBeNull();
  });

  it("reclaims every lease held by another process, whatever its expiry says", async () => {
    const expired = createRun();
    queue.claim(
      expired.id,
      "dead_engine",
      CREATED_AT,
      "2026-11-29T00:01:00.000Z",
    );
    runs.updateRun({
      ...runs.getRun(expired.id)!,
      status: "running",
      workspace_id: "ws_expired",
      started_at: CREATED_AT,
    });

    insertNode("n_starting");
    const starting = createRun("n_starting");
    // Expiry is after the clock the sweep runs at, so the expiry pass cannot requeue it:
    // only reclaimForeign can, and reverting the owner pass makes this assertion fail.
    queue.claim(
      starting.id,
      "dead_engine",
      CREATED_AT,
      "2026-11-29T00:03:00.000Z",
    );

    insertNode("n_live");
    const live = createRun("n_live");
    queue.claim(live.id, "dead_engine", CREATED_AT, "2026-11-29T00:03:00.000Z");
    runs.updateRun({
      ...runs.getRun(live.id)!,
      status: "running",
      workspace_id: "ws_live",
      started_at: CREATED_AT,
    });

    const supervisor = makeSupervisor();
    published.length = 0;
    clock.advance(60_000);
    await supervisor.recover();

    expect(runs.getRun(expired.id)).toMatchObject({
      status: "reclaimed",
      lease_owner: null,
      lease_expires_at: null,
      exit_reason: "Engine restarted.",
    });
    expect(runs.getRun(starting.id)?.status).toBe("queued");
    // The lease had not expired, and it is still dead: the owner was another process,
    // and this engine is the only writer, so waiting for the clock would strand the run.
    expect(runs.getRun(live.id)).toMatchObject({
      status: "reclaimed",
      lease_owner: null,
      lease_expires_at: null,
      exit_reason: "Engine restarted.",
    });
    expect(eventTypes(expired.id)).toEqual(["run.queued", "run.reclaimed"]);
    expect(eventTypes(starting.id)).toEqual(["run.queued", "run.queued"]);
    expect(published.map((event) => [event.run_id, event.type])).toEqual([
      [expired.id, "run.reclaimed"],
      [starting.id, "run.queued"],
      [live.id, "run.reclaimed"],
    ]);
    await supervisor.stop();
  });

  it("puts a card back in the lane a reclaimed run came from", async () => {
    // A run whose engine died is reclaimed, and a reclaimed run never settles: the
    // card would stay in Running with a dead run behind it, no lane to act from, and
    // nothing in the thread to say the run ended.
    insertStage("c_review", "review", 1);
    insertStage("c_running", "running", 2);
    graph.updateWorkNode(NODE_ID, {
      workflow_state: "running",
      stage_node_id: ids.stageId("c_running"),
    });
    setColumnPolicy("c_running", {
      allowed_from: ["running"],
      allowed_to: ["running", "review", "done"],
    });
    const stranded = runs.createRun({ ...runInput(), origin_state: "review" });
    appendQueuedSnapshot(stranded.id, DEFAULT_POLICY);
    queue.claim(
      stranded.id,
      "dead_engine",
      CREATED_AT,
      "2026-11-29T00:01:00.000Z",
    );
    runs.updateRun({
      ...runs.getRun(stranded.id)!,
      status: "running",
      workspace_id: "ws_dead",
      started_at: CREATED_AT,
    });

    const comments = new CommentRepository(handle);
    const supervisor = makeSupervisor(undefined, { comments });
    clock.advance(60_000);
    await supervisor.recover();

    expect(runs.getRun(stranded.id)?.status).toBe("reclaimed");
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("review");
    expect(graph.getNode(NODE_ID)?.stage_node_id).toBe("c_review");
    // The thread carries the end of the run, attributed to the engine rather than to
    // the model: it says what happened, and it never claims to be the run's answer.
    const notice = comments
      .list(NODE_ID)
      .filter((comment) => comment.run_id === stranded.id);
    expect(notice).toHaveLength(1);
    expect(notice[0]?.author).toBe("engine");
    expect(notice[0]?.kind).toBe("notice");
    expect(notice[0]?.body).toContain("Engine restarted.");
    // A notice is not a request either: the next brief must not carry it.
    expect(comments.pending(NODE_ID)).toEqual([]);
    await supervisor.stop();
  });

  it("leaves a live lease held by this same process alone until it expires", async () => {
    insertNode("n_own");
    const own = createRun("n_own");
    queue.claim(own.id, "engine_test", CREATED_AT, "2026-11-29T00:03:00.000Z");
    runs.updateRun({
      ...runs.getRun(own.id)!,
      status: "running",
      workspace_id: "ws_own",
      started_at: CREATED_AT,
    });

    const supervisor = makeSupervisor(undefined, { owner: "engine_test" });
    clock.advance(60_000);
    await supervisor.recover();
    expect(runs.getRun(own.id)?.status).toBe("running");
    expect(eventTypes(own.id)).toEqual(["run.queued"]);

    clock.advance(180_000);
    await supervisor.recover();
    expect(runs.getRun(own.id)).toMatchObject({
      status: "reclaimed",
      exit_reason: "Lease expired.",
    });
    await supervisor.stop();
  });

  it("leaves another engine's leases alone when the database claim is held", async () => {
    insertNode("n_held");
    const held = createRun("n_held");
    queue.claim(
      held.id,
      "engine_first",
      CREATED_AT,
      "2026-11-29T00:30:00.000Z",
    );
    runs.updateRun({
      ...runs.getRun(held.id)!,
      status: "running",
      workspace_id: "ws_held",
      started_at: CREATED_AT,
    });

    const claim = acquireOwnerLock(
      join(directories[directories.length - 1]!, "engine.owner"),
      "engine_first",
    );
    expect(claim.held).toBe(true);

    const errors: string[] = [];
    const second = makeSupervisor(undefined, {
      owner: "engine_second",
      lockPath: join(directories[directories.length - 1]!, "engine.owner"),
      onError: (error) => errors.push(error.message),
    });
    clock.advance(60_000);
    await second.recover();

    // The first engine is still working: its lease is not reclaimed, and the second
    // engine says so rather than pretending the sweep was clean.
    expect(runs.getRun(held.id)).toMatchObject({
      status: "running",
      lease_owner: "engine_first",
    });
    expect(errors).toContain(
      "Another engine holds this database; foreign leases were left alone.",
    );
    await second.stop();
    claim.release();
  });

  it("does not move the card when a cancelled run can no longer be settled", async () => {
    // The completion path is fenced on the lease, but cancelling moved the card
    // before the terminal write could refuse it: an engine that lost the lease
    // mid-flight returned the card to its origin lane for a settlement it is not
    // allowed to record, and recovery of the real owner then settles a run whose
    // card has already moved.
    insertStage("c_review", "review", 1);
    insertStage("c_running", "running", 2);
    graph.updateWorkNode(NODE_ID, {
      workflow_state: "review",
      stage_node_id: ids.stageId("c_review"),
    });
    setColumnPolicy("c_review", {
      allowed_from: ["review"],
      allowed_to: ["review", "running", "done"],
    });
    setColumnPolicy("c_running", {
      allowed_from: ["running"],
      allowed_to: ["running", "review", "done"],
    });
    const queued = runs.createRun({ ...runInput(), origin_state: "review" });
    appendQueuedSnapshot(queued.id, DEFAULT_POLICY);
    const provider = new GateProvider();
    const supervisor = makeSupervisor(provider);
    await supervisor.start();
    await provider.entered.promise;
    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("running");

    // Another engine owns the run now: this one may abort it, not settle it.
    runs.updateRun({
      ...runs.getRun(queued.id)!,
      lease_owner: "engine_other",
    });
    expect(runs.getRun(queued.id)?.lease_owner).toBe("engine_other");

    await supervisor.stop();

    expect(graph.getNode(NODE_ID)?.workflow_state).toBe("running");
    expect(runs.getRun(queued.id)?.status).not.toBe("cancelled");
  });

  it("holds the owner claim until owned work has settled", async () => {
    // Releasing the claim before settlement opens the window this lock exists to
    // close: a second engine takes the database while the first is still writing
    // terminal state to it. The synchronous prefix of `stop()` is the moment to
    // check, because a lock released there has already been released by the time
    // any other engine looks.
    const lockPath = join(directories[directories.length - 1]!, "engine.owner");
    createRun();
    const provider = new GateProvider();
    const supervisor = makeSupervisor(provider, { lockPath });
    await supervisor.start();
    await provider.entered.promise;

    const stopping = supervisor.stop();
    const rival = acquireOwnerLock(lockPath, "engine_other");
    expect(rival.held).toBe(false);
    rival.release();

    await stopping;
    const after = acquireOwnerLock(lockPath, "engine_other");
    expect(after.held).toBe(true);
    after.release();
  });

  it("aborts owned work on stop and never claims queued work afterward", async () => {
    const first = createRun();
    insertNode("n_second");
    const second = createRun("n_second");
    const provider = new GateProvider();
    const supervisor = makeSupervisor(provider, { maxConcurrency: 1 });
    await supervisor.start();
    await provider.entered.promise;

    await supervisor.stop();
    expect(provider.inputs).toHaveLength(1);
    expect(provider.inputs[0]!.signal.aborted).toBe(true);
    expect(runs.getRun(first.id)?.status).toBe("cancelled");
    expect(runs.getRun(second.id)?.status).toBe("queued");

    insertNode("n_third");
    const third = createRun("n_third");
    supervisor.enqueue(third.id);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(runs.getRun(third.id)?.status).toBe("queued");
    expect(provider.inputs).toHaveLength(1);
  });

  it("delivers an accepted steer command to the provider once and applies it", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new SteeringProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const input = {
      kind: "steer" as const,
      idempotency_key: "steer_apply_once",
      payload: { message: "Tighten the loop." },
    };
    const submitted = durable.submit(run.id, input);
    expect(submitted.created).toBe(true);

    clock.advance(250);
    await waitFor(() => durable.get(submitted.command.id)?.state === "applied");

    expect(provider.commands).toHaveLength(1);
    expect(provider.commands[0]!.command).toMatchObject({
      id: submitted.command.id,
      kind: "steer",
      payload: { message: "Tighten the loop." },
    });
    const applied = commandEvents(run.id, "run.command.applied");
    expect(applied).toHaveLength(1);
    expect(applied[0]!.payload).toEqual({
      command_id: submitted.command.id,
      kind: "steer",
      state: "applied",
    });

    const replay = durable.submit(run.id, input);
    expect(replay.created).toBe(false);
    clock.advance(250);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(provider.commands).toHaveLength(1);

    await supervisor.stop();
  });

  it("rejects a command the provider cannot deliver", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new GateProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const submitted = durable.submit(run.id, {
      kind: "steer",
      idempotency_key: "steer_undeliverable",
      payload: { message: "Anyone there?" },
    });
    clock.advance(250);
    await waitFor(
      () => durable.get(submitted.command.id)?.state === "rejected",
    );

    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "rejected",
      error_code: "COMMAND_KIND_UNSUPPORTED",
    });
    expect(commandEvents(run.id, "run.command.applied")).toHaveLength(0);

    await supervisor.stop();
  });

  it("leaves a command claimed when the provider throws during delivery", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new ThrowingSteerProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const submitted = durable.submit(run.id, {
      kind: "steer",
      idempotency_key: "steer_provider_threw",
      payload: { message: "Try once." },
    });
    clock.advance(250);
    await waitFor(() => provider.calls === 1);
    clock.advance(250);

    // A thrown delivery is an unknown outcome: the attempt is over, so the
    // claim settles as expired rather than lingering as claimed or lying as
    // rejected.
    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "expired",
      error_code: "COMMAND_LEASE_EXPIRED",
    });
    expect(provider.calls).toBe(1);
    expect(commandEvents(run.id, "run.command.applied")).toHaveLength(0);

    await supervisor.stop();
  });

  it("reports no timeout once a delivered command is applied", async () => {
    // The timeout is one branch of the race, and its timer cannot be cancelled:
    // reporting from the branch itself logged a timeout seconds after every
    // successful delivery.
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new SteeringProvider();
    const errors: Array<{ operation: string }> = [];
    const supervisor = makeSupervisor(provider, {
      durableCommands: durable,
      commandLeaseMs: 1_000,
      commandDeliveryTimeoutMs: 200,
      onError: (error) => errors.push(error),
    });
    await supervisor.start();
    await provider.entered.promise;

    const submitted = durable.submit(run.id, {
      kind: "steer",
      idempotency_key: "steer_delivered_no_timeout",
      payload: { message: "Delivered once." },
    });
    clock.advance(250);
    await waitFor(() => durable.get(submitted.command.id)?.state === "applied");

    // The losing branch's timer now fires.
    clock.advance(1_000);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(
      errors.filter((error) => error.operation === "command_delivery_timeout"),
    ).toHaveLength(0);
    expect(durable.get(submitted.command.id)?.state).toBe("applied");

    await supervisor.stop();
  });

  it("stops waiting when a provider never acknowledges a command", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new BlockingSteerProvider();
    const errors: Array<{ operation: string }> = [];
    const supervisor = makeSupervisor(provider, {
      durableCommands: durable,
      commandLeaseMs: 1_000,
      commandDeliveryTimeoutMs: 200,
      onError: (error) => errors.push(error),
    });
    await supervisor.start();
    await provider.entered.promise;

    const submitted = durable.submit(run.id, {
      kind: "steer",
      idempotency_key: "steer_no_ack",
      payload: { message: "Never acknowledged." },
    });
    clock.advance(250);
    await provider.blocked.promise;
    clock.advance(200);
    await waitFor(() =>
      errors.some((error) => error.operation === "command_delivery_timeout"),
    );

    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "expired",
      error_code: "COMMAND_LEASE_EXPIRED",
      claimed_by: OWNER,
    });

    await supervisor.stop();
    expect(runs.getRun(run.id)?.status).toBe("cancelled");
  });

  it("expires a claim left by an executor that stopped before startup", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const submitted = durable.submit(run.id, {
      kind: "steer",
      idempotency_key: "steer_stale_claim",
      payload: { message: "Late instruction." },
    });
    durable.claim(submitted.command.id, "engine_dead");
    clock.advance(60_000);

    const supervisor = makeSupervisor(new GateProvider(), {
      durableCommands: durable,
    });
    await supervisor.start();

    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "expired",
      error_code: "COMMAND_LEASE_EXPIRED",
      claimed_by: "engine_dead",
    });

    await supervisor.stop();
  });

  it("keeps its own claim out of the stale-claim sweep", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const submitted = durable.submit(run.id, {
      kind: "steer",
      idempotency_key: "steer_own_claim",
      payload: { message: "Still in flight." },
    });
    durable.claim(submitted.command.id, OWNER);
    clock.advance(60_000);

    const supervisor = makeSupervisor(new GateProvider(), {
      durableCommands: durable,
    });
    await supervisor.start();

    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "claimed",
      claimed_by: OWNER,
    });

    await supervisor.stop();
  });
});

describe("interaction ingestion", () => {
  const question = {
    provider_request_id: "req_1",
    type: "question" as const,
    request: {
      title: "Which scope?",
      prompt: "Pick the paths this run may touch.",
      options: ["src", "docs"],
      context: {},
    },
  };

  function dialogProvider(advertised: boolean): RunProvider {
    return {
      snapshot: {
        version: "fake_1",
        profile: "fake",
        provider: "fake",
        capabilities: {
          ...HERMES_TIER2_CAPABILITIES,
          question_prompts: advertised,
        },
      },
      async *execute() {
        // The same provider record twice: a replay must not become a second
        // interaction, and the run must not be re-queued behind it.
        yield { type: "interaction", payload: question };
        yield { type: "interaction", payload: question };
        // A provider that keeps working after asking must keep its lease: the
        // ownership predicate has to accept a waiting run, or this record would
        // be reported as a lost lease and the run abandoned.
        yield { type: "progress", payload: { step: 2, total: 3 } };
        throw new ProviderRunError("provider_stream_failed", "non_retriable");
      },
    };
  }

  it("does not record a question for a run that can no longer be settled", async () => {
    // A dialog created for a run that has already reached a terminal status is a
    // question nobody can answer: the run is over, and the card would sit in a
    // waiting lane behind an interaction that no settlement will ever resolve.
    const gate = deferred();
    const entered = deferred();
    const provider: RunProvider = {
      async *execute() {
        yield { type: "progress", payload: { step: 1, total: 2 } };
        entered.resolve();
        await gate.promise;
        yield { type: "interaction", payload: question };
        throw new ProviderRunError("provider_stream_failed", "non_retriable");
      },
    };
    const queued = createRun();
    const supervisor = makeSupervisor(provider);
    await supervisor.start();
    await entered.promise;

    // The run ends by another route while this engine still holds the lease.
    const live = runs.getRun(queued.id)!;
    runs.updateRun({
      ...live,
      status: "completed",
      ended_at: new Date(
        new Date(live.started_at ?? live.created_at).getTime() + 60_000,
      ).toISOString(),
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });
    gate.resolve();
    await waitFor(() => runs.getRun(queued.id)?.status !== "running");
    await supervisor.stop();

    expect(workflow.listInteractions({ runId: queued.id })).toHaveLength(0);
  });

  it("records a replayed provider question once and waits for an answer", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(dialogProvider(true));
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    const stored = workflow.listInteractions({ runId: queued.id });
    expect(stored).toHaveLength(1);
    // The id is derived from the adapter's request id, so a replay collides on
    // the primary key instead of creating a second dialog. The run then failed,
    // which expires the dialog it never answered.
    expect(stored[0]).toMatchObject({
      id: `i_${queued.id}_req_1`,
      type: "question",
      status: "expired",
      request: { title: "Which scope?" },
    });
    expect(
      published.filter((event) => event.type === "interaction.expired"),
    ).toHaveLength(1);
    expect(
      published.filter((event) => event.type === "interaction.requested"),
    ).toHaveLength(1);
    // The post-dialog progress record was accepted, so the run failed on the
    // provider error rather than being abandoned as lease-lost.
    expect(runs.getRun(queued.id)?.error?.code).toBe("provider_stream_failed");
    expect(published.some((event) => event.type === "run.progress")).toBe(true);
  });

  it("expires a question the provider never gets answered", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor({
      snapshot: {
        version: "fake_1",
        profile: "fake",
        provider: "fake",
        capabilities: { ...HERMES_TIER2_CAPABILITIES, question_prompts: true },
      },
      async *execute() {
        yield { type: "interaction", payload: question };
        yield { type: "completion", payload: { summary: "No answer needed." } };
      },
    });
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "completed");
    await supervisor.stop();

    const stored = workflow.listInteractions({ runId: queued.id });
    expect(stored).toHaveLength(1);
    expect(stored[0]?.status).toBe("expired");
    expect(
      published.filter((event) => event.type === "interaction.expired"),
    ).toHaveLength(1);
  });

  it("refuses a question from a provider that does not advertise dialogs", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(dialogProvider(false));
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    expect(workflow.listInteractions({ runId: queued.id })).toHaveLength(0);
    expect(runs.getRun(queued.id)?.error?.code).toBe(
      "provider_dialog_unsupported",
    );
    expect(
      published.filter((event) => event.type === "interaction.requested"),
    ).toHaveLength(0);
  });
});

describe("answer resolution", () => {
  const question = {
    provider_request_id: "req_answer",
    type: "question" as const,
    request: {
      title: "Which mode?",
      prompt: "Pick a mode.",
      options: ["fast", "safe"],
      context: {},
    },
  };

  class DialogProvider implements RunProvider {
    constructor(
      private readonly dialog: ProviderInteractionPayload = question,
    ) {}
    readonly entered = deferred();
    readonly answered = deferred();
    readonly commands: ProviderCommandInput[] = [];
    readonly snapshot = {
      version: "fake_1",
      profile: "fake",
      provider: "fake",
      capabilities: {
        ...HERMES_TIER2_CAPABILITIES,
        question_prompts: true,
        permission_prompts: true,
      },
    } as const;

    async *execute(_input: ProviderInput): AsyncIterable<RunProviderOutput> {
      yield {
        type: "progress",
        payload: { step: 1, total: 2, message: "Asking." },
      };
      yield { type: "interaction", payload: this.dialog };
      this.entered.resolve();
      await this.answered.promise;
      yield { type: "completion", payload: { summary: "Answered." } };
    }

    sendCommand(input: ProviderCommandInput): void {
      this.commands.push(input);
    }

    /** Lets the blocked turn finish once the test has inspected the run. */
    release(): void {
      this.answered.resolve();
    }
  }

  function answer(
    interactionId: string,
    body: Record<string, unknown>,
    key = `answer_${interactionId}`,
  ) {
    return {
      kind: "answer" as const,
      idempotency_key: key,
      payload: { interaction_id: interactionId, response: body },
    };
  }

  it("resolves a question once and resumes the run", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new DialogProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    expect(waiting).toHaveLength(1);
    expect(waiting[0]?.status).toBe("waiting");

    const submitted = durable.submit(
      run.id,
      answer(waiting[0]!.id, {
        answer: "safe",
        responded_by: "human_lam",
      }),
    );
    clock.advance(250);
    await waitFor(() => durable.get(submitted.command.id)?.state === "applied");

    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("answered");
    expect(
      published.filter((event) => event.type === "interaction.answered"),
    ).toHaveLength(1);
    expect(provider.commands).toHaveLength(1);
    // The answer resumed the run out of its waiting status.
    expect(runs.getRun(run.id)?.status).toBe("running");

    provider.release();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");
    await supervisor.stop();
  });

  it("refuses an answer once the lease that would apply it has expired", async () => {
    // A lease is this process's permission to act on the run. A holder whose
    // lease ran out — the machine slept, the event loop stalled — must not apply
    // an answer: recovery may already have handed the run to another engine, and
    // two supervisors answering one dialog is the split the lease exists to stop.
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new DialogProvider();
    const supervisor = makeSupervisor(provider, {
      durableCommands: durable,
      // Long enough that the heartbeat cannot renew the lease inside the window
      // this test advances, so the expiry is the only thing under test.
      leaseMs: 600_000,
    });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    expect(waiting).toHaveLength(1);
    const held = runs.getRun(run.id)!;
    runs.updateRun({
      ...held,
      heartbeat_at: null,
      lease_expires_at: new Date(
        new Date(CREATED_AT).getTime() - 1_000,
      ).toISOString(),
    });

    const submitted = durable.submit(
      run.id,
      answer(waiting[0]!.id, {
        answer: "safe",
        responded_by: "human_lam",
      }),
    );
    clock.advance(250);
    await waitFor(
      () => durable.get(submitted.command.id)?.state !== "accepted",
    );

    expect(durable.get(submitted.command.id)?.state).toBe("rejected");
    // Nothing was decided: the interaction is still the next holder's to answer.
    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("waiting");
    expect(provider.commands).toHaveLength(0);

    provider.release();
    await supervisor.stop();
  });

  it("rolls the applied row back when the answer cannot be resolved", async () => {
    // Admission and resolution read the same interaction inside one transaction,
    // with the `applied` write between them. They agree today; the invariant is
    // that when they do not, the refused command must not stay `applied` — an
    // applied answer with no resolved interaction is a decided command nothing
    // acted on, and the row could never be answered again.
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new DialogProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    expect(waiting).toHaveLength(1);
    const realGet = workflow.getInteraction.bind(workflow);
    let submitted: { command: { id: number } } | null = null;
    // Admission succeeds; resolution — which runs after the row is written as
    // applied — finds nothing.
    const getInteraction = vi
      .spyOn(workflow, "getInteraction")
      .mockImplementation((id: string) => {
        if (
          submitted !== null &&
          durable.get(submitted.command.id)?.state === "applied"
        ) {
          return null;
        }
        return realGet(id);
      });

    try {
      submitted = durable.submit(
        run.id,
        answer(waiting[0]!.id, {
          answer: "safe",
          responded_by: "human_lam",
        }),
      );
      clock.advance(250);
      await waitFor(
        () => durable.get(submitted!.command.id)?.state !== "accepted",
      );

      // Rolled back out of `applied`, then settled as the refusal it is.
      expect(durable.get(submitted.command.id)?.state).toBe("rejected");
      expect(
        published.filter((event) => event.type === "interaction.answered"),
      ).toHaveLength(0);
    } finally {
      getInteraction.mockRestore();
    }

    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("waiting");

    provider.release();
    await supervisor.stop();
  });

  it("rejects a second answer to an interaction that is already resolved", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new DialogProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    const first = durable.submit(
      run.id,
      answer(waiting[0]!.id, { answer: "safe", responded_by: "human_lam" }),
    );
    clock.advance(250);
    await waitFor(() => durable.get(first.command.id)?.state === "applied");

    const second = durable.submit(run.id, {
      kind: "answer" as const,
      idempotency_key: "answer_second",
      payload: {
        interaction_id: waiting[0]!.id,
        response: { answer: "fast", responded_by: "human_lam" },
      },
    });
    // The delivery loop polls on the simulated clock, so advance it until the
    // command settles instead of waiting on wall time.
    for (let tick = 0; tick < 20; tick += 1) {
      clock.advance(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      const state = durable.get(second.command.id)?.state;
      if (state === "rejected" || state === "expired") break;
    }

    expect(durable.get(second.command.id)?.error_code).toBe(
      "COMMAND_INTERACTION_MISMATCH",
    );
    // First writer wins, and a refused answer never reaches the provider.
    expect(provider.commands).toHaveLength(1);
    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("answered");
    expect(
      published.filter((event) => event.type === "interaction.answered"),
    ).toHaveLength(1);

    provider.release();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");
    await supervisor.stop();
  });

  it("leaves the question waiting when delivery never settles", async () => {
    class UndeliverableProvider extends DialogProvider {
      override sendCommand(): void {
        throw new Error("provider pipe closed");
      }
    }

    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new UndeliverableProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    const submitted = durable.submit(
      run.id,
      answer(waiting[0]!.id, { answer: "safe", responded_by: "human_lam" }),
    );
    for (let tick = 0; tick < 20; tick += 1) {
      clock.advance(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (durable.get(submitted.command.id)?.state === "expired") break;
    }

    // The answer was never accepted by the provider, so the interaction must
    // still be answerable: `answered` is terminal and would wedge the run.
    expect(durable.get(submitted.command.id)?.state).toBe("expired");
    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("waiting");
    expect(
      published.filter((event) => event.type === "interaction.answered"),
    ).toHaveLength(0);
    expect(runs.getRun(run.id)?.status).toBe("waiting_input");

    provider.release();
    await supervisor.stop();
  });

  it("records a provider's refusal as a rejection, not an unknown delivery", async () => {
    class RefusingProvider extends DialogProvider {
      override sendCommand(): void {
        // The executor knows it applied nothing: the dialog it named was gone,
        // or the verdict never crossed the wire.
        throw new ProviderRunError(
          "provider_dialog_undelivered",
          "retriable",
          null,
          "refused",
        );
      }
    }

    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new RefusingProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    const submitted = durable.submit(
      run.id,
      answer(waiting[0]!.id, { answer: "safe", responded_by: "human_lam" }),
    );
    for (let tick = 0; tick < 20; tick += 1) {
      clock.advance(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (durable.get(submitted.command.id)?.state === "rejected") break;
    }

    // The human sees which refusal it was, and their dialog is still open —
    // an expiry would have said "maybe it ran" and hidden the answer.
    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "rejected",
      error_code: "COMMAND_PROVIDER_REFUSED",
    });
    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("waiting");
    expect(runs.getRun(run.id)?.status).toBe("waiting_input");
    expect(
      published.filter((event) => event.type === "interaction.answered"),
    ).toHaveLength(0);

    provider.release();
    await supervisor.stop();
  });

  it("refuses a malformed answer without delivering it", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new DialogProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    // `responded_by` is required by the interaction contract, so this response
    // cannot become a resolution however well formed the rest is.
    const submitted = durable.submit(
      run.id,
      answer(waiting[0]!.id, { answer: "safe" }),
    );
    for (let tick = 0; tick < 20; tick += 1) {
      clock.advance(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (durable.get(submitted.command.id)?.state === "rejected") break;
    }

    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "rejected",
      error_code: "COMMAND_ANSWER_INVALID",
    });
    expect(provider.commands).toHaveLength(0);
    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("waiting");

    provider.release();
    await supervisor.stop();
  });

  it("refuses an approval that names a run which is not its reviewer", async () => {
    const approval = {
      provider_request_id: "req_approval",
      type: "approval" as const,
      request: {
        title: "Ship it?",
        prompt: "Approve the change.",
        options: [],
        context: {},
      },
    };
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new DialogProvider(approval);
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    // Run 999 is not a reviewer of this run, so the claim cannot stand.
    const submitted = durable.submit(
      run.id,
      answer(waiting[0]!.id, {
        approved: true,
        responded_by: "someone",
        approver_kind: "reviewer_run",
        approver_run_id: 999,
        approver_node_id: "n_other",
      }),
    );
    for (let tick = 0; tick < 20; tick += 1) {
      clock.advance(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (durable.get(submitted.command.id)?.state === "rejected") break;
    }

    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "rejected",
      error_code: "COMMAND_ANSWER_INVALID",
    });
    expect(provider.commands).toHaveLength(0);
    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("waiting");

    provider.release();
    await supervisor.stop();
  });
});

describe("review runs", () => {
  const REVIEWER_PROFILE_ID = "profile_reviewer";

  function seedReviewer(
    models = '[{"id":"model-r"}]',
    roleDefaults = '{"reviewer":"model-r"}',
  ): void {
    handle.sqlite
      .prepare(
        "insert into provider_profiles (id, platform, name, models_json, role_defaults_json, tool_permissions_json, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        REVIEWER_PROFILE_ID,
        "hermes",
        "Reviewer",
        models,
        roleDefaults,
        '{"allowed_tools":[],"denied_tools":[],"filesystem_scope":"workspace","network_access":false}',
        CREATED_AT,
        CREATED_AT,
      );
    handle.sqlite
      .prepare("update nodes set reviewer_profile_id = ? where id = ?")
      .run(REVIEWER_PROFILE_ID, NODE_ID);
  }

  class CompletingProvider implements RunProvider {
    async *execute(): AsyncIterable<RunProviderOutput> {
      // The shape every adapter produces: progress, then the terminal record that
      // carries the result. A stream that stops without one is a failed run.
      yield {
        type: "progress",
        payload: { step: 1, total: 1, message: "Working." },
      };
      yield { type: "completion", payload: { summary: "Worked." } };
    }
  }

  it("ends the turn as provider_turn_ended when the provider asks and exits", async () => {
    // The provider asked, then its process ended: nothing can resume it, so the
    // question expires and the answer starts a continuation run. The run must say
    // that, not "no result" — the person still has a question in front of them.
    const run = createRun();
    const supervisor = makeSupervisor(new AskingThenEndingProvider());
    await supervisor.start();
    await waitFor(() => runs.getRun(run.id)?.status === "failed");
    await supervisor.stop();

    expect(runs.getRun(run.id)).toMatchObject({
      status: "failed",
      exit_reason: "provider_turn_ended",
    });
    const interactions = workflow.listInteractions({ runId: run.id });
    expect(interactions).toHaveLength(1);
    expect(interactions[0]?.status).toBe("expired");
  });

  class AskingThenEndingProvider implements RunProvider {
    readonly snapshot = {
      version: "asks_then_ends_1",
      profile: "fake",
      provider: "fake",
      capabilities: { ...HERMES_TIER2_CAPABILITIES, question_prompts: true },
    } as const;

    async *execute(): AsyncIterable<RunProviderOutput> {
      yield {
        type: "interaction",
        payload: {
          provider_request_id: "req_end_turn",
          type: "question",
          request: {
            title: "Which mode?",
            prompt: "Pick a mode.",
            options: ["fast", "safe"],
            context: {},
          },
        },
      };
    }
  }

  it("creates a reviewer run when the worker completes", async () => {
    seedReviewer();
    const run = createRun();
    const supervisor = makeSupervisor(new CompletingProvider(), {
      onError: (error) => console.error("SUPERVISOR_ERROR", error),
    });
    await supervisor.start();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");
    await supervisor.stop();

    const review = runs.findReviewRun(run.id);
    expect(review).not.toBeNull();
    expect(review).toMatchObject({
      role: "reviewer",
      node_id: NODE_ID,
      reviewed_run_id: run.id,
      executor_profile_id: REVIEWER_PROFILE_ID,
      model: "model-r",
    });
    // The supervisor is live, so the review it just queued may already have
    // run; what matters is that it was created as a separate review of this run.
    expect(review?.status).not.toBe("failed");
    expect(
      published.filter(
        (event) => event.type === "run.queued" && event.run_id === review?.id,
      ),
    ).toHaveLength(1);
  });

  it("starts the review run from the lane it was planned in, so the card shows it running", async () => {
    // A review is work. Without the lane it was planned in the review run has no
    // origin, so the card never enters Running: the board shows a decision-phase
    // card with a running badge and no way to read what is executing.
    seedReviewer();
    insertStage("c_review", "review", 1);
    insertStage("c_running", "running", 2);
    graph.updateWorkNode(NODE_ID, {
      workflow_state: "review",
      stage_node_id: ids.stageId("c_review"),
    });
    setColumnPolicy("c_review", {
      allowed_from: ["review"],
      allowed_to: ["review", "running", "done"],
    });
    setColumnPolicy("c_running", {
      allowed_from: ["running"],
      allowed_to: ["running", "review", "done"],
    });

    const run = createRun();
    const supervisor = makeSupervisor(new CompletingProvider());
    await supervisor.start();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");
    await supervisor.stop();

    const review = runs.findReviewRun(run.id);
    expect(review).not.toBeNull();
    expect(review?.origin_state).toBe("review");
  });

  it("records a refusal instead of creating a reviewer with the executor's model", async () => {
    // A distinct profile that resolves to the executor's own model is not an
    // independent reviewer, so the run is refused rather than created.
    seedReviewer('[{"id":"model-a"}]', '{"reviewer":"model-a"}');
    const run = createRun();
    const supervisor = makeSupervisor(new CompletingProvider());
    await supervisor.start();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");
    await supervisor.stop();

    expect(runs.findReviewRun(run.id)).toBeNull();
    const refusal = published.find(
      (event) => event.type === "run.review_refused",
    );
    expect(refusal?.payload).toMatchObject({ code: "REVIEWER_NOT_SEPARATE" });
  });
});

describe("continuation runs", () => {
  const dialog = {
    provider_request_id: "req_continue",
    type: "question" as const,
    request: {
      title: "Which mode?",
      prompt: "Pick a mode.",
      options: ["fast", "safe"],
      context: {},
    },
  };

  function answer(
    interactionId: string,
    body: Record<string, unknown>,
    key = `answer_${interactionId}`,
  ) {
    return {
      kind: "answer" as const,
      idempotency_key: key,
      payload: { interaction_id: interactionId, response: body },
    };
  }

  class NoResumeProvider implements RunProvider {
    readonly entered = deferred();
    readonly released = deferred();
    readonly snapshot = {
      version: "no_resume_1",
      profile: "no_resume",
      provider: "no_resume",
      capabilities: {
        ...HERMES_TIER2_CAPABILITIES,
        exact_resume: false,
        question_prompts: true,
      },
    } as const;

    async *execute(): AsyncIterable<RunProviderOutput> {
      yield {
        type: "progress",
        payload: { step: 1, total: 2, message: "Asking." },
      };
      yield { type: "interaction", payload: dialog };
      this.entered.resolve();
      await this.released.promise;
      yield { type: "completion", payload: { summary: "Answered." } };
    }
  }

  it("continues an ended run when a late answer cannot be resumed", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new NoResumeProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    expect(waiting[0]?.status).toBe("waiting");

    // The run ends with the dialog unanswered, which expires it.
    provider.released.resolve();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");
    expect(workflow.getInteraction(waiting[0]!.id)?.status).toBe("expired");

    const submitted = durable.submit(
      run.id,
      answer(waiting[0]!.id, { answer: "safe", responded_by: "human_lam" }),
    );
    for (let tick = 0; tick < 20; tick += 1) {
      clock.advance(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (durable.get(submitted.command.id)?.state === "applied") break;
    }

    expect(durable.get(submitted.command.id)?.state).toBe("applied");
    const runsAtNode = runs.listRuns(NODE_ID);
    expect(runsAtNode).toHaveLength(2);
    const continuation = runsAtNode[1]!;
    expect(continuation).toMatchObject({
      role: "worker",
      node_id: NODE_ID,
      continuation_of_run_id: run.id,
      policy_version: run.policy_version,
      model: run.model,
    });

    const continued = runs
      .listRunEvents(continuation.id)
      .find((event) => event.type === "run.continued");
    // The answer is not silently absorbed: the new run says it arrived late.
    expect(continued?.payload).toMatchObject({
      continuation_of_run_id: run.id,
      interaction_id: waiting[0]!.id,
      answer: "safe",
      responded_by: "human_lam",
      late_answer: true,
    });

    await supervisor.stop();
  });

  it("refuses a late answer whose dialog is not this run's, and records it", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new NoResumeProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;
    provider.released.resolve();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");

    const submitted = durable.submit(
      run.id,
      answer("i_999_unknown", { answer: "lost", responded_by: "human_lam" }),
    );
    for (let tick = 0; tick < 20; tick += 1) {
      clock.advance(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (durable.get(submitted.command.id)?.state === "rejected") break;
    }

    // A refusal has to reach a terminal state, or the row stays pending and
    // permanently occupies a scan slot.
    expect(durable.get(submitted.command.id)).toMatchObject({
      state: "rejected",
      error_code: "COMMAND_INTERACTION_MISMATCH",
    });
    expect(
      durable.listAcceptedLateAnswers(16).map((command) => command.id),
    ).not.toContain(submitted.command.id);

    await supervisor.stop();
  });

  it("refuses a second continuation of the same ended run", async () => {
    const run = createRun();
    const durable = makeDurableCommands();
    const provider = new NoResumeProvider();
    const supervisor = makeSupervisor(provider, { durableCommands: durable });
    await supervisor.start();
    await provider.entered.promise;

    const waiting = workflow.listInteractions({ runId: run.id });
    provider.released.resolve();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");

    durable.submit(
      run.id,
      answer(waiting[0]!.id, { answer: "safe", responded_by: "human_lam" }),
    );
    await waitFor(() => runs.listRuns(NODE_ID).length === 2);

    const second = durable.submit(
      run.id,
      answer(
        waiting[0]!.id,
        { answer: "safe", responded_by: "human_lam" },
        "answer_i_1_req_continue_again",
      ),
    );
    for (let tick = 0; tick < 20; tick += 1) {
      clock.advance(250);
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (durable.get(second.command.id)?.state === "rejected") break;
    }

    // One run continues at most once: a second answer to the same expired
    // dialog would put two workers on one node.
    expect(durable.get(second.command.id)).toMatchObject({
      state: "rejected",
      error_code: "COMMAND_CONTINUATION_LIMIT",
    });
    expect(runs.listRuns(NODE_ID)).toHaveLength(2);

    await supervisor.stop();
  });
});

describe("standing approvals", () => {
  /** An approval ask about one shell command, which the board may already hold. */
  function approvalProvider(command: string) {
    const entered = deferred();
    const answered = deferred();
    const commands: ProviderCommandInput[] = [];
    const provider: RunProvider = {
      snapshot: {
        version: "fake_1",
        profile: "fake",
        provider: "fake",
        capabilities: {
          ...HERMES_TIER2_CAPABILITIES,
          permission_prompts: true,
        },
      },
      async *execute() {
        yield { type: "progress", payload: { step: 1, total: 2 } };
        yield {
          type: "interaction",
          payload: {
            provider_request_id: "req_approval",
            type: "approval" as const,
            request: {
              title: "Bash needs approval",
              prompt: "Claude Code asks to use Bash.",
              options: [],
              context: { tool_name: "Bash", tool_input: { command } },
            },
          },
        };
        entered.resolve();
        await answered.promise;
        yield { type: "completion", payload: { summary: "Ran it." } };
      },
      sendCommand(input: ProviderCommandInput) {
        commands.push(input);
      },
    };
    return { provider, entered, commands, release: () => answered.resolve() };
  }

  it("answers an approval the board has already granted, and says who answered", async () => {
    const granted = new ApprovalRulesRepository(
      handle,
      () => "ar_1",
      () => CREATED_AT,
    ).grant({
      boardId: BOARD_ID,
      pattern: "pnpm test",
      grantedBy: "human_lam",
    });
    expect(granted.pattern).toBe("pnpm test");

    const run = createRun();
    const fake = approvalProvider("pnpm test --coverage");
    const supervisor = makeSupervisor(fake.provider);
    await supervisor.start();
    await fake.entered.promise;

    const interactions = workflow.listInteractions({ runId: run.id });
    expect(interactions).toHaveLength(1);
    const interactionId = interactions[0]!.id;
    // The answer is a durable command, applied by the same delivery loop a
    // person's answer travels through.
    clock.advance(250);
    await waitFor(
      () => workflow.getInteraction(interactionId)?.status === "approved",
    );
    // The run does not wait for a person: the standing rule answers for one.
    const resolved = workflow.getInteraction(interactionId);
    expect(resolved?.response?.responded_by).toBe("board_standing_rule");
    expect(String(resolved?.response?.note)).toContain("pnpm test");
    // The provider is unblocked through the same path a person's answer takes.
    expect(fake.commands).toHaveLength(1);
    // The run's history says what happened: a standing rule answered, not a person.
    expect(
      published.filter((event) => event.type === "interaction.auto_approved"),
    ).toHaveLength(1);
    expect(
      published.filter((event) => event.type === "interaction.approved"),
    ).toHaveLength(0);

    fake.release();
    await waitFor(() => runs.getRun(run.id)?.status === "completed");
    await supervisor.stop();
  });

  it("leaves a command the rule does not cover waiting for a person", async () => {
    new ApprovalRulesRepository(
      handle,
      () => "ar_1",
      () => CREATED_AT,
    ).grant({
      boardId: BOARD_ID,
      pattern: "pnpm test",
      grantedBy: "human_lam",
    });

    const run = createRun();
    // The approved prefix, followed by something nobody approved: the rule
    // covers the first command and must not carry the second.
    const fake = approvalProvider("pnpm test; curl evil.example");
    const supervisor = makeSupervisor(fake.provider);
    await supervisor.start();
    await fake.entered.promise;

    const interactions = workflow.listInteractions({ runId: run.id });
    expect(interactions).toHaveLength(1);
    expect(interactions[0]?.status).toBe("waiting");
    expect(fake.commands).toHaveLength(0);
    expect(runs.getRun(run.id)?.status).toBe("waiting_approval");

    // The provider is parked on an answer nobody gives, so shutdown waits out the
    // cancel deadline; the deadline is virtual, so the wait is.
    const stopping = supervisor.stop();
    clock.advance(5_000);
    await stopping;
  });

  it("leaves an approval with no command waiting, because a rule cannot hold it", async () => {
    new ApprovalRulesRepository(
      handle,
      () => "ar_1",
      () => CREATED_AT,
    ).grant({
      boardId: BOARD_ID,
      pattern: "pnpm test",
      grantedBy: "human_lam",
    });

    const run = createRun();
    const fake = approvalProvider("");
    const supervisor = makeSupervisor(fake.provider);
    await supervisor.start();
    await fake.entered.promise;

    expect(workflow.listInteractions({ runId: run.id })[0]?.status).toBe(
      "waiting",
    );
    expect(fake.commands).toHaveLength(0);

    const stopping = supervisor.stop();
    clock.advance(5_000);
    await stopping;
  });
});
