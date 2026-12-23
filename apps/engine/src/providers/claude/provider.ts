import type { ChildProcessByStdio } from "node:child_process";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import type { Readable, Writable } from "node:stream";
import {
  containsCredentialValue,
  PROVIDER_TOOL_CALL_ID_MAX,
  providerSessionIdSchema,
  type ProviderRuntimeSnapshot,
  type Run,
  type RunProviderOutput,
  isRecord,
} from "@work-graph/contracts";
import {
  MAX_RUN_BUDGET_SECONDS,
  parseProviderCapabilityManifest,
  ProviderRunError,
  type ProviderCommandInput,
  type RunProvider,
} from "../../runtime/provider";
import { effortArguments } from "../effort-levels";
import { CLAUDE_DESCRIPTOR } from "./descriptor";
import { writeLine, writeLineAwaited } from "./stdin";
import { CLAUDE_CAPABILITIES, type ClaudeCapabilities } from "./discovery";
import {
  boundedLines,
  terminateChild,
  type CloseResult,
} from "../shared/process";
import { spawnTarget } from "../shared/spawn-command";
import { claudeChildEnvironment } from "./environment";
import {
  CLAUDE_LINE_LIMIT_BYTES,
  createClaudeNormalizerState,
  normalizeClaudeLine,
  boundedToken,
  permissionAsk,
  type ClaudeNormalizerState,
  type ClaudeTerminalState,
} from "./normalize";
import {
  ASK_TOOL_QUALIFIED,
  interleavePromptAsks,
  startPromptChannel,
  type PromptChannel,
  type PromptVerdict,
} from "./prompt-channel";

const STDERR_LIMIT_BYTES = 65_536;
const PROMPT_LIMIT_BYTES = 1024 * 1024;
const TERMINATE_GRACE_MS = 2_000;
/** A measured interrupt settled 1.6 s after the request, so it gets room. */
const ABORT_SETTLE_MS = 3_000;
/** The constructor and the boot validator read the same bound. */
export const MAX_TURNS_LIMIT = 100;

/**
 * Whether this adapter can answer an `AskUserQuestion`. It cannot yet: the
 * SDK answers one by returning the chosen options inside `updatedInput`, and
 * that shape has no proof here. Keeping the flag false means a question never
 * becomes a dialog the adapter could not answer, whatever the manifest says.
 */
const CLAUDE_ANSWERS_QUESTIONS = false;

/** Provider name recorded on the run snapshot; the profile is configuration. */
export const CLAUDE_PROVIDER_NAME = "claude";

export interface ClaudeProviderOptions {
  readonly binary: string;
  readonly version: string;
  readonly profile: string;
  readonly model: string;
  readonly maxTurns: number;
  readonly maxBudgetUsd: number | null;
  /** `null` passes no flag; a level Claude does not advertise refuses the run. */
  readonly effort?: string | null;
  readonly runBudgetSeconds: number;

  /**
   * A question answered from a snapshot needs no tool at all, and `[]` is
   * otherwise refused. Only a caller that says so may pass none.
   */
  readonly allowNoTools?: boolean;
  readonly allowedTools: readonly string[];
  readonly deniedTools: readonly string[];
  /**
   * Approval-class tools on neither flag: the child asks about the command and
   * a human answers. Refused unless the manifest advertises `permission_prompts`.
   */
  readonly askTools?: readonly string[];
  readonly capabilities?: ClaudeCapabilities;
  readonly environment?: () => NodeJS.ProcessEnv;
  /** The brief for one run; the adapter never invents one. */
  readonly prompt: (input: { run: Run; workspacePath: string }) => string;
  /**
   * Images the person attached to what this prompt is asking, if the prompt has
   * any. A question answered over a snapshot never invents one; only the row the
   * person typed into carries them, and a run's brief has none.
   */
  readonly images?: () => readonly {
    readonly media_type: string;
    readonly bytes: Buffer;
  }[];
}

