import { z } from "zod";
import type { RunProviderOutput } from "@work-graph/contracts";
import { providerSessionIdSchema } from "@work-graph/contracts";

export const HERMES_LINE_LIMIT_BYTES = 65_536;

export interface HermesMetadataRecord {
  readonly kind: "metadata";
  readonly model: string;
}

export interface HermesOutputRecord {
  readonly kind: "output";
  readonly output: RunProviderOutput;
}

export interface HermesTerminalRecord {
  readonly kind: "terminal";
  readonly exitCode: number;
  readonly text: string;
  readonly sessionId: string;
  readonly error: string | null;
  readonly replayGap: boolean;
}

export type HermesStreamRecord =
  HermesMetadataRecord | HermesOutputRecord | HermesTerminalRecord;

export class HermesStreamParseError extends Error {
  constructor() {
    super("invalid_provider_stream");
    this.name = "HermesStreamParseError";
  }
}

/**
 * Hermes reports `session_id: ""` when the child never got as far as opening a
 * session — a refused argv, a missing profile. An empty id is not a persisted
 * identity, so it is accepted and read as "no session" rather than failing the
 * whole stream: the terminal record is what says why the run failed.
 */
const streamingSessionIdSchema = z.union([
  providerSessionIdSchema,
  z.literal(""),
]);

const initSchema = z.object({
  type: z.literal("system"),
  subtype: z.literal("init"),
  model: z.string().min(1),
  session_id: streamingSessionIdSchema,
});
const textSchema = z.object({ type: z.literal("text"), text: z.string() });
const toolCallIdSchema = z.string().min(1).max(256);
const toolUseSchema = z.object({
  type: z.literal("tool_use"),
  name: z.string().min(1),
  tool_call_id: toolCallIdSchema.optional(),
  input: z.unknown().optional(),
});
const toolResultSchema = z.object({
  type: z.literal("tool_result"),
  name: z.string().min(1),
  tool_call_id: toolCallIdSchema.optional(),
  is_error: z.boolean().default(false),
});
const resultSchema = z.object({
  type: z.literal("result"),
  session_id: streamingSessionIdSchema,
  exit_code: z.number().int(),
  text: z.string(),
  tokens: z.record(z.string().min(1), z.number().finite()),
  error: z.string().optional(),
  replay_gap: z.boolean().default(false),
});

const streamEventSchema = z.discriminatedUnion("type", [
  initSchema,
  textSchema,
  toolUseSchema,
  toolResultSchema,
  resultSchema,
]);

function output(value: RunProviderOutput): HermesOutputRecord {
  return { kind: "output", output: value };
}

type ToolPayload =
  { tool_name: string; tool_call_id: string } | { tool_name: string };

function toolPayload(
  name: string,
  toolCallId: string | undefined,
  input?: unknown,
): ToolPayload {
  const detail = callDetail(input);
  return {
    tool_name: name,
    ...(toolCallId === undefined ? {} : { tool_call_id: toolCallId }),
    ...(detail === null ? {} : { detail }),
  };
}

/** The console shows one line per call, so one field carries the point of it. */
const DETAIL_LIMIT = 160;

function callDetail(input: unknown): string | null {
  if (input === null || typeof input !== "object") return null;
  const fields = input as Record<string, unknown>;
  for (const key of ["command", "pattern", "path", "file_path", "query"]) {
    const value = fields[key];
    if (typeof value === "string" && value.trim() !== "") {
      return clip(value.replaceAll("\n", " ⏎ ").trim());
    }
  }
  return null;
}

function clip(text: string): string {
  return text.length <= DETAIL_LIMIT
    ? text
    : `${text.slice(0, DETAIL_LIMIT - 1)}…`;
}

/**
 * The session announcement, built in one place: the init record and the terminal
 * record both carry an id, and two hand-written copies let their ordering and
 * their shape drift apart.
 */
