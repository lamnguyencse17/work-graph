import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { isRecord } from "@work-graph/contracts";
import type { Platform, ProviderEffort } from "@work-graph/contracts";
import {
  resolveBinaryPath,
  type BinaryLookupOptions,
  type BinarySource,
} from "./binary-lookup";
import { spawnTarget } from "./shared/spawn-command";
import {
  parseHermesProfileList,
  type HermesCommandResult,
  type HermesCommandRunner,
} from "./hermes/discovery";

const execFileAsync = promisify(execFile);
/** Every probe is bounded: a CLI that hangs must not hang the screen. */
const COMMAND_TIMEOUT_MS = 5_000;
const COMMAND_OUTPUT_LIMIT = 65_536;
/** One platform's picker stays usable; the endpoint is a form filler, not an index. */
const MODEL_LIMIT = 100;

export type PlatformName = Platform;
export type PlatformModelSource =
  "configured" | "endpoint" | "catalog" | "documented";

export interface DetectedModel {
  readonly id: string;
  readonly source: PlatformModelSource;
  /**
   * The provider the model was listed under, when the source names one. A model
   * id alone does not say who serves it: `anthropic/claude-...` is offered by
   * both `openrouter` and `nous`, and an endpoint's models are its own.
   */
  readonly provider: string | null;
}

/** `https://ollama.com/v1 [sha256:…]` names its provider by host. */
export function providerLabelFromEndpointKey(key: string): string | null {
  const raw = key.split(/\s+\[/)[0] ?? key;
  try {
    const host = new URL(raw).hostname;
    return host === "" ? null : host;
  } catch {
    return null;
  }
}

export interface DetectedPlatform {
  readonly platform: PlatformName;
  readonly binary: { readonly path: string; readonly source: BinarySource };
  readonly models: readonly DetectedModel[];
  readonly effort_levels: readonly ProviderEffort[];
}

export interface PlatformDetectionOptions {
  /** Platforms whose adapter is enabled in this process. Omitted means all. */
  readonly enabled?: readonly PlatformName[];
  /** Overridable so tests read their own home instead of this machine's. */
  readonly homeDirectory?: string;
  readonly pathVariable?: string;
  readonly loginShellLookup?: (name: string) => string | null;
  readonly hermesBinary?: string;
  readonly claudeBinary?: string;
  readonly runHermesCommand?: HermesCommandRunner;
  /**
   * Bound on one CLI probe. The production default is short by design; a test
   * on a busy host passes a wider window so a slow spawn is not read as a
   * missing binary.
   */
  readonly commandTimeoutMs?: number;
  /**
   * The endpoint an HTTP provider listens on, when one is configured. A provider
   * that has no process has no binary to resolve, so its launch surface is the
   * address detection asks.
   */
  readonly endpointBaseUrl?: string;
  /** Reads the model ids an HTTP endpoint advertises. Injectable for tests. */
  readonly probeEndpointModels?: (
    baseUrl: string,
    timeoutMs: number,
  ) => Promise<readonly string[]>;
}

export interface PlatformsResponse {
  readonly platforms: DetectedPlatform[];
}

/** Claude's documented `--model` aliases, used when `--help` cannot be read. */
const CLAUDE_DOCUMENTED_MODELS = ["sonnet", "opus", "haiku"] as const;

function lookupOptions(
  home: string,
  options: PlatformDetectionOptions,
): BinaryLookupOptions {
  return {
    homeDirectory: home,
    ...(options.pathVariable === undefined
      ? {}
      : { pathVariable: options.pathVariable }),
    ...(options.loginShellLookup === undefined
      ? {}
      : { loginShellLookup: options.loginShellLookup }),
  };
}

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as unknown;
  } catch {
    return null;
  }
}

/**
 * Runs one probe with a hard five-second bound. A missing, unexecutable, or
 * over-budget binary answers "nothing" rather than failing the whole call.
 */
