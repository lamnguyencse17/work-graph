// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Comment, Run, WorkNode } from "@work-graph/contracts";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({
  nodeComments: vi.fn(),
  postComment: vi.fn(),
  nodeQuestions: vi.fn().mockResolvedValue({ questions: [] }),
  askQuestion: vi.fn(),
  startRun: vi.fn(),
}));

vi.mock("../src/lib/api", () => ({
  api: {
    nodeComments: mocks.nodeComments,
    postComment: mocks.postComment,
    nodeQuestions: mocks.nodeQuestions,
    askQuestion: mocks.askQuestion,
  },
  ApiError: class ApiError extends Error {},
}));

const boardMocks = vi.hoisted(() => ({ startRun: vi.fn() }));
let boardValue: {
  graph: { runs: Run[] } | null;
  startRun: typeof boardMocks.startRun;
  subscribe: (listener: (event: unknown) => void) => () => void;
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

import { NodeThreadPanel } from "../src/components/node-thread-panel";

const node = { id: "n_1", kind: "work", title: "Review PROJ-489" } as WorkNode;

/**
 * The composer is controlled by the workspace, so the test holds the draft the
 * way the workspace does: text typed here survives a tab switch because it is
 * never the panel's own state.
 */
function Harness({ initial = "" }: { initial?: string }) {
  const [draft, setDraft] = useState(initial);
  return <NodeThreadPanel node={node} draft={draft} onDraftChange={setDraft} />;
}

function comment(overrides: Partial<Comment> = {}): Comment {
  return {
    id: "cm_1",
    node_id: "n_1",
    author: "human",
    kind: "request",
    body: "File the draft comment beside the review.",
    run_id: null,
    created_at: "2026-12-09T09:00:00.000Z",
    read_by_run_id: null,
    read_by_run_status: null,
    read_at: null,
    ...overrides,
  } as Comment;
}

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 13,
    node_id: "n_1",
    status: "completed",
    ...overrides,
  } as Run;
}

beforeEach(() => {
  boardValue = {
    graph: { runs: [] },
    startRun: boardMocks.startRun,
    subscribe: () => () => undefined,
  };
  mocks.nodeComments.mockResolvedValue({ comments: [] });
  mocks.postComment.mockResolvedValue({ comment: comment() });
  boardMocks.startRun.mockResolvedValue(
    run({ id: ids.runId(14), status: "queued" }),
  );
});

afterEach(() => {
  cleanup();
  mocks.nodeComments.mockReset();
  mocks.postComment.mockReset();
  boardMocks.startRun.mockReset();
});

