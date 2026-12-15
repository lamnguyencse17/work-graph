import type { Run, WorkNode } from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import type { GraphRepository } from "../../src/graph/repository";
import { ProviderRunError } from "../../src/runtime/provider";
import {
  createClaudeProviderFactory,
  createClaudeQuestionProvider,
} from "../../src/providers/claude/factory";
import type { RunRepository } from "../../src/runs/repository";
import * as ids from "../support/ids";

const HELP_TEXT = [
  "-p, --print",
  '--input-format <format>  "stream-json" (realtime streaming input)',
  '--output-format <format>  "stream-json" (realtime streaming)',
  "--include-partial-messages",
  "--allowedTools <tools...>",
  "--disallowedTools <tools...>",
  "--resume [sessionId]",
  "--session-id <uuid>",
  '--permission-prompts <mode>  "host" (the SDK host handles prompts)',
].join("\n");

const PROFILE = {
  id: "profile-claude",
  name: "claude-default",
  platforms: ["claude"],
  models: [{ id: "claude-sonnet-4-5" }],
  tool_permissions: {
    allowed_tools: ["Read", "Grep"],
    denied_tools: ["Bash"],
    filesystem_scope: "workspace" as const,
    network_access: false,
  },
};

function graph(overrides: Record<string, unknown> = {}): GraphRepository {
  return {
    listProviderProfiles: () => [{ ...PROFILE, ...overrides }],
    // The lane a run sits in is read for browser and skill access; no lane is the
    // "inherit the profile" case every fixture here exercises.
    getStageColumn: () => null,
  } as unknown as GraphRepository;
}

function runs(): RunRepository {
  return { getRun: () => null } as unknown as RunRepository;
}

function claudeRun(overrides: Partial<Run> = {}): Run {
  return {
    id: 1,
    node_id: "n_1",
    platform: "claude",
    model: "claude-sonnet-4-5",
    executor_profile_id: "profile-claude",
    provider_session_id: null,
    ...overrides,
  } as Run;
}

const node = {
  id: "n_1",
  board_id: "b_1",
  kind: "work",
  stage_node_id: "c_1",
  order: 0,
} as WorkNode;

function factory(
  helpText = HELP_TEXT,
  options: {
    profile?: Record<string, unknown>;
    probe?: () => Promise<{ version: string; helpText: string }>;
  } = {},
) {
  return createClaudeProviderFactory(
    { graph: graph(options.profile), runs: runs() },
    {
      binary: "/nonexistent/claude",
      maxTurns: 4,
      maxBudgetUsd: 0.5,
      runBudgetSeconds: 30,
      unattendedApprovals: false,
      probe:
        options.probe ??
        (async () => ({ version: "2.1.333 (Claude Code)", helpText })),
    },
  );
}

