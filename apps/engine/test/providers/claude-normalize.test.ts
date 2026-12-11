import { runProviderOutputSchema } from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import {
  CLAUDE_LINE_LIMIT_BYTES,
  createClaudeNormalizerState,
  normalizeClaudeLine,
  normalizeClaudeRecord,
  permissionAsk,
  type ClaudeNormalizerState,
} from "../../src/providers/claude/normalize";

// Shapes below mirror the records the Phase 5D probe observed: `init` carries
// model, permission mode, tools, and a declared capability array; partial text
// arrives as a `stream_event`; tools are ids on blocks, with results echoed in
// a `user` record; and every run settles on one `result` record.
const SESSION_ID = "8e7d1c2a-4b3f-4c5d-8e9f-0a1b2c3d4e5f";

function initRecord(overrides: Record<string, unknown> = {}) {
  return {
    type: "system",
    subtype: "init",
    session_id: SESSION_ID,
    model: "claude-sonnet-4-5",
    permissionMode: "default",
    tools: ["Bash", "Read"],
    capabilities: ["interrupt_receipt_v1", "msg_lifecycle_v1"],
    ...overrides,
  };
}

// The reducer requires the state the caller threads; these cases start fresh
// unless they are deliberately continuing one.
function normalize(
  record: unknown,
  state: ClaudeNormalizerState = createClaudeNormalizerState(),
  dialogs: { permission: boolean; question: boolean } = {
    permission: false,
    question: false,
  },
) {
  return normalizeClaudeRecord(record, state, dialogs);
}

function afterInit(): ClaudeNormalizerState {
  return normalize(initRecord()).state;
}

describe("permissionAsk", () => {
  it("declines a command that carries a credential instead of failing the run", () => {
    // Runtime-assembled: this fixture must not be a secret-shaped literal.
    const token = ["normalisedialog", "AbCdEfGhIjKlMnOp"].join("-");
    const ask = permissionAsk(
      {
        tool_name: "Bash",
        input: {
          command: `curl -H "Authorization: Bearer ${token}" https://example.invalid`,
        },
        tool_use_id: "toolu_1",
      },
      "req_secret",
    );

    if (ask.type !== "unreadable")
      throw new Error("expected an unreadable ask");
    // The reason is what reaches the child, so it names the problem without
    // repeating the value: the model can retry without it.
    expect(ask.message).toContain("credential value");
    expect(ask.message).not.toContain(token);
  });

  it("still surfaces an ask whose input carries no credential", () => {
    const ask = permissionAsk(
      {
        tool_name: "Bash",
        input: { command: "ls" },
        tool_use_id: "toolu_2",
      },
      "req_plain",
    );

    expect(ask.type).toBe("approval");
    if (ask.type === "unreadable") throw new Error("expected an approval ask");
    // The input is echoed so an allow can carry it back unchanged.
    expect(ask.input).toEqual({ command: "ls" });
    expect(runProviderOutputSchema.safeParse(ask.output).success).toBe(true);
  });
});

