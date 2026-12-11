import type { JsonRecord, RunProviderOutput } from "@work-graph/contracts";
import {
  interactionRequestSchema,
  PROVIDER_COMPLETION_SUMMARY_MAX,
  PROVIDER_CORRELATION_TOKEN,
  PROVIDER_REQUEST_ID_MAX,
  PROVIDER_TOOL_CALL_ID_MAX,
  providerSessionIdSchema,
  type InteractionRequest,
} from "@work-graph/contracts";

/**
 * Claude Code `stream-json` lines are untrusted provider output. A line is
 * bounded before it is parsed, and every recognised record is normalized to
 * the one `RunProviderOutput` contract the engine already persists.
 *
 * The normalizer is a pure reducer: duplicate `init` and post-terminal
 * detection need the two facts it retains (the first init and the terminal
 * record), so the caller threads `ClaudeNormalizerState` from one call to the
 * next instead of hiding that state in a mutation.
 */

/** Same bounded line rule the Hermes adapter applies to its stream. */
export const CLAUDE_LINE_LIMIT_BYTES = 65_536;

/**
 * A text payload is bounded in bytes, not characters: the durable event bound is
 * a byte bound, and 32 000 CJK characters are 96 KB. Truncation is reported to
 * the reader - a shortened transcript that looks complete is worse than none.
 */
const TEXT_LIMIT_BYTES = 32_000;

const SUMMARY_LIMIT_CHARS = PROVIDER_COMPLETION_SUMMARY_MAX;

const TOOL_CALL_ID_LIMIT = PROVIDER_TOOL_CALL_ID_MAX;
/** Adapter policy, not a contract bound: a tool name is short by nature. */
const TOOL_NAME_LIMIT = 256;
const REQUEST_ID_LIMIT = PROVIDER_REQUEST_ID_MAX;
const TERMINAL_TOKEN_LIMIT = 64;
const MODEL_LIMIT = 256;
const CAPABILITY_LIMIT = 128;
const CAPABILITY_COUNT_LIMIT = 128;
/**
 * A dialog's title and prompt are read by a person under time pressure, and the
 * contract bounds neither. Over-long text is sliced to this bound rather than
 * dropped: a generic prompt hides the action the human is approving.
 */
const DIALOG_TEXT_LIMIT = 2_000;
/** AskUserQuestion caps its own options at four. */
const DIALOG_OPTION_LIMIT = 4;
const DIALOG_OPTION_TEXT_LIMIT = 200;

/**
 * The two dialog capabilities the adapter can advertise, passed in from the
 * manifest the run was snapshotted with. The switch and the manifest are one
 * fact: an ask becomes an interaction only when a human can answer it.
 */
export interface ClaudeDialogCapabilities {
  readonly permission: boolean;
  readonly question: boolean;
}

const NO_DIALOGS: ClaudeDialogCapabilities = {
  permission: false,
  question: false,
};

/** Correlation tokens and provider ids share one bounded alphabet. */
const TOKEN = PROVIDER_CORRELATION_TOKEN;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function boundedToken(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  if (value.length === 0 || value.length > limit) return null;
  if (!TOKEN.test(value)) return null;
  return value;
}

interface BoundedText {
  readonly text: string;
  readonly truncated: boolean;
}

function boundedText(text: string): BoundedText {
  if (Buffer.byteLength(text, "utf8") <= TEXT_LIMIT_BYTES) {
    return { text, truncated: false };
  }
  // Halve until the slice fits, so the search is O(log n) on a huge block and
  // never re-encodes the whole string per step.
  let end = text.length;
  while (
    end > 0 &&
    Buffer.byteLength(text.slice(0, end), "utf8") > TEXT_LIMIT_BYTES
  ) {
    end = Math.floor(end / 2);
  }
  const fits = text.slice(0, end);
  const last = fits.charCodeAt(fits.length - 1);
  // Never leave half of a surrogate pair at the boundary.
  return {
    text: last >= 0xd800 && last <= 0xdbff ? fits.slice(0, -1) : fits,
    truncated: true,
  };
}

/** Announced before a shortened payload, so a reader can tell it was cut. */
function truncationOutput(): RunProviderOutput {
  return {
    type: "progress",
    payload: { code: "claude.text_truncated", limit_bytes: TEXT_LIMIT_BYTES },
  };
}

