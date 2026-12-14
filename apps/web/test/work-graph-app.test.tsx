// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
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
  },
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
  vi.resetAllMocks();
  vi.mocked(api.listBoards).mockResolvedValue({ boards: [board] });
  vi.mocked(api.listProviderProfiles).mockResolvedValue({ profiles: [] });
  vi.mocked(api.getGraph).mockResolvedValue(graph);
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
