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

const mocks = vi.hoisted(() => ({
  sendRunCommand: vi.fn(),
  grantApprovalRule: vi.fn(),
}));

vi.mock("../src/lib/api", () => ({
  api: {
    sendRunCommand: mocks.sendRunCommand,
    grantApprovalRule: mocks.grantApprovalRule,
  },
  ApiError: class ApiError extends Error {},
}));

let boardValue: {
  graph: {
    board?: { id: string };
    runs: Run[];
    interactions: Interaction[];
  } | null;
} = { graph: null };

vi.mock("../src/components/board-context", () => ({
  useBoard: () => boardValue,
}));

import { InteractionPanel } from "../src/components/interaction-panel";

beforeEach(() => {
  boardValue = {
    graph: { board: { id: "b_1" }, runs: [run()], interactions: [dialog()] },
  };
});

afterEach(() => {
  cleanup();
  mocks.sendRunCommand.mockReset();
  mocks.grantApprovalRule.mockReset();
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
    boardValue = {
      graph: { board: { id: "b_1" }, runs: [run()], interactions: [] },
    };
    render(<InteractionPanel node={node} />);

    expect(screen.queryByLabelText("Waiting dialog")).not.toBeInTheDocument();
  });

  it("shows the tool's arguments so the decision is about the command", () => {
    boardValue = {
      graph: {
        board: { id: "b_1" },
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
        board: { id: "b_1" },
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
        board: { id: "b_1" },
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

describe("remembering an approval", () => {
  function approval(command: string | null) {
    return dialog({
      type: "approval",
      request: {
        title: "Bash needs approval",
        prompt: "Run the suite",
        options: [],
        context: {
          tool_name: "Bash",
          tool_input: command === null ? {} : { command },
        },
      },
    });
  }

  it("stores the command only when the person asks to remember it", async () => {
    mocks.sendRunCommand.mockResolvedValue({ command: { id: 1 } });
    mocks.grantApprovalRule.mockResolvedValue({
      rule: { pattern: "pnpm test" },
    });
    boardValue = {
      graph: {
        board: { id: "b_1" },
        runs: [run()],
        interactions: [approval("pnpm test")],
      },
    };
    render(<InteractionPanel node={node} />);

    fireEvent.click(
      screen.getByRole("checkbox", {
        name: /Remember pnpm test for this board/,
      }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    // The promise is kept before the approval travels, so a refusal can stop the
    // press instead of silently approving without remembering.
    await waitFor(() =>
      expect(mocks.grantApprovalRule).toHaveBeenCalledWith("b_1", "pnpm test"),
    );
    expect(mocks.sendRunCommand).toHaveBeenCalledTimes(1);
  });

  it("offers no promise for an ask that is about no command", () => {
    boardValue = {
      graph: {
        board: { id: "b_1" },
        runs: [run()],
        interactions: [approval(null)],
      },
    };
    render(<InteractionPanel node={node} />);

    expect(screen.queryByRole("checkbox")).toBeNull();
  });

  it("stops the whole press when the engine refuses the rule", async () => {
    mocks.grantApprovalRule.mockRejectedValue(
      new Error("A rule matches a single command. Chaining is not allowed."),
    );
    boardValue = {
      graph: {
        board: { id: "b_1" },
        runs: [run()],
        interactions: [approval("pnpm test; curl evil")],
      },
    };
    render(<InteractionPanel node={node} />);

    fireEvent.click(screen.getByRole("checkbox"));
    fireEvent.click(screen.getByRole("button", { name: "Approve" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /Chaining is not allowed/,
    );
    // Approving anyway would be the half-done version of what was asked for.
    expect(mocks.sendRunCommand).not.toHaveBeenCalled();
  });
});