function boundedSummary(value: unknown): BoundedText | null {
  if (typeof value !== "string") return null;
  if (value.trim() === "") return null;
  if (value.length <= SUMMARY_LIMIT_CHARS) {
    return { text: value, truncated: false };
  }
  return { text: value.slice(0, SUMMARY_LIMIT_CHARS), truncated: true };
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

/**
 * Maps Claude's per-turn `usage` object onto the token names the engine
 * already records. Unknown members (service tiers, server tool counts, nested
 * cache breakdowns) are dropped rather than flattened into the event.
 */
function usageFrom(value: unknown): Record<string, number> | null {
  if (!isRecord(value)) return null;
  const pick = (keys: readonly string[]): number | null => {
    for (const key of keys) {
      const candidate = finiteNonNegative(value[key]);
      if (candidate !== null) return candidate;
    }
    return null;
  };
  const input = pick(["input_tokens"]);
  const output = pick(["output_tokens"]);
  const cacheRead = pick(["cache_read_input_tokens", "cache_read_tokens"]);
  const cacheWrite = pick([
    "cache_creation_input_tokens",
    "cache_write_tokens",
  ]);
  const parts = [input, output, cacheRead, cacheWrite].filter(
    (part): part is number => part !== null,
  );
  if (parts.length === 0) return null;
  // A zeroed usage block (the refused-run shape) is absence of usage, not a
  // measurement, and must not be surfaced as if tokens were spent.
  if (parts.every((part) => part === 0)) return null;

  const usage: Record<string, number> = {};
  if (input !== null) usage.input_tokens = input;
  if (output !== null) usage.output_tokens = output;
  if (cacheRead !== null) usage.cache_read_tokens = cacheRead;
  if (cacheWrite !== null) usage.cache_write_tokens = cacheWrite;
  // Two 60-byte token counts can sum past the finite double the payload
  // contract requires, and a rejected payload fails the run after it is built.
  usage.total_tokens = Math.min(
    parts.reduce((total, part) => total + part, 0),
    Number.MAX_SAFE_INTEGER,
  );
  return usage;
}

function usageOutput(
  usage: Record<string, number>,
  turn: number,
): RunProviderOutput {
  return { type: "usage.recorded", payload: { usage, turn } };
}

/**
 * The outcome of one `result` record. `subtype` is corroboration only: a
 * refused run reports `subtype: "success"` with `is_error: true`, so the
 * branch reads `is_error` and `terminal_reason` first and names that shape.
 */
export interface ClaudeTerminalState {
  readonly outcome: "completed" | "failed" | "aborted";
  /** True only for the `subtype: "success"` + `is_error: true` refusal shape. */
  readonly refusal: boolean;
  readonly isError: boolean;
  readonly subtype: string | null;
  readonly terminalReason: string | null;
  readonly sessionId: string | null;
  readonly summary: string | null;
  /** True when the summary was cut to the payload bound. */
  readonly summaryTruncated: boolean;
  readonly usage: Record<string, number>;
  readonly costUsd: number | null;
  readonly numTurns: number | null;
}

export interface ClaudeInitState {
  readonly sessionId: string;
  readonly model: string | null;
  /**
   * The capability array the provider declared on `init`. Diagnostic evidence
   * only: the adapter's manifest decides what the engine will do with it.
   */
  readonly declaredCapabilities: readonly string[];
}

export interface ClaudeNormalizerState {
  readonly init: ClaudeInitState | null;
  readonly terminal: ClaudeTerminalState | null;
  /** Tool name by provider tool-call id, so a result can be paired by id. */
  readonly tools: ReadonlyMap<string, string>;
  /** Control request ids seen, so a response can be marked matched. */
  readonly controlRequests: ReadonlySet<string>;
  /**
   * The tool input of each ask still waiting for an answer, so an approval can
   * echo it back: the CLI denies an allow that omits `updatedInput` on the
   * versions that predate 2.1.207, and echoing is what the SDK does. An entry is
   * removed when its `control_response` arrives, and a null value means the ask
   * carried no input, so an allow cannot be sent for it. In memory only — an
   * ask is never persisted with its raw input.
   */
  readonly askInputs: ReadonlyMap<string, Record<string, unknown> | null>;
  /**
   * Which turn the next record belongs to, 1-based. Claude reports a turn's usage
   * from four overlapping sources, so the reader needs the boundary to add turns
   * together without adding one turn's own records together.
   */
  readonly turn: number;
}

export function createClaudeNormalizerState(): ClaudeNormalizerState {
  return {
    init: null,
    terminal: null,
    tools: new Map(),
    controlRequests: new Set(),
    askInputs: new Map(),
    turn: 1,
  };
}

export type ClaudeNormalizationDiagnostic =
  | "malformed_record"
  | "line_too_large"
  | "missing_session_id"
  | "duplicate_init"
  | "post_terminal_record"
  | "session_mismatch"
  | "unrecognised_record";

export interface ClaudeNormalization {
  readonly outputs: readonly RunProviderOutput[];
  readonly state: ClaudeNormalizerState;
  /** Bounded reason code when a record was discarded; never raw payload text. */
  readonly diagnostic: ClaudeNormalizationDiagnostic | null;
  /** Set only when this record is the terminal `result`. */
  readonly terminal: ClaudeTerminalState | null;
}

function keep(state: ClaudeNormalizerState): ClaudeNormalization {
  return { outputs: [], state, diagnostic: null, terminal: null };
}

function discard(
  state: ClaudeNormalizerState,
  diagnostic: ClaudeNormalizationDiagnostic,
): ClaudeNormalization {
  return { outputs: [], state, diagnostic, terminal: null };
}

function outputs(
  values: readonly RunProviderOutput[],
  state: ClaudeNormalizerState,
): ClaudeNormalization {
  return { outputs: values, state, diagnostic: null, terminal: null };
}

const ABORT_REASONS: ReadonlySet<string> = new Set([
  "aborted",
  "interrupted",
  "user_interrupt",
]);

function isAbortReason(reason: string): boolean {
  return reason.startsWith("aborted_") || ABORT_REASONS.has(reason);
}

function classifyTerminal(
  record: Record<string, unknown>,
  sessionId: string | null,
): ClaudeTerminalState {
  const subtype = boundedToken(record.subtype, TERMINAL_TOKEN_LIMIT);
  const terminalReason = boundedToken(
    record.terminal_reason,
    TERMINAL_TOKEN_LIMIT,
  );
  const isError = record.is_error === true;
  const isErrorExplicitFalse = record.is_error === false;
  const reason = terminalReason?.toLowerCase() ?? null;
  const usage = usageFrom(record.usage) ?? {};

  let outcome: ClaudeTerminalState["outcome"];
  let refusal = false;
  if (reason !== null && isAbortReason(reason)) {
    // An interrupt is a terminal fact even when `is_error` is true.
    outcome = "aborted";
  } else if (isError && subtype === "success") {
    // Its own branch: `subtype` lies about the outcome, `is_error` does not.
    // A run the provider marked as an error never closes as completion.
    outcome = "failed";
    refusal = true;
  } else if (isError) {
    outcome = "failed";
  } else if (
    (subtype === "success" && isErrorExplicitFalse) ||
    reason === "completed" ||
    reason === "end_turn"
  ) {
    outcome = "completed";
  } else {
    // Missing `is_error`, an error subtype without the flag, or an unknown
    // reason settles nothing.
    outcome = "failed";
  }

  return {
    outcome,
    refusal,
    isError,
    subtype,
    terminalReason,
    sessionId,
    summary:
      outcome === "completed"
        ? (boundedSummary(record.result)?.text ?? "Run completed.")
        : null,
    summaryTruncated:
      outcome === "completed" &&
      (boundedSummary(record.result)?.truncated ?? false),
    usage,
    costUsd: finiteNonNegative(record.total_cost_usd),
    numTurns: nonNegativeInteger(record.num_turns),
  };
}

function normalizeInit(
  record: Record<string, unknown>,
  state: ClaudeNormalizerState,
): ClaudeNormalization {
  if (state.init !== null) return discard(state, "duplicate_init");
  if (typeof record.session_id !== "string" || record.session_id.length === 0) {
    return discard(state, "missing_session_id");
  }
  const session = providerSessionIdSchema.safeParse(record.session_id);
  if (!session.success) return discard(state, "malformed_record");

  const model =
    typeof record.model === "string" &&
    record.model.length > 0 &&
    record.model.length <= MODEL_LIMIT
      ? record.model
      : null;
  const declaredCapabilities = Array.isArray(record.capabilities)
    ? record.capabilities
        .map((capability) => boundedToken(capability, CAPABILITY_LIMIT))
        .filter((capability): capability is string => capability !== null)
        .slice(0, CAPABILITY_COUNT_LIMIT)
    : [];

  const init: ClaudeInitState = {
    sessionId: session.data,
    model,
    declaredCapabilities,
  };
  return {
    outputs: [{ type: "session", payload: { session_id: session.data } }],
    state: { ...state, init },
    diagnostic: null,
    terminal: null,
  };
}

function normalizeStreamEvent(
  record: Record<string, unknown>,
  state: ClaudeNormalizerState,
): ClaudeNormalization {
  const event = record.event;
  if (!isRecord(event)) return discard(state, "malformed_record");

  if (event.type === "content_block_delta") {
    const delta = event.delta;
    if (!isRecord(delta) || delta.type !== "text_delta") {
      return discard(state, "unrecognised_record");
    }
    if (typeof delta.text !== "string") {
      return discard(state, "malformed_record");
    }
    if (delta.text === "") return keep(state);
    const bounded = boundedText(delta.text);
    const emitted: RunProviderOutput[] = [];
    if (bounded.truncated) emitted.push(truncationOutput());
    emitted.push({
      type: "assistant.message.delta",
      payload: { text: bounded.text },
    });
    return outputs(emitted, state);
  }

  if (event.type === "message_delta") {
    const usage = usageFrom(event.usage);
    return usage === null
      ? keep(state)
      : outputs([usageOutput(usage, state.turn)], state);
  }

  if (event.type === "message_start") {
    const message = event.message;
    const usage = isRecord(message) ? usageFrom(message.usage) : null;
    return usage === null
      ? keep(state)
      : outputs([usageOutput(usage, state.turn)], state);
  }

  return discard(state, "unrecognised_record");
}

/**
 * The one shape both record kinds share: a message object whose `content` is an
 * array of blocks, or absent. Reading it twice let the two copies drift.
 */
function messageBlocks(
  record: Record<string, unknown>,
): readonly unknown[] | null {
  const message = record.message;
  if (!isRecord(message)) return null;
  const content = message.content;
  if (content === undefined) return [];
  return Array.isArray(content) ? content : null;
}

function normalizeAssistant(
  record: Record<string, unknown>,
  state: ClaudeNormalizerState,
): ClaudeNormalization {
  const blocks = messageBlocks(record);
  if (blocks === null) return discard(state, "malformed_record");
  const message = record.message as Record<string, unknown>;

  const normalized: RunProviderOutput[] = [];
  const tools = new Map(state.tools);

  for (const block of blocks) {
    if (!isRecord(block)) continue;
    if (block.type === "text") {
      if (typeof block.text !== "string" || block.text === "") continue;
      const bounded = boundedText(block.text);
      if (bounded.truncated) normalized.push(truncationOutput());
      normalized.push({
        type: "assistant.message.completed",
        payload: { text: bounded.text },
      });
    } else if (block.type === "tool_use") {
      const toolCallId = boundedToken(block.id, TOOL_CALL_ID_LIMIT);
      const toolName = boundedToken(block.name, TOOL_NAME_LIMIT);
      if (toolCallId === null || toolName === null) continue;
      tools.set(toolCallId, toolName);
      normalized.push({
        type: "tool.started",
        payload: { tool_name: toolName, tool_call_id: toolCallId },
      });
    }
    // Thinking, redacted thinking, and provider server-tool blocks carry no
    // portable activity and are dropped rather than echoed.
  }

  const usage = usageFrom(message.usage);
  if (usage !== null) normalized.push(usageOutput(usage, state.turn));

  if (normalized.length === 0) return keep(state);
  return outputs(normalized, { ...state, tools });
}

function normalizeUser(
  record: Record<string, unknown>,
  state: ClaudeNormalizerState,
): ClaudeNormalization {
  const blocks = messageBlocks(record);
  if (blocks === null) return discard(state, "malformed_record");

  const normalized: RunProviderOutput[] = [];
  let toolResults = 0;

  for (const block of blocks) {
    if (!isRecord(block) || block.type !== "tool_result") continue;
    toolResults += 1;
    const toolCallId = boundedToken(block.tool_use_id, TOOL_CALL_ID_LIMIT);
    if (toolCallId === null) continue;
    const toolName = state.tools.get(toolCallId);
    if (toolName === undefined) {
      // The result names an id this adapter never saw start. Never guess a
      // tool name; report the unmatched id so correlation gaps stay visible.
      normalized.push({
        type: "progress",
        payload: {
          code: "claude.unmatched_tool_result",
          tool_call_id: toolCallId,
        },
      });
      continue;
    }
    normalized.push({
      type: "tool.finished",
      payload: { tool_name: toolName, tool_call_id: toolCallId },
    });
    if (block.is_error === true) {
      normalized.push({
        type: "progress",
        payload: { code: "claude.tool_failed", tool_call_id: toolCallId },
      });
    }
  }

  if (toolResults === 0) {
    // A plain user record is the provider acknowledging a prompt. It is
    // progress at most, never completion, and its text is not persisted.
    return outputs(
      [
        {
          type: "progress",
          payload: { code: "claude.user_message_acknowledged" },
        },
      ],
      state,
    );
  }
  if (normalized.length === 0) return keep(state);
  return outputs(normalized, state);
}

/** A tool name as a person reads it, bounded; `mcp__server__tool` survives. */
function boundedLabel(value: unknown, limit: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "" || trimmed.length > limit) return null;
  return trimmed;
}

