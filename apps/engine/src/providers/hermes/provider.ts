import type { ChildProcessByStdio } from "node:child_process";
import { spawn } from "node:child_process";
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  realpathSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Readable } from "node:stream";
import {
  containsCredentialValue,
  intIdSchema,
  type ProviderRuntimeSnapshot,
  type Run,
  type RunProviderOutput,
} from "@work-graph/contracts";
import {
  MAX_RUN_BUDGET_SECONDS,
  parseProviderCapabilityManifest,
  ProviderRunError,
  type RunProvider,
} from "../../runtime/provider";
import {
  boundedLines,
  terminateChild,
  type CloseResult,
} from "../shared/process";
import { spawnTarget } from "../shared/spawn-command";
import { effortArguments } from "../effort-levels";
import { HERMES_DESCRIPTOR } from "./descriptor";
import { hermesChildEnvironment } from "./environment";
import type { HermesProfileSnapshot } from "./discovery";
import {
  HermesStreamParser,
  HermesStreamParseError,
  HERMES_LINE_LIMIT_BYTES,
  type HermesTerminalRecord,
} from "./stream-parser";

const STDERR_LIMIT_BYTES = 65_536;
const RAW_TRANSCRIPT_LIMIT_BYTES = 8 * 1024 * 1024;
const BRIEF_LIMIT_BYTES = 1024 * 1024;
const SUMMARY_LIMIT_BYTES = 16 * 1024;
const TERMINATE_GRACE_MS = 2_000;
/** Room for the clipping note, so the note itself cannot push the summary over. */
const CLIP_NOTE =
  "\n\n… clipped here: the run's complete answer is the text above in this run's console.";

/**
 * The contract bounds a completion summary at 8,192 characters and the engine at
 * 16 KiB, while a review deliverable is comfortably longer. Clip at a line
 * boundary — a half-sentence reads as a missing thought — and say that it was
 * clipped, because the console above holds the whole answer.
 */
function clipSummary(summary: string): string {
  const budget = Math.min(8_192, SUMMARY_LIMIT_BYTES) - CLIP_NOTE.length;
  const head = summary.slice(0, budget);
  const boundary = head.lastIndexOf("\n");
  const cut = boundary > budget / 2 ? head.slice(0, boundary) : head;
  return `${cut}${CLIP_NOTE}`;
}

/**
 * `--skills` takes a comma-separated list; an empty string is not "no skills
 * named", it is an argument the CLI would have to interpret, so nothing is sent.
 */
function namedSkillArguments(skills: string): string[] {
  const value = skills.trim();
  return value === "" ? [] : ["--skills", value];
}

export interface HermesProviderOptions {
  readonly binary: string;
  readonly profile: HermesProfileSnapshot;
  /**
   * Resolved per execution, not at construction: the profile that decides which toolsets
   * are allowed is read when the run starts, and a profile that has gone must fail there
   * with its own reason rather than at provider construction.
   */
  readonly toolsets: () => string;
  /**
   * A question grants no toolset at all, and Hermes accepts an empty list as
   * exactly that. A run must never reach this: the refusal in `resolvedToolsets`
   * exists because an empty list on a run would be a grant nobody chose.
   */
  readonly allowNoToolsets?: boolean;
  /**
   * The skills this lane preloads, comma separated. Read when argv is built like
   * everything else, so a lane that changed since the run was queued is read at
   * execution. Empty means the toolset is the grant, not a named preload.
   */
  readonly skills?: () => string;
  readonly maxTurns: number;
  readonly runBudgetSeconds: number;
  readonly rawRoot: string;
  /**
   * Read when argv is built, like the brief: a profile that has gone must fail
   * at execution with that reason, not at construction.
   */
  readonly effort?: () => string | null;
  readonly environment?: () => NodeJS.ProcessEnv;
  readonly brief: (input: { run: Run; workspacePath: string }) => string;
}

type HermesChild = ChildProcessByStdio<null, Readable, Readable>;

function childEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return hermesChildEnvironment(source);
}

function assertOutsideWorkspace(rawRoot: string, workspacePath: string): void {
  const path = relative(realpathSync(workspacePath), realpathSync(rawRoot));
  if (
    path === "" ||
    (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path))
  ) {
    throw new ProviderRunError("invalid_raw_root", "non_retriable");
  }
}