export type ClaudeChild = ChildProcessByStdio<Writable, Readable, Readable>;

function invalidConfiguration(): never {
  throw new ProviderRunError("invalid_provider_configuration", "non_retriable");
}

/**
 * One argv token. A leading dash would be read as a flag, a comma would split a
 * joined tool list, and control characters would not survive the wire; each is
 * a configuration error rather than a value to pass along.
 */
function boundedArgument(value: unknown): string {
  if (typeof value !== "string" || value === "" || value !== value.trim()) {
    return invalidConfiguration();
  }
  if (value.startsWith("-")) return invalidConfiguration();
  // Checked by code point rather than a control-character regex: lint rejects
  // the regex form, and the intent is a list of characters, not a pattern.
  for (const character of value) {
    if (character === "," || (character.codePointAt(0) ?? 0) < 0x20) {
      return invalidConfiguration();
    }
  }
  return value;
}

function toolList(values: readonly string[], allowEmpty: boolean): string[] {
  if (!Array.isArray(values)) return invalidConfiguration();
  if (values.length === 0) {
    return allowEmpty ? [] : invalidConfiguration();
  }
  const list: string[] = [];
  for (const value of values) {
    const tool = boundedArgument(value);
    if (list.includes(tool)) return invalidConfiguration();
    list.push(tool);
  }
  return list;
}

/**
 * Denials are optional: a profile that denies nothing is the common case, not a
 * misconfiguration. The flag is omitted when the list is empty.
 */
function optionalToolList(values: readonly string[]): string[] {
  if (!Array.isArray(values)) return invalidConfiguration();
  const list: string[] = [];
  for (const value of values) {
    const tool = boundedArgument(value);
    if (list.includes(tool)) return invalidConfiguration();
    list.push(tool);
  }
  return list;
}

/**
 * Answers an ask this adapter cannot put in front of a human. With the host
 * prompt channel open, the CLI blocks until every ask is answered, so declining
 * it is what lets the turn continue instead of dying at the run budget.
 */
function declineAsk(child: ClaudeChild, requestId: string): void {
  writeLine(
    child,
    JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: requestId,
        response: {
          behavior: "deny",
          message: "This run cannot surface that prompt.",
        },
      },
    }),
  );
}

/**
 * Claude Code stream-json provider. The normalizer's terminal record is the only
 * fact that settles a run: process exit, stdout silence, and an idle state never
 * do. When the run's manifest advertises `permission_prompts`, a `can_use_tool`
 * ask becomes an interaction and the human's verdict travels back on the same
 * stdin channel the interrupt uses; the grant names `--permission-prompts none`
 * otherwise, so a call that would prompt is denied rather than left waiting.
 */
export class ClaudeProvider implements RunProvider {
  readonly snapshot: ProviderRuntimeSnapshot;
  private readonly binary: string;
  private readonly version: string;
  private readonly profile: string;
  private readonly model: string;
  private readonly maxTurns: number;
  private readonly maxBudgetUsd: number | null;
  private readonly effort: string | null;
  private readonly runBudgetSeconds: number;
  private readonly allowedTools: readonly string[];
  private readonly deniedTools: readonly string[];
  private readonly askTools: readonly string[];
  private readonly environment: () => NodeJS.ProcessEnv;
  private readonly prompt: ClaudeProviderOptions["prompt"];
  private readonly images: NonNullable<ClaudeProviderOptions["images"]>;
  /**
   * The channel an answer travels back on. Set while `execute` is iterating and
   * cleared in its `finally`: an answer is only deliverable to a live child, and
   * the CLI raises one ask at a time, blocking the turn until it is answered.
   */
  private live: {
    readonly child: ClaudeChild;
    readonly channel: PromptChannel | null;
    askInputs: ReadonlyMap<string, Record<string, unknown> | null>;
    readonly channelAsks: Map<string, Record<string, unknown> | null>;
  } | null = null;