/**
 * Prompt text a person answers under time pressure: sliced to the bound and
 * never empty. Sliced rather than dropped, because losing a description turns
 * a specific ask into a generic one the human cannot judge.
 */
function dialogText(value: unknown, limit: number, fallback: string): string {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  if (trimmed === "") return fallback;
  return trimmed.slice(0, limit);
}

/**
 * The tool arguments, carried so the human approves the action rather than the
 * provider's prose about it. Omitted when it is not a record or when its JSON
 * exceeds the prompt bound; `tool_input_truncated` says which.
 */
function toolInputContext(input: unknown): {
  readonly tool_input?: JsonRecord;
  readonly tool_input_truncated?: true;
} {
  if (!isRecord(input)) return { tool_input_truncated: true };
  let encoded: string;
  try {
    encoded = JSON.stringify(input);
  } catch {
    return { tool_input_truncated: true };
  }
  if (encoded === undefined || encoded.length > DIALOG_TEXT_LIMIT) {
    return { tool_input_truncated: true };
  }
  // The input came out of JSON.parse, so it is a JsonRecord by construction.
  return { tool_input: input as JsonRecord };
}

export type PermissionAsk =
  | {
      readonly type: "approval" | "question";
      readonly output: RunProviderOutput;
      /** The tool input to echo on allow; null when the ask carried none. */
      readonly input: Record<string, unknown> | null;
    }
  /**
   * The ask cannot become a dialog. `message` is what travels back to the child,
   * so a reason the model can act on is stated rather than a generic refusal.
   */
  | {
      readonly type: "unreadable";
      readonly message: string;
      /**
       * Which refusal this is, for the event the operator reads (`credential`
       * names the value-scan, `unreadable` a shape that carried no dialog).
       */
      readonly reason: "credential" | "unreadable";
    };