function runDirectory(rawRoot: string, runId: number): string {
  const root = realpathSync(rawRoot);
  const directory = join(root, String(intIdSchema.parse(runId)));
  if (existsSync(directory)) {
    const stat = lstatSync(directory);
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new ProviderRunError("invalid_raw_root", "non_retriable");
    }
  } else {
    mkdirSync(directory, { mode: 0o700 });
  }
  return directory;
}

/** Hermes Tier 2 one-shot provider. Raw output stays outside the workspace. */
export class HermesProvider implements RunProvider {
  readonly snapshot: ProviderRuntimeSnapshot;
  private readonly binary: string;
  private readonly profile: HermesProfileSnapshot;
  private readonly toolsets: () => string;
  private readonly skills: () => string;
  private readonly allowNoToolsets: boolean;
  private readonly maxTurns: number;
  private readonly runBudgetSeconds: number;
  private readonly rawRoot: string;
  private readonly effort: () => string | null;
  private readonly environment: () => NodeJS.ProcessEnv;
  private readonly brief: HermesProviderOptions["brief"];

  constructor(options: HermesProviderOptions) {
    if (
      typeof options.toolsets !== "function" ||
      !Number.isInteger(options.maxTurns) ||
      options.maxTurns < 1 ||
      !Number.isSafeInteger(options.runBudgetSeconds) ||
      options.runBudgetSeconds < 1 ||
      options.runBudgetSeconds > MAX_RUN_BUDGET_SECONDS
    ) {
      throw new ProviderRunError(
        "invalid_provider_configuration",
        "non_retriable",
      );
    }
    this.binary = options.binary;
    const { tier, streaming, mid_run_input, ...manifest } =
      options.profile.capabilities;
    // Coherence between `steering` and the `mid_run_input` alias the endpoint
    // gates on is enforced once, at the snapshot write boundary, so a provider
    // cannot be rejected here for a fact that is only durable later.
    const capabilities = parseProviderCapabilityManifest(manifest);
    this.snapshot = {
      version: options.profile.version,
      profile: options.profile.name,
      provider: options.profile.provider,
      capabilities: { ...capabilities, tier, streaming, mid_run_input },
    };
    this.profile = options.profile;
    this.toolsets = options.toolsets;
    this.skills = options.skills ?? (() => "");
    this.allowNoToolsets = options.allowNoToolsets === true;
    this.maxTurns = options.maxTurns;
    this.runBudgetSeconds = options.runBudgetSeconds;
    this.rawRoot = resolve(options.rawRoot);
    this.effort = options.effort ?? (() => null);
    this.environment = options.environment ?? (() => process.env);
    this.brief = options.brief;
  }

  validateResume(run: Run): void {
    if (run.provider_session_id === null) return;
    if (
      (run.provider_profile !== undefined &&
        run.provider_profile !== this.profile.name) ||
      (run.provider_name !== undefined &&
        run.provider_name !== this.profile.provider)
    ) {
      throw new ProviderRunError("provider_session_mismatch", "non_retriable");
    }
  }

  /**
   * The toolset string, or a refusal. Empty is refused rather than passed: the CLI reads
   * an empty list as "no toolsets", which would run the child with a grant nobody chose.
   */
  private resolvedToolsets(): string {
    const toolsets = this.toolsets().trim();
    if (toolsets === "" && this.allowNoToolsets) return "";
    if (toolsets === "") {
      throw new ProviderRunError(
        "invalid_provider_configuration",
        "non_retriable",
        {
          reason:
            "the profile's tool grant cannot be expressed as a Hermes toolset",
        },
      );
    }
    return toolsets;
  }