describe("createClaudeProviderFactory", () => {
  it("answers only for a claude run, without probing the claude binary", async () => {
    let probes = 0;
    const provider = await factory(HELP_TEXT, {
      probe: async () => {
        probes += 1;
        return { version: "2.1.333 (Claude Code)", helpText: HELP_TEXT };
      },
    })({ run: claudeRun({ platform: "hermes" }), node });

    expect(provider).toBeNull();
    // A Hermes run reaching the Claude binary would be a spawn for nothing.
    expect(probes).toBe(0);
  });

  it("probes the installed CLI once for many runs", async () => {
    let probes = 0;
    const create = factory(HELP_TEXT, {
      probe: async () => {
        probes += 1;
        return { version: "2.1.333 (Claude Code)", helpText: HELP_TEXT };
      },
    });

    await create({ run: claudeRun(), node });
    await create({ run: claudeRun({ id: ids.runId(2) }), node });

    expect(probes).toBe(1);
  });

  it("accepts a profile that denies nothing", async () => {
    const provider = await factory(HELP_TEXT, {
      profile: {
        tool_permissions: { ...PROFILE.tool_permissions, denied_tools: [] },
      },
    })({ run: claudeRun(), node });

    expect(provider).not.toBeNull();
  });

  it("grants the scope's tools when the profile lists none", async () => {
    // An empty list states no narrowing, not an empty grant: the form starts that way,
    // and reading it as "nothing" made every profile it created fail its first run.
    const provider = await factory(HELP_TEXT, {
      profile: {
        tool_permissions: { ...PROFILE.tool_permissions, allowed_tools: [] },
      },
    })({ run: claudeRun(), node });

    // What "no narrowing" has to look like from outside: the provider is built from
    // the real profile and the probed CLI, not refused and not built from nothing.
    // The grant itself is measured on the wire in `claude-provider.test.ts:521`, where
    // `--allowedTools` is read from the spawned argv; an empty grant is the next case.
    expect(provider?.snapshot).toMatchObject({
      version: "2.1.333 (Claude Code)",
      profile: "claude-default",
      provider: "claude",
    });
  });

  it("fails closed when the derived grant is denied entirely", async () => {
    // The refusal still exists; it is reached by denying the derived set, not by listing
    // nothing. A run with no tool at all cannot do its work, so it refuses up front.
    const denied = [
      "Read",
      "Glob",
      "Grep",
      "LS",
      "NotebookRead",
      "Write",
      "Edit",
      "MultiEdit",
      "NotebookEdit",
      "NotebookWrite",
      "WebFetch",
      "WebSearch",
      "Bash",
      "BashOutput",
      "KillShell",
      "Task",
      "Agent",
      "SlashCommand",
      "Skill",
      "TodoWrite",
      "TodoRead",
      "ExitPlanMode",
    ];

    await expect(
      factory(HELP_TEXT, {
        profile: {
          tool_permissions: {
            ...PROFILE.tool_permissions,
            allowed_tools: [],
            denied_tools: denied,
          },
        },
      })({ run: claudeRun(), node }),
    ).rejects.toMatchObject({
      reason: "invalid_provider_configuration",
      retryability: "non_retriable",
    });
  });

  it("builds a provider whose snapshot records the probed version and profile", async () => {
    const provider = await factory()({ run: claudeRun(), node });

    expect(provider?.snapshot).toMatchObject({
      version: "2.1.333 (Claude Code)",
      profile: "claude-default",
      provider: "claude",
    });
  });

  it("fails closed when the installed help text has lost a required flag", async () => {
    const withoutPartial = HELP_TEXT.replace(
      "--include-partial-messages\n",
      "",
    );

    await expect(
      factory(withoutPartial)({ run: claudeRun(), node }),
    ).rejects.toMatchObject({
      reason: "invalid_provider_capabilities",
      retryability: "non_retriable",
    });
  });

  it("refuses a run whose executor profile does not exist", async () => {
    await expect(
      factory()({ run: claudeRun({ executor_profile_id: "missing" }), node }),
    ).rejects.toMatchObject({
      reason: "invalid_provider_configuration",
      retryability: "non_retriable",
    });
  });
  it("does not remember a probe failure", async () => {
    let attempts = 0;
    const create = factory(HELP_TEXT, {
      probe: async () => {
        attempts += 1;
        if (attempts === 1) {
          throw new ProviderRunError("executor_unavailable", "non_retriable");
        }
        return { version: "2.1.333 (Claude Code)", helpText: HELP_TEXT };
      },
    });

    await expect(create({ run: claudeRun(), node })).rejects.toMatchObject({
      reason: "executor_unavailable",
    });
    // A CLI installed a moment later must not need a restart: one bad probe is
    // not an answer about the process's whole life.
    await expect(create({ run: claudeRun(), node })).resolves.not.toBeNull();
    expect(attempts).toBe(2);
  });
  it("refuses a run whose granted tools are all withheld by the policy", async () => {
    // The profile grants a write tool while its own scope is read_only: nothing
    // survives the policy, and a child with no tools cannot do the work.
    await expect(
      factory(HELP_TEXT, {
        profile: {
          tool_permissions: {
            ...PROFILE.tool_permissions,
            allowed_tools: ["Write"],
            denied_tools: [],
            filesystem_scope: "read_only",
          },
        },
      })({ run: claudeRun(), node }),
    ).rejects.toMatchObject({
      reason: "invalid_provider_configuration",
      retryability: "non_retriable",
    });
  });
});

describe("a question on a Claude card", () => {
  it("is built with no tools at all, which a run may never ask for", async () => {
    // The constructor refuses an empty tool list, so the question path has to say
    // it means it — otherwise every question on a Claude card fails before a turn.
    const runtime = {
      binary: "/opt/claude",
      maxBudgetUsd: null,
      probe: async () => ({ version: "2.1.339", helpText: HELP_TEXT }),
    };

    const provider = await createClaudeQuestionProvider(runtime as never, {
      model: "model-a",
      prompt: () => "snapshot",
    });

    // `profile: "question"` is what records this child as an answer rather than a
    // run: it is a distinct profile precisely so a question cannot be mistaken for
    // work in the history. The version proves it came from the probe, not a default.
    expect(provider.snapshot).toMatchObject({
      version: "2.1.339",
      profile: "question",
      provider: "claude",
    });
  });
});