const UNREADABLE_MESSAGE = "This prompt cannot be shown to the operator.";
const CREDENTIAL_MESSAGE =
  "This request carries a credential value, so it was not shown to the operator. " +
  "Do not put secrets in commands or file contents; read them from the environment instead.";

/**
 * The dialog a request describes, or the reason it cannot be one.
 *
 * The interaction contract is the gate that keeps a credential value out of
 * SQLite, the event log and the panel, so it is applied here, where the ask is
 * read. Left to the output boundary it would throw `invalid_provider_output` and
 * kill a turn the model could have corrected.
 */
function dialogFrom(build: () => InteractionRequest):
  | { readonly request: InteractionRequest }
  | {
      readonly message: string;
      readonly reason: "credential" | "unreadable";
    } {
  const parsed = interactionRequestSchema.safeParse(build());
  if (parsed.success) return { request: parsed.data };
  const credential = parsed.error.issues.some((issue) =>
    issue.message.includes("credential value"),
  );
  return credential
    ? { message: CREDENTIAL_MESSAGE, reason: "credential" }
    : { message: UNREADABLE_MESSAGE, reason: "unreadable" };
}

/**
 * Reads one `can_use_tool` request into the interaction it asks for. The wire
 * shape is the SDK's: `tool_name`, `input`, `description`, `tool_use_id`; an
 * `AskUserQuestion` call carries `input.questions[]` with `question`, `header`,
 * `options[].label` and `multiSelect`. A shape that does not parse yields
 * "unreadable" rather than a prompt invented from partial data.
 */
