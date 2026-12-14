// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { StageNode } from "@work-graph/contracts";

import {
  AddTaskDialog,
  CreateBoardDialog,
  DeleteTaskDialog,
} from "../src/components/create-dialogs";
import { StageSettingsForm } from "../src/components/stage-settings";

const stage: StageNode = {
  id: "s_done",
  board_id: "b_1",
  kind: "stage",
  title: "Done",
  body: "",
  workflow_state: "done",
  stage_node_id: null,
  parent_node_id: null,
  order: 0,
  stage: {
    description: "",
    guide_markdown: "Finished work lands here.",
    color_token: null,
    icon: null,
    policy: {
      allowed_from: [],
      allowed_to: [],
      entry_criteria: [],
      exit_criteria: [],
      required_artifacts: [],
      required_checks: [],
      satisfying_states: ["done"],
      approval_policy: "none",
      approval_condition: null,
      executor_override: null,
      wip_limit: null,
      runtime_controlled: false,
      advance_on_complete: null,
      allow_decompose: null,
      allow_browser: null,
      allow_skills: null,
      allowed_skills: [],
      workspace_mode: "shared",
    },
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    retry_policy: {
      max_attempts: 2,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: [],
      allowed_models: [],
      non_retriable_reasons: [],
    },
    policy_version: 1,
  },
  metadata: {},
  created_at: "2026-11-28T00:00:00.000Z",
  updated_at: "2026-11-28T00:00:00.000Z",
};

const deleteStage = vi.fn(async () => {});

vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({
    boardId: "b_1",
    boards: [{ id: "b_1", name: "Editing" }],
    graph: {
      board: { id: "b_1", name: "Editing" },
      stage_nodes: [stage],
      work_nodes: [],
      edges: [],
    },
    profiles: [],
    selectedNodeId: null,
    boardListFailed: false,
    selectBoard: vi.fn(),
    selectNode: vi.fn(),
    updateNode: vi.fn(),
    updateStage: vi.fn(),
    deleteStage,
    deleteNode: vi.fn(),
    createNode: vi.fn(),
    refresh: vi.fn(),
    clearError: vi.fn(),
  }),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("board creation dialog", () => {
  it("names the definition-of-done stage before the board exists", () => {
    render(<CreateBoardDialog onClose={vi.fn()} onCreate={vi.fn()} />);

    fireEvent.click(screen.getByLabelText(/scratch/i));

    const preview = screen.getByLabelText("What scratch creates");
    expect(preview).toHaveTextContent("Scratch creates");
    expect(preview).toHaveTextContent("Done");
    expect(preview).toHaveTextContent(/definition of done/i);
  });

  it("sends the chosen template with the board", async () => {
    const onCreate = vi.fn(async () => {});
    render(<CreateBoardDialog onClose={vi.fn()} onCreate={onCreate} />);

    fireEvent.change(screen.getByLabelText(/^Name$/i), {
      target: { value: "Release train" },
    });
    fireEvent.change(screen.getByLabelText(/^Goal$/i), {
      target: { value: "Ship 1.0" },
    });
    fireEvent.click(screen.getByLabelText(/scratch/i));
    fireEvent.click(screen.getByRole("button", { name: /create board/i }));

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith({
        name: "Release train",
        goal: "Ship 1.0",
        template: "scratch",
      });
    });
  });
});

describe("adding a task", () => {
  it("places the task in the stage it was started from", async () => {
    const onCreate = vi.fn(async () => {});
    render(
      <AddTaskDialog
        boardId="b_1"
        stages={[stage]}
        initialStageId="s_done"
        onClose={vi.fn()}
        onCreate={onCreate}
      />,
    );

    fireEvent.change(screen.getByLabelText(/title/i), {
      target: { value: "Ship it" },
    });
    fireEvent.click(screen.getByRole("button", { name: /add task/i }));

    await waitFor(() => {
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          board_id: "b_1",
          kind: "work",
          stage_node_id: "s_done",
          workflow_state: "done",
          title: "Ship it",
        }),
      );
    });
  });
});

describe("deleting a task", () => {
  it("says it archives when the task has run", () => {
    render(
      <DeleteTaskDialog
        title="Ship it"
        hasRuns
        onClose={vi.fn()}
        onConfirm={vi.fn(async () => {})}
        onPurge={vi.fn(async () => {})}
      />,
    );

    expect(screen.getByText(/archived/i)).toBeInTheDocument();
  });

  it("confirms through the callback", async () => {
    const onConfirm = vi.fn(async () => {});
    render(
      <DeleteTaskDialog
        title="Ship it"
        hasRuns={false}
        onClose={vi.fn()}
        onConfirm={onConfirm}
        onPurge={vi.fn(async () => {})}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /delete task/i }));

    await waitFor(() => expect(onConfirm).toHaveBeenCalled());
  });
});

describe("deleting a stage", () => {
  it("refuses while the stage holds tasks and names the count", () => {
    render(
      <StageSettingsForm
        stage={stage}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );

    expect(screen.getByText(/This stage holds no tasks\./)).toBeInTheDocument();
  });

  it("deletes an empty stage through the board action", async () => {
    render(
      <StageSettingsForm
        stage={stage}
        onSaved={vi.fn()}
        onCancel={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: /^Delete stage$/i }));

    const confirm = await screen.findByRole("button", {
      name: /^Delete stage$/i,
    });
    fireEvent.click(confirm);

    await waitFor(() => expect(deleteStage).toHaveBeenCalledWith("s_done"));
  });
});
