import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  retryPolicySchema,
  type Event,
  type WorkNode,
  type RetryPolicy,
  type Run,
} from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DatabaseHandle } from "../src/db/client";
import { closeDatabase, openDatabase } from "../src/db/client";
import { EventBroker } from "../src/events";
import { GraphRepository } from "../src/graph/repository";
import { RunQueueRepository } from "../src/runtime/queue";
import type { RunProvider, RunProviderOutput } from "../src/runtime/provider";
import {
  RunSupervisor,
  type SupervisorContext,
  type SupervisorError,
} from "../src/runtime/supervisor";
import { writeTerminal as writeTerminalIn } from "../src/runtime/run-settlement";
import { RunRepository, type CreateRunInput } from "../src/runs/repository";
import { WorkflowMetadataRepository } from "../src/workflow/repository";
import * as ids from "./support/ids";

const CREATED_AT = "2026-11-29T00:00:00.000Z";
const BOARD_ID = "b_primary";
const COLUMN_ID = "c_todo";
const NODE_ID = "n_primary";
const PROFILE_ID = "profile_primary";
const OWNER = "engine_failures_test";
const DEFAULT_POLICY: RetryPolicy = retryPolicySchema.parse({
  max_attempts: 2,
  auto_retry: false,
  prefer_checkpoint_resume: false,
  requires_human_approval: false,
  allowed_platforms: [],
  allowed_models: [],
  non_retriable_reasons: [],
});

type SupervisorOptions = ConstructorParameters<typeof RunSupervisor>[0];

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
}

/** An adapter bug, not a classified provider failure: a bare thrown Error. */
class ThrownErrorProvider implements RunProvider {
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

/** The process behind the stream died: it produced no record at all. */
class SilentStreamProvider implements RunProvider {
  async *execute(): AsyncIterable<RunProviderOutput> {
    yield* [] as RunProviderOutput[];
  }
}

class CountingProvider implements RunProvider {
  calls = 0;