export function permissionAsk(
  request: Record<string, unknown>,
  requestId: string,
): PermissionAsk {
  const toolName = boundedLabel(request.tool_name, TOOL_NAME_LIMIT);
  if (toolName === null) {
    return {
      type: "unreadable",
      message: UNREADABLE_MESSAGE,
      reason: "unreadable",
    };
  }

  if (toolName === "AskUserQuestion") {
    const input = isRecord(request.input) ? request.input : null;
    const questions =
      input !== null && Array.isArray(input.questions) ? input.questions : [];
    const first =
      questions.length > 0 && isRecord(questions[0]) ? questions[0] : null;
    if (first === null || typeof first.question !== "string") {
      return {
        type: "unreadable",
        message: UNREADABLE_MESSAGE,
        reason: "unreadable",
      };
    }
    const rawOptions = Array.isArray(first.options) ? first.options : [];
    const options: string[] = [];
    for (const candidate of rawOptions) {
      if (!isRecord(candidate)) continue;
      const label = dialogText(candidate.label, DIALOG_OPTION_TEXT_LIMIT, "");
      if (label !== "") options.push(label);
      if (options.length === DIALOG_OPTION_LIMIT) break;
    }
    const dialog = dialogFrom(() => ({
      title: dialogText(
        first.header,
        DIALOG_TEXT_LIMIT,
        "Claude asks a question",
      ),
      prompt: dialogText(
        first.question,
        DIALOG_TEXT_LIMIT,
        "Claude asks a question.",
      ),
      options,
      context: {
        tool_name: toolName,
        multi_select: first.multiSelect === true,
      },
    }));
    if ("message" in dialog) {
      return {
        type: "unreadable",
        message: dialog.message,
        reason: dialog.reason,
      };
    }
    return {
      type: "question",
      input: null,
      output: {
        type: "interaction",
        payload: {
          provider_request_id: requestId,
          type: "question",
          request: dialog.request,
        },
      },
    };
  }

  const toolUseId = boundedToken(request.tool_use_id, TOOL_CALL_ID_LIMIT);
  const input = isRecord(request.input) ? request.input : null;
  const dialog = dialogFrom(() => ({
    title: `${toolName} needs approval`,
    prompt: dialogText(
      request.description,
      DIALOG_TEXT_LIMIT,
      `Claude Code asks to use ${toolName}.`,
    ),
    options: [],
    context: {
      tool_name: toolName,
      ...(toolUseId === null ? {} : { tool_use_id: toolUseId }),
      ...toolInputContext(request.input),
    },
  }));
  if ("message" in dialog) {
    return {
      type: "unreadable",
      message: dialog.message,
      reason: dialog.reason,
    };
  }
  return {
    type: "approval",
    input,
    output: {
      type: "interaction",
      payload: {
        provider_request_id: requestId,
        type: "approval",
        request: dialog.request,
      },
    },
  };
}

