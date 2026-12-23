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
import type { StageNode, WorkNode } from "@work-graph/contracts";
import type { BoardGraph, BoardSummary } from "../src/lib/types";
import * as ids from "./support/ids";

vi.mock("../src/lib/api", () => ({
  ApiError: class ApiError extends Error {},
  api: {
    listBoards: vi.fn(),
    listProviderProfiles: vi.fn(),
    getGraph: vi.fn(),
    createNode: vi.fn(),
  },
}));

// jsdom has no layout: the canvas measures its own box with a ResizeObserver
// and has its own test file. Here the projection switch only has to change.
vi.mock("../src/components/graph-view", () => ({
  GraphView: () => <div data-testid="graph-view" />,
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children }: { children: ReactNode }) => children,
  DragOverlay: ({ children }: { children: ReactNode }) => children,
  KeyboardSensor: vi.fn(),
  PointerSensor: vi.fn(),
  useSensor: vi.fn(),
  useSensors: vi.fn(),
  useDraggable: () => ({
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    isDragging: false,
  }),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
}));

import { api } from "../src/lib/api";
import { WorkGraphApp } from "../src/components/work-graph-app";

const board: BoardSummary = {
  id: ids.boardId("board-1"),
  name: "Test board",
  goal: "",
  default_executor_profile_id: null,
  default_reviewer_profile_id: null,
  allow_decompose: false,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const interstitial: WorkNode = {
  id: ids.nodeId("n_between"),
  board_id: ids.boardId("board-1"),
  kind: "work",
  title: "Between-stage work",
  body: "Work outside a stage.",
  workflow_state: "interstitial",
  stage_node_id: null,
  parent_node_id: null,
  order: 0,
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
  external_ref: null,
  policy_version: null,
  last_run_id: null,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  completed_at: null,
};

const stage: StageNode = {
  id: "s_todo",
  board_id: "board-1",
  kind: "stage",
  title: "To do",
  body: "",
  workflow_state: "todo",
  stage_node_id: null,
  parent_node_id: null,
  order: 0,
  stage: {
    description: "",
    guide_markdown: "Start work.",
    color_token: null,
    icon: null,
    policy: {
      allowed_from: [],
      allowed_to: ["review"],
      entry_criteria: [],
      exit_criteria: [],
      required_artifacts: [],
      required_checks: [],
      satisfying_states: [],
      approval_policy: "none",
      approval_condition: null,
      executor_override: null,
      wip_limit: 2,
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
    retry_policy: interstitial.retry_policy,
    policy_version: 1,
  },
  metadata: {},
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
};

const graph = {
  board,
  stage_nodes: [stage],
  work_nodes: [interstitial],
  columns: [
    {
      id: stage.id,
      board_id: board.id,
      name: stage.title,
      description: stage.stage.description,
      guide_markdown: stage.stage.guide_markdown,
      order: stage.order,
      color_token: stage.stage.color_token,
      icon: stage.stage.icon,
      workflow_state: stage.workflow_state,
      policy: stage.stage.policy,
      default_executor_profile_id: stage.stage.default_executor_profile_id,
      default_reviewer_profile_id: stage.stage.default_reviewer_profile_id,
      retry_policy: stage.stage.retry_policy,
      policy_version: stage.stage.policy_version,
    },
  ],
  nodes: [],
  edges: [],
  runs: [],
  interactions: [],
  readiness: [],
  latest_event_id: 0,
  readiness_summary: { total: 1, ready: 0, blocked: 1 },
} as BoardGraph;

beforeEach(() => {
  // Every test starts where a person starts: the app's own address, with no
  // board, projection, or task already in the link.
  window.history.replaceState(null, "", "/");
  vi.resetAllMocks();
  vi.mocked(api.listBoards).mockResolvedValue({ boards: [board] });
  vi.mocked(api.listProviderProfiles).mockResolvedValue({ profiles: [] });
  vi.mocked(api.getGraph).mockResolvedValue(graph);
  vi.mocked(api.createNode).mockResolvedValue({
    id: ids.nodeId("n_new"),
  } as never);
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("the toolbar's settings entry point", () => {
  it("carries one Settings button and no separate board-settings control", async () => {
    render(<WorkGraphApp />);

    const settings = await screen.findByRole("button", { name: "Settings" });
    expect(settings).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Board settings" }),
    ).not.toBeInTheDocument();

    fireEvent.click(settings);
    expect(
      await screen.findByRole("tab", { name: "This board" }),
    ).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Executors" })).toBeInTheDocument();
  });
});

describe("the collapsed rail's attention bell", () => {
  it("keeps the attention control in the rail after collapsing it", async () => {
    render(<WorkGraphApp />);

    // The panel is the rail's own copy of the same news; the bell stands in for
    // it once the rail is 64px wide, so it must exist either way.
    expect(
      await screen.findByRole("region", { name: "Attention inbox" }),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Collapse sidebar" }));

    expect(screen.getByRole("button", { name: /^Attention: / })).toBeVisible();
    expect(
      screen.getByLabelText("Workspace rail").closest(".app-shell"),
    ).toHaveClass("rail-collapsed");
  });

  it("restores the rail when the bell is opened", async () => {
    render(<WorkGraphApp />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Collapse sidebar" }),
    );
    fireEvent.click(screen.getByRole("button", { name: /^Attention: / }));

    expect(
      await screen.findByRole("button", { name: "Collapse sidebar" }),
    ).toBeVisible();
    expect(
      screen.getByLabelText("Workspace rail").closest(".app-shell"),
    ).not.toHaveClass("rail-collapsed");
  });
});

describe("node workspace selection", () => {
  it("opens and preserves the workspace after a graph reload", async () => {
    render(<WorkGraphApp />);

    fireEvent.click(
      await screen.findByRole("button", {
        name: /^Between-stage work/,
      }),
    );
    const inspector = screen.getByRole("dialog", {
      name: "Workspace for Between-stage work",
    });
    expect(inspector).toHaveTextContent("Work outside a stage.");
    expect(
      screen.queryByRole("button", { name: /Save changes/ }),
    ).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(api.getGraph).toHaveBeenCalledTimes(2));

    expect(
      screen.getByRole("dialog", {
        name: "Workspace for Between-stage work",
      }),
    ).toBeInTheDocument();
  });

  it("opens a stage workspace and preserves it after a graph reload", async () => {
    render(<WorkGraphApp />);

    fireEvent.click(
      await screen.findByRole("button", { name: "Settings for To do" }),
    );
    expect(
      screen.getByRole("dialog", { name: "Workspace for To do" }),
    ).toHaveTextContent("WIP limit");

    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(api.getGraph).toHaveBeenCalledTimes(2));

    expect(
      screen.getByRole("dialog", { name: "Workspace for To do" }),
    ).toBeInTheDocument();
  });
});

describe("the keyboard workbench", () => {
  it("opens the palette on the command key and jumps to a task from it", async () => {
    render(<WorkGraphApp />);
    await screen.findByRole("heading", { name: "Test board" });

    fireEvent.keyDown(document, { key: "k", ctrlKey: true });
    const palette = await screen.findByRole("dialog", {
      name: "Command palette",
    });
    expect(palette).toBeVisible();

    fireEvent.change(within(palette).getByLabelText("Search commands"), {
      target: { value: "Between-stage" },
    });
    fireEvent.keyDown(within(palette).getByLabelText("Search commands"), {
      key: "Enter",
    });

    // Choosing closes the palette and opens what it named.
    expect(
      screen.queryByRole("dialog", { name: "Command palette" }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("dialog", {
        name: "Workspace for Between-stage work",
      }),
    ).toBeVisible();
  });

  it("opens the new-task dialog on N, and submits it on the command key plus Enter", async () => {
    render(<WorkGraphApp />);
    await screen.findByRole("heading", { name: "Test board" });

    // The new-task shortcut is inert until the board's stages have loaded, and the
    // heading arrives before they do on a loaded runner. Press until the dialog
    // exists rather than racing the fetch: the assertion is unchanged.
    const dialog = await waitFor(
      () => {
        fireEvent.keyDown(document, { key: "n" });
        return screen.getByRole("dialog", { name: "Add task" });
      },
      { timeout: 5_000 },
    );
    const title = within(dialog).getByLabelText("Title");
    fireEvent.change(title, { target: { value: "Typed with the keyboard" } });

    fireEvent.keyDown(title, { key: "Enter", ctrlKey: true });

    await waitFor(() =>
      expect(api.createNode).toHaveBeenCalledWith({
        board_id: board.id,
        kind: "work",
        stage_node_id: stage.id,
        workflow_state: "todo",
        title: "Typed with the keyboard",
        body: "",
      }),
    );
  });

  it("switches projection on B and G, and leaves those keys alone in a field", async () => {
    render(<WorkGraphApp />);
    await screen.findByRole("heading", { name: "Test board" });
    const boardButton = screen.getByRole("button", { name: "Board" });
    const graphButton = screen.getByRole("button", { name: "Graph" });

    fireEvent.keyDown(document, { key: "g" });
    expect(graphButton).toHaveAttribute("aria-pressed", "true");

    fireEvent.keyDown(document, { key: "b" });
    expect(boardButton).toHaveAttribute("aria-pressed", "true");

    // A word typed into the filter is a word, not a shortcut.
    const filter = screen.getByLabelText("Filter tasks by text");
    fireEvent.change(filter, { target: { value: "g" } });
    fireEvent.keyDown(filter, { key: "g" });
    expect(boardButton).toHaveAttribute("aria-pressed", "true");
    expect(graphButton).toHaveAttribute("aria-pressed", "false");
  });

  it("gives the rail back to the board on the bracket key", async () => {
    render(<WorkGraphApp />);
    await screen.findByRole("heading", { name: "Test board" });
    const shell = screen.getByLabelText("Workspace rail").closest(".app-shell");
    expect(shell).not.toHaveClass("rail-collapsed");

    fireEvent.keyDown(document, { key: "[" });
    expect(shell).toHaveClass("rail-collapsed");

    fireEvent.keyDown(document, { key: "[" });
    expect(shell).not.toHaveClass("rail-collapsed");
  });

  it("narrows the board to the tasks the filter names, and restores them", async () => {
    render(<WorkGraphApp />);
    await screen.findByRole("heading", { name: "Test board" });
    expect(screen.getByText("Between-stage work")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Filter tasks by text"), {
      target: { value: "nothing like this" },
    });

    expect(screen.queryByText("Between-stage work")).not.toBeInTheDocument();
    expect(screen.getByText("0 of 1 tasks")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear" }));

    expect(screen.getByText("Between-stage work")).toBeInTheDocument();
    expect(screen.getByText("1 tasks")).toBeInTheDocument();
  });

  it("keeps the settings tab in the address bar, so a reload lands on it", async () => {
    render(<WorkGraphApp />);
    await screen.findByRole("heading", { name: "Test board" });

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));

    expect(window.location.search).toContain("tab=board");
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(window.location.search).not.toContain("tab=");
  });
});