function sessionOutput(sessionId: string): RunProviderOutput {
  return { type: "session", payload: { session_id: sessionId } };
}

function usageOutput(tokens: Record<string, number>): RunProviderOutput {
  const names: Record<string, string> = {
    input: "input_tokens",
    output: "output_tokens",
    total: "total_tokens",
    cache_read: "cache_read_tokens",
    cache_write: "cache_write_tokens",
  };
  const usage: Record<string, number> = {};
  for (const [key, value] of Object.entries(tokens)) {
    usage[names[key] ?? key] = value;
  }
  return { type: "usage.recorded", payload: { usage } };
}

/** Pure JSONL normalizer for the documented Hermes `stream-json` protocol. */
export class HermesStreamParser {
  private terminal: HermesTerminalRecord | null = null;
  private metadataSeen = false;
  private initialSessionId: string | null = null;

  parseLine(line: string): HermesStreamRecord[] {
    if (Buffer.byteLength(line, "utf8") > HERMES_LINE_LIMIT_BYTES) {
      throw new HermesStreamParseError();
    }
    if (line.trim() === "") return [];
    if (this.terminal !== null) throw new HermesStreamParseError();

    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      throw new HermesStreamParseError();
    }
    const parsed = streamEventSchema.safeParse(json);
    if (!parsed.success) throw new HermesStreamParseError();
    const event = parsed.data;
    if (event.type !== "system" && !this.metadataSeen) {
      throw new HermesStreamParseError();
    }

    switch (event.type) {
      case "system": {
        if (this.metadataSeen) throw new HermesStreamParseError();
        this.metadataSeen = true;
        this.initialSessionId = event.session_id;
        return [
          { kind: "metadata", model: event.model },
          ...(event.session_id === ""
            ? []
            : [output(sessionOutput(event.session_id))]),
        ];
      }
      case "text":
        return event.text === ""
          ? []
          : [
              output({
                type: "assistant.message.delta",
                payload: { text: event.text },
              }),
            ];
      case "tool_use":
        return [
          output({
            type: "tool.started",
            payload: toolPayload(event.name, event.tool_call_id, event.input),
          }),
        ];
      case "tool_result":
        return [
          output({
            type: "tool.finished",
            payload: toolPayload(event.name, event.tool_call_id),
          }),
          ...(event.is_error
            ? [
                output({
                  type: "progress",
                  payload: { message: `Hermes tool ${event.name} failed.` },
                }),
              ]
            : []),
        ];
      case "result": {
        // v0.23.5 assigns the session at the end of the run, not at init: an
        // empty init id means "not yet assigned", so the terminal id is the
        // authoritative one and is adopted here.
        const assignedLate = this.initialSessionId === "";
        if (!assignedLate && event.session_id !== this.initialSessionId) {
          throw new HermesStreamParseError();
        }
        const records: HermesStreamRecord[] = [];
        if (assignedLate && event.session_id !== "") {
          this.initialSessionId = event.session_id;
          records.push(output(sessionOutput(event.session_id)));
        }
        if (event.replay_gap) {
          if (event.text !== "") {
            records.push(
              output({
                type: "assistant.message.completed",
                payload: { text: event.text },
              }),
            );
          }
          records.push(
            output({
              type: "progress",
              payload: {
                message: "Hermes reported a replay gap; complete text follows.",
              },
            }),
          );
        }
        if (Object.keys(event.tokens).length > 0) {
          records.push(output(usageOutput(event.tokens)));
        }
        const terminal: HermesTerminalRecord = {
          kind: "terminal",
          exitCode: event.exit_code,
          text: event.text,
          sessionId: event.session_id,
          error: event.error ?? null,
          replayGap: event.replay_gap,
        };
        this.terminal = terminal;
        records.push(terminal);
        return records;
      }
    }
  }

  finish(): HermesTerminalRecord {
    if (!this.metadataSeen || this.terminal === null) {
      throw new HermesStreamParseError();
    }
    return this.terminal;
  }
}
