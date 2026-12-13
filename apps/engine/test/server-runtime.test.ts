import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { Agent, request as httpRequest, type IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { providerProfileSchema } from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GraphRepository } from "../src/graph/repository";
import { RunRepository } from "../src/runs/repository";
import { startEngineServer, type RunningEngineServer } from "../src/server";
import type { HermesRuntimeConfig } from "../src/providers/hermes/factory";
import { createHermesProviderFactory } from "../src/providers/hermes/factory";
import {
  HERMES_TIER2_CAPABILITIES,
  HermesDiscoveryError,
} from "../src/providers/hermes/discovery";

const HERMES_CAPABILITIES = HERMES_TIER2_CAPABILITIES;

const TOKEN = "runtime-integration-token";
const ORIGIN = "http://127.0.0.1:4318";
const NOW = "2026-11-29T00:00:00.000Z";
const FAKE_HERMES = `#!/usr/bin/env node
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
emit({ type: "system", subtype: "init", model: "runtime-model", session_id: "runtime-session" });
emit({ type: "text", text: "Hermes " });
emit({ type: "text", text: "completed." });
emit({ type: "tool_use", name: "read_file", tool_call_id: "call-1" });
emit({ type: "tool_result", name: "read_file", tool_call_id: "call-1", output: "ok", is_error: false });
emit({ type: "result", session_id: "runtime-session", exit_code: 0, text: "Hermes completed.", tokens: { input: 2, output: 1, total: 3 } });
`;
const directories: string[] = [];

let running: RunningEngineServer | undefined;
let directory: string;
let graph: GraphRepository;
let runs: RunRepository;
let boardId: string;
let nodeId: string;

async function api(path: string, init?: RequestInit): Promise<Response> {
  return fetch(`${running!.address}${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${TOKEN}`,
      ...(init?.body === undefined
        ? {}
        : { "content-type": "application/json" }),
      ...init?.headers,
    },
  });
}

async function waitForRunStatus(
  runId: number,
  status: "completed" | "failed" | "cancelled",
): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (runs.getRun(runId)?.status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`Run ${runId} did not reach ${status}.`);
}

interface StreamFrame {
  id: number;
  event: string;
  data: {
    run_id?: number;
    type?: string;
    payload?: { summary?: string };
  };
}

async function readFrame(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  state: { decoder: TextDecoder; buffer: string },
): Promise<StreamFrame | null> {
  for (;;) {
    const boundary = state.buffer.indexOf("\n\n");
    if (boundary >= 0) {
      const frame = state.buffer.slice(0, boundary);
      state.buffer = state.buffer.slice(boundary + 2);
      const id = Number(frame.match(/^id: (\d+)$/m)?.[1]);
      if (!Number.isSafeInteger(id)) continue;
      return {
        id,
        event: frame.match(/^event: (.+)$/m)?.[1] ?? "",
        data: JSON.parse(
          frame.match(/^data: (.+)$/m)?.[1] ?? "{}",
        ) as StreamFrame["data"],
      };
    }
    const chunk = await reader.read();
    if (chunk.done) return null;
    state.buffer += state.decoder.decode(chunk.value, { stream: true });
  }
}

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-runtime-"));
  directories.push(directory);
});

/**
 * Waits for a node's runs to settle, then returns them oldest first.
 *
 * With bounded auto-retry on by default, a failed attempt queues the next one
 * itself: a test that posted a second start would race the run the engine is
 * already making.
 */
async function settledAttempts(
  nodeId: string,
  count: number,
): Promise<ReturnType<RunRepository["listRuns"]>> {
  let settled: ReturnType<RunRepository["listRuns"]> = [];
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const all = runs.listRuns(nodeId);
    const done = all.filter(
      (run) =>
        run.status !== "queued" &&
        run.status !== "running" &&
        run.status !== "waiting_input" &&
        run.status !== "waiting_approval",
    );
    settled = done;
    if (done.length >= count) break;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  if (settled.length < count) {
    throw new Error(`Only ${settled.length} of ${count} attempts settled.`);
  }
  return settled.sort((left, right) => left.attempt - right.attempt);
}

