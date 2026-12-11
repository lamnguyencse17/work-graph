import { describe, expect, it, vi } from "vitest";
import {
  discoverHermesProfiles,
  resolveHermesProfile,
  type HermesCommandRunner,
} from "../../src/providers/hermes/discovery";

const PROFILE_LIST = `Profile          Model                        Gateway      Alias        Distribution
 ───────────────    ───────────────────────────    ───────────    ───────────    ────────────────────
 ◆default         deepseek-v4.1-flash:1017     running      —            —
  work             model-b                      stopped      —            —
`;

const HELP = `usage: hermes chat [-h]
  --oneshot
  --query-file PATH
  --format {text,stream-json}
  --resume SESSION_ID
  --in DIR
  --toolsets TOOLSETS
  --max-turns N
  --run-budget SECONDS
  --source SOURCE
`;

function runnerFor(outputs: Record<string, string>): HermesCommandRunner {
  return vi.fn(async (args: string[]) => {
    const output = outputs[args.join(" ")];
    if (output === undefined) {
      return { stdout: "", stderr: "unknown command", exitCode: 1 };
    }
    return { stdout: output, stderr: "", exitCode: 0 };
  });
}

function profileOutputs(help = HELP): Record<string, string> {
  return {
    "--version":
      "Hermes Agent v0.23.4 (2026.9.24) · stable · local 8fc037444731\n",
    "profile list": PROFILE_LIST,
    "chat --help": help,
    "--profile default config get model.default": "deepseek-v4.1-flash:1017\n",
    "--profile default config get model.provider": "ollama-cloud\n",
  };
}

describe("Hermes discovery", () => {
  it("discovers profile names from the CLI table", async () => {
    const run = runnerFor({ "profile list": PROFILE_LIST });

    await expect(discoverHermesProfiles(run)).resolves.toEqual([
      "default",
      "work",
    ]);
    expect(run).toHaveBeenCalledWith(["profile", "list"]);
  });

  it("resolves a non-secret profile and capability snapshot", async () => {
    const run = runnerFor(profileOutputs());

    await expect(resolveHermesProfile("default", run)).resolves.toEqual({
      name: "default",
      version: "0.23.4",
      model: "deepseek-v4.1-flash:1017",
      provider: "ollama-cloud",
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
    });
    const commands = vi.mocked(run).mock.calls.map(([args]) => args.join(" "));
    expect(commands).not.toContain("config show");
    expect(commands.every((command) => !command.includes("api-key"))).toBe(
      true,
    );
  });

  it("rejects a profile that the CLI does not list", async () => {
    const run = runnerFor(profileOutputs());

    await expect(resolveHermesProfile("missing", run)).rejects.toMatchObject({
      code: "PROFILE_NOT_FOUND",
    });
  });

  it("rejects a CLI without the required streaming and resume flags", async () => {
    const run = runnerFor(
      profileOutputs(HELP.replace("--resume SESSION_ID\n", "")),
    );

    await expect(resolveHermesProfile("default", run)).rejects.toMatchObject({
      code: "CAPABILITY_UNSUPPORTED",
    });
  });

  it("rejects a failed model lookup without falling back", async () => {
    const run = vi.fn<HermesCommandRunner>(async (args) => {
      if (args.join(" ") === "--profile default config get model.default") {
        return { stdout: "", stderr: "missing key", exitCode: 1 };
      }
      const output = profileOutputs()[args.join(" ")];
      return {
        stdout: output ?? "",
        stderr: output === undefined ? "unknown command" : "",
        exitCode: output === undefined ? 1 : 0,
      };
    });

    await expect(resolveHermesProfile("default", run)).rejects.toMatchObject({
      code: "MODEL_UNAVAILABLE",
    });
  });
});
