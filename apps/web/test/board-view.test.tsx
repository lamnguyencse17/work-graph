// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StageNode, WorkNode } from "@work-graph/contracts";
import { BoardView, scrollEdges } from "../src/components/board-view";
import type { BoardGraph } from "../src/lib/types";
import * as ids from "./support/ids";

const mocks = vi.hoisted(() => ({
  selectNode: vi.fn(),
  createStage: vi.fn(),
}));

// The board under test; a case can swap it before rendering.
let activeGraph: BoardGraph | null = null;

vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({
    boardId: "board-1",
    graph: activeGraph,
    profiles: [{ id: "profile_1", name: "Executor One", platform: "codex" }],
    selectedNodeId: null,
    selectNode: mocks.selectNode,
    createStage: mocks.createStage,
    transitionNode: vi.fn(),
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
    attributes: {},
    listeners: {},
    setNodeRef: vi.fn(),
    transform: null,
    isDragging: false,
  }),
  useDroppable: () => ({ setNodeRef: vi.fn(), isOver: false }),
}));

const baseWorkNode = {
  board_id: ids.boardId("board-1"),
  kind: "work" as const,
  type: "task" as const,
  body: "",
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
  order: 0,
  stage: null,
};

const workNode = (
  id: string,
  title: string,
  stageNodeId: string | null,
): WorkNode => ({
  ...baseWorkNode,
  id: ids.nodeId(id),
  title,
  stage_node_id: stageNodeId === null ? null : ids.stageId(stageNodeId),
  workflow_state: stageNodeId === null ? "interstitial" : "todo",
});

const stageNode = (
  id: string,
  title: string,
  order: number,
  defaultExecutor: string | null = null,
  wipLimit: number | null = null,
): StageNode =>
  ({
    id,
    board_id: ids.boardId("board-1"),
    kind: "stage",
    type: "stage",
    title,
    body: "",
    workflow_state: id,
    stage_node_id: null,
    parent_node_id: null,
    order,
    stage: {
      description: "",
      guide_markdown: `${title} guide`,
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
        approval_policy: "none" as const,
        approval_condition: null,
        executor_override: null,
        wip_limit: wipLimit,
        runtime_controlled: false,
        advance_on_complete: null,
        allow_decompose: null,
        allow_browser: null,
        allow_skills: null,
        allowed_skills: [],
        workspace_mode: "shared",
      },
      default_executor_profile_id: defaultExecutor,
      default_reviewer_profile_id: null,
      retry_policy: baseWorkNode.retry_policy,
      policy_version: 1,
    },
    metadata: {},
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  }) as StageNode;

const graph: BoardGraph = {
  board: {
    id: ids.boardId("board-1"),
    name: "Test board",
    goal: "",
    default_executor_profile_id: null,
    default_reviewer_profile_id: null,
    allow_decompose: false,
    created_at: "2026-01-01T00:00:00.000Z",
    updated_at: "2026-01-01T00:00:00.000Z",
  },
  stage_nodes: [
    stageNode("s_done", "Done", 1),
    stageNode("s_todo", "To do", 0, "profile_1"),
  ],
  work_nodes: [
    workNode("n_placed", "Placed work", "s_todo"),
    workNode("n_between", "Between-stage work", null),
  ],
  // The duplicate `columns` and `nodes` aliases were deliberately removed.
  edges: [],
  runs: [],
  interactions: [],
  readiness: [],
  latest_event_id: 0,
};

