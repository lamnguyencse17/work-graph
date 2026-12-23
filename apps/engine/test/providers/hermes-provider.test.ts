import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Run } from "@work-graph/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { HermesProvider } from "../../src/providers/hermes/provider";
import { writeFakeBinary } from "../support/fake-binary";
import { linkDirectory } from "../support/symlink";
import type { HermesProfileSnapshot } from "../../src/providers/hermes/discovery";
import {
  parseProviderCapabilityManifest,
  type RunProviderOutput,
} from "../../src/runtime/provider";

const PROFILE: HermesProfileSnapshot = {
  name: "default",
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

const FAKE_SCRIPT = `#!/usr/bin/env node
const fs = require("node:fs");
const capture = {
  args: process.argv.slice(2),
  cwd: process.cwd(),
  localToken: process.env.LOCAL_TOKEN ?? null,
  lowerLocalToken: process.env.local_token ?? null,
  workGraph: process.env.WORK_GRAPH_TEST_VALUE ?? null,
  lowerWorkGraph: process.env.work_graph_test_value ?? null,
  yolo: process.env.HERMES_YOLO_MODE ?? null,
  lowerYolo: process.env.hermes_yolo_mode ?? null,
  hooks: process.env.HERMES_ACCEPT_HOOKS ?? null,
  lowerHooks: process.env.hermes_accept_hooks ?? null,
};
fs.writeFileSync(process.env.CAPTURE_PATH, JSON.stringify(capture));
fs.writeFileSync(process.env.PID_PATH, String(process.pid));
const mode = process.env.FAKE_MODE;
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
if (mode === "hang") {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-1" });
  setInterval(() => {}, 1000);
} else if (mode === "truncated") {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-1" });
  emit({ type: "text", text: "partial" });
} else if (mode === "oversized") {
  process.stdout.write("x".repeat(70000));
  setInterval(() => {}, 1000);
} else if (mode === "failed") {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-1" });
  emit({ type: "result", session_id: "session-1", exit_code: 1, text: "", tokens: {}, error: "provider failed" });
} else if (mode === "failed_with_text") {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-1" });
  emit({ type: "text", text: "Reading the epic." });
  emit({
    type: "result",
    session_id: "session-1",
    exit_code: 1,
    text: "I have enough verified evidence to deliver the review.",
    tokens: {},
  });
} else if (mode === "mismatch") {
  emit({ type: "system", subtype: "init", model: "model-b", session_id: "session-1" });
  emit({ type: "result", session_id: "session-1", exit_code: 0, text: "done", tokens: {} });
} else if (mode === "resume_mismatch") {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-other" });
  emit({ type: "result", session_id: "session-other", exit_code: 0, text: "done", tokens: {} });
} else if (mode === "resume_late_same") {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "" });
  emit({ type: "result", session_id: "session-1", exit_code: 0, text: "done", tokens: {} });
} else if (mode === "resume_late_other") {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "" });
  emit({ type: "result", session_id: "session-other", exit_code: 0, text: "done", tokens: {} });
} else if (mode === "oversized_summary") {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-1" });
  emit({ type: "result", session_id: "session-1", exit_code: 0, text: "x".repeat(8193), tokens: {} });
} else {
  emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-1" });
  emit({ type: "text", text: "hello" });
  emit({ type: "tool_use", name: "read_file", tool_call_id: "call-1" });
  emit({ type: "tool_result", name: "read_file", tool_call_id: "call-1", output: "ok", is_error: false });
  emit({ type: "result", session_id: "session-1", exit_code: 0, text: "hello", tokens: { input: 2, output: 1, total: 3 } });
}
`;

const roots: string[] = [];

function fixture(
  mode = "success",
  briefText?: string,
  toolsets: () => string = () => "file",
  options: { allowNoToolsets?: boolean; skills?: () => string } = {},
) {
  const root = mkdtempSync(join(tmpdir(), "work-graph-hermes-"));
  roots.push(root);
  const binary = writeFakeBinary({
    directory: root,
    name: "fake-hermes",
    source: FAKE_SCRIPT,
  });
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  const rawRoot = join(root, "raw");
  const capturePath = join(root, "capture.json");
  const pidPath = join(root, "pid");
  const provider = new HermesProvider({
    binary,
    profile: PROFILE,
    toolsets,
    ...(options.allowNoToolsets === true ? { allowNoToolsets: true } : {}),
    ...(options.skills === undefined ? {} : { skills: options.skills }),
    maxTurns: 2,
    // The budget kills the child, so only the tests that are *about* the budget
    // pass a tight one. A fixture that grades a healthy run must not fail
    // because the host was busy starting a process.
    runBudgetSeconds: 60,
    rawRoot,
    environment: () => environment,
    brief: () => briefText ?? "Read the workspace and summarize it.",
  });
  const environment = {
    ...process.env,
    FAKE_MODE: mode,
    CAPTURE_PATH: capturePath,
    PID_PATH: pidPath,
    LOCAL_TOKEN: "test-only-local-token",
    local_token: "test-only-lower-local-token",
    WORK_GRAPH_TEST_VALUE: "test-only-work-graph-value",
    work_graph_test_value: "test-only-lower-work-graph-value",
    HERMES_YOLO_MODE: "1",
    hermes_yolo_mode: "1",
    HERMES_ACCEPT_HOOKS: "1",
    hermes_accept_hooks: "1",
  };
  return {
    provider,
    binary,
    root,
    workspace,
    rawRoot,
    capturePath,
    pidPath,
    environment,
  };
}

function run(sessionId: string | null = null): Run {
  return {
    id: 1,
    node_id: "n_1",
    model: "model-a",
    provider_session_id: sessionId,
  } as Run;
}

/** Waits for a pid to stop existing, or fails naming the pid it kept finding. */
async function waitForProcessGone(
  pid: number,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      process.kill(pid, 0);
    } catch {
      return;
    }
    if (Date.now() > deadline) {
      throw new Error(`process ${pid} is still alive after ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** Reads the pid file once the child has actually written it. */
async function readPidWhenWritten(
  path: string,
  timeoutMs = 30_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (existsSync(path)) {
      const text = readFileSync(path, "utf8").trim();
      if (text !== "") return text;
    }
    if (Date.now() > deadline) {
      throw new Error(`no pid file at ${path} after ${timeoutMs} ms`);
    }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

async function collect(
  provider: HermesProvider,
  signal = new AbortController().signal,
  selectedRun = run(),
  workspacePath = fixtureWorkspace,
): Promise<RunProviderOutput[]> {
  const values: RunProviderOutput[] = [];
  for await (const output of provider.execute({
    run: selectedRun,
    workspacePath,
    signal,
  })) {
    values.push(output);
  }
  return values;
}

let fixtureWorkspace = "";

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

describe("HermesProvider", () => {
  it("spawns the bounded argv, scrubs secrets, and normalizes stdout", async () => {
    const setup = fixture();
    fixtureWorkspace = setup.workspace;
    const outputs = await collect(setup.provider);

    expect(outputs).toEqual([
      { type: "session", payload: { session_id: "session-1" } },
      { type: "assistant.message.delta", payload: { text: "hello" } },
      {
        type: "tool.started",
        payload: { tool_name: "read_file", tool_call_id: "call-1" },
      },
      {
        type: "tool.finished",
        payload: { tool_name: "read_file", tool_call_id: "call-1" },
      },
      {
        type: "usage.recorded",
        payload: {
          usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
        },
      },
      { type: "completion", payload: { summary: "hello" } },
    ]);
    const capture = JSON.parse(readFileSync(setup.capturePath, "utf8"));
    expect(capture).toMatchObject({
      cwd: realpathSync(setup.workspace),
      localToken: null,
      lowerLocalToken: null,
      workGraph: null,
      lowerWorkGraph: null,
      yolo: null,
      lowerYolo: null,
      hooks: null,
      lowerHooks: null,
    });
    expect(capture.args).toEqual([
      "--profile",
      "default",
      "chat",
      "--oneshot",
      "--query-file",
      expect.stringContaining(join("raw", "1", "brief.txt")),
      "--format",
      "stream-json",
      "--model",
      "model-a",
      "--provider",
      "provider-a",
      "--toolsets",
      "file",
      "--max-turns",
      "2",
      // The budget is enforced by the engine's own timer: Hermes v0.23.5 rejects
      // `--run-budget` in the gateway path.
      "--source",
      "tool",
      "--in",
      setup.workspace,
    ]);
    expect(capture.args).not.toContain("--yolo");
    expect(capture.args).not.toContain("--api-key");
    expect(existsSync(join(setup.rawRoot, "1", "stream.jsonl"))).toBe(true);
    expect(existsSync(join(setup.workspace, "stream.jsonl"))).toBe(false);
  });

  it("passes an empty toolset only when the caller allowed no tools at all", async () => {
    // A question grants nothing: the snapshot is in the prompt, so there is nothing
    // to read. A run with an empty list stays refused, which the next case pins.
    const setup = fixture("success", undefined, () => "", {
      allowNoToolsets: true,
    });
    await collect(setup.provider, undefined, run(), setup.workspace);

    const capture = JSON.parse(readFileSync(setup.capturePath, "utf8"));
    const index = capture.args.indexOf("--toolsets");
    expect(capture.args[index + 1]).toBe("");
  });

  it("refuses an empty toolset for a run", async () => {
    const setup = fixture("success", undefined, () => "");
    await expect(
      collect(setup.provider, undefined, run(), setup.workspace),
    ).rejects.toThrow("invalid_provider_configuration");
  });

  it("asks the resolver for its toolsets when it builds the command", async () => {
    // The toolsets come from the profile at execution time, not from a string captured
    // when the provider was built: the profile that decides them is read when the run
    // starts, and a profile that has gone must fail there.
    const setup = fixture("success", undefined, () => "terminal");
    await collect(setup.provider, undefined, run(), setup.workspace);

    const capture = JSON.parse(readFileSync(setup.capturePath, "utf8"));
    const index = capture.args.indexOf("--toolsets");
    expect(capture.args[index + 1]).toBe("terminal");
  });

  it("preloads the skills a lane names when the run starts its own session", async () => {
    const setup = fixture("success", undefined, () => "file", {
      skills: () => "humanizer,code-review",
    });
    await collect(setup.provider, undefined, run(), setup.workspace);

    const capture = JSON.parse(readFileSync(setup.capturePath, "utf8"));
    const index = capture.args.indexOf("--skills");
    expect(capture.args[index + 1]).toBe("humanizer,code-review");
  });

  it("leaves a resumed session's preloaded skills alone", async () => {
    // A resumed session keeps the policy it was launched under, so the preload
    // list is a launch argument and is not resent.
    const setup = fixture("success", undefined, () => "file", {
      skills: () => "humanizer",
    });
    await collect(setup.provider, undefined, run("session-1"), setup.workspace);

    const capture = JSON.parse(readFileSync(setup.capturePath, "utf8"));
    expect(capture.args).not.toContain("--skills");
  });

  it("adds the recorded session id for a continuation run", async () => {
    const setup = fixture();
    fixtureWorkspace = setup.workspace;
    await collect(setup.provider, undefined, run("session-1"));

    const capture = JSON.parse(readFileSync(setup.capturePath, "utf8"));
    expect(capture.args.slice(-2)).toEqual(["--resume", "session-1"]);
  });

  it("leaves the turn budget to a resumed session's own policy", async () => {
    const setup = fixture();
    fixtureWorkspace = setup.workspace;
    await collect(setup.provider, undefined, run("session-1"));

    // Hermes refuses a launch argument that disagrees with the session it is
    // resuming ("resume without it"), and the engine's timer still bounds the run.
    const capture = JSON.parse(readFileSync(setup.capturePath, "utf8"));
    expect(capture.args).not.toContain("--max-turns");

    const fresh = fixture();
    await collect(fresh.provider, undefined, run());
    const freshCapture = JSON.parse(readFileSync(fresh.capturePath, "utf8"));
    const index = freshCapture.args.indexOf("--max-turns");
    expect(freshCapture.args[index + 1]).toBe("2");
  });

  it("keeps a resumed run whose session id is only assigned at the end", async () => {
    const setup = fixture("resume_late_same");
    fixtureWorkspace = setup.workspace;
    // v0.23.5 reports the id on the terminal record, so a resumed run has no id at
    // init: the adopted id is what must match the one we resumed.
    const outputs = await collect(setup.provider, undefined, run("session-1"));

    expect(outputs.at(-1)).toMatchObject({ type: "completion" });
    expect(outputs).toContainEqual({
      type: "session",
      payload: { session_id: "session-1" },
    });
  });

  it("refuses a resumed run that comes back as a different session", async () => {
    const setup = fixture("resume_late_other");
    fixtureWorkspace = setup.workspace;

    // Ids are assigned at the end of a run, so the check can no longer rely on
    // them arriving before the work: a resume that lands elsewhere is a fork, and
    // continuing to write into it as the same session is what this refuses.
    await expect(
      collect(setup.provider, undefined, run("session-1")),
    ).rejects.toMatchObject({ reason: "provider_session_mismatch" });
  });

  it("rejects resuming a session under a different Hermes profile", async () => {
    const setup = fixture();
    fixtureWorkspace = setup.workspace;

    await expect(
      collect(setup.provider, undefined, {
        ...run("session-1"),
        provider_profile: "other-profile",
      }),
    ).rejects.toMatchObject({ reason: "provider_session_mismatch" });
    expect(existsSync(setup.capturePath)).toBe(false);
  });

  it("rejects a compiled brief above the raw-file bound", async () => {
    const setup = fixture("success", "x".repeat(1024 * 1024 + 1));
    fixtureWorkspace = setup.workspace;

    await expect(collect(setup.provider)).rejects.toMatchObject({
      reason: "provider_brief_too_large",
    });
    expect(existsSync(setup.capturePath)).toBe(false);
  });

  it("snapshots the strict capability manifest", () => {
    const provider = new HermesProvider({
      binary: "unused",
      profile: PROFILE,
      toolsets: () => "file",
      maxTurns: 1,
      runBudgetSeconds: 5,
      rawRoot: "/unused",
      brief: () => "brief",
    });
    const capabilities = {
      ...(provider.snapshot.capabilities as Record<string, unknown>),
    };
    const midRunInput = capabilities.mid_run_input;
    delete capabilities.tier;
    delete capabilities.streaming;
    delete capabilities.mid_run_input;

    expect(parseProviderCapabilityManifest(capabilities)).toEqual({
      transport: "oneshot_stream_json",
      protocol_version: "tier2-v1",
      source_liveness: "unverified",
      session_identity: true,
      exact_resume: true,
      resume_fallback: "none",
      steering: false,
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
    });
    expect(midRunInput).toBe(false);
  });

  it("rejects a profile whose capabilities are incomplete", () => {
    const capabilities: Record<string, unknown> = {
      ...PROFILE.capabilities,
    };
    delete capabilities.cost;

    expect(
      () =>
        new HermesProvider({
          binary: "unused",
          profile: {
            ...PROFILE,
            capabilities:
              capabilities as unknown as HermesProfileSnapshot["capabilities"],
          },
          toolsets: () => "file",
          maxTurns: 1,
          runBudgetSeconds: 5,
          rawRoot: "/unused",
          brief: () => "brief",
        }),
    ).toThrow("invalid_provider_capabilities");
  });

  it("rejects a run budget that would overflow Node timers", () => {
    expect(
      () =>
        new HermesProvider({
          binary: "unused",
          profile: PROFILE,
          toolsets: () => "file",
          maxTurns: 1,
          runBudgetSeconds: 2_147_484,
          rawRoot: "/unused",
          brief: () => "brief",
        }),
    ).toThrow("invalid_provider_configuration");
  });

  it("rejects resuming a different provider session id", async () => {
    const setup = fixture("resume_mismatch");
    fixtureWorkspace = setup.workspace;

    await expect(
      collect(setup.provider, undefined, run("session-1")),
    ).rejects.toMatchObject({ reason: "provider_session_mismatch" });
  });

  it("keeps an answer longer than the summary bound", async () => {
    const setup = fixture("oversized_summary");
    fixtureWorkspace = setup.workspace;

    // A review is longer than 8 KiB. The run completes, the console carries the
    // whole answer, and the summary says where it stopped.
    const values = await collect(setup.provider);
    const completion = values.at(-1);
    expect(completion?.type).toBe("completion");
    const summary = (completion as { payload: { summary: string } }).payload
      .summary;
    expect(summary.length).toBeLessThanOrEqual(8_192);
    expect(summary.endsWith("in this run's console.")).toBe(true);
    expect(
      values.some((value) => value.type === "assistant.message.delta"),
    ).toBe(true);
  });

  it("rejects a truncated stream without a terminal result", async () => {
    const setup = fixture("truncated");
    fixtureWorkspace = setup.workspace;

    await expect(collect(setup.provider)).rejects.toMatchObject({
      reason: "invalid_provider_stream",
    });
  });

  it("rejects an oversized stdout line before waiting for its newline", async () => {
    const setup = fixture("oversized");
    fixtureWorkspace = setup.workspace;

    await expect(collect(setup.provider)).rejects.toMatchObject({
      reason: "invalid_provider_stream",
    });
    const pid = Number(readFileSync(setup.pidPath, "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  });

  it("classifies a nonzero terminal result as provider failure", async () => {
    const setup = fixture("failed");
    fixtureWorkspace = setup.workspace;

    await expect(collect(setup.provider)).rejects.toMatchObject({
      reason: "provider_failed",
    });
  });

  it("keeps the summary a run that stopped at its limit still delivered", async () => {
    const setup = fixture("failed_with_text");
    fixtureWorkspace = setup.workspace;
    const outputs: RunProviderOutput[] = [];
    let failure: unknown = null;
    try {
      for await (const output of setup.provider.execute({
        run: run(),
        workspacePath: setup.workspace,
        signal: new AbortController().signal,
      })) {
        outputs.push(output);
      }
    } catch (error) {
      failure = error;
    }

    // The turn did not complete, so the run fails — but the text it answered
    // with is the work, and it reaches the console instead of the bit bucket.
    expect(failure).toMatchObject({ reason: "provider_failed" });
    expect(outputs.at(-1)).toEqual({
      type: "assistant.message.delta",
      payload: {
        text: "I have enough verified evidence to deliver the review.",
      },
    });
  });

  it("rejects a provider model that differs from the immutable snapshot", async () => {
    const setup = fixture("mismatch");
    fixtureWorkspace = setup.workspace;

    await expect(collect(setup.provider)).rejects.toMatchObject({
      reason: "provider_model_mismatch",
    });
  });

  it("rejects a planted run-directory symlink", async () => {
    const setup = fixture();
    fixtureWorkspace = setup.workspace;
    const target = join(setup.root, "outside");
    mkdirSync(target, { recursive: true });
    mkdirSync(setup.rawRoot, { recursive: true });
    linkDirectory(target, join(setup.rawRoot, "1"));

    await expect(collect(setup.provider)).rejects.toMatchObject({
      reason: "invalid_raw_root",
    });
    expect(readdirSync(target)).toEqual([]);
  });

  // A file symlink needs a privilege Windows CI does not have (a directory link has
  // its junction), so the planted-link case is proved where a link can be made.
  it.skipIf(process.platform === "win32")(
    "rejects a planted raw-stream symlink without touching its target",
    async () => {
      const setup = fixture();
      fixtureWorkspace = setup.workspace;
      const target = join(setup.root, "target.txt");
      const runDirectory = join(setup.rawRoot, "1");
      mkdirSync(runDirectory, { recursive: true });
      writeFileSync(target, "keep");
      symlinkSync(target, join(runDirectory, "stream.jsonl"));

      await expect(collect(setup.provider)).rejects.toMatchObject({
        reason: "invalid_raw_root",
      });
      expect(readFileSync(target, "utf8")).toBe("keep");
    },
  );

  it("rejects an unavailable executable as a start failure", async () => {
    const setup = fixture();
    fixtureWorkspace = setup.workspace;
    const provider = new HermesProvider({
      binary: join(setup.root, "missing-hermes"),
      profile: PROFILE,
      toolsets: () => "file",
      maxTurns: 2,
      runBudgetSeconds: 5,
      rawRoot: setup.rawRoot,
      environment: () => setup.environment,
      brief: () => "No process.",
    });

    await expect(collect(provider)).rejects.toMatchObject({
      reason: "provider_start_failed",
    });
  });

  it("terminates a hung process when the run budget expires", async () => {
    const setup = fixture("hang");
    fixtureWorkspace = setup.workspace;
    setup.provider = new HermesProvider({
      binary: setup.binary,
      profile: PROFILE,
      toolsets: () => "file",
      maxTurns: 2,
      runBudgetSeconds: 3,
      rawRoot: setup.rawRoot,
      environment: () => setup.environment,
      brief: () => "Hang.",
    });

    await expect(collect(setup.provider)).rejects.toMatchObject({
      reason: "provider_timeout",
    });
    const pid = Number(await readPidWhenWritten(setup.pidPath));
    // The kill is issued before the rejection but the process takes time to disappear,
    // and a loaded machine delays it past any fixed window. Wait for the observable
    // fact — the pid stops existing — instead of asserting on elapsed time.
    await waitForProcessGone(pid);
  });
});