  constructor(options: ClaudeProviderOptions) {
    if (
      typeof options.binary !== "string" ||
      options.binary.trim() === "" ||
      typeof options.version !== "string" ||
      options.version.trim() === "" ||
      typeof options.profile !== "string" ||
      options.profile.trim() === "" ||
      typeof options.prompt !== "function"
    ) {
      invalidConfiguration();
    }
    if (
      !Number.isInteger(options.maxTurns) ||
      options.maxTurns < 1 ||
      options.maxTurns > MAX_TURNS_LIMIT ||
      !Number.isSafeInteger(options.runBudgetSeconds) ||
      options.runBudgetSeconds < 1 ||
      options.runBudgetSeconds > MAX_RUN_BUDGET_SECONDS ||
      (options.maxBudgetUsd !== null &&
        (!Number.isFinite(options.maxBudgetUsd) || options.maxBudgetUsd <= 0))
    ) {
      invalidConfiguration();
    }
    const allowedTools = toolList(
      options.allowedTools,
      options.allowNoTools === true,
    );
    const deniedTools = optionalToolList(options.deniedTools);
    const askTools = optionalToolList(options.askTools ?? []);
    const denied = new Set(deniedTools);
    const asked = new Set(askTools);
    for (const tool of allowedTools) {
      if (denied.has(tool) || asked.has(tool)) invalidConfiguration();
    }
    for (const tool of askTools) {
      if (denied.has(tool)) invalidConfiguration();
    }

    const declared = options.capabilities ?? CLAUDE_CAPABILITIES;
    const { streaming, mid_run_input, ...manifest } = declared;
    const capabilities = parseProviderCapabilityManifest(manifest);
    this.snapshot = {
      version: options.version,
      profile: options.profile,
      provider: CLAUDE_PROVIDER_NAME,
      capabilities: { ...capabilities, streaming, mid_run_input },
    };
    // An ask reaches neither flag; it only means something when the child asks
    // and this adapter can answer. A grant that described a prompt nobody could
    // see would block the run instead of asking about it.
    if (
      askTools.length > 0 &&
      this.snapshot.capabilities.permission_prompts !== true
    ) {
      invalidConfiguration();
    }
    this.askTools = askTools;
    this.binary = options.binary;
    this.version = options.version;
    this.profile = options.profile;
    this.model = boundedArgument(options.model);
    this.maxTurns = options.maxTurns;
    this.maxBudgetUsd = options.maxBudgetUsd;
    // Validated once, here: an argv that cannot be applied is refused before a
    // run is created rather than silently dropped from the command line.
    this.effort = options.effort ?? null;
    effortArguments(CLAUDE_DESCRIPTOR, this.effort);
    this.runBudgetSeconds = options.runBudgetSeconds;
    this.allowedTools = allowedTools;
    this.deniedTools = deniedTools;
    this.environment = options.environment ?? (() => process.env);
    this.prompt = options.prompt;
    this.images = options.images ?? (() => []);
  }

  validateResume(run: Run): void {
    if (run.provider_session_id === null) return;
    // Every field must be present and equal: a session whose snapshot is
    // unknown - a row written before these columns existed, or one partly
    // cleared - cannot be checked, and an unchecked resume is what this
    // refuses. The model is compared by the snapshot the engine persists at
    // claim time, not here, because the model is chosen per run.
    if (
      run.provider_profile !== this.profile ||
      run.provider_name !== CLAUDE_PROVIDER_NAME ||
      run.provider_version !== this.version
    ) {
      throw new ProviderRunError("provider_session_mismatch", "non_retriable");
    }
  }

  private recordedSession(run: Run): string | null {
    if (run.provider_session_id === null) return null;
    const parsed = providerSessionIdSchema.safeParse(run.provider_session_id);
    if (!parsed.success) {
      throw new ProviderRunError("provider_session_mismatch", "non_retriable");
    }
    return parsed.data;
  }

