// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoardView } from "../src/components/board-view";

/**
 * The acceptance question the perf harness cannot answer: a board may render 200
 * stages inside its budget and still be unreadable. This case asks whether each
 * stage is reachable by its own name at that size, which is what a person reads
 * before anything else.
 */

const mocks = vi.hoisted(() => ({
  selectNode: vi.fn(),
  createStage: vi.fn(),
}));

let activeGraph: unknown = null;

vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({
    boardId: "board-legible",
    graph: activeGraph,
    profiles: [],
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

const NOW = "2026-12-01T00:00:00.000Z";
const STAGES = 200;

function retryPolicy() {
  return {
    max_attempts: 2,
    auto_retry: false,
    prefer_checkpoint_resume: false,
    requires_human_approval: false,
    allowed_platforms: [],
    allowed_models: [],
    non_retriable_reasons: [],
  };
}

function stageNode(index: number) {
  return {
    id: `s_${index}`,
    board_id: "board-legible",
    kind: "stage" as const,
    type: "stage" as const,
    title: `Stage ${index + 1}`,
    body: "",
    workflow_state: "todo",
    stage_node_id: null,
    parent_node_id: null,
    order: index,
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
        approval_policy: "none" as const,
        approval_condition: null,
        executor_override: null,
        wip_limit: null,
        runtime_controlled: false,
        advance_on_complete: null,
        allow_decompose: null,
        allow_browser: null,
        allow_skills: null,
        allowed_skills: [],
      },
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      retry_policy: retryPolicy(),
      policy_version: 1,
    },
    metadata: {},
    created_at: NOW,
    updated_at: NOW,
  };
}

function graph(): unknown {
  const stageNodes = Array.from({ length: STAGES }, (_, index) =>
    stageNode(index),
  );
  return {
    board: { id: "board-legible", name: "Legible" },
    stage_nodes: stageNodes,
    work_nodes: [],
    columns: [],
    nodes: [],
    edges: [],
    runs: [],
    interactions: [],
    readiness: [],
    latest_event_id: 0,
    readiness_summary: { total: 0, ready: 0, blocked: 0 },
  };
}

afterEach(() => {
  cleanup();
});

describe("BoardView at 200 stages", () => {
  it("renders every stage reachable by its own name", () => {
    activeGraph = graph();
    render(<BoardView />);

    for (const index of [0, 99, 199]) {
      expect(screen.getByLabelText(`Stage ${index + 1}`)).toBeInTheDocument();
    }
    // Distinct labels: a size that collapsed names into a shared or empty one
    // would still render 200 boxes and be unreadable.
    const labels = screen
      .getAllByLabelText(/^Stage \d+$/)
      .map((element) => element.getAttribute("aria-label"))
      .filter((label): label is string => label !== null);
    expect(new Set(labels).size).toBe(labels.length);
  });
});