async function startRuntime(hermes?: HermesRuntimeConfig): Promise<void> {
  running = await startEngineServer({
    host: "127.0.0.1",
    port: 0,
    localToken: TOKEN,
    allowedOrigin: ORIGIN,
    databasePath: join(directory, "work-graph.sqlite"),
    workspaceRoot: join(directory, "workspaces"),
    ...(hermes === undefined ? {} : { hermes }),
  });
  running.app.log.level = "silent";
  graph = new GraphRepository(running.database);
  runs = new RunRepository(running.database);
  graph.createProviderProfile(
    providerProfileSchema.parse({
      id: "pp_runtime",
      platform: "hermes",
      name: "Runtime profile",
      config: {},
      models: [{ id: "runtime-model" }],
      role_defaults: {
        worker: "runtime-model",
        orchestrator: null,
        reviewer: null,
      },
      capabilities: { liveStreaming: true, sessionResume: false },
      tool_permissions: {
        // A profile that grants nothing cannot produce a brief, so the fixture
        // grants the one tool these runs need to be valid at all.
        allowed_tools: ["Read"],
        denied_tools: [],
        filesystem_scope: "workspace",
        network_access: false,
      },
      created_at: NOW,
      updated_at: NOW,
    }),
  );

  const boardResponse = await api("/api/boards", {
    method: "POST",
    body: JSON.stringify({ name: "Runtime", goal: "Exercise a real run." }),
  });
  expect(boardResponse.status).toBe(201);
  boardId = ((await boardResponse.json()) as { id: string }).id;
  // A work node is placed by its stage now; the board's Running stage is the one this
  // fixture executes in.
  const graphResponse = await api(`/api/boards/${boardId}/graph`);
  const graphBody = (await graphResponse.json()) as {
    stage_nodes: { id: string; workflow_state: string }[];
  };
  const runningStage = graphBody.stage_nodes.find(
    (stage) => stage.workflow_state === "running",
  );
  if (runningStage === undefined) {
    throw new Error("the default board has no running stage");
  }
  const nodeResponse = await api("/api/nodes", {
    method: "POST",
    body: JSON.stringify({
      board_id: boardId,
      kind: "work",
      stage_node_id: runningStage.id,
      title: "Runtime task",
      body: "Complete through the engine.",
      workflow_state: "running",
      executor_platform: "hermes",
      executor_profile_id: "pp_runtime",
      model_override: "runtime-model",
    }),
  });
  expect(nodeResponse.status).toBe(201);
  nodeId = ((await nodeResponse.json()) as { id: string }).id;
}

afterEach(async () => {
  await running?.app.close();
  running = undefined;
  for (const path of directories.splice(0)) {
    rmSync(path, { recursive: true, force: true });
  }
});

