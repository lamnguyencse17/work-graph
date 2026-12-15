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
import type { NodeQuestion, WorkNode } from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({
  nodeQuestions: vi.fn(),
  askQuestion: vi.fn(),
  cancelQuestion: vi.fn(),
  escalateQuestion: vi.fn(),
}));

vi.mock("../src/lib/api", () => ({
  api: {
    nodeQuestions: mocks.nodeQuestions,
    askQuestion: mocks.askQuestion,
    cancelQuestion: mocks.cancelQuestion,
    escalateQuestion: mocks.escalateQuestion,
  },
  ApiError: class ApiError extends Error {},
}));

// The panel folds `question.settled` off the board stream instead of polling, so
// the test pushes the frame the engine would publish.
let pushEvent: (event: unknown) => void = () => undefined;
vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({
    subscribe: (listener: (event: unknown) => void) => {
      pushEvent = listener;
      return () => {
        pushEvent = () => undefined;
      };
    },
  }),
}));

import { NodeQuestionPanel } from "../src/components/node-question-panel";

const node: WorkNode = {
  id: ids.nodeId("n_1"),
  board_id: ids.boardId("b_1"),
  kind: "work",
  stage_node_id: null,
  order: 0,
  title: "Review PROJ-489",
  body: "Review the epic.",
  workflow_state: "todo",
  executor_platform: null,
  executor_profile_id: null,
  model_override: null,
  reviewer_profile_id: null,
  review_required: false,
  allow_decompose_override: null,
  retry_policy: {
    max_attempts: 2,
    auto_retry: false,
    prefer_checkpoint_resume: false,
    requires_human_approval: false,
    allowed_platforms: [],
    allowed_models: [],
    non_retriable_reasons: [],
  },
  workspace_id: null,
  priority: 0,
  acceptance_criteria: [],
  result: null,
  metadata: {},
  parent_node_id: null,
  external_ref: null,
  policy_version: null,
  last_run_id: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  completed_at: null,
};

function question(overrides: Partial<NodeQuestion> = {}): NodeQuestion {
  return {
    id: "q_1",
    node_id: "n_1",
    body: "Does the away rule need a server check?",
    status: "answered",
    answer: "No: it is a client-side rule by viewer role.",
    error: null,
    attachments: [],
    platform: "claude",
    model: "sonnet",
    usage: { input_tokens: 900, output_tokens: 40 },
    created_at: "2026-12-09T09:00:00.000Z",
    answered_at: "2026-12-09T09:00:20.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  mocks.nodeQuestions.mockReset().mockResolvedValue({ questions: [] });
  mocks.askQuestion.mockReset();
  mocks.escalateQuestion.mockReset();
});

afterEach(() => {
  cleanup();
  mocks.nodeQuestions.mockReset();
  mocks.askQuestion.mockReset();
});

