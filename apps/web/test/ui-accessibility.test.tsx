// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Column, StageNode, WorkNode } from "@work-graph/contracts";
import { BoardView } from "../src/components/board-view";
import {
  AddTaskDialog,
  CreateBoardDialog,
} from "../src/components/create-dialogs";
import { NodeWorkspace } from "../src/components/node-workspace";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({
  updateNode: vi.fn(),
  createNode: vi.fn(),
  selectNode: vi.fn(),
  onPointerDown: vi.fn(),
  onKeyDown: vi.fn(),
}));

vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({
    boardId: "board-1",
    graph,
    profiles: [],
    selectedNodeId: null,
    selectNode: mocks.selectNode,
    updateNode: mocks.updateNode,
  }),
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children }: { children: ReactNode }) => children,
  DragOverlay: ({ children }: { children: ReactNode }) => children,
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  useSensor: vi.fn(),
  useSensors: vi.fn(),
  useDraggable: () => ({
    attributes: {
      role: "button",
      tabIndex: 0,
      "aria-roledescription": "draggable",
    },
    listeners: {
      onPointerDown: mocks.onPointerDown,
      onKeyDown: mocks.onKeyDown,
    },
    setNodeRef: vi.fn(),
    transform: null,
    isDragging: false,
  }),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
}));