  private buildArgs(run: Run, promptConfigPath: string | null): string[] {
    const args = [
      "--print",
      "--input-format",
      "stream-json",
      "--output-format",
      "stream-json",
      // Required by the CLI since it made stream-json printing verbose-only: without
      // it the process exits with the error on stderr and produces no records at all,
      // which the engine can only report as a broken stream.
      "--verbose",
      "--include-partial-messages",
      // The permission flags are absent unless this run has a prompt channel:
      // a print-mode run given `--permission-prompts host` with nothing behind it
      // ran a command withheld from `--allowedTools` (measured, 2.1.334), so the
      // flag is only ever passed together with the tool that answers it.
      "--model",
      this.model,
      "--max-turns",
      String(this.maxTurns),
    ];
    // A run always names its tools; a question deliberately names none, and the
    // flag takes a list rather than an empty string.
    if (this.allowedTools.length > 0) {
      args.push("--allowedTools", this.allowedTools.join(","));
    }
    if (this.deniedTools.length > 0) {
      args.push("--disallowedTools", this.deniedTools.join(","));
    }
    if (promptConfigPath !== null) {
      // The transport that carries a permission ask, measured on 2.1.339: the
      // CLI calls this MCP tool and its text result is the verdict. Strict
      // config keeps the run from inheriting any other MCP server.
      args.push(
        "--permission-prompts",
        "host",
        "--permission-prompt-tool",
        ASK_TOOL_QUALIFIED,
        "--mcp-config",
        promptConfigPath,
        "--strict-mcp-config",
        // Measured: without this the default mode lets a tool that is not on the
        // allow list run and never consults the prompt tool; `manual` is what
        // makes a call outside the allow list an ask.
        "--permission-mode",
        "manual",
      );
    }
    if (this.maxBudgetUsd !== null) {
      args.push("--max-budget-usd", String(this.maxBudgetUsd));
    }
    args.push(...effortArguments(CLAUDE_DESCRIPTOR, this.effort));
    const sessionId = this.recordedSession(run);
    // The exact recorded id or nothing: never `--continue`, never `latest`.
    if (sessionId !== null) args.push("--resume", sessionId);
    return args;
  }