function normalizeControlRequest(
  record: Record<string, unknown>,
  state: ClaudeNormalizerState,
  dialogs: ClaudeDialogCapabilities,
): ClaudeNormalization {
  const requestId = boundedToken(record.request_id, REQUEST_ID_LIMIT);
  if (requestId === null) return discard(state, "malformed_record");
  const request = record.request;
  const subtype = isRecord(request)
    ? boundedToken(request.subtype, TERMINAL_TOKEN_LIMIT)
    : null;

  const controlRequests = new Set(state.controlRequests);
  controlRequests.add(requestId);

  if (subtype === "can_use_tool" && isRecord(request)) {
    const ask = permissionAsk(request, requestId);
    if (ask.type !== "unreadable") {
      const advertised =
        ask.type === "question" ? dialogs.question : dialogs.permission;
      if (advertised) {
        // Only an approval carries the input an answer echoes back. A question's
        // answer needs the AskUserQuestion response shape, which this adapter
        // does not implement yet, so no question is recorded as answerable.
        const askInputs =
          ask.type === "approval"
            ? new Map(state.askInputs).set(requestId, ask.input)
            : state.askInputs;
        return {
          outputs: [ask.output],
          state: { ...state, controlRequests, askInputs },
          diagnostic: null,
          terminal: null,
        };
      }
    }
    if (dialogs.permission) {
      // The host channel is open, so the CLI is blocked until this ask is
      // answered. Declining it is what lets the turn continue; the provider
      // writes the refusal when it reads this code.
      return {
        outputs: [
          {
            type: "progress",
            payload: { code: "claude.dialog_declined", request_id: requestId },
          },
        ],
        state: { ...state, controlRequests },
        diagnostic: null,
        terminal: null,
      };
    }
    if (ask.type === "unreadable") {
      // No host channel: the CLI's own prompt policy settles it, and the reader
      // is told the ask could not be named.
      return {
        outputs: [
          {
            type: "progress",
            payload: {
              code: "claude.dialog_unreadable",
              request_id: requestId,
            },
          },
        ],
        state: { ...state, controlRequests },
        diagnostic: null,
        terminal: null,
      };
    }
  }

  const payload: Record<string, string | number | boolean> = {
    code: "claude.control_request",
    request_id: requestId,
  };
  if (subtype !== null) payload.subtype = subtype;
  return {
    outputs: [{ type: "progress", payload }],
    state: { ...state, controlRequests },
    diagnostic: null,
    terminal: null,
  };
}

