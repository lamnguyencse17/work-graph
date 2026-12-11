// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { Interaction, Run, WorkNode } from "@work-graph/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ sendRunCommand: vi.fn() }));

vi.mock("../src/lib/api", () => ({
  api: { sendRunCommand: mocks.sendRunCommand },
  ApiError: class ApiError extends Error {},
}));

let boardValue: { graph: { runs: Run[]; interactions: Interaction[] } | null } =
  { graph: null };

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

import { InteractionPanel } from "../src/components/interaction-panel";

beforeEach(() => {
  boardValue = { graph: { runs: [run()], interactions: [dialog()] } };
});

afterEach(() => {
  cleanup();
  mocks.sendRunCommand.mockReset();
});

const node = { id: "n_1", kind: "work", title: "Schema" } as WorkNode;

function run(overrides: Partial<Run> = {}): Run {
  return {
    id: 1,
    node_id: "n_1",
    status: "waiting_input",
    provider_capabilities: { question_prompts: true, permission_prompts: true },
    ...overrides,
  } as Run;
}

function dialog(overrides: Partial<Interaction> = {}): Interaction {
  return {
    id: "i_1_req_1",
    node_id: "n_1",
    run_id: 1,
    type: "question",
    status: "waiting",
    request: {
      title: "Which mode?",
      prompt: "Pick a mode.",
      options: ["fast", "safe"],
      context: {},
    },
    response: null,
    answered_at: null,
    created_at: "2026-11-30T11:00:00.000Z",
    approver_kind: "human",
    approver_run_id: null,
    approver_node_id: null,
    stale_at: null,
    stale_reason: null,
    ...overrides,
  } as Interaction;
}

describe("InteractionPanel", () => {
  it("submits a chosen option through the command endpoint", async () => {
    mocks.sendRunCommand.mockResolvedValue({ command: { id: 1 } });
    render(<InteractionPanel node={node} />);

    expect(screen.getByText("Pick a mode.")).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText("safe"));
    fireEvent.click(screen.getByRole("button", { name: "Send answer" }));

    await waitFor(() => expect(mocks.sendRunCommand).toHaveBeenCalledTimes(1));
    expect(mocks.sendRunCommand).toHaveBeenCalledWith(1, {
      kind: "answer",
      idempotency_key: "answer_i_1_req_1",
      payload: {
        interaction_id: "i_1_req_1",
        response: { answer: "safe", responded_by: "human" },
      },
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Answer sent.");
  });

  it("disables the answer with the provider's own reason", () => {
    boardValue = {
      graph: {
        runs: [run({ provider_capabilities: { question_prompts: false } })],
        interactions: [dialog()],
      },
    };
    render(<InteractionPanel node={node} />);

    expect(
      screen.getByText("This provider does not accept questions."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Send answer" })).toBeDisabled();
  });

  it("warns that answering a finished run's dialog continues it", () => {
    boardValue = {
      graph: {
        runs: [run({ status: "completed" })],
        interactions: [dialog({ status: "expired" })],
      },
    };
    render(<InteractionPanel node={node} />);

    expect(screen.getByRole("note")).toHaveTextContent(
      "Answering continues it as a new attempt",
    );
  });

  it("renders nothing when the node has no dialog to answer", () => {
    boardValue = { graph: { runs: [run()], interactions: [] } };
    render(<InteractionPanel node={node} />);

    expect(screen.queryByLabelText("Waiting dialog")).not.toBeInTheDocument();
  });

  it("shows the tool's arguments so the decision is about the command", () => {
    boardValue = {
      graph: {
        runs: [run()],
        interactions: [
          dialog({
            type: "approval",
            request: {
              title: "Bash needs approval",
              prompt: "List the workspace",
              options: [],
              context: {
                tool_name: "Bash",
                tool_use_id: "toolu_1",
                tool_input: { command: "ls" },
              },
            },
          }),
        ],
      },
    };
    render(<InteractionPanel node={node} />);

    expect(screen.getByText("Bash arguments")).toBeInTheDocument();
    expect(screen.getByText(/"command": "ls"/)).toBeInTheDocument();
  });

  it("approves an ask with the operator's note", async () => {
    mocks.sendRunCommand.mockResolvedValue({ command: { id: 1 } });
    boardValue = {
      graph: {
        runs: [run()],
        interactions: [
          dialog({
            type: "approval",
            request: {
              title: "Bash needs approval",
              prompt: "List the workspace",
              options: [],
              context: { tool_name: "Bash", tool_input: { command: "ls" } },
            },
          }),
        ],
      },
    };
    render(<InteractionPanel node={node} />);

    fireEvent.change(screen.getByLabelText("Note (optional)"), {
      target: { value: "expected" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    await waitFor(() => expect(mocks.sendRunCommand).toHaveBeenCalledTimes(1));
    expect(mocks.sendRunCommand).toHaveBeenCalledWith(1, {
      kind: "answer",
      idempotency_key: "answer_i_1_req_1",
      payload: {
        interaction_id: "i_1_req_1",
        response: {
          approved: true,
          note: "expected",
          responded_by: "human",
        },
      },
    });
  });

  it("refuses an ask and carries the reason as the note", async () => {
    mocks.sendRunCommand.mockResolvedValue({ command: { id: 1 } });
    boardValue = {
      graph: {
        runs: [run()],
        interactions: [
          dialog({
            type: "approval",
            request: {
              title: "Bash needs approval",
              prompt: "List the workspace",
              options: [],
              context: { tool_name: "Bash", tool_input: { command: "ls" } },
            },
          }),
        ],
      },
    };
    render(<InteractionPanel node={node} />);

    fireEvent.change(screen.getByLabelText("Note (optional)"), {
      target: { value: "not this workspace" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Refuse" }));

    await waitFor(() => expect(mocks.sendRunCommand).toHaveBeenCalledTimes(1));
    expect(mocks.sendRunCommand).toHaveBeenCalledWith(1, {
      kind: "answer",
      idempotency_key: "answer_i_1_req_1",
      payload: {
        interaction_id: "i_1_req_1",
        response: {
          approved: false,
          note: "not this workspace",
          responded_by: "human",
        },
      },
    });
  });
});