describe("engine runtime integration", () => {
  it("fails a Hermes run closed when the adapter is not configured", async () => {
    await startRuntime();

    const started = await api(`/api/nodes/${nodeId}/runs`, {
      method: "POST",
      body: "{}",
    });
    expect(started.status).toBe(201);
    const runId = ((await started.json()) as { run: { id: number } }).run.id;
    await waitForRunStatus(runId, "failed");

    expect(runs.getRun(runId)).toMatchObject({
      status: "failed",
      provider_session_id: null,
    });
  });

  it("fails a Hermes run closed when profile discovery is unavailable", async () => {
    await startRuntime({
      binary: join(directory, "unused-hermes"),
      profile: "default",
      toolsets: "file",
      maxTurns: 2,
      runBudgetSeconds: 60,
      rawRoot: join(directory, "raw"),
      discoverProfile: async () => {
        throw new HermesDiscoveryError(
          "HERMES_UNAVAILABLE",
          "Hermes is unavailable.",
        );
      },
    });
    const started = await api(`/api/nodes/${nodeId}/runs`, {
      method: "POST",
      body: "{}",
    });
    expect(started.status).toBe(201);
    const runId = ((await started.json()) as { run: { id: number } }).run.id;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      if (runs.getRun(runId)?.status === "failed") break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }

    const settled = runs.getRun(runId);
    expect(settled).toMatchObject({
      status: "failed",
      retryability: "non_retriable",
      error: { code: "executor_unavailable" },
    });
    // A bare code leaves a person guessing whether the CLI is missing or the platform is
    // simply not wired; the refusal names which, in the provider's own words.
    expect(settled?.error?.detail).toContain("Hermes CLI could not be read");
  });

  it("does not launder a failed session through a changed Hermes profile", async () => {
    const binary = join(directory, "fake-hermes");
    const rawRoot = join(directory, "raw");
    const capturePath = join(directory, "argv.jsonl");
    const markerPath = join(directory, "failed-once");
    writeFileSync(
      binary,
      `#!/usr/bin/env node
const fs = require("node:fs");
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
fs.appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify(process.argv.slice(2)) + "\\n");
if (!fs.existsSync(${JSON.stringify(markerPath)})) {
  fs.writeFileSync(${JSON.stringify(markerPath)}, "1");
  emit({ type: "system", subtype: "init", model: "runtime-model", session_id: "foreign-session" });
  emit({ type: "result", session_id: "foreign-session", exit_code: 1, text: "failed", tokens: {} });
  process.exitCode = 1;
} else {
  emit({ type: "system", subtype: "init", model: "runtime-model", session_id: "fresh-session" });
  emit({ type: "result", session_id: "fresh-session", exit_code: 0, text: "fresh completion", tokens: {} });
}
`,
    );
    chmodSync(binary, 0o700);
    let providerName = "provider-a";
    await startRuntime({
      binary,
      profile: "default",
      toolsets: "file",
      maxTurns: 2,
      runBudgetSeconds: 60,
      rawRoot,
      discoverProfile: async () => ({
        name: "default",
        version: "0.23.4",
        model: "runtime-model",
        provider: providerName,
        capabilities: HERMES_CAPABILITIES,
      }),
    });

    const firstResponse = await api(`/api/nodes/${nodeId}/runs`, {
      method: "POST",
      body: "{}",
    });
    expect(firstResponse.status).toBe(201);
    const firstId = ((await firstResponse.json()) as { run: { id: number } })
      .run.id;
    await waitForRunStatus(firstId, "failed");
    expect(runs.getRun(firstId)).toMatchObject({
      provider_session_id: "foreign-session",
      provider_name: "provider-a",
    });

    providerName = "provider-b";
    // The failure queues the second attempt itself: the policy retries once, and
    // the second attempt is the one that meets the changed profile.
    const [, retry] = await settledAttempts(nodeId, 2);
    const secondId = retry!.id;
    expect(runs.getRun(secondId)).toMatchObject({
      attempt: 2,
      retry_of_run_id: firstId,
      provider_session_id: null,
      error: { code: "provider_session_mismatch" },
    });
    expect(runs.getRun(secondId)?.provider_name).toBeUndefined();

    const thirdResponse = await api(`/api/nodes/${nodeId}/runs`, {
      method: "POST",
      body: "{}",
    });
    expect(thirdResponse.status).toBe(201);
    const thirdId = ((await thirdResponse.json()) as { run: { id: number } })
      .run.id;
    await waitForRunStatus(thirdId, "completed");
    expect(runs.getRun(thirdId)).toMatchObject({
      attempt: 3,
      retry_of_run_id: secondId,
      provider_session_id: "fresh-session",
      provider_name: "provider-b",
    });
    const invocations = readFileSync(capturePath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    // The count is not the contract: a refused session may be settled before the
    // binary is spawned at all, so how many times the fake CLI ran depends on how
    // far the refusal got. What must hold is that no attempt ever resumed the
    // session the foreign profile left behind.
    expect(invocations.length).toBeGreaterThanOrEqual(2);
    expect(invocations.every((args) => !args.includes("--resume"))).toBe(true);
  });

  it("clears a session rejected by the provider so the next manual run is fresh", async () => {
    const binary = join(directory, "fake-hermes");
    const rawRoot = join(directory, "raw");
    const capturePath = join(directory, "argv.jsonl");
    const markerPath = join(directory, "first-run");
    writeFileSync(
      binary,
      `#!/usr/bin/env node
const fs = require("node:fs");
const args = process.argv.slice(2);
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
fs.appendFileSync(${JSON.stringify(capturePath)}, JSON.stringify(args) + "\\n");
const resumed = args.includes("--resume");
const first = !fs.existsSync(${JSON.stringify(markerPath)});
if (first) fs.writeFileSync(${JSON.stringify(markerPath)}, "1");
const session = resumed ? "different-session" : "persisted-session";
emit({ type: "system", subtype: "init", model: "runtime-model", session_id: session });
emit({ type: "result", session_id: session, exit_code: first ? 1 : 0, text: first ? "failed" : "completed", tokens: {} });
if (first) process.exitCode = 1;
`,
    );
    chmodSync(binary, 0o700);
    await startRuntime({
      binary,
      profile: "default",
      toolsets: "file",
      maxTurns: 2,
      runBudgetSeconds: 60,
      rawRoot,
      discoverProfile: async () => ({
        name: "default",
        version: "0.23.4",
        model: "runtime-model",
        provider: "provider-a",
        capabilities: HERMES_CAPABILITIES,
      }),
    });

    const first = await api(`/api/nodes/${nodeId}/runs`, {
      method: "POST",
      body: "{}",
    });
    expect(first.status).toBe(201);
    const firstId = ((await first.json()) as { run: { id: number } }).run.id;
    await waitForRunStatus(firstId, "failed");
    expect(runs.getRun(firstId)?.provider_session_id).toBe("persisted-session");

    // The retry is the engine's own: one attempt, queued by the failure.
    const [, retried] = await settledAttempts(nodeId, 2);
    const secondId = retried!.id;
    await waitForRunStatus(secondId, "failed");
    expect(runs.getRun(secondId)).toMatchObject({
      attempt: 2,
      provider_session_id: null,
      error: { code: "provider_session_mismatch" },
    });

    const third = await api(`/api/nodes/${nodeId}/runs`, {
      method: "POST",
      body: "{}",
    });
    expect(third.status).toBe(201);
    const thirdId = ((await third.json()) as { run: { id: number } }).run.id;
    await waitForRunStatus(thirdId, "completed");
    expect(runs.getRun(thirdId)).toMatchObject({
      attempt: 3,
      provider_session_id: "persisted-session",
    });
    const invocations = readFileSync(capturePath, "utf8")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as string[]);
    expect(invocations[1]).toContain("--resume");
    expect(invocations[2]).not.toContain("--resume");
  });

  it("fails closed when the immutable executor profile is missing", async () => {
    const binary = join(directory, "fake-hermes");
    writeFileSync(binary, FAKE_HERMES);
    chmodSync(binary, 0o700);
    const config: HermesRuntimeConfig = {
      binary,
      profile: "default",
      toolsets: "file",
      maxTurns: 2,
      runBudgetSeconds: 60,
      rawRoot: join(directory, "raw"),
      discoverProfile: async () => ({
        name: "default",
        version: "0.23.4",
        model: "runtime-model",
        provider: "provider-a",
        capabilities: HERMES_CAPABILITIES,
      }),
    };
    await startRuntime(config);
    const response = await api(`/api/nodes/${nodeId}/runs`, {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(201);
    const runId = ((await response.json()) as { run: { id: number } }).run.id;
    await waitForRunStatus(runId, "completed");
    const run = runs.getRun(runId)!;
    const factory = createHermesProviderFactory({ graph, runs }, config);
    const provider = await factory({
      run: { ...run, executor_profile_id: "pp_missing" },
      node: graph.getNode(nodeId)!,
    });
    expect(provider).not.toBeNull();

    await expect(async () => {
      for await (const output of provider!.execute({
        run: { ...run, executor_profile_id: "pp_missing" },
        workspacePath: join(directory, "unused-workspace"),
        signal: new AbortController().signal,
      })) {
        throw new Error(`Unexpected provider output: ${output.type}`);
      }
    }).rejects.toMatchObject({ reason: "invalid_provider_configuration" });
  });

  it("survives an error on an open event stream", async () => {
    await startRuntime();

    // A client that vanishes mid-write makes the raw socket emit `error`. With no
    // listener, Node raises ERR_UNHANDLED_ERROR and the engine process goes down
    // with it, so one dropped browser tab would stop every run in the app.
    const sockets: Socket[] = [];
    running!.app.server.on("connection", (socket) => {
      sockets.push(socket as Socket);
    });
    // A pooled connection would already be established, so the server would never
    // announce it: the stream needs a socket of its own.
    const agent = new Agent({ keepAlive: false });
    const response = await new Promise<IncomingMessage>((resolve, reject) => {
      const pending = httpRequest(
        `${running!.address}/api/events?board_id=${boardId}`,
        { method: "GET", agent, headers: { authorization: `Bearer ${TOKEN}` } },
        resolve,
      );
      pending.on("error", reject);
      pending.end();
    });

    try {
      expect(response.statusCode).toBe(200);
      await expect
        .poll(() => sockets.length, { timeout: 5_000 })
        .toBeGreaterThan(0);
      const socket = sockets[sockets.length - 1];

      expect(() =>
        socket?.emit("error", new Error("client went away")),
      ).not.toThrow();

      // The engine is still serving: the stream's failure took nothing with it.
      const after = await api("/api/boards");
      expect(after.status).toBe(200);
    } finally {
      response.destroy();
      agent.destroy();
    }
  });

  it("runs the Hermes adapter through the real Fastify and SSE path", async () => {
    const binary = join(directory, "fake-hermes");
    const rawRoot = join(directory, "raw");
    writeFileSync(binary, FAKE_HERMES);
    chmodSync(binary, 0o700);
    await startRuntime({
      binary,
      profile: "default",
      toolsets: "file",
      maxTurns: 2,
      runBudgetSeconds: 60,
      rawRoot,
      discoverProfile: async () => ({
        name: "default",
        version: "0.23.4",
        model: "runtime-model",
        provider: "provider-a",
        capabilities: HERMES_CAPABILITIES,
      }),
    });
    const snapshot = await api(`/api/boards/${boardId}/graph`);
    const after = ((await snapshot.json()) as { latest_event_id: number })
      .latest_event_id;
    const controller = new AbortController();
    const stream = await fetch(
      `${running!.address}/api/events?board_id=${boardId}&after=${after}`,
      {
        headers: { authorization: `Bearer ${TOKEN}` },
        signal: controller.signal,
      },
    );
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    const state = { decoder: new TextDecoder(), buffer: "" };
    const started = await api(`/api/nodes/${nodeId}/runs`, {
      method: "POST",
      body: "{}",
    });
    expect(started.status).toBe(201);
    const runId = ((await started.json()) as { run: { id: number } }).run.id;
    const eventTypes: string[] = [];
    let completionSummary: string | undefined;
    for (;;) {
      const frame = await readFrame(reader, state);
      expect(frame).not.toBeNull();
      if (frame!.data.run_id !== runId) continue;
      eventTypes.push(frame!.event);
      if (frame!.event === "run.completed") {
        completionSummary = frame!.data.payload?.summary;
        break;
      }
    }
    controller.abort();

    expect(eventTypes).toEqual([
      "run.queued",
      "run.started",
      "assistant.message.delta",
      "assistant.message.delta",
      "tool.started",
      "tool.finished",
      "usage.recorded",
      "run.completed",
    ]);
    expect(completionSummary).toBe("Hermes completed.");
    expect(runs.getRun(runId)).toMatchObject({
      status: "completed",
      provider_session_id: "runtime-session",
      provider_version: "0.23.4",
      provider_profile: "default",
      provider_name: "provider-a",
      provider_capabilities: HERMES_CAPABILITIES,
      lease_owner: null,
    });
    expect(existsSync(join(rawRoot, String(runId), "stream.jsonl"))).toBe(true);
  });
});