describe("asking beside the card", () => {
  it("says plainly what a question can see, and points past it", async () => {
    render(<NodeQuestionPanel node={node} />);

    await screen.findByRole("button", { name: "Ask" });
    expect(
      screen.getByText(/no\s+repository, no history, no network/),
    ).toBeInTheDocument();
  });

  it("takes a question the snapshot could not answer to a run", async () => {
    mocks.nodeQuestions.mockResolvedValue({ questions: [question()] });
    mocks.escalateQuestion.mockResolvedValue({
      run: { id: 52 },
      question: question({ escalated_run_id: 52 }),
    });

    render(<NodeQuestionPanel node={node} />);
    fireEvent.click(
      await screen.findByRole("button", { name: "Answer with a run" }),
    );

    // One call: the engine writes the question into the card's requests and starts
    // the run, so the panel cannot half-hand it over.
    await waitFor(() =>
      expect(mocks.escalateQuestion).toHaveBeenCalledWith("n_1", "q_1"),
    );
    expect(await screen.findByText(/handed to run 52/)).toBeInTheDocument();
    // The confirmation renders from the returned question's `escalated_run_id`, and
    // the button disappears with it, so the same question cannot be handed over
    // twice while its run is reading the request.
    expect(
      screen.queryByRole("button", { name: "Answer with a run" }),
    ).toBeNull();
  });

  it("attaches a dropped screenshot to the question it is asked with", async () => {
    mocks.askQuestion.mockResolvedValue({
      question: question({ status: "queued", answer: null, model: null }),
    });

    render(<NodeQuestionPanel node={node} />);
    await screen.findByRole("button", { name: "Ask" });

    fireEvent.change(screen.getByLabelText("Ask a question"), {
      target: { value: "What is wrong in this screenshot?" },
    });
    const file = new File([new Uint8Array([137, 80, 78, 71])], "bug.png", {
      type: "image/png",
    });
    // A paste and a drop are the same gesture to the panel: the files arrive and
    // the question carries them, so the reader does not retype a path.
    // A native drop, because the file list rides on a property fireEvent does not
    // set: the handler reads `dataTransfer.files`, which is what a real drop has.
    const drop = new Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(drop, "dataTransfer", {
      value: { files: [file], types: ["Files"] },
    });
    screen.getByLabelText("Ask a question").dispatchEvent(drop);

    await screen.findByText("bug.png");
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));

    await waitFor(() => expect(mocks.askQuestion).toHaveBeenCalled());
    const [, body, attachments] = mocks.askQuestion.mock.calls[0]!;
    expect(body).toBe("What is wrong in this screenshot?");
    expect(attachments).toEqual([
      {
        name: "bug.png",
        media_type: "image/png",
        data_base64: expect.any(String),
      },
    ]);
    expect(attachments[0].data_base64.length).toBeGreaterThan(0);
  });

  it("shows the answer with the model that gave it", async () => {
    mocks.nodeQuestions.mockResolvedValue({ questions: [question()] });

    render(<NodeQuestionPanel node={node} />);

    const answer = await screen.findByText(
      "No: it is a client-side rule by viewer role.",
    );
    expect(answer).toBeInTheDocument();
    expect(screen.getByText("answered by sonnet")).toBeInTheDocument();
    expect(screen.getByText("900 in · 40 out")).toBeInTheDocument();
  });

  it("asks, then reads the answer when the stream says it settled", async () => {
    mocks.askQuestion.mockResolvedValue({
      question: question({ status: "queued", answer: null, model: null }),
    });
    mocks.nodeQuestions
      .mockResolvedValueOnce({ questions: [] })
      .mockResolvedValue({ questions: [question()] });

    render(<NodeQuestionPanel node={node} />);
    await screen.findByRole("button", { name: "Ask" });

    fireEvent.change(screen.getByLabelText("Ask a question"), {
      target: { value: "Does the away rule need a server check?" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Ask" }));
    await screen.findByText("asking…");

    // No poll: the frame is what moves the panel, and the row is what it reads.
    act(() => {
      pushEvent({
        type: "question.settled",
        node_id: "n_1",
        payload: { question_id: "q_1", status: "answered" },
      });
    });

    expect(
      await screen.findByText("No: it is a client-side rule by viewer role."),
    ).toBeInTheDocument();
    expect(mocks.askQuestion).toHaveBeenCalledWith(
      "n_1",
      "Does the away rule need a server check?",
      [],
    );
  });

  it("ignores a settled frame for another card", async () => {
    mocks.nodeQuestions.mockResolvedValue({ questions: [] });

    render(<NodeQuestionPanel node={node} />);
    await screen.findByRole("button", { name: "Ask" });
    mocks.nodeQuestions.mockClear();

    act(() => {
      pushEvent({
        type: "question.settled",
        node_id: "n_other",
        payload: { question_id: "q_9", status: "answered" },
      });
    });

    expect(mocks.nodeQuestions).not.toHaveBeenCalled();
  });

  it("reports a question that could not be answered", async () => {
    mocks.nodeQuestions.mockResolvedValue({
      questions: [
        question({
          status: "failed",
          answer: null,
          usage: null,
          error: {
            code: "QUESTION_FAILED",
            message:
              "No executor resolves for this card, so nothing can answer.",
          },
        }),
      ],
    });

    render(<NodeQuestionPanel node={node} />);

    expect(await screen.findByText("not answered")).toBeInTheDocument();
    expect(
      screen.getByText(
        "No executor resolves for this card, so nothing can answer.",
      ),
    ).toBeInTheDocument();
  });

  it("will not ask while an answer is still in flight", async () => {
    mocks.nodeQuestions.mockResolvedValue({
      questions: [
        question({
          status: "running",
          answer: null,
          model: "sonnet",
          usage: null,
        }),
      ],
    });

    render(<NodeQuestionPanel node={node} />);

    await screen.findByText("answering…");
    expect(screen.getByRole("button", { name: "Answering…" })).toBeDisabled();
  });
});

describe("stopping a question", () => {
  it("ends the row and says so, so the card can be asked again", async () => {
    const asking = {
      id: "q_1",
      node_id: "n_1",
      body: "Does the away rule need a server check?",
      status: "running" as const,
      answer: null,
      error: null,
      platform: "hermes" as const,
      model: "model-a",
      usage: null,
      created_at: "2026-12-09T09:00:00.000Z",
      answered_at: null,
    };
    mocks.nodeQuestions.mockResolvedValue({ questions: [asking] });
    mocks.cancelQuestion.mockResolvedValue({
      question: { ...asking, status: "cancelled" as const },
    });

    render(<NodeQuestionPanel node={node} />);

    const stop = await screen.findByRole("button", { name: "Stop" });
    fireEvent.click(stop);

    await waitFor(() =>
      expect(mocks.cancelQuestion).toHaveBeenCalledWith("q_1"),
    );
    expect(await screen.findByText("stopped")).toBeVisible();
    // The composer is out of the answering state the moment the row is settled:
    // the button says Ask again and there is nothing left to stop.
    expect(await screen.findByRole("button", { name: "Ask" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
  });
});