beforeEach(() => {
  vi.clearAllMocks();
  activeGraph = graph;
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("board edges", () => {
  it("says which side hides lanes, and stops once they are all in view", () => {
    // 1964px of lanes in a 1216px window: the right side hides the last lanes.
    expect(
      scrollEdges({ scrollWidth: 1964, clientWidth: 1216, scrollLeft: 0 }),
    ).toEqual({
      left: false,
      right: true,
    });
    // Mid-scroll both sides hide something.
    expect(
      scrollEdges({ scrollWidth: 1964, clientWidth: 1216, scrollLeft: 400 }),
    ).toEqual({
      left: true,
      right: true,
    });
    // At the end only the left side does.
    expect(
      scrollEdges({ scrollWidth: 1964, clientWidth: 1216, scrollLeft: 748 }),
    ).toEqual({
      left: true,
      right: false,
    });
    // A board that fits says nothing at all.
    expect(
      scrollEdges({ scrollWidth: 900, clientWidth: 1216, scrollLeft: 0 }),
    ).toEqual({
      left: false,
      right: false,
    });
  });
});

describe("canonical board rendering", () => {
  it("shows how full a limited lane is, and marks it once it is over", () => {
    // A limit nobody can see is a rule the operator meets as a refusal. The count
    // sits in the header row that already answers "how many cards are here".
    activeGraph = {
      ...graph,
      stage_nodes: [stageNode("s_todo", "To do", 0, "profile_1", 2)],
      work_nodes: [
        workNode("n_placed", "Placed work", "s_todo"),
        workNode("n_second", "Second task", "s_todo"),
        workNode("n_third", "Third task", "s_todo"),
      ],
    };
    render(<BoardView />);

    const lane = screen.getByRole("region", { name: "To do" });
    const count = within(lane).getByText("3 / 2");
    expect(count).toBeInTheDocument();
    expect(
      count.className,
      "over the limit is the fact the limit exists to show",
    ).toContain("over");
  });

  it("leaves deleting off the card, so a corner click is not a destructive one", () => {
    render(<BoardView />);

    expect(
      screen.queryByRole("button", { name: /delete task/i }),
    ).not.toBeInTheDocument();
  });

  it("says nothing about a limit on a lane that has none", () => {
    render(<BoardView />);

    const lane = screen.getByRole("region", { name: "To do" });
    expect(within(lane).queryByText(/\d+ \/ \d+/)).not.toBeInTheDocument();
  });

  it("renders stage lanes in order and null-stage work in the Between stages rail", () => {
    render(<BoardView />);

    const board = screen.getByLabelText("Kanban board");
    expect(
      within(board)
        .getAllByRole("heading")
        .map((heading) => heading.textContent),
    ).toEqual(["To do", "Done", "Between stages"]);

    const todoLane = screen.getByRole("region", { name: "To do" });
    expect(
      within(todoLane).getByRole("button", { name: /^Placed work/ }),
    ).toBeInTheDocument();
    expect(
      within(todoLane).queryByRole("button", {
        name: /^Between-stage work/,
      }),
    ).not.toBeInTheDocument();

    const between = screen.getByRole("region", { name: "Between stages" });
    expect(
      within(between).getByRole("button", {
        name: /^Between-stage work/,
      }),
    ).toBeInTheDocument();
    expect(
      within(between).queryByRole("button", { name: /^Placed work/ }),
    ).not.toBeInTheDocument();
  });

  it("shows inherited stage executor provenance on a work card", () => {
    render(<BoardView />);

    const todoLane = screen.getByRole("region", { name: "To do" });
    expect(within(todoLane).getByText("Executor One")).toBeInTheDocument();
    expect(within(todoLane).getByText("via To do")).toBeInTheDocument();
  });

  it("opens settings for the selected stage", () => {
    render(<BoardView />);

    fireEvent.click(screen.getByRole("button", { name: "Settings for To do" }));

    expect(mocks.selectNode).toHaveBeenCalledWith("s_todo");
  });

  it("opens the explicit add-stage dialog", () => {
    render(<BoardView />);

    fireEvent.click(screen.getByRole("button", { name: "Add stage" }));

    expect(
      screen.getByRole("dialog", { name: "Add stage" }),
    ).toBeInTheDocument();
  });

  it("expands a seeded guide inside its lane instead of cutting it off", () => {
    const longGuide =
      "Read the brief, then the code it points at, and run the focused tests before changing anything. Write down what fails and why, then run the full suite and paste the exact numbers into the summary.";
    activeGraph = {
      ...graph,
      stage_nodes: [
        {
          ...stageNode("s_todo", "To do", 0, "profile_1"),
          stage: {
            ...stageNode("s_todo", "To do", 0, "profile_1").stage,
            guide_markdown: longGuide,
          },
        },
        stageNode("s_done", "Done", 1),
      ],
    };
    // The guide belongs to a lane with nothing in it; a lane with a card shows
    // the card instead of three lines of policy prose.
    activeGraph = { ...activeGraph, work_nodes: [] };
    render(<BoardView />);

    const lane = screen.getByRole("region", { name: "To do" });
    const toggle = within(lane).getByRole("button", { name: "Show more" });
    fireEvent.click(toggle);

    expect(
      within(lane).getByRole("button", { name: "Show less" }),
    ).toBeInTheDocument();
    expect(within(lane).getByText(longGuide)).toHaveClass("expanded");
  });
});