describe("Claude stream-json normalization", () => {
  it("yields session identity from init and keeps capabilities diagnostic", () => {
    const result = normalize(initRecord());

    expect(result.outputs).toEqual([
      { type: "session", payload: { session_id: SESSION_ID } },
    ]);
    expect(result.state.init).toEqual({
      sessionId: SESSION_ID,
      model: "claude-sonnet-4-5",
      declaredCapabilities: ["interrupt_receipt_v1", "msg_lifecycle_v1"],
    });
    expect(result.diagnostic).toBeNull();
  });

  it("yields one text output for an assistant delta", () => {
    const result = normalize(
      {
        type: "stream_event",
        session_id: SESSION_ID,
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text: "Hello" },
        },
      },
      afterInit(),
    );

    expect(result.outputs).toEqual([
      { type: "assistant.message.delta", payload: { text: "Hello" } },
    ]);
  });

  it("yields a completed message for an assistant text block", () => {
    const result = normalize(
      {
        type: "assistant",
        session_id: SESSION_ID,
        message: {
          id: "msg_01",
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
        },
      },
      afterInit(),
    );

    expect(result.outputs).toEqual([
      { type: "assistant.message.completed", payload: { text: "Done." } },
    ]);
  });

  it("correlates a tool use and its result on the provider tool-call id", () => {
    const started = normalize(
      {
        type: "assistant",
        session_id: SESSION_ID,
        message: {
          id: "msg_02",
          role: "assistant",
          stop_reason: "tool_use",
          content: [
            {
              type: "tool_use",
              id: "toolu_01AbCdEf",
              name: "Bash",
              input: { command: "ls" },
            },
          ],
        },
      },
      afterInit(),
    );
    const finished = normalize(
      {
        type: "user",
        session_id: SESSION_ID,
        message: {
          role: "user",
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_01AbCdEf",
              content: "README.md",
              is_error: false,
            },
          ],
        },
      },
      started.state,
    );

    expect(started.outputs).toEqual([
      {
        type: "tool.started",
        payload: { tool_name: "Bash", tool_call_id: "toolu_01AbCdEf" },
      },
    ]);
    expect(finished.outputs).toEqual([
      {
        type: "tool.finished",
        payload: { tool_name: "Bash", tool_call_id: "toolu_01AbCdEf" },
      },
    ]);
  });

  it("maps assistant usage onto the recorded token names", () => {
    const result = normalize(
      {
        type: "assistant",
        session_id: SESSION_ID,
        message: {
          id: "msg_03",
          role: "assistant",
          content: [],
          usage: {
            input_tokens: 4,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 76651,
            output_tokens: 601,
          },
        },
      },
      afterInit(),
    );

    expect(result.outputs).toEqual([
      {
        type: "usage.recorded",
        payload: {
          turn: 1,
          usage: {
            input_tokens: 4,
            output_tokens: 601,
            cache_read_tokens: 76651,
            cache_write_tokens: 0,
            total_tokens: 77256,
          },
        },
      },
    ]);
  });

  it("classifies the refused-run shape as failed, not completed", () => {
    const result = normalize(
      {
        type: "result",
        subtype: "success",
        is_error: true,
        terminal_reason: "refusal",
        session_id: SESSION_ID,
        num_turns: 0,
        result: "I can't help with that.",
        usage: { input_tokens: 0, output_tokens: 0 },
      },
      afterInit(),
    );

    expect(result.outputs).toEqual([]);
    expect(result.terminal).toMatchObject({
      outcome: "failed",
      refusal: true,
      isError: true,
      subtype: "success",
      terminalReason: "refusal",
      summary: null,
    });
  });

  it("discards a duplicate init after the first", () => {
    const first = normalize(initRecord());
    const duplicate = normalize(initRecord(), first.state);

    expect(duplicate.outputs).toEqual([]);
    expect(duplicate.diagnostic).toBe("duplicate_init");
    expect(duplicate.state.init?.sessionId).toBe(SESSION_ID);
  });

  it("discards a post-terminal record", () => {
    const settled = normalize(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        terminal_reason: "completed",
        session_id: SESSION_ID,
        result: "All done.",
        usage: { output_tokens: 12 },
      },
      afterInit(),
    );
    const late = normalize(
      {
        type: "stream_event",
        session_id: SESSION_ID,
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "late" },
        },
      },
      settled.state,
    );

    expect(late.outputs).toEqual([]);
    expect(late.diagnostic).toBe("post_terminal_record");
    expect(settled.terminal?.outcome).toBe("completed");
  });

  it("yields nothing for a malformed record", () => {
    const result = normalize(
      { type: "assistant", message: "not-an-object" },
      afterInit(),
    );

    expect(result.outputs).toEqual([]);
    expect(result.diagnostic).toBe("malformed_record");
  });

  it("bounds an oversized line instead of parsing or passing it through", () => {
    const result = normalizeClaudeLine(
      "x".repeat(CLAUDE_LINE_LIMIT_BYTES + 1),
      createClaudeNormalizerState(),
    );

    expect(result.outputs).toEqual([]);
    expect(result.diagnostic).toBe("line_too_large");
  });

  it("settles a successful result as completion with usage", () => {
    const result = normalize(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        terminal_reason: "completed",
        session_id: SESSION_ID,
        num_turns: 2,
        result: "All done.",
        usage: { output_tokens: 12 },
      },
      afterInit(),
    );

    expect(result.outputs).toEqual([
      {
        type: "usage.recorded",
        payload: { turn: 1, usage: { output_tokens: 12, total_tokens: 12 } },
      },
      { type: "completion", payload: { summary: "All done." } },
    ]);
    expect(result.terminal).toMatchObject({
      outcome: "completed",
      refusal: false,
      numTurns: 2,
    });
  });

  it("classifies an aborted stream as aborted without completion", () => {
    const result = normalize(
      {
        type: "result",
        subtype: "error_during_execution",
        is_error: true,
        terminal_reason: "aborted_streaming",
        session_id: SESSION_ID,
        usage: { input_tokens: 4, output_tokens: 10 },
      },
      afterInit(),
    );

    expect(result.outputs.some((output) => output.type === "completion")).toBe(
      false,
    );
    expect(result.terminal).toMatchObject({
      outcome: "aborted",
      refusal: false,
      terminalReason: "aborted_streaming",
    });
  });

  it("marks a control response matched to its request id", () => {
    const requested = normalize(
      {
        type: "control_request",
        request_id: "probe-int-1",
        request: { subtype: "interrupt" },
      },
      afterInit(),
    );
    const responded = normalize(
      {
        type: "control_response",
        response: { subtype: "success", request_id: "probe-int-1" },
      },
      requested.state,
    );

    expect(requested.outputs).toEqual([
      {
        type: "progress",
        payload: {
          code: "claude.control_request",
          request_id: "probe-int-1",
          subtype: "interrupt",
        },
      },
    ]);
    expect(responded.outputs).toEqual([
      {
        type: "progress",
        payload: {
          code: "claude.control_response",
          request_id: "probe-int-1",
          matched: true,
          subtype: "success",
        },
      },
    ]);
  });

  it("discards an init that carries no session id", () => {
    const result = normalize({
      type: "system",
      subtype: "init",
      model: "claude-sonnet-4-5",
      capabilities: [],
    });

    expect(result.outputs).toEqual([]);
    expect(result.diagnostic).toBe("missing_session_id");
    expect(result.state.init).toBeNull();
  });

  it("discards an unrecognised record with a bounded reason", () => {
    const result = normalize(
      { type: "system", subtype: "hook_started", session_id: SESSION_ID },
      afterInit(),
    );

    expect(result.outputs).toEqual([]);
    expect(result.diagnostic).toBe("unrecognised_record");
  });
  it("emits only outputs the contract accepts on the boundary", () => {
    // The normalizer is typed against `RunProviderOutput`, but types do not run.
    // Parse every shape it can emit through the same schema the engine applies
    // before persisting, so a payload that drifts fails here and not at append.
    // The state starts fresh: an init on a state that already holds one is a
    // duplicate and correctly emits nothing, which would make this loop vacuous.
    const records: readonly unknown[] = [
      initRecord(),
      {
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "text_delta", text: "Hello" },
        },
      },
      {
        type: "stream_event",
        event: {
          type: "message_delta",
          usage: { input_tokens: 4, output_tokens: 2 },
        },
      },
      {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "Answer" },
            { type: "tool_use", id: "toolu_1", name: "Bash" },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      },
      {
        type: "user",
        message: {
          content: [
            { type: "tool_result", tool_use_id: "toolu_1", is_error: true },
            { type: "tool_result", tool_use_id: "toolu_unknown" },
          ],
        },
      },
      {
        type: "control_request",
        request_id: "req_1",
        request: { subtype: "can_use_tool" },
      },
      {
        type: "control_response",
        response: { subtype: "success", request_id: "req_1" },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: SESSION_ID,
        result: "done",
        // Two near-maximum doubles: the sum overflows to Infinity unless the
        // total is clamped, and the payload schema rejects a non-finite number.
        usage: {
          input_tokens: Number.MAX_VALUE,
          output_tokens: Number.MAX_VALUE,
        },
      },
    ];

    let state = createClaudeNormalizerState();
    let emitted = 0;
    for (const record of records) {
      const result = normalize(record, state);
      state = result.state;
      for (const output of result.outputs) {
        emitted += 1;
        expect(runProviderOutputSchema.safeParse(output).success).toBe(true);
      }
    }
    // Every record above produces at least one output; a handler that regressed
    // to emitting nothing would otherwise keep this test green.
    expect(emitted).toBeGreaterThanOrEqual(records.length);
  });

  it("marks a shortened message so a reader can tell it was cut", () => {
    const result = normalize(
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "x".repeat(40_000) }] },
      },
      afterInit(),
    );

    expect(result.outputs.map((output) => output.type)).toEqual([
      "progress",
      "assistant.message.completed",
    ]);
    expect(result.outputs[0]).toMatchObject({
      payload: { code: "claude.text_truncated" },
    });
  });

  it("settles a result whose session id does not match as a failure", () => {
    // Discarding it left no terminal fact at all, so the run depended on the
    // process adapter noticing an exit while later frames were still accepted.
    const result = normalize(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: "9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d",
      },
      afterInit(),
    );

    expect(result.terminal).toMatchObject({
      outcome: "failed",
      terminalReason: "claude.session_mismatch",
    });
    expect(result.outputs).toEqual([]);
  });

  it("tells the reader which tools were still open when the stream ended", () => {
    let state = normalize(
      {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id: "toolu_open", name: "Bash" }],
        },
      },
      afterInit(),
    ).state;

    const result = normalize(
      {
        type: "result",
        subtype: "error",
        is_error: true,
        session_id: SESSION_ID,
      },
      state,
    );
    state = result.state;

    expect(result.outputs).toContainEqual({
      type: "progress",
      payload: {
        code: "claude.tool_abandoned",
        tool_name: "Bash",
        tool_call_id: "toolu_open",
      },
    });
    expect(state.tools.size).toBe(0);
  });
  it("announces a summary that was cut to the payload bound", () => {
    const result = normalize(
      {
        type: "result",
        subtype: "success",
        is_error: false,
        session_id: SESSION_ID,
        result: "x".repeat(9_000),
      },
      afterInit(),
    );

    expect(result.outputs.map((output) => output.type)).toEqual([
      "progress",
      "completion",
    ]);
    expect(result.outputs[0]).toMatchObject({
      payload: { code: "claude.summary_truncated" },
    });
    expect(result.terminal?.summaryTruncated).toBe(true);
  });
  it("reports a permission ask as bounded progress while the capability is unadvertised", () => {
    // The switch and the manifest are one fact: while the adapter says it cannot
    // ask a human, a permission request is activity to display, not an
    // interaction to answer. Emitting one here would put a prompt in front of a
    // human whose answer nothing could deliver.
    const result = normalize(
      {
        type: "control_request",
        request_id: "req_permission",
        request: { subtype: "can_use_tool", tool_name: "Bash" },
      },
      afterInit(),
    );

    expect(result.outputs.map((output) => output.type)).toEqual(["progress"]);
    expect(result.outputs).not.toContainEqual(
      expect.objectContaining({ type: "interaction" }),
    );
  });

  it("reports a permission ask as an approval interaction when the capability is advertised", () => {
    const result = normalize(
      {
        type: "control_request",
        request_id: "req_permission",
        request: {
          subtype: "can_use_tool",
          tool_name: "Bash",
          input: { command: "rm -rf build" },
          description: "Remove the build directory",
          tool_use_id: "toolu_9",
        },
      },
      afterInit(),
      { permission: true, question: true },
    );

    // Every emitted output must parse at the boundary the engine will use, or
    // the run fails on a shape this test would otherwise assume.
    expect(() =>
      result.outputs.forEach((output) => runProviderOutputSchema.parse(output)),
    ).not.toThrow();
    expect(result.outputs).toEqual([
      {
        type: "interaction",
        payload: {
          provider_request_id: "req_permission",
          type: "approval",
          request: {
            title: "Bash needs approval",
            prompt: "Remove the build directory",
            options: [],
            // The arguments travel with the ask, so the human approves the
            // action rather than the provider's sentence about it.
            context: {
              tool_name: "Bash",
              tool_use_id: "toolu_9",
              tool_input: { command: "rm -rf build" },
            },
          },
        },
      },
    ]);
  });

  it("falls back to a stated prompt when the ask carries no description", () => {
    const result = normalize(
      {
        type: "control_request",
        request_id: "req_nodesc",
        request: { subtype: "can_use_tool", tool_name: "Write" },
      },
      afterInit(),
      { permission: true, question: true },
    );

    expect(result.outputs[0]).toMatchObject({
      payload: {
        request: { prompt: "Claude Code asks to use Write." },
      },
    });
  });

  it("reports an AskUserQuestion ask as a question interaction with its options", () => {
    const result = normalize(
      {
        type: "control_request",
        request_id: "req_question",
        request: {
          subtype: "can_use_tool",
          tool_name: "AskUserQuestion",
          input: {
            questions: [
              {
                question: "Which database should the migration target?",
                header: "Database",
                options: [
                  { label: "SQLite", description: "the local file" },
                  { label: "Postgres", description: "the shared server" },
                ],
                multiSelect: false,
              },
            ],
          },
        },
      },
      afterInit(),
      { permission: true, question: true },
    );

    expect(result.outputs).toEqual([
      {
        type: "interaction",
        payload: {
          provider_request_id: "req_question",
          type: "question",
          request: {
            title: "Database",
            prompt: "Which database should the migration target?",
            options: ["SQLite", "Postgres"],
            context: { tool_name: "AskUserQuestion", multi_select: false },
          },
        },
      },
    ]);
  });

  it("removes the ask once its answer arrives, so the next ask finds it", () => {
    // The CLI blocks on one ask at a time, so a stale entry is not harmless: it
    // would make the next ask unanswerable, or answer the wrong one.
    const ask = {
      type: "control_request",
      request_id: "req_first",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: "ls" },
      },
    };
    const asked = normalize(ask, afterInit(), {
      permission: true,
      question: true,
    });
    expect([...asked.state.askInputs.keys()]).toEqual(["req_first"]);

    const answered = normalize(
      {
        type: "control_response",
        response: { subtype: "success", request_id: "req_first" },
      },
      asked.state,
      { permission: true, question: true },
    );
    expect([...answered.state.askInputs.keys()]).toEqual([]);

    // The replay's idempotency belongs to the engine, which keys the row on the
    // request id; the reducer's job is only to stop carrying a settled input.
    const second = normalize(
      { ...ask, request_id: "req_second" },
      answered.state,
      { permission: true, question: true },
    );
    expect([...second.state.askInputs.keys()]).toEqual(["req_second"]);
  });

  it("keeps an unreadable question ask as bounded progress rather than a dialog", () => {
    // An AskUserQuestion with no question text cannot become an interaction the
    // contract would accept, and inventing one would put a prompt in front of a
    // human that answers nothing. No host channel is open, so the CLI's own
    // policy settles it and the reader is told the ask could not be named.
    const result = normalize(
      {
        type: "control_request",
        request_id: "req_unreadable",
        request: {
          subtype: "can_use_tool",
          tool_name: "AskUserQuestion",
          input: { questions: [] },
        },
      },
      afterInit(),
      { permission: false, question: false },
    );

    expect(result.outputs.map((output) => output.type)).toEqual(["progress"]);
    expect(result.outputs[0]).toMatchObject({
      payload: { code: "claude.dialog_unreadable" },
    });
  });

  it("declines an unreadable ask when the host prompt channel is open", () => {
    // With the channel open the CLI waits on every ask, so an ask this reader
    // cannot put in front of a human is declined rather than left pending.
    const result = normalize(
      {
        type: "control_request",
        request_id: "req_unreadable",
        request: {
          subtype: "can_use_tool",
          tool_name: "AskUserQuestion",
          input: { questions: [] },
        },
      },
      afterInit(),
      { permission: true, question: false },
    );

    expect(result.outputs).toEqual([
      {
        type: "progress",
        payload: {
          code: "claude.dialog_declined",
          request_id: "req_unreadable",
        },
      },
    ]);
  });
});