  async *execute(input: {
    run: Run;
    workspacePath: string;
    signal: AbortSignal;
  }): AsyncIterableIterator<RunProviderOutput> {
    const { run, workspacePath, signal } = input;
    this.validateResume(run);
    const brief = this.brief(input);
    if (Buffer.byteLength(brief, "utf8") > BRIEF_LIMIT_BYTES) {
      throw new ProviderRunError("provider_brief_too_large", "non_retriable");
    }
    mkdirSync(this.rawRoot, { recursive: true, mode: 0o700 });
    assertOutsideWorkspace(this.rawRoot, workspacePath);
    const directory = runDirectory(this.rawRoot, run.id);
    const briefPath = join(directory, "brief.txt");
    const rawPath = join(directory, "stream.jsonl");
    const args = [
      "--profile",
      this.profile.name,
      "chat",
      "--oneshot",
      "--query-file",
      briefPath,
      "--format",
      "stream-json",
      "--model",
      this.profile.model,
      "--provider",
      this.profile.provider,
      // A level the platform does not advertise throws here, before a child
      // exists, so the run is refused rather than run without the setting.
      ...effortArguments(HERMES_DESCRIPTOR, this.effort()),
      "--toolsets",
      this.resolvedToolsets(),
      // Named skills are a launch argument: a resumed session keeps the policy it
      // was launched under, so preloading is only sent when this run starts its
      // own session. A lane that names skills still gets the `skills` toolset
      // from the grant, which is what lets it list and read them.
      ...(run.provider_session_id === null
        ? namedSkillArguments(this.skills())
        : []),
      // A resumed session keeps the policy it was launched under and Hermes
      // refuses a launch argument that differs, so the turn budget is only sent
      // when this run starts its own session. The timer below still bounds every
      // run, resumed or not.
      ...(run.provider_session_id === null
        ? ["--max-turns", String(this.maxTurns)]
        : []),
      // No `--run-budget`: Hermes v0.23.5 rejects it in the gateway path (it moved
      // to `agent.run_budget_seconds`), so the budget is enforced here, by the
      // timer below, which is also the only place that can kill the process group.
      "--source",
      "tool",
      "--in",
      workspacePath,
    ];
    if (run.provider_session_id !== null) {
      args.push("--resume", run.provider_session_id);
    }
    // The argv is the last surface before a child exists, and a command line is
    // readable by any process on this machine. Checked here, before the brief and
    // the raw transcript are written, so a refused turn leaves nothing behind -
    // and the refusal names no value, because the run record is durable.
    if (args.some((argument) => containsCredentialValue(argument))) {
      throw new ProviderRunError("provider_argv_rejected", "non_retriable", {
        message:
          "The provider arguments carried a credential-shaped value, so the turn was refused before the process started.",
      });
    }
    try {
      writeFileSync(briefPath, brief, { mode: 0o600, flag: "wx" });
    } catch {
      throw new ProviderRunError("invalid_raw_root", "non_retriable");
    }
    let rawFd: number;
    try {
      rawFd = openSync(
        rawPath,
        constants.O_WRONLY |
          constants.O_CREAT |
          constants.O_EXCL |
          (constants.O_NOFOLLOW ?? 0),
        0o600,
      );
    } catch {
      throw new ProviderRunError("invalid_raw_root", "non_retriable");
    }

    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal.addEventListener("abort", onAbort, { once: true });
    if (signal.aborted) controller.abort();
    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.runBudgetSeconds * 1_000);

    let child: HermesChild;
    try {
      // A Windows batch shim is a batch file, not an image: ask for the command line
      // cmd.exe can run rather than the file Node cannot spawn.
      const target = spawnTarget(this.binary, args);
      child = spawn(target.command, target.args, {
        cwd: workspacePath,
        env: childEnvironment(this.environment()),
        stdio: ["ignore", "pipe", "pipe"] as const,
        shell: false,
        detached: process.platform !== "win32",
        windowsVerbatimArguments: target.windowsVerbatimArguments,
      });
    } catch {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      closeSync(rawFd);
      throw new ProviderRunError("provider_start_failed", "non_retriable");
    }

    let closed = false;
    let spawnError: unknown = null;
    const closedPromise = new Promise<CloseResult>((resolveClose) => {
      child.once("error", (error) => {
        spawnError = error;
        closed = true;
        resolveClose({ code: null, signal: null });
      });
      child.once("close", (code, closeSignal) => {
        closed = true;
        resolveClose({ code, signal: closeSignal });
      });
    });
    const stop = () => {
      if (!closed)
        void terminateChild(
          child,
          closedPromise,
          () => closed,
          TERMINATE_GRACE_MS,
        );
    };
    controller.signal.addEventListener("abort", stop, { once: true });
    if (controller.signal.aborted) stop();

