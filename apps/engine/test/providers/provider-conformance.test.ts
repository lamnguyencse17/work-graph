import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run, RunProviderOutput } from "@work-graph/contracts";
import { afterEach, describe } from "vitest";
import type { RunProvider } from "../../src/runtime/provider";
import { ClaudeProvider } from "../../src/providers/claude/provider";
import {
  CLAUDE_CAPABILITIES,
  type ClaudeCapabilities,
} from "../../src/providers/claude/discovery";
import { HermesProvider } from "../../src/providers/hermes/provider";
import type { HermesProfileSnapshot } from "../../src/providers/hermes/discovery";
import { writeFakeBinary } from "../support/fake-binary";
import {
  runProviderConformanceSuite,
  type ConformanceCase,
  type ConformanceObservation,
  type ConformanceScenario,
} from "./conformance-suite";

/**
 * The two process adapters, held to one suite.
 *
 * Each driver below stages the suite's scenarios against a stub child written in
 * that adapter's own wire format. Nothing in the suite reads a driver's
 * internals: the driver reports what its stub surface actually saw, so a provider
 * that starts leaking an environment token or stops settling on its terminal
 * record fails the scenario by name.
 */

const SESSION = "8e7d1c2a-4b3f-4c5d-8e9f-0a1b2c3d4e5f";
const ROOT_PREFIX = "wg-conformance-";

/** A stub Claude Code: the stream-json handshake, then the scenario's ending. */
const CLAUDE_STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const mode = process.env.FAKE_MODE;
const session = process.env.FAKE_SESSION;
const emit = (value) => process.stdout.write(JSON.stringify(value) + String.fromCharCode(10));
const emitThenExit = (value, code) =>
  process.stdout.write(JSON.stringify(value) + String.fromCharCode(10), () => process.exit(code));