  /**
   * Delivers a human's answer to the permission ask the child is blocked on.
   * The CLI raises one `can_use_tool` request and waits for it, so the single
   * pending ask is the answer's target. A payload this adapter cannot map is
   * refused rather than guessed at, which settles the command as an unknown
   * delivery instead of recording a verdict nobody applied.
   */
  async sendCommand(input: ProviderCommandInput): Promise<void> {
    const live = this.live;
    if (live === null) {
      throw new ProviderRunError("provider_run_not_live", "retriable");
    }
    if (input.command.kind !== "answer") {
      // Steering and interrupt do not travel through this seam.
      throw new ProviderRunError(
        "provider_command_unsupported",
        "non_retriable",
      );
    }
    // The command's payload is a per-kind union and this seam receives it as a
    // pick, so the members are read defensively rather than narrowed by kind.
    const payload: unknown = input.command.payload;
    const interactionId =
      isRecord(payload) && typeof payload.interaction_id === "string"
        ? payload.interaction_id
        : null;
    if (interactionId === null) {
      throw new ProviderRunError(
        "provider_dialog_unknown",
        "non_retriable",
        null,
        "refused",
      );
    }
    // The engine composes the interaction id from the run and the ask it came
    // from (`i_<runId>_<requestId>`, `runtime/supervisor.ts`), so the exact id
    // names this request. A suffix test would also match a shorter request id
    // that happens to tail another one.
    const requestId = [
      ...live.askInputs.keys(),
      ...live.channelAsks.keys(),
    ].find((candidate) => interactionId === `i_${input.run.id}_${candidate}`);
    if (requestId === undefined) {
      throw new ProviderRunError(
        "provider_dialog_unknown",
        "non_retriable",
        null,
        "refused",
      );
    }
    // A channel ask is keyed by the CLI's `tool_use_id`, a control ask by its
    // request id; both are pruned when answered, so a second answer is unknown.
    const fromChannel = live.channelAsks.has(requestId);
    const stored = fromChannel
      ? live.channelAsks.get(requestId)
      : live.askInputs.get(requestId);
    if (stored === undefined) {
      throw new ProviderRunError(
        "provider_dialog_unknown",
        "non_retriable",
        null,
        "refused",
      );
    }
    const response =
      isRecord(payload) && isRecord(payload.response) ? payload.response : null;
    const approved = response?.approved === true;
    if (approved && stored === null) {
      // An allow has to echo the input the CLI asked about. Without it the tool
      // would run with arguments nobody saw, so the answer is refused instead of
      // fabricated.
      throw new ProviderRunError(
        "provider_dialog_unknown",
        "non_retriable",
        null,
        "refused",
      );
    }
    // The human's reason travels in the approval's `note`; `answer` is the field
    // an older client used, so both are read and either may be absent.
    const humanReason = [response?.note, response?.answer].find(
      (candidate): candidate is string =>
        typeof candidate === "string" && candidate.trim() !== "",
    );
    const answer = humanReason ?? "Refused by the operator.";
    const verdict: PromptVerdict = approved
      ? // An allow echoes the input the CLI asked about: the verdict object
        // carries it so the tool cannot run with arguments nobody saw.
        { behavior: "allow", updatedInput: stored }
      : { behavior: "deny", message: answer };
    if (fromChannel) {
      live.channelAsks.delete(requestId);
      const delivered = live.channel?.answer(requestId, verdict) ?? false;
      if (!delivered) {
        throw new ProviderRunError(
          "provider_dialog_undelivered",
          "retriable",
          null,
          "refused",
        );
      }
      return;
    }
    const written = await writeLineAwaited(
      live.child,
      JSON.stringify({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: requestId,
          // An allow echoes the input it was asked about: the SDK does the same,
          // and a version that predates 2.1.207 denies an allow without it.
          response: approved
            ? { behavior: "allow", updatedInput: stored }
            : { behavior: "deny", message: answer },
        },
      }),
    );
    if (!written) {
      // The write never completed, so nothing was applied: the answer is refused
      // and the dialog stays answerable rather than expiring as an unknown.
      throw new ProviderRunError(
        "provider_dialog_undelivered",
        "retriable",
        null,
        "refused",
      );
    }
  }

  async *execute(input: {
    run: Run;
    workspacePath: string;
    signal: AbortSignal;
  }): AsyncIterableIterator<RunProviderOutput> {
    const { run, workspacePath, signal } = input;
    if (this.live !== null) {
      // One channel per instance: a second concurrent execution would clobber
      // the first run's child and could deliver an answer into the wrong process.
      throw new ProviderRunError("provider_run_busy", "non_retriable");
    }
    this.validateResume(run);
    if (signal.aborted) {
      throw new ProviderRunError("provider_interrupted", "retriable");
    }
    const prompt = this.prompt({ run, workspacePath });
    if (Buffer.byteLength(prompt, "utf8") > PROMPT_LIMIT_BYTES) {
      throw new ProviderRunError("provider_prompt_too_large", "non_retriable");
    }
    // The prompt channel exists only when the run's manifest advertises a dialog
    // a human can answer. Without one, no permission flag is passed at all and a
    // withheld tool is refused by the grant's deny list.
    const channel: PromptChannel | null =
      this.snapshot.capabilities.permission_prompts === true
        ? await startPromptChannel()
        : null;
    const args = this.buildArgs(run, channel?.mcpConfigPath ?? null);
    // The argv is the last surface before a child exists, and a command line is
    // readable by any process on this machine. A credential-shaped token here is
    // refused rather than argued about — and the refusal names no value, because
    // the run record is durable and the argument is not.
    if (args.some((argument) => containsCredentialValue(argument))) {
      // The channel is already listening on its socket and owns a scratch
      // directory; the run that would have used it never starts, so nothing else
      // will close it.
      channel?.close();
      throw new ProviderRunError("provider_argv_rejected", "non_retriable", {
        message:
          "The provider arguments carried a credential-shaped value, so the turn was refused before the process started.",
      });
    }

    let child: ClaudeChild;
    try {
      // A Windows batch shim is a batch file, not an image: ask for the command line
      // cmd.exe can run rather than the file Node cannot spawn.
      const target = spawnTarget(this.binary, args);
      child = spawn(target.command, target.args, {
        cwd: workspacePath,
        env: claudeChildEnvironment(this.environment()),
        stdio: ["pipe", "pipe", "pipe"] as const,
        shell: false,
        detached: process.platform !== "win32",
        windowsVerbatimArguments: target.windowsVerbatimArguments,
      });
    } catch {
      channel?.close();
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
    let stopping: Promise<void> | null = null;
    const stop = async (): Promise<void> => {
      if (closed) return;
      stopping ??= terminateChild(
        child,
        closedPromise,
        () => closed,
        TERMINATE_GRACE_MS,
      );
      await stopping;
    };

    let timedOut = false;
    const timeout = setTimeout(() => {
      timedOut = true;
      void stop();
    }, this.runBudgetSeconds * 1_000);

    let abortTimer: NodeJS.Timeout | null = null;
    const onAbort = (): void => {
      // Cancellation is the provider's own control request; the process group
      // is signalled only after the provider has had its moment to settle.
      writeLine(
        child,
        JSON.stringify({
          type: "control_request",
          request_id: randomUUID(),
          request: { subtype: "interrupt" },
        }),
      );
      abortTimer = setTimeout(() => {
        void stop();
      }, ABORT_SETTLE_MS);
      abortTimer.unref();
    };
    signal.addEventListener("abort", onAbort, { once: true });

    // Drained, never parsed: stderr must not fill the pipe and is not protocol.
    let stderrBytes = 0;
    child.stderr.on("data", (chunk: Buffer) => {
      if (stderrBytes >= STDERR_LIMIT_BYTES) return;
      stderrBytes += chunk.length;
    });
    child.stdin.on("error", () => {
      // A child that exits mid-turn closes the pipe; the terminal record, not a
      // write error, decides the outcome.
    });

    // An attached image is content of the same message as the text: the model reads
    // the screenshot and the question together, which is the only way "what is
    // wrong here" means anything.
    const attached = this.images().map((image) => ({
      type: "image" as const,
      source: {
        type: "base64" as const,
        media_type: image.media_type,
        data: image.bytes.toString("base64"),
      },
    }));
    writeLine(
      child,
      JSON.stringify({
        type: "user",
        message: {
          role: "user",
          content: [...attached, { type: "text", text: prompt }],
        },
      }),
    );

    // The switch the normalizer reads is the capability the run was snapshotted
    // with: a dialog becomes an interaction only when a human can answer it, and
    // the manifest is the one place that says whether they can.
    const dialogs = {
      permission: this.snapshot.capabilities.permission_prompts === true,
      // No question answer shape is implemented, so a question must not become a
      // dialog: the engine would admit the answer and this adapter could only
      // refuse it, leaving the child blocked.
      question:
        CLAUDE_ANSWERS_QUESTIONS &&
        this.snapshot.capabilities.question_prompts === true,
    };
    // The channel an answer travels back on exists only while this iteration
    // does; the child is blocked on the ask until the answer reaches it.
    const live: {
      readonly child: ClaudeChild;
      readonly channel: PromptChannel | null;
      askInputs: ReadonlyMap<string, Record<string, unknown> | null>;
      /** Asks the CLI is blocked on, keyed by the ask's `tool_use_id`. */
      readonly channelAsks: Map<string, Record<string, unknown> | null>;
    } = { child, channel, askInputs: new Map(), channelAsks: new Map() };
    this.live = live;
    let normalizer: ClaudeNormalizerState = createClaudeNormalizerState();
    let terminal: ClaudeTerminalState | null = null;
    try {
      for await (const event of interleavePromptAsks(
        boundedLines(child.stdout, CLAUDE_LINE_LIMIT_BYTES),
        channel,
      )) {
        if (event.kind === "ask") {
          // The CLI is blocked on this ask, so it becomes an interaction now and
          // the answer resolves the same tool call in `sendCommand`.
          const ask = permissionAsk(event.ask.request, event.ask.id);
          if (ask.type === "unreadable") {
            // The reason travels: a model told why it cannot be shown can retry
            // without the value, where a generic refusal teaches nothing.
            channel?.answer(event.ask.id, {
              behavior: "deny",
              message: ask.message,
            });
            // The operator gets the same fact as a bounded event, mirroring the
            // control path: a refusal nobody can see would hide an adapter
            // defect behind a model that simply moved on. The id is the ask's,
            // not the value's, and the message never travels here.
            const requestId = boundedToken(
              event.ask.id,
              PROVIDER_TOOL_CALL_ID_MAX,
            );
            yield {
              type: "progress",
              payload: {
                code: "claude.dialog_unreadable",
                reason: ask.reason,
                ...(requestId === null ? {} : { request_id: requestId }),
              },
            };
            continue;
          }
          live.channelAsks.set(event.ask.id, ask.input);
          yield ask.output;
          continue;
        }
        const line = event.line;
        const normalized = normalizeClaudeLine(line, normalizer, dialogs);
        normalizer = normalized.state;
        live.askInputs = normalizer.askInputs;
        for (const output of normalized.outputs) {
          if (
            output.type === "progress" &&
            output.payload.code === "claude.dialog_declined" &&
            typeof output.payload.request_id === "string"
          ) {
            // The CLI is waiting on this ask and the adapter has nothing to put
            // in front of a human, so the refusal goes back immediately.
            declineAsk(live.child, output.payload.request_id);
          }
          if (
            output.type === "session" &&
            run.provider_session_id !== null &&
            output.payload.session_id !== run.provider_session_id
          ) {
            throw new ProviderRunError(
              "provider_session_mismatch",
              "non_retriable",
            );
          }
          yield output;
        }
        if (normalized.terminal !== null) {
          terminal = normalized.terminal;
          // A settled turn has no ask left to answer, so the channel closes
          // before the terminal output is yielded.
          if (this.live === live) this.live = null;
          break;
        }
      }

      if (spawnError !== null) {
        throw new ProviderRunError("provider_start_failed", "non_retriable");
      }
      if (timedOut) {
        throw new ProviderRunError("provider_timeout", "retriable");
      }
      // Exit, silence, and idle are not completion: without a terminal record
      // there is nothing to settle on. A cancellation that stopped the provider
      // before it could settle is a cancellation, not a broken stream.
      if (terminal === null) {
        throw signal.aborted
          ? new ProviderRunError("provider_interrupted", "retriable")
          : new ProviderRunError("invalid_provider_stream", "non_retriable");
      }
      // The terminal record is read before the caller's signal: a cancel that
      // lost the race with a finished run must not record it as interrupted.
      if (terminal.outcome === "aborted") {
        throw new ProviderRunError("provider_interrupted", "retriable");
      }
      if (terminal.outcome === "failed") {
        // `subtype: "success"` with `is_error: true` is a refusal, not success.
        throw terminal.refusal
          ? new ProviderRunError("provider_refused", "non_retriable")
          : new ProviderRunError("provider_failed", "retriable");
      }
      // Completed: the normalizer already emitted the completion output.
    } finally {
      if (this.live === live) this.live = null;
      channel?.close();
      clearTimeout(timeout);
      if (abortTimer !== null) clearTimeout(abortTimer);
      signal.removeEventListener("abort", onAbort);
      try {
        child.stdin.end();
      } catch {
        // Already closed.
      }
      await stop();
    }
  }
}