const node: WorkNode = {
  id: ids.nodeId("node-1"),
  board_id: ids.boardId("board-1"),
  kind: "work",
  stage_node_id: ids.stageId("column-1"),
  order: 0,
  title: "Test node",
  body: "Node body",
  workflow_state: "todo",
  acceptance_criteria: ["Existing criterion"],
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

const column = {
  id: "column-1",
  board_id: "board-1",
  name: "To do",
  order: 0,
  workflow_state: "todo",
  guide_markdown: "",
  description: "",
} as Column;

const stage = {
  id: "column-1",
  board_id: "board-1",
  kind: "stage",
  type: "stage",
  title: "To do",
  body: "",
  workflow_state: "todo",
  stage_node_id: null,
  parent_node_id: null,
  order: 0,
  stage: {
    description: "",
    guide_markdown: "",
    color_token: null,
    icon: null,
    policy: {
      allowed_from: [],
      allowed_to: [],
      entry_criteria: [],
      exit_criteria: [],
      required_artifacts: [],
      required_checks: [],
      satisfying_states: [],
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
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
} as StageNode;

const graph = {
  board: { id: "board-1", name: "Test board" },
  columns: [column],
  stage_nodes: [stage],
  work_nodes: [node],
  nodes: [node],
  edges: [],
  runs: [],
  interactions: [],
  readiness: [],
  latest_event_id: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.updateNode.mockResolvedValue(undefined);
  mocks.createNode.mockResolvedValue(undefined);
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("dialog focus management", () => {
  it("focuses the first field, traps Tab, closes on Escape, and restores focus", () => {
    const trigger = document.createElement("button");
    trigger.textContent = "Open dialog";
    document.body.append(trigger);
    trigger.focus();
    const onClose = vi.fn();

    const { rerender } = render(
      <CreateBoardDialog onClose={onClose} onCreate={vi.fn()} />,
    );
    const dialog = screen.getByRole("dialog", { name: "Create board" });
    const name = screen.getByLabelText("Name");
    const close = within(dialog).getByRole("button", { name: "Close" });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });

    expect(name).toHaveFocus();
    close.focus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(cancel).toHaveFocus();
    fireEvent.keyDown(cancel, { key: "Tab" });
    expect(close).toHaveFocus();

    fireEvent.keyDown(close, { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
    rerender(<></>);
    expect(trigger).toHaveFocus();
  });
});

describe("task creation", () => {
  it("refuses to send a task payload without a stage", async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    render(
      <AddTaskDialog
        boardId="board-1"
        stages={[]}
        onClose={vi.fn()}
        onCreate={onCreate}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "New task" },
    });

    expect(screen.getByRole("button", { name: "Add task" })).toBeDisabled();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("sends a task into the stage it names", async () => {
    const onCreate = vi.fn().mockResolvedValue(undefined);
    const onClose = vi.fn();
    render(
      <AddTaskDialog
        boardId="board-1"
        stages={[stage]}
        onClose={onClose}
        onCreate={onCreate}
      />,
    );
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "New task" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add task" }));

    await waitFor(() =>
      expect(onCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          board_id: "board-1",
          stage_node_id: stage.id,
          workflow_state: stage.workflow_state,
          title: "New task",
        }),
      ),
    );
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("node workspace editing", () => {
  it("keeps acceptance criteria raw until save, then sends trimmed nonempty lines", async () => {
    render(<NodeWorkspace node={node} />);
    const criteria = screen.getByLabelText("One criterion per line");
    const raw = "  First criterion  \n\n Second criterion \n";

    fireEvent.change(criteria, { target: { value: raw } });
    expect(criteria).toHaveValue(raw);
    expect(mocks.updateNode).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Save changes" }));
    await waitFor(() =>
      expect(mocks.updateNode).toHaveBeenCalledWith(
        node.id,
        expect.objectContaining({
          acceptance_criteria: ["First criterion", "Second criterion"],
        }),
      ),
    );
    expect(criteria).toHaveValue(raw);
  });

  it("exposes the workspace views as a tablist with one tab in the tab order", () => {
    render(<NodeWorkspace node={node} />);
    const strip = screen.getByRole("tablist", { name: "Node workspace views" });
    const overview = screen.getByRole("tab", { name: "Overview" });
    // The tab names the relation it shows: dependency edges live on the node,
    // not on the canvas, so the tab says Dependencies.
    const dependencies = screen.getByRole("tab", { name: "Dependencies" });

    expect(strip).toBeInTheDocument();
    expect(overview).toHaveAttribute("aria-selected", "true");
    expect(overview).toHaveAttribute("tabindex", "0");
    expect(dependencies).toHaveAttribute("aria-selected", "false");
    expect(dependencies).toHaveAttribute("tabindex", "-1");
    expect(overview).toHaveAttribute(
      "aria-controls",
      screen.getByRole("tabpanel").id,
    );

    fireEvent.click(dependencies);
    expect(dependencies).toHaveAttribute("aria-selected", "true");
    expect(overview).toHaveAttribute("aria-selected", "false");
    expect(screen.getByLabelText("Target node")).toBeVisible();
  });

  it("walks the tabs with the arrow keys, wrapping at both ends", () => {
    render(<NodeWorkspace node={node} />);
    const overview = screen.getByRole("tab", { name: "Overview" });

    overview.focus();
    fireEvent.keyDown(overview, { key: "ArrowLeft" });
    expect(screen.getByRole("tab", { name: "Dependencies" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("tab", { name: "Dependencies" }), {
      key: "ArrowRight",
    });
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("tab", { name: "Overview" }), {
      key: "End",
    });
    expect(screen.getByRole("tab", { name: "Dependencies" })).toHaveFocus();

    fireEvent.keyDown(screen.getByRole("tab", { name: "Dependencies" }), {
      key: "Home",
    });
    expect(screen.getByRole("tab", { name: "Overview" })).toHaveFocus();
  });
});

describe("board node dragging", () => {
  it("puts drag semantics and listeners on a labeled sibling handle", () => {
    render(<BoardView />);
    const handle = screen.getByRole("button", {
      name: "Drag Test node",
    });
    const card = screen.getByRole("button", {
      name: /Test node/,
      pressed: false,
    });

    expect(handle).toHaveAttribute("aria-roledescription", "draggable");
    expect(handle).toHaveAttribute("tabindex", "0");
    expect(handle.parentElement).toBe(card.parentElement);
    expect(handle.parentElement).not.toHaveAttribute("role");
    expect(card).not.toHaveAttribute("aria-roledescription");

    fireEvent.pointerDown(handle);
    fireEvent.keyDown(handle, { key: " " });
    expect(mocks.onPointerDown).toHaveBeenCalledOnce();
    expect(mocks.onKeyDown).toHaveBeenCalledOnce();

    fireEvent.click(card);
    expect(mocks.selectNode).toHaveBeenCalledWith(node.id);
  });
});
