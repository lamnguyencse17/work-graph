// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Event, Run, WorkNode } from "@work-graph/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({ sendRunCommand: vi.fn() }));

vi.mock("../src/lib/api", () => ({
  api: { sendRunCommand: mocks.sendRunCommand },
}));

let boardValue: {
  boardId: string;
  graph: { runs: Run[] } | null;
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({ ...boardValue, refresh: async () => {} }),
}));

import {
  RunConsole,
  type StreamSubscriber,
} from "../src/components/run-console";

afterEach(() => {
  cleanup();
  mocks.sendRunCommand.mockReset();
});

const node = { id: "n_1", kind: "work", title: "Schema" } as WorkNode;

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 7,
    node_id: "n_1",
    status: "running",
    attempt: 1,
    retryability: "not_applicable",
    retry_reason: null,
    retry_actions: [],
    retry_of_run_id: null,
    lease_expires_at: null,
    ended_at: null,
    usage: {},
    provider_capabilities: { mid_run_input: true },
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    ...overrides,
  } as Run;
}

function event(
  overrides: Omit<Partial<Event>, "id" | "type"> & {
    id: number;
    type: Event["type"];
  },
): Event {
  return {
    board_id: "b_1",
    node_id: "n_1",
    run_id: 7,
    actor_type: "engine",
    actor_id: "engine",
    payload: {},
    // A fixture pinned to a past date would read as stalled against the real
    // clock, which is the behaviour under test elsewhere.
    created_at: new Date().toISOString(),
    ...overrides,
  } as Event;
}

function stream(batches: Event[][]): StreamSubscriber {
  return (_boardId, onEvent) => {
    for (const batch of batches) for (const item of batch) onEvent(item);
    return () => {};
  };
}