describe("a card's thread", () => {
  it("says which run read a request and which one is still waiting", async () => {
    mocks.nodeComments.mockResolvedValue({
      comments: [
        comment({
          id: "cm_1",
          body: "File the draft comment.",
          read_by_run_id: 13,
          read_by_run_status: "completed",
          read_at: "2026-12-09T09:05:00.000Z",
        }),
        comment({
          id: "cm_2",
          body: "Leave the .err files out.",
          created_at: "2026-12-09T10:00:00.000Z",
        }),
      ],
    });

    render(<Harness />);

    const answered = await screen.findByText("read by run #13");
    expect(answered).toBeInTheDocument();
    expect(screen.getByText("waiting for the next run")).toBeInTheDocument();
    // Newest first: the request nobody has read is the one a reader looks for.
    const bodies = screen
      .getAllByText(/File the draft comment\.|Leave the \.err files out\./)
      .map((element) => element.textContent);
    expect(bodies).toEqual([
      "Leave the .err files out.",
      "File the draft comment.",
    ]);
  });

  it("says a request was read by a run that never concluded, and keeps it waiting", async () => {
    // A cancelled run compiled the brief and died: the text was carried, nothing
    // was acted on, so the request has to read as still waiting.
    mocks.nodeComments.mockResolvedValue({
      comments: [
        comment({
          id: "cm_9",
          body: "Leave the .err files out.",
          read_by_run_id: 14,
          read_by_run_status: "cancelled",
          read_at: "2026-12-09T09:05:00.000Z",
        }),
      ],
    });

    render(<Harness />);

    const state = await screen.findByText(/read by run #14/);
    expect(state).toHaveTextContent("cancelled");
    expect(state).toHaveTextContent("waits for the next run");
    expect(screen.getByText("Next run receives 1")).toBeInTheDocument();
  });

  it("sends a request and starts the run that will read it", async () => {
    render(<Harness />);
    await screen.findByText(/No requests yet/);

    fireEvent.change(screen.getByLabelText("Ask for a change"), {
      target: { value: "Also file the Jira key in the title." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send and run" }));

    await waitFor(() =>
      expect(mocks.postComment).toHaveBeenCalledWith(
        "n_1",
        "Also file the Jira key in the title.",
      ),
    );
    // Appended first, then run: a run that started before the request existed
    // would never read it.
    expect(mocks.postComment.mock.invocationCallOrder[0]).toBeLessThan(
      boardMocks.startRun.mock.invocationCallOrder[0]!,
    );
    expect(
      await screen.findByText("Sent. Run #14 will read it."),
    ).toBeInTheDocument();
  });

  it("saves the request when a run is already in the way", async () => {
    boardValue = {
      graph: { runs: [run({ id: ids.runId(12), status: "running" })] },
      startRun: boardMocks.startRun,
      subscribe: () => () => undefined,
    };

    render(<Harness />);
    await screen.findByText(/No requests yet/);
    fireEvent.change(screen.getByLabelText("Ask for a change"), {
      target: { value: "One more thing." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Send and run" }));

    // The live run already compiled its brief, so the honest answer is that this
    // waits for the next run, not that it was delivered.
    expect(
      await screen.findByText(
        "Saved. Run #12 is already running, so this waits for the next one.",
      ),
    ).toBeInTheDocument();
    expect(boardMocks.startRun).not.toHaveBeenCalled();
  });

  it("refuses to send an empty request", async () => {
    render(<Harness />);
    await screen.findByText(/No requests yet/);
    expect(screen.getByRole("button", { name: "Send and run" })).toBeDisabled();
  });
});

describe("a run's answer in the thread", () => {
  it("sits beside the request it answered and says which run wrote it", async () => {
    mocks.nodeComments.mockResolvedValue({
      comments: [
        comment({ id: "cm_1" }),
        comment({
          id: "cm_2",
          author: "agent",
          kind: "answer",
          run_id: 17,
          read_by_run_id: null,
          body: "Done: DRAFT-COMMENT-R3.txt is filed beside the review.",
        }),
      ],
    });

    render(<Harness />);

    expect(await screen.findByText("answer from run #17")).toBeInTheDocument();
    expect(
      screen.getByText(
        "Done: DRAFT-COMMENT-R3.txt is filed beside the review.",
      ),
    ).toBeInTheDocument();
    // The request keeps its own state; the answer is not reported as waiting.
    expect(screen.getByText("waiting for the next run")).toBeInTheDocument();
  });

  it("says when the engine ended a run without an answer", async () => {
    mocks.nodeComments.mockResolvedValue({
      comments: [
        comment({ id: "cm_1" }),
        comment({
          id: "cm_2",
          author: "engine",
          kind: "notice",
          run_id: 24,
          body: "Run #24 ended without an answer: Engine restarted. No verdict was produced.",
        }),
      ],
    });

    render(<Harness />);

    expect(
      await screen.findByText("run #24 ended without an answer"),
    ).toBeVisible();
    // Attributed to the engine, so the reader does not take it for the model's words.
    expect(screen.getByText("Engine")).toBeVisible();
  });

  it("counts the requests the next run will receive, not the answers", async () => {
    mocks.nodeComments.mockResolvedValue({
      comments: [
        comment({ id: "cm_1", body: "Tighten the wording." }),
        comment({ id: "cm_2", body: "Keep the R7 notes." }),
        comment({
          id: "cm_3",
          author: "agent",
          kind: "answer",
          run_id: 23,
          body: "Review complete. Decision: changes requested.",
        }),
        comment({
          id: "cm_4",
          author: "engine",
          kind: "notice",
          run_id: 24,
          body: "Run #24 ended without an answer: Engine restarted.",
        }),
      ],
    });

    render(<Harness />);

    // Two human requests are unread; the agent's answer and the engine's notice are
    // not requests, and counting them as "waiting" is what made the badge read 6.
    expect(await screen.findByText("Next run receives 2")).toBeVisible();
  });

  it("shows no badge when every request has been read", async () => {
    mocks.nodeComments.mockResolvedValue({
      comments: [
        comment({
          id: "cm_1",
          read_by_run_id: 23,
          read_by_run_status: "completed",
        }),
        comment({
          id: "cm_2",
          author: "agent",
          kind: "answer",
          run_id: 23,
          body: "Done.",
        }),
      ],
    });

    render(<Harness />);

    await screen.findByText("Done.");
    expect(screen.queryByText(/Next run receives/)).toBeNull();
  });

  it("opens the composer with the request the workspace already holds", async () => {
    mocks.nodeComments.mockResolvedValue({ comments: [] });

    render(
      <Harness
        initial={"> from REVIEW-PROJ-489.txt\n\nDecision: changes requested.\n"}
      />,
    );

    const composer = await screen.findByLabelText("Ask for a change");
    expect(composer).toHaveValue(
      "> from REVIEW-PROJ-489.txt\n\nDecision: changes requested.\n",
    );
    // The quote is a draft: nothing is sent until the person sends it.
    expect(mocks.postComment).not.toHaveBeenCalled();
  });
});