function normalizeControlResponse(
  record: Record<string, unknown>,
  state: ClaudeNormalizerState,
): ClaudeNormalization {
  const response = record.response;
  const requestId =
    boundedToken(record.request_id, REQUEST_ID_LIMIT) ??
    (isRecord(response)
      ? boundedToken(response.request_id, REQUEST_ID_LIMIT)
      : null);
  if (requestId === null) return discard(state, "malformed_record");
  const subtype = isRecord(response)
    ? boundedToken(response.subtype, TERMINAL_TOKEN_LIMIT)
    : null;

  const payload: Record<string, string | number | boolean> = {
    code: "claude.control_response",
    request_id: requestId,
    matched: state.controlRequests.has(requestId),
  };
  if (subtype !== null) payload.subtype = subtype;
  // The answer settles the ask, so its input is no longer echoed back and the
  // next ask in the same turn finds an empty map rather than a stale entry.
  let next = state;
  if (state.askInputs.has(requestId)) {
    const askInputs = new Map(state.askInputs);
    askInputs.delete(requestId);
    next = { ...state, askInputs };
  }
  return outputs([{ type: "progress", payload }], next);
}

/**
 * Tools still open when the stream ends. An interrupted or truncated run leaves
 * a `tool.started` with no result, and a permanent open tool on a settled run
 * reads as work that never stopped; the reader is told instead.
 */
function closeOpenTools(
  state: ClaudeNormalizerState,
  emitted: RunProviderOutput[],
): ClaudeNormalizerState {
  for (const [toolCallId, toolName] of state.tools) {
    emitted.push({
      type: "progress",
      payload: {
        code: "claude.tool_abandoned",
        tool_name: toolName,
        tool_call_id: toolCallId,
      },
    });
  }
  return state.tools.size === 0 ? state : { ...state, tools: new Map() };
}

/**
 * A result whose session does not match still ends the stream, so it settles as
 * a classified failure. Discarding it left no terminal fact at all: the run then
 * depended on the process adapter noticing an exit, and later frames were still
 * accepted into a run that had already ended.
 */
function rejectedResult(
  state: ClaudeNormalizerState,
  diagnostic: ClaudeNormalizationDiagnostic,
  reason: string,
): ClaudeNormalization {
  const terminal: ClaudeTerminalState = {
    outcome: "failed",
    refusal: false,
    isError: true,
    subtype: null,
    terminalReason: reason,
    sessionId: null,
    summary: null,
    summaryTruncated: false,
    usage: {},
    costUsd: null,
    numTurns: null,
  };
  const emitted: RunProviderOutput[] = [];
  const next = closeOpenTools(state, emitted);
  return {
    outputs: emitted,
    state: { ...next, terminal },
    diagnostic,
    terminal,
  };
}