function createProbe(binary: string, timeoutMs = COMMAND_TIMEOUT_MS) {
  return async (args: string[]): Promise<HermesCommandResult> => {
    try {
      // A Windows install is a batch shim as often as an image, and only the command
      // processor can run one; the probe asks for the command line it can run.
      const target = spawnTarget(binary, args);
      const result = await execFileAsync(target.command, [...target.args], {
        encoding: "utf8",
        timeout: timeoutMs,
        maxBuffer: COMMAND_OUTPUT_LIMIT,
        shell: false,
        windowsVerbatimArguments: target.windowsVerbatimArguments,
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

/**
 * The default model `~/.hermes/config.yaml` names. Read as text rather than
 * through a YAML parser: only the top-level `model:` block's `default:` key is
 * evidence here, and a full parse would widen what this touches.
 */
export function parseHermesConfigDefaultModel(text: string): string | null {
  let inModelBlock = false;
  for (const line of text.split(/\r?\n/)) {
    if (!inModelBlock) {
      if (/^model:\s*(#.*)?$/.test(line)) inModelBlock = true;
      continue;
    }
    if (line.trim() !== "" && !/^\s/.test(line)) return null;
    const match = /^\s+default:\s*(.+?)\s*$/.exec(line);
    if (match === null) continue;
    const value = match[1]!
      .replace(/\s+#.*$/, "")
      .replace(/^["']|["']$/g, "")
      .trim();
    return value === "" ? null : value;
  }
  return null;
}

async function configuredHermesModels(
  home: string,
  run: HermesCommandRunner,
): Promise<string[]> {
  const ids: string[] = [];
  const list = await run(["profile", "list"]);
  if (list.exitCode === 0) {
    for (const entry of parseHermesProfileList(list.stdout)) {
      if (entry.model !== null) ids.push(entry.model);
    }
  }
  try {
    const config = readFileSync(join(home, ".hermes", "config.yaml"), "utf8");
    const fallback = parseHermesConfigDefaultModel(config);
    if (fallback !== null) ids.push(fallback);
  } catch {
    // No config file: the profile list is still what the CLI runs.
  }
  return ids;
}

/** Model ids the configured endpoint advertised on its last live query. */
export function endpointModelIds(
  home: string,
): Array<{ id: string; provider: string | null }> {
  const metadata = readJson(
    join(home, ".hermes", "cache", "endpoint_model_metadata.json"),
  );
  if (!isRecord(metadata)) return [];
  const found: Array<{ id: string; provider: string | null }> = [];
  for (const [key, entry] of Object.entries(metadata)) {
    if (!isRecord(entry) || !isRecord(entry.models)) continue;
    const provider = providerLabelFromEndpointKey(key);
    for (const id of Object.keys(entry.models)) {
      if (id.trim() !== "") found.push({ id, provider });
    }
  }
  return found;
}

/** The curated catalog, for a machine that has never queried an endpoint. */
export function catalogModelIds(
  home: string,
): Array<{ id: string; provider: string | null }> {
  const catalog = readJson(
    join(home, ".hermes", "cache", "model_catalog.json"),
  );
  if (!isRecord(catalog) || !isRecord(catalog.providers)) return [];
  const found: Array<{ id: string; provider: string | null }> = [];
  for (const [name, provider] of Object.entries(catalog.providers)) {
    if (!isRecord(provider) || !Array.isArray(provider.models)) continue;
    for (const model of provider.models) {
      if (!isRecord(model) || typeof model.id !== "string") continue;
      if (model.id.trim() !== "") found.push({ id: model.id, provider: name });
    }
  }
  return found;
}

/**
 * Source order is the contract's, ids are de-duplicated in first-seen order,
 * and the list is capped so one endpoint cannot flood a picker.
 */
function collect(models: readonly DetectedModel[]): DetectedModel[] {
  const seen = new Set<string>();
  const collected: DetectedModel[] = [];
  for (const model of models) {
    if (seen.has(model.id)) continue;
    seen.add(model.id);
    collected.push(model);
    if (collected.length === MODEL_LIMIT) break;
  }
  return collected;
}

function withSource(
  source: PlatformModelSource,
  models: ReadonlyArray<{ id: string; provider?: string | null }>,
): DetectedModel[] {
  return models.map((model) => ({
    id: model.id,
    source,
    provider: model.provider ?? null,
  }));
}

async function detectHermes(
  home: string,
  binaryName: string,
  options: PlatformDetectionOptions,
  context: DetectionContext,
): Promise<DetectedPlatform> {
  const binary = resolveBinaryPath(binaryName, lookupOptions(home, options));
  const run =
    options.runHermesCommand ??
    createProbe(binary.path, options.commandTimeoutMs);
  // A binary that was not found is reported as such: spawning a bare name would
  // search this process's PATH for a CLI the person does not have.
  const models =
    binary.source === "not_found"
      ? []
      : collect([
          // `hermes profile list` names a profile's model and not its provider,
          // so a configured model carries no provider until something names one.
          ...(await configuredHermesModels(home, run)).map((id) => ({
            id,
            source: "configured" as const,
            provider: null,
          })),
          ...withSource("endpoint", endpointModelIds(home)),
          ...withSource("catalog", catalogModelIds(home)),
        ]);
  return {
    platform: "hermes",
    binary: { path: binary.path, source: binary.source },
    models,
    effort_levels: context.effortLevels,
  };
}

function documentedClaudeModels(): DetectedModel[] {
  return withSource(
    "documented",
    CLAUDE_DOCUMENTED_MODELS.map((id) => ({ id })),
  );
}

/**
 * Claude's `--help` names the aliases a person can type. When the binary cannot
 * be read, or names none of them, the documented list is the answer rather than
 * an empty picker.
 */
async function claudeModels(
  binary: {
    readonly path: string;
    readonly source: BinarySource;
  },
  timeoutMs?: number,
): Promise<DetectedModel[]> {
  if (binary.source === "not_found") return documentedClaudeModels();
  const help = await createProbe(binary.path, timeoutMs)(["--help"]);
  if (help.exitCode !== 0 || help.stdout.trim() === "") {
    return documentedClaudeModels();
  }
  const named = CLAUDE_DOCUMENTED_MODELS.filter((alias) =>
    new RegExp(`\\b${alias}\\b`).test(help.stdout),
  );
  return withSource(
    "documented",
    (named.length === 0 ? CLAUDE_DOCUMENTED_MODELS : named).map((id) => ({
      id,
    })),
  );
}

async function detectClaude(
  home: string,
  binaryName: string,
  options: PlatformDetectionOptions,
  context: DetectionContext,
): Promise<DetectedPlatform> {
  const binary = resolveBinaryPath(binaryName, lookupOptions(home, options));
  return {
    platform: "claude",
    binary: { path: binary.path, source: binary.source },
    models: collect(await claudeModels(binary, options.commandTimeoutMs)),
    effort_levels: context.effortLevels,
  };
}

/** What a descriptor passes in besides the machine's own options. */
export interface DetectionContext {
  /** The levels the descriptor declares, reported as what the platform offers. */
  readonly effortLevels: readonly ProviderEffort[];
}

/** Hermes on this machine: its binary, its profiles, its cached model lists. */
export function detectHermesPlatform(context: {
  readonly home: string;
  readonly options: PlatformDetectionOptions;
  readonly effortLevels: readonly ProviderEffort[];
}): Promise<DetectedPlatform> {
  return detectHermes(
    context.home,
    context.options.hermesBinary ?? "hermes",
    context.options,
    { effortLevels: context.effortLevels },
  );
}

/** Claude Code on this machine: its binary and the aliases its help names. */
export function detectClaudePlatform(context: {
  readonly home: string;
  readonly options: PlatformDetectionOptions;
  readonly effortLevels: readonly ProviderEffort[];
}): Promise<DetectedPlatform> {
  return detectClaude(
    context.home,
    context.options.claudeBinary ?? "claude",
    context.options,
    { effortLevels: context.effortLevels },
  );
}

/**
 * A provider that answers over HTTP rather than as a child process.
 *
 * It has no binary to resolve: the address it was configured with is its launch
 * surface, and the models it will run are whatever that endpoint advertises. An
 * endpoint that does not answer is reported as absent rather than as a failure,
 * exactly like a missing CLI: the form shows what exists.
 */
export async function detectEndpointPlatform(context: {
  readonly platform: Platform;
  readonly home: string;
  readonly options: PlatformDetectionOptions;
  readonly effortLevels: readonly ProviderEffort[];
}): Promise<DetectedPlatform> {
  const baseUrl = context.options.endpointBaseUrl?.trim() ?? "";
  if (baseUrl === "") {
    return {
      platform: context.platform,
      // No address configured is the HTTP provider's "not installed".
      binary: { path: "", source: "not_found" },
      models: [],
      effort_levels: context.effortLevels,
    };
  }
  const timeoutMs = context.options.commandTimeoutMs ?? COMMAND_TIMEOUT_MS;
  const probe = context.options.probeEndpointModels;
  const ids =
    probe === undefined ? [] : await probe(baseUrl, timeoutMs).catch(() => []);
  return {
    platform: context.platform,
    binary: { path: baseUrl, source: "absolute" },
    models: collect(
      ids.map((id) => ({ id, source: "endpoint" as const, provider: baseUrl })),
    ),
    effort_levels: context.effortLevels,
  };
}

/**
 * Answers "what can this machine run" from files and short probes only. It
 * never reads a credential: a source that would need a key is absent, not
 * fetched.
 *
 * The platforms and their probes are the registered descriptors, so this
 * endpoint and the adapters the engine can actually start cannot disagree about
 * which platforms exist.
 */
export async function detectPlatforms(
  options: PlatformDetectionOptions = {},
  descriptors: readonly DetectedPlatformDescriptor[],
): Promise<PlatformsResponse> {
  // HOME is a POSIX convention; homedir() knows where a Windows profile lives.
  const home = options.homeDirectory ?? homedir();
  const enabled = new Set<PlatformName>(
    options.enabled ?? descriptors.map((descriptor) => descriptor.platform),
  );
  const platforms: DetectedPlatform[] = [];
  for (const descriptor of descriptors) {
    if (!enabled.has(descriptor.platform)) continue;
    platforms.push(
      await descriptor.detect({
        home,
        options,
        effortLevels: descriptor.effort_levels,
      }),
    );
  }
  return { platforms };
}

/**
 * The part of a provider descriptor detection reads. Stated structurally so
 * this module does not import the registry that imports it.
 */
export interface DetectedPlatformDescriptor {
  readonly platform: PlatformName;
  readonly effort_levels: readonly ProviderEffort[];
  readonly detect: (context: {
    readonly home: string;
    readonly options: PlatformDetectionOptions;
    readonly effortLevels: readonly ProviderEffort[];
  }) => Promise<DetectedPlatform>;
}
