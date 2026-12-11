import { describe, expect, it } from "vitest";
import {
  HermesStreamParser,
  type HermesStreamRecord,
} from "../../src/providers/hermes/stream-parser";

function outputs(records: HermesStreamRecord[]) {
  return records.flatMap((record) =>
    record.kind === "output" ? [record.output] : [],
  );
}

function line(value: Record<string, unknown>): string {
  return JSON.stringify({ timestamp: 1, ...value });
}

function init(sessionId = "session-1"): string {
  return line({
    type: "system",
    subtype: "init",
    model: "model-a",
    session_id: sessionId,
  });
}

describe("HermesStreamParser", () => {
  it("reads an empty session id as no session, and keeps the failure", () => {
    const parser = new HermesStreamParser();
    // What Hermes v0.23.5 emits when the gateway rejects its own argv: init with
    // no session, then a terminal result carrying the reason.
    const records = [
      ...parser.parseLine(init("")),
      ...parser.parseLine(
        line({
          type: "result",
          session_id: "",
          exit_code: 2,
          text: "",
          tokens: {},
          error: "Unsupported gateway CLI options: --run-budget.",
        }),
      ),
    ];

    // No session is announced, because there is none to resume.
    expect(outputs(records).map((output) => output.type)).not.toContain(
      "session",
    );
    expect(records.at(-1)).toMatchObject({
      kind: "terminal",
      exitCode: 2,
      error: "Unsupported gateway CLI options: --run-budget.",
    });
  });

  it("normalizes the documented protocol without losing whitespace deltas", () => {
    const parser = new HermesStreamParser();
    const records = [
      line({
        type: "system",
        subtype: "init",
        model: "model-a",
        session_id: "session-1",
      }),
      line({ type: "text", text: "hel" }),
      line({ type: "text", text: "\n  " }),
      line({ type: "text", text: "lo" }),
      line({ type: "text", text: "" }),
      line({
        type: "tool_use",
        name: "read_file",
        tool_call_id: "call-a",
        input: { path: "x" },
      }),
      line({
        type: "tool_result",
        name: "read_file",
        tool_call_id: "call-a",
        output: "contents",
        duration_ms: 2,
        is_error: false,
      }),
      line({
        type: "result",
        session_id: "session-1",
        exit_code: 0,
        text: "hel\n  lo",
        tokens: {
          input: 3,
          output: 2,
          total: 5,
          cache_read: 1,
          cache_write: 0,
        },
        duration_ms: 10,
      }),
    ].flatMap((item) => parser.parseLine(item));

    expect(records[0]).toEqual({
      kind: "metadata",
      model: "model-a",
    });
    expect(outputs(records)).toEqual([
      { type: "session", payload: { session_id: "session-1" } },
      { type: "assistant.message.delta", payload: { text: "hel" } },
      { type: "assistant.message.delta", payload: { text: "\n  " } },
      { type: "assistant.message.delta", payload: { text: "lo" } },
      {
        type: "tool.started",
        payload: {
          tool_name: "read_file",
          tool_call_id: "call-a",
          detail: "x",
        },
      },
      {
        type: "tool.finished",
        payload: { tool_name: "read_file", tool_call_id: "call-a" },
      },
      {
        type: "usage.recorded",
        payload: {
          usage: {
            input_tokens: 3,
            output_tokens: 2,
            total_tokens: 5,
            cache_read_tokens: 1,
            cache_write_tokens: 0,
          },
        },
      },
    ]);
    expect(parser.finish()).toMatchObject({
      kind: "terminal",
      exitCode: 0,
      text: "hel\n  lo",
      sessionId: "session-1",
    });
  });

  it("carries what the call is doing as one console line", () => {
    const parser = new HermesStreamParser();
    parser.parseLine(init());
    const long = `cd ~/repos/employment-hero && cat ${"a/very/long/path/".repeat(12)}`;
    const [started] = outputs(
      parser.parseLine(
        line({
          type: "tool_use",
          name: "terminal",
          tool_call_id: "call-t",
          input: { command: long },
        }),
      ),
    );

    const detail = (started as unknown as { payload: { detail: string } })
      .payload.detail;
    expect(detail.startsWith("cd ~/repos/employment-hero && cat a/very")).toBe(
      true,
    );
    // One console line, so the command is clipped rather than wrapped to a wall.
    expect(detail.length).toBeLessThanOrEqual(160);
    expect(detail.endsWith("…")).toBe(true);
  });

  it("preserves parallel tool call ids so results can be paired", () => {
    const parser = new HermesStreamParser();
    parser.parseLine(init());
    const records = [
      line({ type: "tool_use", name: "read_file", tool_call_id: "call-a" }),
      line({ type: "tool_use", name: "read_file", tool_call_id: "call-b" }),
      line({
        type: "tool_result",
        name: "read_file",
        tool_call_id: "call-b",
        output: "b",
      }),
      line({
        type: "tool_result",
        name: "read_file",
        tool_call_id: "call-a",
        output: "a",
      }),
    ].flatMap((item) => outputs(parser.parseLine(item)));

    expect(records).toEqual([
      {
        type: "tool.started",
        payload: { tool_name: "read_file", tool_call_id: "call-a" },
      },
      {
        type: "tool.started",
        payload: { tool_name: "read_file", tool_call_id: "call-b" },
      },
      {
        type: "tool.finished",
        payload: { tool_name: "read_file", tool_call_id: "call-b" },
      },
      {
        type: "tool.finished",
        payload: { tool_name: "read_file", tool_call_id: "call-a" },
      },
    ]);
  });

  it("emits a bounded diagnostic for a failed tool result", () => {
    const parser = new HermesStreamParser();
    parser.parseLine(init());
    const records = parser.parseLine(
      line({
        type: "tool_result",
        name: "read_file",
        output: "denied",
        is_error: true,
      }),
    );

    expect(outputs(records)).toEqual([
      { type: "tool.finished", payload: { tool_name: "read_file" } },
      {
        type: "progress",
        payload: { message: "Hermes tool read_file failed." },
      },
    ]);
  });

  it("uses the complete result text when Hermes reports a replay gap", () => {
    const parser = new HermesStreamParser();
    parser.parseLine(init());
    const records = parser.parseLine(
      line({
        type: "result",
        session_id: "session-1",
        exit_code: 0,
        text: "complete answer",
        replay_gap: true,
        tokens: {},
      }),
    );

    expect(outputs(records)).toContainEqual({
      type: "assistant.message.completed",
      payload: { text: "complete answer" },
    });
    expect(parser.finish()).toMatchObject({ replayGap: true });
  });

  it("rejects a terminal result without init metadata", () => {
    const parser = new HermesStreamParser();

    expect(() =>
      parser.parseLine(
        line({
          type: "result",
          session_id: "session-1",
          exit_code: 0,
          text: "done",
          tokens: {},
        }),
      ),
    ).toThrowError("invalid_provider_stream");
  });

  it("rejects conflicting init and result session ids", () => {
    const parser = new HermesStreamParser();
    parser.parseLine(init("session-a"));

    expect(() =>
      parser.parseLine(
        line({
          type: "result",
          session_id: "session-b",
          exit_code: 0,
          text: "done",
          tokens: {},
        }),
      ),
    ).toThrowError("invalid_provider_stream");
  });

  it("rejects duplicate init metadata", () => {
    const parser = new HermesStreamParser();
    parser.parseLine(init());

    expect(() => parser.parseLine(init())).toThrowError(
      "invalid_provider_stream",
    );
  });

  it("rejects malformed JSONL", () => {
    const parser = new HermesStreamParser();

    expect(() => parser.parseLine("{not-json")).toThrowError(
      "invalid_provider_stream",
    );
  });

  it("rejects a stream that ends without a terminal result", () => {
    const parser = new HermesStreamParser();
    parser.parseLine(init());
    parser.parseLine(line({ type: "text", text: "partial" }));

    expect(() => parser.finish()).toThrowError("invalid_provider_stream");
  });

  it("rejects a line above the bounded protocol limit", () => {
    const parser = new HermesStreamParser();

    expect(() => parser.parseLine("x".repeat(65_537))).toThrowError(
      "invalid_provider_stream",
    );
  });
});
