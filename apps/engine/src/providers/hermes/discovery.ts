import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ProviderCapabilityManifest } from "../../runtime/provider";
import { hermesChildEnvironment } from "./environment";

const execFileAsync = promisify(execFile);
const COMMAND_TIMEOUT_MS = 10_000;
const COMMAND_OUTPUT_LIMIT = 65_536;

export interface HermesCommandResult {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
}

export type HermesCommandRunner = (
  args: string[],
) => Promise<HermesCommandResult>;

export type HermesDiscoveryErrorCode =
  | "HERMES_UNAVAILABLE"
  | "PROFILE_NOT_FOUND"
  | "MODEL_UNAVAILABLE"
  | "CAPABILITY_UNSUPPORTED";

export class HermesDiscoveryError extends Error {
  constructor(
    readonly code: HermesDiscoveryErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "HermesDiscoveryError";
  }
}

export interface HermesCapabilities extends ProviderCapabilityManifest {
  readonly tier: "tier2_stream_json";
  readonly streaming: boolean;
  /**
   * Legacy alias of `steering`, kept because the command endpoint gates on this
   * key. It must agree with the manifest; the provider constructor enforces it.
   */
  readonly mid_run_input: boolean;
}

export interface HermesProfileSnapshot {
  readonly name: string;
  readonly version: string;
  readonly model: string;
  readonly provider: string;
  readonly capabilities: HermesCapabilities;
}

function providerEnvironment(): NodeJS.ProcessEnv {
  return hermesChildEnvironment();
}

export function createHermesCommandRunner(
  binary = "hermes",
): HermesCommandRunner {
  return async (args) => {
    try {
      const result = await execFileAsync(binary, args, {
        encoding: "utf8",
        timeout: COMMAND_TIMEOUT_MS,
        maxBuffer: COMMAND_OUTPUT_LIMIT,
        env: providerEnvironment(),
        shell: false,
      });
      return { stdout: result.stdout, stderr: result.stderr, exitCode: 0 };
    } catch (error) {
      const failure = error as {
        stdout?: string;
        stderr?: string;
        code?: number | string;
      };
      return {
        stdout: failure.stdout ?? "",
        stderr: failure.stderr ?? "",
        exitCode: typeof failure.code === "number" ? failure.code : 1,
      };
    }
  };
}

export const runHermesCommand = createHermesCommandRunner();

function requireOutput(
  result: HermesCommandResult,
  code: HermesDiscoveryErrorCode,
  message: string,
): string {
  if (result.exitCode !== 0 || result.stdout.trim() === "") {
    throw new HermesDiscoveryError(code, message);
  }
  return result.stdout.trim();
}

/**
 * One row of `hermes profile list`: the profile name and the model it runs, when
 * the CLI printed one. Exported because the platform probe reads the same table
 * rather than re-parsing it a second way.
 */
export interface HermesProfileEntry {
  readonly name: string;
  readonly model: string | null;
}

export function parseHermesProfileList(output: string): HermesProfileEntry[] {
  const entries: HermesProfileEntry[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === "" || line.startsWith("Profile") || line.startsWith("─")) {
      continue;
    }
    const columns = line.replace(/^◆\s*/, "").split(/\s+/);
    const name = columns[0];
    if (name === undefined || name === "") continue;
    const model = columns[1];
    entries.push({
      name,
      model:
        model === undefined || model === "" || model === "—" ? null : model,
    });
  }
  return entries;
}

function parseProfileList(output: string): string[] {
  return [
    ...new Set(parseHermesProfileList(output).map((entry) => entry.name)),
  ];
}

export async function discoverHermesProfiles(
  run: HermesCommandRunner = runHermesCommand,
): Promise<string[]> {
  const result = await run(["profile", "list"]);
  const profiles = parseProfileList(
    requireOutput(
      result,
      "HERMES_UNAVAILABLE",
      "Hermes profile discovery is unavailable.",
    ),
  );
  if (profiles.length === 0) {
    throw new HermesDiscoveryError(
      "PROFILE_NOT_FOUND",
      "Hermes has no configured profiles.",
    );
  }
  return profiles;
}

/**
 * The Tier 2 surface Hermes actually exposes, stated once so the adapter, the
 * conformance tests, and the docs cannot drift apart.
 */
export const HERMES_TIER2_CAPABILITIES: HermesCapabilities = {
  tier: "tier2_stream_json",
  streaming: true,
  // Hermes Tier 2 is a one-shot stream-json child process. Steering, dialogs,
  // cost, and a known context window are not part of that surface, so they are
  // advertised as absent rather than assumed.
  transport: "oneshot_stream_json",
  protocol_version: "tier2-v1",
  // The binary was executed to read its help, which proves reachability, not
  // an observed turn: the Tier 2 live gate has not run.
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
};

function detectCapabilities(help: string): HermesCapabilities {
  const required = [
    "--oneshot",
    "--query-file",
    "--format {text,stream-json}",
    "--resume",
    "--in",
    "--toolsets",
    "--max-turns",
    "--source",
  ];
  if (required.some((flag) => !help.includes(flag))) {
    throw new HermesDiscoveryError(
      "CAPABILITY_UNSUPPORTED",
      "Hermes does not expose the required Tier 2 streaming surface.",
    );
  }
  return HERMES_TIER2_CAPABILITIES;
}

export async function resolveHermesProfile(
  name: string,
  run: HermesCommandRunner = runHermesCommand,
): Promise<HermesProfileSnapshot> {
  const profileName = name.trim();
  const profiles = await discoverHermesProfiles(run);
  if (profileName === "" || !profiles.includes(profileName)) {
    throw new HermesDiscoveryError(
      "PROFILE_NOT_FOUND",
      `Hermes profile ${profileName || "(empty)"} was not found.`,
    );
  }

  const [versionResult, helpResult, modelResult, providerResult] =
    await Promise.all([
      run(["--version"]),
      run(["chat", "--help"]),
      run(["--profile", profileName, "config", "get", "model.default"]),
      run(["--profile", profileName, "config", "get", "model.provider"]),
    ]);
  const versionOutput = requireOutput(
    versionResult,
    "HERMES_UNAVAILABLE",
    "Hermes version is unavailable.",
  );
  const version = /Hermes Agent v([0-9]+\.[0-9]+\.[0-9]+)/.exec(
    versionOutput,
  )?.[1];
  if (version === undefined) {
    throw new HermesDiscoveryError(
      "HERMES_UNAVAILABLE",
      "Hermes version could not be parsed.",
    );
  }
  const help = requireOutput(
    helpResult,
    "CAPABILITY_UNSUPPORTED",
    "Hermes CLI capabilities are unavailable.",
  );
  return {
    name: profileName,
    version,
    model: requireOutput(
      modelResult,
      "MODEL_UNAVAILABLE",
      `Hermes profile ${profileName} has no default model.`,
    ),
    provider: requireOutput(
      providerResult,
      "MODEL_UNAVAILABLE",
      `Hermes profile ${profileName} has no model provider.`,
    ),
    capabilities: detectCapabilities(help),
  };
}
