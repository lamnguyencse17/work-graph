import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Run, RunProviderOutput } from "@work-graph/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  effortArguments,
  effortLevelsFor,
} from "../../src/providers/effort-levels";
import { CLAUDE_DESCRIPTOR } from "../../src/providers/claude/descriptor";
import { HERMES_DESCRIPTOR } from "../../src/providers/hermes/descriptor";
import { ClaudeProvider } from "../../src/providers/claude/provider";
import {
  HERMES_TIER2_CAPABILITIES,
  type HermesProfileSnapshot,
} from "../../src/providers/hermes/discovery";
import { HermesProvider } from "../../src/providers/hermes/provider";
import { writeFakeBinary } from "../support/fake-binary";
import { ProviderRunError } from "../../src/runtime/provider";

const PROFILE: HermesProfileSnapshot = {
  name: "default",
  version: "0.23.4",
  model: "model-a",
  provider: "provider-a",
  capabilities: HERMES_TIER2_CAPABILITIES,
};

const CLAUDE_SCRIPT = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.CAPTURE_PATH, JSON.stringify({ args: process.argv.slice(2) }));
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
process.stdin.setEncoding("utf8");
let buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  if (buffer.includes("\\n")) {
    emit({ type: "system", subtype: "init", session_id: "session-1" });
    emit({
      type: "result",
      subtype: "success",
      is_error: false,
      session_id: "session-1",
      result: "done",
      usage: { input_tokens: 1, output_tokens: 1 },
    });
  }
});
`;

const HERMES_SCRIPT = `#!/usr/bin/env node
const fs = require("node:fs");
fs.writeFileSync(process.env.CAPTURE_PATH, JSON.stringify({ args: process.argv.slice(2) }));
const emit = (value) => process.stdout.write(JSON.stringify(value) + "\\n");
emit({ type: "system", subtype: "init", model: "model-a", session_id: "session-1" });
emit({ type: "text", text: "hello" });
emit({ type: "result", session_id: "session-1", exit_code: 0, text: "hello", tokens: { input: 1, output: 1 } });
`;

const roots: string[] = [];

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "wg-effort-"));
  roots.push(root);
  return root;
}

function executable(path: string, script: string): string {
  return writeFakeBinary({
    directory: dirname(path),
    name: basename(path),
    source: script,
  });
}

afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

function run(): Run {
  return {
    id: 1,
    node_id: "n_1",
    model: "model-a",
    provider_session_id: null,
  } as Run;
}

describe("effortArguments", () => {
  it("maps each platform to its documented flag", () => {
    expect(effortArguments(HERMES_DESCRIPTOR, "high")).toEqual([
      "--reasoning",
      "high",
    ]);
    expect(effortArguments(CLAUDE_DESCRIPTOR, "max")).toEqual([
      "--effort",
      "max",
    ]);
  });

  it("adds nothing for a null level, leaving the CLI its own default", () => {
    expect(effortArguments(HERMES_DESCRIPTOR, null)).toEqual([]);
    expect(effortArguments(CLAUDE_DESCRIPTOR, null)).toEqual([]);
  });

  it("reads levels from the descriptor the probe also serves", () => {
    expect(effortLevelsFor(HERMES_DESCRIPTOR)).toContain("ultra");
    expect(effortLevelsFor(CLAUDE_DESCRIPTOR)).not.toContain("ultra");
  });

  it("refuses a level the platform does not advertise, naming flag and level", () => {
    for (const [descriptor, effort, flag] of [
      [CLAUDE_DESCRIPTOR, "ultra", "--effort"],
      [HERMES_DESCRIPTOR, "extreme", "--reasoning"],
    ] as const) {
      let thrown: unknown = null;
      try {
        effortArguments(descriptor, effort);
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(ProviderRunError);
      expect((thrown as ProviderRunError).reason).toBe(
        "invalid_provider_configuration",
      );
      expect((thrown as ProviderRunError).retryability).toBe("non_retriable");
      expect((thrown as ProviderRunError).detail).toEqual({
        platform: descriptor.platform,
        effort,
        flag,
      });
    }
  });
});

describe("ClaudeProvider effort", () => {
  it("passes --effort with the configured level", async () => {
    const root = scratch();
    const binary = executable(join(root, "claude"), CLAUDE_SCRIPT);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const capturePath = join(root, "capture.json");

    const provider = new ClaudeProvider({
      binary,
      version: "2.1.333",
      profile: "claude-default",
      model: "model-a",
      maxTurns: 2,
      maxBudgetUsd: null,
      runBudgetSeconds: 20,
      allowedTools: ["Read"],
      deniedTools: [],
      effort: "high",
      environment: () => ({ ...process.env, CAPTURE_PATH: capturePath }),
      prompt: () => "brief",
    });

    const outputs: RunProviderOutput[] = [];
    for await (const output of provider.execute({
      run: run(),
      workspacePath: workspace,
      signal: new AbortController().signal,
    })) {
      outputs.push(output);
    }

    expect(outputs.at(-1)?.type).toBe("completion");
    const capture = JSON.parse(readFileSync(capturePath, "utf8")) as {
      args: string[];
    };
    expect(capture.args).toContain("--effort");
    expect(capture.args[capture.args.indexOf("--effort") + 1]).toBe("high");
  });

  it("refuses an unadvertised level before any child is spawned", () => {
    const root = scratch();
    const binary = executable(join(root, "claude"), CLAUDE_SCRIPT);

    expect(
      () =>
        new ClaudeProvider({
          binary,
          version: "2.1.333",
          profile: "claude-default",
          model: "model-a",
          maxTurns: 2,
          maxBudgetUsd: null,
          runBudgetSeconds: 20,
          allowedTools: ["Read"],
          deniedTools: [],
          effort: "ultra",
          prompt: () => "brief",
        }),
    ).toThrow(ProviderRunError);
    expect(existsSync(join(root, "capture.json"))).toBe(false);
  });
});

describe("HermesProvider effort", () => {
  it("passes --reasoning with the configured level", async () => {
    const root = scratch();
    const binary = executable(join(root, "hermes"), HERMES_SCRIPT);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const rawRoot = join(root, "raw");
    const capturePath = join(root, "capture.json");

    const provider = new HermesProvider({
      binary,
      profile: PROFILE,
      toolsets: () => "file",
      maxTurns: 2,
      runBudgetSeconds: 5,
      rawRoot,
      effort: () => "medium",
      environment: () => ({ ...process.env, CAPTURE_PATH: capturePath }),
      brief: () => "Read the workspace.",
    });

    const outputs: RunProviderOutput[] = [];
    for await (const output of provider.execute({
      run: run(),
      workspacePath: workspace,
      signal: new AbortController().signal,
    })) {
      outputs.push(output);
    }

    expect(outputs.at(-1)?.type).toBe("completion");
    const capture = JSON.parse(readFileSync(capturePath, "utf8")) as {
      args: string[];
    };
    expect(capture.args[capture.args.indexOf("--reasoning") + 1]).toBe(
      "medium",
    );
  });

  it("refuses an unadvertised level before the child is spawned", async () => {
    const root = scratch();
    const binary = executable(join(root, "hermes"), HERMES_SCRIPT);
    const workspace = join(root, "workspace");
    mkdirSync(workspace);
    const capturePath = join(root, "capture.json");

    const provider = new HermesProvider({
      binary,
      profile: PROFILE,
      toolsets: () => "file",
      maxTurns: 2,
      runBudgetSeconds: 5,
      rawRoot: join(root, "raw"),
      effort: () => "extreme",
      environment: () => ({ ...process.env, CAPTURE_PATH: capturePath }),
      brief: () => "Read the workspace.",
    });

    await expect(
      (async () => {
        for await (const _pending of provider.execute({
          run: run(),
          workspacePath: workspace,
          signal: new AbortController().signal,
        })) {
          // The stream is drained to reach the rejection, not read.
        }
      })(),
    ).rejects.toMatchObject({
      reason: "invalid_provider_configuration",
      retryability: "non_retriable",
      detail: { platform: "hermes", effort: "extreme", flag: "--reasoning" },
    });
    expect(existsSync(capturePath)).toBe(false);
  });
});