  async *execute(): AsyncIterable<RunProviderOutput> {
    this.calls += 1;
    yield { type: "assistant.message.delta", payload: { text: "Ran." } };
  }
}

interface TerminalWriteLike {
  readonly run: Run;
  readonly event: Event;
  readonly sideEvents: readonly Event[];
}

/**
 * No public entry point can settle one run twice, so the last-line guard is
 * exercised directly: it is what stops a second settlement from appending a
 * second terminal event to a run that already ended.
 *
 * The guard moved with the refactor from a `RunSupervisor` private method to
 * `runtime/run-settlement`'s exported `writeTerminal`, which takes the
 * supervisor's own context. The assertion is unchanged; only the address of the
 * surface it exercises moved.
 */
function writeTerminal(
  supervisor: RunSupervisor,
  current: Run,
  node: WorkNode,
  command: Record<string, unknown>,
): TerminalWriteLike | null {
  const internal = supervisor as unknown as { context: SupervisorContext };
  return writeTerminalIn(
    internal.context,
    current,
    node,
    command as unknown as Parameters<typeof writeTerminalIn>[3],
  );
}

const directories: string[] = [];
const supervisors: RunSupervisor[] = [];
let directory: string;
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

function eventTypes(runId: number): string[] {
  return runs.listRunEvents(runId).map((event) => event.type);
}

function commandEvents(runId: number, type: string): Event[] {
  return runs.listRunEvents(runId).filter((event) => event.type === type);
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-supervisor-failures-"));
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
  closeDatabase(handle);
  for (const path of directories.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

describe("provider failure without a classified reason", () => {
  it("settles the run as an unclassified failure and never auto-retries it", async () => {
    // A thrown Error is what an adapter bug looks like, and it arrives without a
    // retryability verdict. The run must still leave `running`: an unclassified
    // failure that nobody settles is work the board shows as in flight forever.
    const policy = retryPolicySchema.parse({
      ...DEFAULT_POLICY,
      auto_retry: true,
      max_attempts: 2,
    });
    const queued = createRun(NODE_ID, policy);
    const supervisor = makeSupervisor(
      new ThrownErrorProvider(new TypeError("cannot read properties of null")),
    );
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    expect(runs.getRun(queued.id)).toMatchObject({
      status: "failed",
      exit_reason: "provider_error",
      error: {
        code: "provider_error",
        message: "Provider execution failed.",
      },
      retryability: "unknown",
      retry_reason: "classification_unknown",
      lease_owner: null,
      lease_expires_at: null,
      heartbeat_at: null,
    });
    // The failure is visible as a record, not only as a column.
    expect(eventTypes(queued.id)).toEqual([
      "run.queued",
      "run.started",
      "run.failed",
    ]);
    const [failed] = commandEvents(queued.id, "run.failed");
    expect(failed?.payload).toMatchObject({
      error: {
        code: "provider_error",
        message: "Provider execution failed.",
      },
    });
    // An unknown cause offers the operator nothing but a stop: every other
    // action is offered disabled, and the refusal names the reason.
    const actions = runs.getRun(queued.id)!.retry_actions;
    expect(actions.filter((action) => action.enabled)).toEqual([
      { action: "stop", enabled: true, disabled_reason: null },
    ]);
    const disabledActions = actions.filter((action) => !action.enabled);
    expect(disabledActions).toHaveLength(actions.length - 1);
    expect(
      disabledActions.every(
        (action) =>
          action.disabled_reason === "retry classification is not known",
      ),
    ).toBe(true);
    // auto_retry is on and attempts remain, but an unclassified failure is not a
    // retriable one: no successor run may be invented from an unknown cause.
    expect(runs.listRuns(NODE_ID)).toHaveLength(1);
  });

  it("drops the adapter's own message: the run keeps only the generic code", async () => {
    // Pinned as the current contract: a run failure is settled inside the
    // executor, so it never reaches onError, and the run's record carries no
    // sentence from the adapter. The message below is the only one a human sees.
    const failure = new TypeError("adapter exploded on a null token");
    const errors: SupervisorError[] = [];
    const queued = createRun();
    const supervisor = makeSupervisor(new ThrownErrorProvider(failure), {
      onError: (error) => errors.push(error),
    });
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    expect(runs.getRun(queued.id)?.error).toEqual({
      code: "provider_error",
      message: "Provider execution failed.",
      detail: null,
    });
    expect(errors.filter((error) => error.operation === "execute_run")).toEqual(
      [],
    );
  });
});

describe("a stream that ends without a terminal record", () => {
  it("settles the run as failed when the stream carries no terminal record", async () => {
    // A provider that ends its stream without a terminal record produced no answer.
    // Recording that as completed was pinning a lie: a dead adapter looked finished.
    const queued = createRun();
    const supervisor = makeSupervisor(new SilentStreamProvider());
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    expect(runs.getRun(queued.id)).toMatchObject({
      status: "failed",
      exit_reason: "missing_terminal_record",
      usage: null,
    });
    expect(eventTypes(queued.id)).toContain("run.failed");
    expect(eventTypes(queued.id)).not.toContain("run.completed");
  });
});

describe("terminal settlement is idempotent", () => {
  it("refuses a second terminal command for a run that already ended", async () => {
    const queued = createRun();
    const supervisor = makeSupervisor(
      new ThrownErrorProvider(new Error("provider died")),
    );
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    const ended = runs.getRun(queued.id)!;
    const eventsBefore = runs.listRunEvents(queued.id);
    const second = writeTerminal(supervisor, ended, graph.getNode(NODE_ID)!, {
      status: "completed",
      type: "run.completed",
      endedAt: clock.clock(),
      exitReason: "Completed.",
      error: null,
      payload: { summary: "A late completion." },
    });

    // The second attempt is a no-op: no row change, no event, no status rewrite.
    expect(second).toBeNull();
    expect(runs.getRun(queued.id)?.status).toBe("failed");
    expect(runs.getRun(queued.id)?.ended_at).toBe(ended.ended_at);
    expect(runs.listRunEvents(queued.id)).toEqual(eventsBefore);
    expect(commandEvents(queued.id, "run.completed")).toHaveLength(0);
    expect(commandEvents(queued.id, "run.failed")).toHaveLength(1);
  });
});

describe("workspace creation failure", () => {
  it("settles the run as failed instead of throwing out of the supervisor loop", async () => {
    // The configured root is a regular file, so no workspace can be made under
    // it. Throwing out of the supervisor loop would abandon the run in `running`
    // and leave the queue unable to reclaim it.
    const rootFile = join(directory, "workspace-root");
    writeFileSync(rootFile, "not a directory");
    const errors: SupervisorError[] = [];
    const provider = new CountingProvider();
    const queued = createRun();
    const supervisor = makeSupervisor(provider, {
      workspaceRoot: rootFile,
      onError: (error) => errors.push(error),
    });
    await supervisor.start();
    await waitFor(() => runs.getRun(queued.id)?.status === "failed");
    await supervisor.stop();

    expect(provider.calls).toBe(0);
    expect(runs.getRun(queued.id)).toMatchObject({
      status: "failed",
      exit_reason: "provider_error",
      error: { code: "provider_error", message: "Provider execution failed." },
      workspace_id: null,
      lease_owner: null,
    });
    // Claimed but never started: no workspace exists, so no turn could begin.
    expect(workflow.listWorkspaces(BOARD_ID)).toEqual([]);
    expect(eventTypes(queued.id)).toEqual(["run.queued", "run.failed"]);
    expect(queue.listQueued(10)).toEqual([]);
    // Pinned as the current contract, and the gap this case found: the
    // filesystem cause is swallowed by the executor's own failure path, so it
    // reaches neither the run nor onError and the run reads as a provider fault.
    expect(errors.filter((error) => error.operation === "execute_run")).toEqual(
      [],
    );
  });
  describe("a provider that echoes a credential", () => {
    it("refuses to persist it, and the run fails closed with no value stored", async () => {
      // The event schema refuses secret-shaped payloads, and a provider's text is a
      // payload. The interesting half is what the failure costs: if the refusal left
      // the run running, the token would be lost to nobody and the run wedged.
      const secret =
        "sk-ant-api03-QWERTYUIOPASDFGHJKLZXCVBNM1234567890abcdefghij";
      const queued = createRun();
      const supervisor = makeSupervisor({
        execute: () => ({
          async *[Symbol.asyncIterator]() {
            yield {
              type: "assistant.message.delta",
              payload: { text: `using key ${secret}` },
            };
            yield { type: "completion", payload: { summary: "done" } };
          },
        }),
      } as unknown as RunProvider);
      await supervisor.start();
      await waitFor(() => {
        const status = runs.getRun(queued.id)?.status;
        return status === "completed" || status === "failed";
      });
      await supervisor.stop();

      const settled = runs.getRun(queued.id)!;
      const persisted = JSON.stringify(
        runs.listRunEvents(queued.id, { limit: 500 }),
      );
      // Whatever the engine decided, the credential is not in the durable record.
      expect(persisted).not.toContain(secret);
      expect(JSON.stringify(settled)).not.toContain(secret);
      // And it did decide: a refused write must not leave the run in flight.
      expect(settled.status).not.toBe("running");
      // The refusal is a contract refusal, not a provider fault, and the record
      // says so — absence alone cannot tell "rejected before storage" from "the
      // model failed after storing".
      expect(settled).toMatchObject({
        status: "failed",
        exit_reason: "provider_output_rejected",
        error: {
          code: "provider_output_rejected",
          message:
            "The provider produced an event the contract refuses, so the run stopped before recording it.",
        },
      });
    });
  });
});