    let stderrBytes = 0;
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes > STDERR_LIMIT_BYTES) return;
      stderrBytes += chunk.length;
    });
    const parser = new HermesStreamParser();
    const lines = boundedLines(child.stdout, HERMES_LINE_LIMIT_BYTES);
    let terminal: HermesTerminalRecord | null = null;
    let rawBytes = 0;
    let closeResult: CloseResult;

    try {
      for await (const line of lines) {
        rawBytes += Buffer.byteLength(line, "utf8") + 1;
        if (rawBytes > RAW_TRANSCRIPT_LIMIT_BYTES) {
          throw new ProviderRunError(
            "invalid_provider_stream",
            "non_retriable",
          );
        }
        writeSync(rawFd, `${line}\n`);
        let records: ReturnType<HermesStreamParser["parseLine"]>;
        try {
          records = parser.parseLine(line);
        } catch (error) {
          if (error instanceof HermesStreamParseError) {
            throw new ProviderRunError(
              "invalid_provider_stream",
              "non_retriable",
            );
          }
          throw error;
        }
        for (const record of records) {
          if (record.kind === "metadata") {
            if (record.model !== this.profile.model) {
              throw new ProviderRunError(
                "provider_model_mismatch",
                "non_retriable",
              );
            }
          } else if (record.kind === "output") {
            if (
              record.output.type === "session" &&
              run.provider_session_id !== null &&
              record.output.payload.session_id !== run.provider_session_id
            ) {
              throw new ProviderRunError(
                "provider_session_mismatch",
                "non_retriable",
              );
            }
            yield record.output;
          } else {
            terminal = record;
          }
        }
        if (terminal !== null) break;
      }
      closeResult = await closedPromise;
      if (spawnError !== null) {
        throw new ProviderRunError("provider_start_failed", "non_retriable");
      }
      if (timedOut) {
        throw new ProviderRunError("provider_timeout", "retriable");
      }
      // The terminal record is read before the caller's signal: a cancel that
      // lost the race with a finished turn must not rewrite it as interrupted.
      // A genuinely cancelled turn has no terminal record (the child is
      // signalled), so the abort check below is still what reports it - and
      // `failActive` settles an aborted controller as cancelled either way.
      if (terminal === null) {
        throw controller.signal.aborted
          ? new ProviderRunError("provider_interrupted", "retriable")
          : new ProviderRunError("invalid_provider_stream", "non_retriable");
      }
      if (
        terminal.exitCode !== 0 ||
        terminal.error !== null ||
        closeResult.code !== 0
      ) {
        // A turn that stopped at its limit still answers: Hermes asks the model
        // for a summary when the iteration budget runs out and returns it as the
        // final text, then exits non-zero to say the run did not complete
        // (hermes_cli/cli_single_query.py: "1 when it failed, stopped partway").
        // Throwing that text away loses the work; it is published as the last
        // thing the run said, and the run still fails so nobody reads it as an
        // approval.
        if (terminal.text !== "") {
          yield {
            type: "assistant.message.delta",
            payload: { text: terminal.text },
          };
        }
        throw new ProviderRunError("provider_failed", "retriable");
      }
      // A review is longer than the summary bound, and run 9 died of it: a
      // twenty-thousand-character deliverable is not invalid output, it is a
      // deliverable. The whole answer is published as the run's last words and
      // the completion carries what fits, clipped on a line boundary and saying
      // so, so nothing a reader depends on is silently cut.
      const summary = terminal.text === "" ? "Run completed." : terminal.text;
      const size = Buffer.byteLength(summary, "utf8");
      if (size > SUMMARY_LIMIT_BYTES || summary.length > 8_192) {
        yield {
          type: "assistant.message.delta",
          payload: { text: terminal.text },
        };
        yield {
          type: "completion",
          payload: { summary: clipSummary(summary) },
        };
        return;
      }
      yield { type: "completion", payload: { summary } };
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener("abort", onAbort);
      controller.signal.removeEventListener("abort", stop);
      closeSync(rawFd);
      if (!closed)
        await terminateChild(
          child,
          closedPromise,
          () => closed,
          TERMINATE_GRACE_MS,
        );
    }
  }
}