describe("RunConsole", () => {
  it("stops following the tail once the reader scrolls back, and offers the way back", () => {
    // Reading back through a live log is the one case where following the tail
    // destroys what the reader was doing: the line they were on slides away, and
    // the next event they were not looking at drags them off it again.
    let emit: (item: Event) => void = () => {};
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={(_boardId, onEvent) => {
          emit = onEvent;
          return () => {};
        }}
      />,
    );

    act(() =>
      emit(
        event({
          id: 1,
          type: "assistant.message.delta",
          payload: { text: "one" },
        }),
      ),
    );
    const log = screen.getByRole("list", { name: "Run events" });
    Object.defineProperty(log, "scrollHeight", {
      value: 1_000,
      configurable: true,
    });
    Object.defineProperty(log, "clientHeight", {
      value: 200,
      configurable: true,
    });
    log.scrollTop = 100;
    fireEvent.scroll(log);

    const jump = screen.getByRole("button", { name: "Jump to latest" });
    expect(jump).toBeInTheDocument();

    // An event arriving now must leave the reader where they are.
    act(() =>
      emit(
        event({
          id: 2,
          type: "assistant.message.delta",
          payload: { text: "two" },
        }),
      ),
    );
    expect(log.scrollTop).toBe(100);

    fireEvent.click(jump);
    expect(
      screen.queryByRole("button", { name: "Jump to latest" }),
    ).not.toBeInTheDocument();
  });

  it("keeps following the tail while the reader is at the bottom", () => {
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [
            event({
              id: 1,
              type: "assistant.message.delta",
              payload: { text: "ready" },
            }),
          ],
        ])}
      />,
    );

    const log = screen.getByRole("list", { name: "Run events" });
    Object.defineProperty(log, "scrollHeight", {
      value: 1_000,
      configurable: true,
    });
    Object.defineProperty(log, "clientHeight", {
      value: 200,
      configurable: true,
    });
    log.scrollTop = 800;
    fireEvent.scroll(log);

    expect(
      screen.queryByRole("button", { name: "Jump to latest" }),
    ).not.toBeInTheDocument();
  });

  it("states a live run's silence as a stall instead of only showing its status", () => {
    // The acceptance criterion: a person can tell a stalled run from a working
    // one. The only difference here is the age of the last event.
    const quiet = new Date(Date.now() - 5 * 60_000).toISOString();
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [
            event({
              id: ids.eventId(1),
              type: "run.started",
              created_at: quiet,
            }),
          ],
        ])}
      />,
    );

    expect(screen.getByRole("status")).toHaveTextContent(
      "No event for 5m 00s — this run may be stalled.",
    );
  });

  it("shows a review run's own progress, not only that it was created", () => {
    // A review is a run on the same node. While it executes, the console has to
    // stream it and say it is the review, or the operator waits on a worker run
    // that has already finished.
    boardValue = {
      boardId: "b_1",
      graph: {
        runs: [
          run({ id: ids.runId(7), status: "completed" }),
          run({
            id: ids.runId(8),
            role: "reviewer",
            reviewed_run_id: ids.runId(7),
            status: "running",
          }),
        ],
      },
    };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [
            event({
              id: ids.eventId(1),
              run_id: ids.runId(8),
              type: "run.started",
            }),
            event({
              id: ids.eventId(2),
              run_id: ids.runId(8),
              type: "run.progress",
              payload: { message: "Reading the diff" },
            }),
          ],
        ])}
      />,
    );

    expect(
      screen.getByText("Review · Attempt 1 · running"),
    ).toBeInTheDocument();
    expect(screen.getByText("Reading the diff")).toBeInTheDocument();
  });

  it("renders replayed events once when the live stream repeats them", () => {
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [
            event({ id: ids.eventId(1), type: "run.started" }),
            event({
              id: ids.eventId(2),
              type: "run.progress",
              payload: { message: "Step 1" },
            }),
          ],
          [
            event({
              id: ids.eventId(2),
              type: "run.progress",
              payload: { message: "Step 1" },
            }),
            event({
              id: ids.eventId(3),
              type: "run.progress",
              payload: { message: "Step 2" },
            }),
          ],
        ])}
      />,
    );

    expect(
      screen.getAllByRole("listitem").filter((row) => row.dataset.eventId),
    ).toHaveLength(3);
    expect(screen.getAllByText("Step 1")).toHaveLength(1);
    expect(screen.getAllByText("Step 2")).toHaveLength(1);
  });

  it("reads streamed prose as a sentence and leaves meta events out of it", () => {
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [
            event({
              id: ids.eventId(11),
              type: "assistant.message.delta",
              payload: { text: "Reading the " },
            }),
            event({
              id: ids.eventId(12),
              type: "assistant.message.delta",
              payload: { text: "epic now." },
            }),
            event({
              id: ids.eventId(13),
              type: "tool.started",
              payload: {
                tool_name: "terminal",
                tool_call_id: "call_9",
                detail: "acli jira workitem view PROJ-489 --json",
              },
            }),
          ],
        ])}
      />,
    );

    // Three provider deltas are one paragraph, not three fragments.
    expect(screen.getByText("Reading the epic now.")).toBeVisible();
    // The call's line is one click away, not on every row: a working run makes
    // hundreds of them, and the summary is what the log is scanned by.
    const call = screen.getByText("terminal").closest("details");
    expect(call).not.toBeNull();
    expect(call?.open).toBe(false);
    const line = screen.getByText("acli jira workitem view PROJ-489 --json");
    expect(line).not.toBeVisible();

    fireEvent.click(screen.getByText("terminal"));

    expect(line).toBeVisible();
  });

  it("keeps every attempt reachable, with the newest shown first", () => {
    // A retry exists because the earlier attempt failed; comparing the two is why
    // the engine keeps both, so the console must not drop the older one.
    const older = run({ id: ids.runId(3), attempt: 1, status: "failed" });
    const newer = run({ id: ids.runId(9), attempt: 2, status: "running" });
    boardValue = { boardId: "b_1", graph: { runs: [older, newer] } };
    render(<RunConsole node={node} subscribe={stream([])} />);

    const picker = screen.getByLabelText("Attempt");
    expect(picker).toHaveValue(String(ids.runId(9)));

    fireEvent.change(picker, { target: { value: String(ids.runId(3)) } });

    expect(screen.getByText("Attempt 1 · failed")).toBeInTheDocument();
  });

  it("shows a tool call's arguments and result when they are asked for", () => {
    // A call that behaved unexpectedly is diagnosed from what it was given and what
    // came back; both are in the row already, one click away.
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [
            event({
              id: ids.eventId(1),
              type: "tool.started",
              payload: {
                tool_name: "read_file",
                tool_call_id: "call_1",
                detail: "a.ts",
                args: { path: "a.ts" },
              },
            }),
            event({
              id: ids.eventId(2),
              type: "tool.finished",
              payload: {
                tool_name: "read_file",
                tool_call_id: "call_1",
                result: "export const a = 1;",
              },
            }),
          ],
        ])}
      />,
    );

    fireEvent.click(screen.getByText("read_file"));

    expect(screen.getByText(/"path": "a\.ts"/)).toBeVisible();
    expect(screen.getByText(/"result": "export const a = 1;"/)).toBeVisible();
  });

  it("says when each row happened", () => {
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [
            event({
              id: ids.eventId(1),
              type: "run.progress",
              payload: { message: "Reading the diff" },
              created_at: new Date("2026-12-14T09:05:07Z").toISOString(),
            }),
          ],
        ])}
      />,
    );

    const row = screen.getByText("Reading the diff").closest("li");
    expect(row?.querySelector(".run-console-at")?.textContent).toMatch(
      /^\d{2}:\d{2}:\d{2}$/,
    );
  });

  it("pairs a tool start with its finish in one row", () => {
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [
            event({
              id: ids.eventId(4),
              type: "tool.started",
              payload: { tool_name: "read_file", tool_call_id: "call_1" },
            }),
            event({
              id: ids.eventId(5),
              type: "tool.finished",
              payload: { tool_name: "read_file", tool_call_id: "call_1" },
            }),
          ],
        ])}
      />,
    );

    expect(screen.getAllByRole("listitem")).toHaveLength(1);
    expect(screen.getByText("read_file")).toBeVisible();
    expect(screen.getByText("done")).toBeVisible();
    // The console names the call, its line, and whether it is still going.
    expect(screen.getByText(/Attempt 1 · running · 1 tool call/)).toBeVisible();
  });

  it("explains why steering is unavailable when the provider lacks mid-run input", () => {
    boardValue = {
      boardId: "b_1",
      graph: {
        runs: [run({ platform: "hermes", provider_capabilities: {} })],
      },
    };
    render(<RunConsole node={node} subscribe={stream([])} />);

    expect(
      screen.getByText(
        "Hermes answers one query per run and cannot take input mid-run. Interrupt stops this attempt and keeps its transcript.",
      ),
    ).toBeVisible();
    expect(screen.getByLabelText("Steer this run")).toBeDisabled();
  });

  it("sends a steer command when the provider accepts mid-run input", async () => {
    mocks.sendRunCommand.mockResolvedValue({ command: { id: 1 }, event_id: 9 });
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(<RunConsole node={node} subscribe={stream([])} />);

    fireEvent.change(screen.getByLabelText("Steer this run"), {
      target: { value: "Prefer SQLite" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() => expect(mocks.sendRunCommand).toHaveBeenCalledTimes(1));
    expect(mocks.sendRunCommand).toHaveBeenCalledWith(
      7,
      expect.objectContaining({
        kind: "steer",
        payload: { message: "Prefer SQLite" },
      }),
    );
  });

  it("presents an accepted steer as awaiting the executor", async () => {
    mocks.sendRunCommand.mockResolvedValue({
      command: { id: 12, state: "accepted" },
      event_id: 9,
    });
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(<RunConsole node={node} subscribe={stream([])} />);

    fireEvent.change(screen.getByLabelText("Steer this run"), {
      target: { value: "Prefer SQLite" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("command #12"),
    );
    expect(screen.getByRole("status")).toHaveTextContent("awaiting executor");
  });

  it("presents a sent interrupt as a cancellation, not as a stored command", async () => {
    // Interrupt is not a durable command: the engine cancels the run and answers
    // `{accepted, cancelled}`. Reading `command.id` off that answer is what broke.
    mocks.sendRunCommand.mockResolvedValue({ accepted: true, cancelled: true });
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(<RunConsole node={node} subscribe={stream([])} />);

    fireEvent.click(screen.getByRole("button", { name: "Interrupt" }));

    await waitFor(() =>
      expect(screen.getByRole("status")).toHaveTextContent("Interrupt sent"),
    );
    expect(screen.getByRole("status")).not.toHaveTextContent("command #");
    expect(screen.getByRole("status")).toHaveTextContent("stopping");
  });

  it("stops offering interrupt once the stream reports completion", () => {
    boardValue = { boardId: "b_1", graph: { runs: [run()] } };
    render(
      <RunConsole
        node={node}
        subscribe={stream([
          [event({ id: ids.eventId(9), type: "run.completed" })],
        ])}
      />,
    );

    expect(screen.getByRole("button", { name: "Interrupt" })).toBeDisabled();
  });

  it("states the reason a failed run stopped, beside its status", () => {
    boardValue = {
      boardId: "b_1",
      graph: {
        runs: [
          run({
            status: "failed",
            retryability: "retriable",
            retry_reason: "Provider exited before the first result.",
          }),
        ],
      },
    };
    render(<RunConsole node={node} subscribe={stream([])} />);

    expect(
      screen.getByText("Stopped: Provider exited before the first result."),
    ).toBeVisible();
  });

  it("shows usage and retry history for the attempt", () => {
    boardValue = {
      boardId: "b_1",
      graph: {
        runs: [
          run({
            attempt: 2,
            retry_of_run_id: ids.runId(5),
            retry_reason: "Retry after timeout.",
            usage: { input_tokens: 1200, output_tokens: 340 },
          }),
        ],
      },
    };
    render(<RunConsole node={node} subscribe={stream([])} />);

    expect(
      screen.getByText("Retry of run #5 · Retry after timeout."),
    ).toBeVisible();
    expect(screen.getByText("input_tokens")).toBeVisible();
    expect(screen.getByText("1200")).toBeVisible();
    expect(screen.getByText("output_tokens")).toBeVisible();
  });
});