process.stdin.setEncoding("utf8");
let buffer = "";
let started = false;
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index = buffer.indexOf(String.fromCharCode(10));
  while (index >= 0) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    handle(line);
    index = buffer.indexOf(String.fromCharCode(10));
  }
});
function handle(line) {
  let record = null;
  try { record = JSON.parse(line); } catch { return; }
  if (record && record.type === "user") { start(); return; }
  if (
    record &&
    record.type === "control_request" &&
    record.request &&
    record.request.subtype === "interrupt"
  ) {
    emitThenExit(
      {
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        terminal_reason: "aborted_streaming",
        session_id: session,
      },
      0,
    );
  }
}
function start() {
  if (started) return;
  started = true;
  fs.writeFileSync(
    process.env.CAPTURE_PATH,
    JSON.stringify({
      local_token: process.env.LOCAL_TOKEN ?? null,
      work_graph: process.env.WORK_GRAPH_TEST_VALUE ?? null,
    }),
  );
  emit({ type: "system", subtype: "init", session_id: session, model: "model-a", capabilities: [] });
  if (mode === "missing_terminal_record") {
    emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "partial" } } });
    process.exit(0);
  }
  if (mode === "abort_before_terminal") {
    setInterval(() => {}, 1000);
    return;
  }
  if (mode === "oversized_deliverable") {
    emitThenExit(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: session,
        result: "x".repeat(9000),
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      0,
    );
    return;
  }
  if (mode === "abort_after_terminal") {
    emit({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: session,
      result: "done",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
    setTimeout(() => process.exit(0), 1200);
    return;
  }
  emit({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hello" } } });
  emitThenExit(
    {
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: session,
      result: "done",
      usage: { input_tokens: 10, output_tokens: 5 },
    },
    0,
  );
}
`;

/** A stub Hermes CLI: the same scenarios on its own one-shot stream-json. */
const HERMES_STUB = `#!/usr/bin/env node
const fs = require("node:fs");
const mode = process.env.FAKE_MODE;
const emit = (value) => process.stdout.write(JSON.stringify(value) + String.fromCharCode(10));
const emitThenExit = (value, code) =>
  process.stdout.write(JSON.stringify(value) + String.fromCharCode(10), () => process.exit(code));
process.on("SIGTERM", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
fs.writeFileSync(
  process.env.CAPTURE_PATH,
  JSON.stringify({
    local_token: process.env.LOCAL_TOKEN ?? null,
    work_graph: process.env.WORK_GRAPH_TEST_VALUE ?? null,
  }),
);
emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-1" });
if (mode === "missing_terminal_record") {
  emitThenExit({ type: "text", text: "partial" }, 0);
} else if (mode === "abort_before_terminal") {
  emit({ type: "text", text: "working" });
  setInterval(() => {}, 1000);
} else if (mode === "oversized_deliverable") {
  emitThenExit({ type: "result", session_id: "session-1", exit_code: 0, text: "x".repeat(9000), tokens: {} }, 0);
} else if (mode === "abort_after_terminal") {
  emit({ type: "result", session_id: "session-1", exit_code: 0, text: "done", tokens: {} });
  setTimeout(() => process.exit(0), 1200);
} else {
  emit({ type: "text", text: "hello" });
  emitThenExit({ type: "result", session_id: "session-1", exit_code: 0, text: "done", tokens: { input: 2, output: 1 } }, 0);
}
`;

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function run(): Run {
  return {
    id: 1,
    node_id: "n_1",
    model: "model-a",
    provider_session_id: null,
  } as Run;
}

/**
 * Aborts the caller's signal at a named point in the provider's own stream,
 * instead of after a sleep. The scenario is "the signal fires after the child
 * reported its terminal record", so the abort is derived from the record the
 * adapter emitted, not from a timer that would drift on a busy machine.
 */
function abortingAt(
  provider: RunProvider,
  controller: AbortController,
  when: "first_output" | "completion",
): RunProvider {
  return {
    ...(provider.snapshot === undefined ? {} : { snapshot: provider.snapshot }),
    async *execute(input: {
      run: Run;
      workspacePath: string;
      signal: AbortSignal;
    }): AsyncIterableIterator<RunProviderOutput> {
      let seen = 0;
      for await (const output of provider.execute(input)) {
        seen += 1;
        const reached =
          when === "first_output" ? seen === 1 : output.type === "completion";
        if (reached && !controller.signal.aborted) controller.abort();
        yield output;
      }
    },
  };
}

interface StagedPaths {
  readonly root: string;
  readonly workspace: string;
  readonly capturePath: string;
}

function stagedPaths(
  name: string,
  binaryName: string,
  script: string,
): StagedPaths & {
  readonly binary: string;
} {
  const root = mkdtempSync(join(tmpdir(), `${ROOT_PREFIX}${name}-`));
  roots.push(root);
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const binary = writeFakeBinary({
    directory: root,
    name: binaryName,
    source: script,
  });
  return {
    root,
    binary,
    workspace,
    capturePath: join(root, "capture.json"),
  };
}

/** What the stub child saw, read from the file the child itself wrote. */
function observeChild(
  paths: StagedPaths,
  secrets: Readonly<Record<string, string>>,
): ConformanceObservation {
  if (!existsSync(paths.capturePath)) {
    // The child never started, which is the point of the credential scenario.
    return { exposed_secrets: [], requests: 0 };
  }
  const captured = readFileSync(paths.capturePath, "utf8");
  const exposed = Object.values(secrets).filter((value) =>
    captured.includes(value),
  );
  return { exposed_secrets: exposed, requests: 0 };
}

const CLAUDE_RUN_CAPABILITIES: ClaudeCapabilities = {
  ...CLAUDE_CAPABILITIES,
  // These scenarios are about settlement, bounds and secrets; a dialog channel
  // would add a socket that none of them reads.
  permission_prompts: false,
};

async function claudeCase(request: {
  readonly scenario: ConformanceScenario;
  readonly plants: {
    readonly credential: string;
    readonly environmentSecrets: Readonly<Record<string, string>>;
  };
}): Promise<ConformanceCase> {
  const paths = stagedPaths("claude", "claude", CLAUDE_STUB);
  const controller = new AbortController();
  const model =
    request.scenario === "credential_refused"
      ? request.plants.credential
      : "model-a";
  const provider = new ClaudeProvider({
    binary: paths.binary,
    version: "2.1.333",
    profile: "conformance",
    model,
    maxTurns: 4,
    maxBudgetUsd: null,
    runBudgetSeconds: 30,
    allowedTools: ["Read"],
    deniedTools: [],
    capabilities: CLAUDE_RUN_CAPABILITIES,
    environment: () => ({
      ...process.env,
      FAKE_MODE: request.scenario,
      FAKE_SESSION: SESSION,
      CAPTURE_PATH: paths.capturePath,
      ...request.plants.environmentSecrets,
    }),
    prompt: () => "Work the card.",
  });
  const wrapped: RunProvider =
    request.scenario === "abort_before_terminal"
      ? abortingAt(provider, controller, "first_output")
      : request.scenario === "abort_after_terminal"
        ? abortingAt(provider, controller, "completion")
        : provider;
  return {
    provider: wrapped,
    run: run(),
    workspacePath: paths.workspace,
    signal: controller.signal,
    observe: async () => observeChild(paths, request.plants.environmentSecrets),
    dispose: () => controller.abort(),
  };
}

const HERMES_PROFILE: HermesProfileSnapshot = {
  name: "conformance",
  version: "0.23.4",
  model: "model-a",
  provider: "provider-a",
  capabilities: {
    tier: "tier2_stream_json",
    streaming: true,
    transport: "oneshot_stream_json",
    protocol_version: "tier2-v1",
    source_liveness: "unverified",
    session_identity: true,
    exact_resume: true,
    resume_fallback: "none",
    steering: false,
    mid_run_input: false,
    interrupt: true,
    permission_prompts: false,
    question_prompts: false,
    plan_dialogs: false,
    elicitation: false,
    usage: true,
    cost: false,
    context_window: null,
    structured_activity: true,
    access_modes: ["workspace_write"],
  },
};

async function hermesCase(request: {
  readonly scenario: ConformanceScenario;
  readonly plants: {
    readonly credential: string;
    readonly environmentSecrets: Readonly<Record<string, string>>;
  };
}): Promise<ConformanceCase> {
  const paths = stagedPaths("hermes", "fake-hermes", HERMES_STUB);
  const controller = new AbortController();
  const model =
    request.scenario === "credential_refused"
      ? request.plants.credential
      : "model-a";
  const provider = new HermesProvider({
    binary: paths.binary,
    profile: { ...HERMES_PROFILE, model },
    toolsets: () => "file",
    maxTurns: 2,
    runBudgetSeconds: 30,
    rawRoot: join(paths.root, "raw"),
    environment: () => ({
      ...process.env,
      FAKE_MODE: request.scenario,
      CAPTURE_PATH: paths.capturePath,
      ...request.plants.environmentSecrets,
    }),
    brief: () => "Work the card.",
  });
  const wrapped: RunProvider =
    request.scenario === "abort_before_terminal"
      ? abortingAt(provider, controller, "first_output")
      : request.scenario === "abort_after_terminal"
        ? abortingAt(provider, controller, "completion")
        : provider;
  return {
    provider: wrapped,
    run: run(),
    workspacePath: paths.workspace,
    signal: controller.signal,
    observe: async () => observeChild(paths, request.plants.environmentSecrets),
    dispose: () => controller.abort(),
  };
}

describe("provider conformance across adapters", () => {
  runProviderConformanceSuite({
    platform: "claude",
    prepare: (request) => claudeCase(request),
  });
  runProviderConformanceSuite({
    platform: "hermes",
    prepare: (request) => hermesCase(request),
  });
});