function normalizeResult(
  record: Record<string, unknown>,
  state: ClaudeNormalizerState,
): ClaudeNormalization {
  let sessionId: string | null = null;
  if (record.session_id !== undefined) {
    if (
      typeof record.session_id !== "string" ||
      record.session_id.length === 0
    ) {
      return rejectedResult(
        state,
        "missing_session_id",
        "claude.session_missing",
      );
    }
    const parsed = providerSessionIdSchema.safeParse(record.session_id);
    if (!parsed.success) {
      return rejectedResult(
        state,
        "malformed_record",
        "claude.session_malformed",
      );
    }
    sessionId = parsed.data;
  }

  if (state.init !== null) {
    if (sessionId === null) {
      return rejectedResult(
        state,
        "missing_session_id",
        "claude.session_missing",
      );
    }
    if (sessionId !== state.init.sessionId) {
      return rejectedResult(
        state,
        "session_mismatch",
        "claude.session_mismatch",
      );
    }
  }

  const terminal = classifyTerminal(record, sessionId);
  const emitted: RunProviderOutput[] = [];
  // One derivation of usage: the classifier already read it, and re-parsing the
  // record here let the two disagree if the reader changed.
  if (Object.keys(terminal.usage).length > 0) {
    emitted.push(usageOutput(terminal.usage, state.turn));
  }
  let next = state;
  if (terminal.outcome === "completed") {
    if (terminal.summaryTruncated) {
      emitted.push({
        type: "progress",
        payload: {
          code: "claude.summary_truncated",
          limit_chars: SUMMARY_LIMIT_CHARS,
        },
      });
    }
    emitted.push({
      type: "completion",
      // Non-null whenever the outcome is `completed`, by construction.
      payload: { summary: terminal.summary as string },
    });
  } else {
    next = closeOpenTools(state, emitted);
  }
  // A failed, refused, or aborted result emits no completion. The reason
  // travels in `terminal` so the process adapter can settle the run honestly.

  return {
    outputs: emitted,
    // The next record belongs to the next turn: a queued follow-up after this
    // result is a second attempt at the same run, and its tokens are its own.
    state: { ...next, terminal, turn: state.turn + 1 },
    diagnostic: null,
    terminal,
  };
}

/**
 * Normalizes one parsed record. Never throws: malformed, duplicated, and
 * post-terminal records come back as an empty output list plus a bounded
 * reason code, so settlement code never sees a parse exception.
 */
export function normalizeClaudeRecord(
  record: unknown,
  state: ClaudeNormalizerState,
  dialogs: ClaudeDialogCapabilities = NO_DIALOGS,
): ClaudeNormalization {
  try {
    if (state.terminal !== null) {
      return discard(state, "post_terminal_record");
    }
    if (!isRecord(record) || typeof record.type !== "string") {
      return discard(state, "malformed_record");
    }

    switch (record.type) {
      case "system":
        return record.subtype === "init"
          ? normalizeInit(record, state)
          : discard(state, "unrecognised_record");
      case "stream_event":
        return normalizeStreamEvent(record, state);
      case "assistant":
        return normalizeAssistant(record, state);
      case "user":
        return normalizeUser(record, state);
      case "control_request":
        return normalizeControlRequest(record, state, dialogs);
      case "control_response":
        return normalizeControlResponse(record, state);
      case "result":
        return normalizeResult(record, state);
      default:
        return discard(state, "unrecognised_record");
    }
  } catch {
    // A provider record must never reach settlement as an exception.
    return discard(state, "malformed_record");
  }
}

/**
 * Bounds and parses one JSONL line before normalizing it. The byte check runs
 * before `JSON.parse` so an oversized line is rejected without being read into
 * a record or echoed back.
 */
export function normalizeClaudeLine(
  line: string,
  state: ClaudeNormalizerState,
  dialogs: ClaudeDialogCapabilities = NO_DIALOGS,
): ClaudeNormalization {
  if (state.terminal !== null) {
    return discard(state, "post_terminal_record");
  }
  if (typeof line !== "string") return discard(state, "malformed_record");
  if (Buffer.byteLength(line, "utf8") > CLAUDE_LINE_LIMIT_BYTES) {
    return discard(state, "line_too_large");
  }
  const trimmed = line.trim();
  if (trimmed === "") return keep(state);

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return discard(state, "malformed_record");
  }
  return normalizeClaudeRecord(parsed, state, dialogs);
}
