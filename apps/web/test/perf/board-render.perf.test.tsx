// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BoardView } from "../../src/components/board-view";

/**
 * The web half of `docs/performance-budgets.md`: the board render at the sizes a
 * board is designed to reach, printed and bounded.
 *
 * A wall clock in CI is only honest with headroom, so the budget is set an order of
 * magnitude above the measurement: it trips on a render that has become quadratic or
 * that now runs a per-stage query, not on a slow machine. It runs from `pnpm perf`,
 * never from `pnpm check`.
 */

const mocks = vi.hoisted(() => ({
  selectNode: vi.fn(),
  createStage: vi.fn(),
}));

let activeGraph: unknown = null;

vi.mock("../../src/components/board-context", () => ({
  useBoard: () => ({
    boardId: "board-perf",
    graph: activeGraph,
    profiles: [{ id: "profile_1", name: "Executor", platform: "hermes" }],
    selectedNodeId: null,
    selectNode: mocks.selectNode,
    createStage: mocks.createStage,
    transitionNode: vi.fn(),
  }),
}));

vi.mock("@dnd-kit/core", () => ({
  DndContext: ({ children }: { children: ReactNode }) => children,
  // The board renders the dragged card in an overlay; the perf budget is about
  // the stage grid, so the overlay renders its child and nothing else.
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
const TASKS_PER_STAGE = 2;
/**
 * Measured at 173-290 ms for 200 stages. The ceiling is deliberately wide: this file
 * runs alone under `pnpm perf`, and a render that became quadratic would land in
 * seconds, so a busy machine must not be able to fail it.
 */
const BUDGET_MS = 2_000;

function stage(index: number) {
  return {
    id: `s_${index}`,
    board_id: "board-perf",
    kind: "stage" as const,
    type: "stage" as const,
    title: `Stage ${index}`,
    body: "",
    workflow_state: "todo",
    stage_node_id: null,
    parent_node_id: null,
    order: index,
    stage: {
      description: "",
      guide_markdown: `Stage ${index} guide`,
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

function work(index: number, stageNodeId: string) {
  return {
    id: `n_${index}`,
    board_id: "board-perf",
    kind: "work" as const,
    type: "task" as const,
    title: `Task ${index}`,
    body: "",
    workflow_state: "todo",
    stage_node_id: stageNodeId,
    executor_platform: null,
    executor_profile_id: null,
    model_override: null,
    reviewer_profile_id: null,
    review_required: false,
    retry_policy: retryPolicy(),
    workspace_id: null,
    priority: 0,
    acceptance_criteria: [],
    result: null,
    metadata: {},
    parent_node_id: null,
    external_ref: null,
    policy_version: null,
    last_run_id: null,
    created_at: NOW,
    updated_at: NOW,
    completed_at: null,
    order: 0,
  };
}

function boardOf(stageCount: number) {
  const stages = Array.from({ length: stageCount }, (_, index) => stage(index));
  const workNodes = stages.flatMap((created, index) =>
    Array.from({ length: TASKS_PER_STAGE }, (_, task) =>
      work(index * TASKS_PER_STAGE + task, created.id),
    ),
  );
  return {
    board: { id: "board-perf", name: "Perf board" },
    stage_nodes: stages,
    work_nodes: workNodes,
    columns: [],
    nodes: [],
    edges: [],
    runs: [],
    interactions: [],
    readiness: [],
    latest_event_id: 0,
    readiness_summary: {
      total: workNodes.length,
      ready: 0,
      blocked: workNodes.length,
    },
  };
}

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

describe("board render", () => {
  for (const stageCount of [50, 100, 200]) {
    it(`renders ${stageCount} stages inside the budget`, () => {
      activeGraph = boardOf(stageCount);
      const startedAt = performance.now();
      render(<BoardView />);
      const elapsed = performance.now() - startedAt;

      console.log(
        `board render: ${stageCount} stages, ${stageCount * TASKS_PER_STAGE} tasks ` +
          `in ${elapsed.toFixed(1)} ms (budget ${BUDGET_MS} ms)`,
      );

      // The last stage's last task is on the board: the render did the work, not
      // the mock, and it reached the end of the list.
      const lastTask = stageCount * TASKS_PER_STAGE - 1;
      expect(document.body.textContent).toContain(`Task ${lastTask}`);
      expect(elapsed).toBeLessThan(BUDGET_MS);
    });
  }
});
