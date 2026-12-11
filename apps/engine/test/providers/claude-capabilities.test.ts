import { describe, expect, it } from "vitest";
import {
  CLAUDE_CAPABILITIES,
  CLAUDE_PROBED_VERSION,
  detectClaudeCapabilities,
} from "../../src/providers/claude/discovery";
import {
  ProviderRunError,
  parseSnapshotCapabilities,
  providerCapabilityManifestSchema,
} from "../../src/runtime/provider";

const VERSION = `${CLAUDE_PROBED_VERSION} (Claude Code)`;

// Verbatim excerpts of `claude --help` on 2.1.333, line wrapping included, so
// the fixture exercises the same mid-sentence breaks the real text has.
const HELP = `Usage: claude [options] [command] [prompt]

Options:
  --allowedTools, --allowed-tools <tools...>
      Comma or space-separated list of tool names to allow (e.g. "Bash(git *)
      Edit")
  --disallowedTools, --disallowed-tools <tools...>
      Comma or space-separated list of tool names to deny (e.g. "Bash(git *)
      Edit")
  --include-partial-messages            Include partial message chunks as they
                                        arrive (only works with --print and
                                        --output-format=stream-json)
  --input-format <format>               Input format (only works with --print):
                                        "text" (default), or "stream-json"
                                        (realtime streaming input) (choices:
                                        "text", "stream-json")
  --output-format <format>              Output format (only works with --print):
                                        "text" (default), "json" (single
                                        result), or "stream-json" (realtime
                                        streaming) (choices: "text", "json",
                                        "stream-json")
  --permission-prompts <target>         Who answers permission prompts with
                                        --print: "host" (the SDK host or
                                        --permission-prompt-tool) or "none"
  -p, --print                           Print response and exit (useful for
                                        pipes).
  -r, --resume [value]                  Resume a conversation by session ID or
                                        name, or pick from a list
  --session-id <uuid>                   Use a specific session ID for the
                                        conversation (must be a valid UUID)
`;

/** Runs detection expecting a refusal, and returns the error for inspection. */
function refusal(input: {
  version: string;
  helpText: string;
}): ProviderRunError {
  try {
    detectClaudeCapabilities(input);
  } catch (error) {
    expect(error).toBeInstanceOf(ProviderRunError);
    return error as ProviderRunError;
  }
  throw new Error("capability detection accepted a surface it cannot use");
}

describe("Claude capability discovery", () => {
  it("parses the published constant against the manifest schema", () => {
    const manifest: Record<string, unknown> = { ...CLAUDE_CAPABILITIES };
    delete manifest.streaming;
    delete manifest.mid_run_input;

    expect(providerCapabilityManifestSchema.safeParse(manifest).success).toBe(
      true,
    );
  });

  it("detects the surface the recorded help text advertises", () => {
    expect(
      detectClaudeCapabilities({ version: VERSION, helpText: HELP }),
    ).toEqual(CLAUDE_CAPABILITIES);
  });

  it("fails closed naming a flag the help text no longer advertises", () => {
    const error = refusal({
      version: VERSION,
      helpText: HELP.replace("--include-partial-messages", "--omitted"),
    });

    expect(error).toMatchObject({
      reason: "invalid_provider_capabilities",
      retryability: "non_retriable",
    });
    expect(error.message).toContain("--include-partial-messages");
  });

  it("reports a version outside the probed line instead of assuming it", () => {
    const error = refusal({
      version: "2.0.9 (Claude Code)",
      helpText: HELP,
    });

    expect(error).toMatchObject({
      reason: "invalid_provider_capabilities",
      retryability: "non_retriable",
    });
    expect(error.message).toContain("2.0.9");
    expect(error.message).toContain("2.1");
  });

  it("advertises permission prompts, which the prompt tool was measured for", () => {
    // The flip is a measurement, not an inference: an MCP tool named by
    // `--permission-prompt-tool` took the ask and its verdict decided the turn,
    // and the live gate proved answer, stale answer, and no answer.
    expect(CLAUDE_CAPABILITIES.permission_prompts).toBe(true);
  });

  it("advertises no other dialog capability", () => {
    // One assertion per kind so a failure names the kind that was claimed.
    expect(CLAUDE_CAPABILITIES.question_prompts).toBe(false);
    expect(CLAUDE_CAPABILITIES.plan_dialogs).toBe(false);
    expect(CLAUDE_CAPABILITIES.elicitation).toBe(false);
  });

  it("keeps steering false because mid-run input is a queued follow-up turn", () => {
    expect(CLAUDE_CAPABILITIES.steering).toBe(false);
    expect(CLAUDE_CAPABILITIES.mid_run_input).toBe(
      CLAUDE_CAPABILITIES.steering,
    );
  });

  it("passes the snapshot boundary parse the engine applies to a run", () => {
    const capabilities = parseSnapshotCapabilities(CLAUDE_CAPABILITIES);

    expect(capabilities.session_identity).toBe(true);
    expect(capabilities.exact_resume).toBe(true);
    expect(capabilities.mid_run_input).toBe(false);
  });
});
