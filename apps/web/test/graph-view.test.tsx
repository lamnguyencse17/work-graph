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
import type { ComponentType, ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StageNode } from "@work-graph/contracts";
import { GraphView } from "../src/components/graph-view";

interface MockFlowNode {
  id: string;
  type?: string;
  selected?: boolean;
  data: Record<string, unknown>;
}

interface MockFlowEdge {
  id: string;
  className?: string;
  selected?: boolean;
  label?: string;
}

interface MockNodeProps {
  id: string;
  data: unknown;
  selected?: boolean;
}

type MockNodeComponent = ComponentType<MockNodeProps>;

const mocks = vi.hoisted(() => ({
  selectNode: vi.fn(),
  createEdge: vi.fn(),
  deleteEdge: vi.fn(),
  setGraphLayer: vi.fn(),
  fitView: vi.fn(),
  board: {
    graph: null as unknown,
    boardId: "b_1" as string | null,
    profiles: [] as unknown[],
    selectedNodeId: null as string | null,
    graphLayer: "stages" as "stages" | "dependencies",
  },
  connect: { source: "w_1", target: "w_2" },
}));

vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({
    ...mocks.board,
    selectNode: mocks.selectNode,
    createEdge: mocks.createEdge,
    deleteEdge: mocks.deleteEdge,
    setGraphLayer: mocks.setGraphLayer,
  }),
}));

vi.mock("@xyflow/react", () => ({
  ReactFlowProvider: ({ children }: { children: ReactNode }) => children,
  ReactFlow: ({
    nodes,
    edges,
    nodeTypes,
    onNodeClick,
    onEdgeClick,
    onConnect,
    children,
  }: {
    nodes: MockFlowNode[];
    edges: MockFlowEdge[];
    nodeTypes: Record<string, MockNodeComponent>;
    onNodeClick: (event: unknown, node: MockFlowNode) => void;
    onEdgeClick?: (event: unknown, edge: MockFlowEdge) => void;
    onConnect?: (connection: { source: string; target: string }) => void;
    children?: ReactNode;
  }) => (
    <div data-testid="stage-canvas" data-edge-count={edges.length}>
      {nodes.map((node) => {
        const Component = nodeTypes[node.type ?? "stage"];
        if (Component === undefined) return null;
        return (
          <div
            key={node.id}
            data-testid={`flow-node-${node.id}`}
            onClick={() => onNodeClick({}, node)}
          >
            <Component
              id={node.id}
              data={node.data}
              selected={node.selected ?? false}
            />
          </div>
        );
      })}
      {edges.map((edge) => (
        <button
          key={edge.id}
          type="button"
          data-testid={`flow-edge-${edge.id}`}
          data-edge-class={edge.className ?? ""}
          onClick={() => onEdgeClick?.({}, edge)}
        >
          {edge.label}
        </button>
      ))}
      {onConnect === undefined ? null : (
        <button
          type="button"
          data-testid="mock-connect"
          onClick={() => onConnect(mocks.connect)}
        >
          draw
        </button>
      )}
      {children}
    </div>
  ),
  Background: () => null,
  Controls: () => null,
  Handle: ({ id, className }: { id?: string; className?: string }) => (
    <span data-testid={`handle-${id ?? "unnamed"}`} className={className} />
  ),
  MiniMap: () => <div data-testid="minimap" aria-label="Board overview" />,
  Panel: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  Position: { Left: "left", Right: "right", Top: "top", Bottom: "bottom" },
  useReactFlow: () => ({ fitView: mocks.fitView }),
}));

function stage(
  id: string,
  title: string,
  workflowState: string,
  order: number,
) {
  return {
    id,
    board_id: "b_1",
    kind: "stage",
    type: "stage",
    title,
    body: "",
    workflow_state: workflowState,
    stage_node_id: null,
    parent_node_id: null,
    order,
    stage: {
      description: "",
      guide_markdown: "Guide.",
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
      },
      default_executor_profile_id: null,
      default_reviewer_profile_id: null,
      retry_policy: {
        max_attempts: 1,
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
  } as unknown as StageNode;
}

function workNode(id: string, stageNodeId: string) {
  return {
    id,
    board_id: "b_1",
    kind: "work",
    title: `Work ${id}`,
    column_id: stageNodeId,
    stage_node_id: stageNodeId,
    workflow_state: "todo",
  };
}

function graphWith(
  stages: StageNode[],
  workNodes: unknown[] = [],
  runs: unknown[] = [],
  edges: unknown[] = [],
) {
  return {
    columns: [],
    stage_nodes: stages,
    work_nodes: workNodes,
    runs,
    edges,
  };
}

describe("GraphView", () => {
  beforeEach(() => {
    mocks.selectNode.mockReset();
    mocks.createEdge.mockReset();
    mocks.createEdge.mockImplementation(() => Promise.resolve());
    mocks.deleteEdge.mockReset();
    mocks.deleteEdge.mockImplementation(() => Promise.resolve());
    mocks.setGraphLayer.mockReset();
    mocks.fitView.mockReset();
    mocks.board.graphLayer = "stages";
    mocks.board.graph = graphWith(
      [
        stage("s_todo", "To do", "todo", 0),
        stage("s_progress", "In progress", "in_progress", 1),
      ],
      [workNode("w_1", "s_progress"), workNode("w_2", "s_progress")],
      [
        { id: 1, node_id: "w_1", status: "running", attempt: 1 },
        { id: 2, node_id: "w_2", status: "queued", attempt: 1 },
      ],
    );
    mocks.board.profiles = [];
    mocks.board.selectedNodeId = null;
  });

  afterEach(() => {
    cleanup();
  });

  it("renders one canvas node per stage with its title and counts", async () => {
    render(<GraphView />);

    expect(screen.getAllByLabelText(/ stage$/)).toHaveLength(2);
    const progress = screen.getByLabelText("In progress stage");
    expect(within(progress).getByText("In progress")).toBeInTheDocument();
    expect(within(progress).getByText("2 total")).toBeInTheDocument();
    expect(within(progress).getByText("2 active")).toBeInTheDocument();
    expect(screen.getByTestId("stage-canvas")).toHaveAttribute(
      "data-edge-count",
      "1",
    );
    // The canvas must fit itself to the stages it drew; the fit is deferred to
    // the next tick so the nodes are measured first.
    await waitFor(() => expect(mocks.fitView).toHaveBeenCalled());
  });

  it("counts only the counters that have a number behind them", () => {
    render(<GraphView />);

    const progress = screen.getByLabelText("In progress stage");
    // Two working cards: no failed and no waiting counter, because a lane
    // saying "0 failed" five times is five lines of nothing.
    expect(within(progress).queryByText("0 failed")).not.toBeInTheDocument();
    expect(within(progress).queryByText("0 waiting")).not.toBeInTheDocument();
    expect(within(progress).queryByText("0 retries")).not.toBeInTheDocument();

    const todo = screen.getByLabelText("To do stage");
    expect(within(todo).getByText("0 total")).toBeInTheDocument();
  });

  it("hides the stage's handles, which anchor its edges but cannot be dragged", () => {
    render(<GraphView />);

    const progress = screen.getByLabelText("In progress stage");
    const handles = progress.querySelectorAll('[data-testid^="handle-"]');
    // An edge is anchored to a handle, so the handles stay mounted; they are
    // drawn hidden and inert rather than removed.
    // Four incoming and four outgoing positions, all of them inert here.
    expect(handles).toHaveLength(8);
    for (const handle of handles) {
      expect(handle).toHaveClass("stage-node-handle-idle");
    }
  });

  it("selects the stage node id when a stage is clicked", () => {
    render(<GraphView />);

    fireEvent.click(screen.getByLabelText("In progress stage"));

    expect(mocks.selectNode).toHaveBeenCalledWith("s_progress");
  });

  it("draws the task layer and posts the inspector's payload when an edge is drawn", () => {
    // The acceptance criterion the stage view keeps: it draws transitions and no
    // task dependency. The dependency layer is where a task edge belongs, and an
    // edge drawn there has to be the same edge the inspector's form posts.
    mocks.board.graphLayer = "dependencies";
    mocks.board.graph = {
      ...graphWith(
        [
          stage("s_todo", "To do", "todo", 0),
          stage("s_progress", "In progress", "in_progress", 1),
        ],
        [workNode("w_1", "s_progress"), workNode("w_2", "s_progress")],
      ),
      edges: [
        {
          id: "e_1",
          board_id: "b_1",
          source_node_id: "w_1",
          target_node_id: "w_2",
          type: "blocks",
          required: true,
          label: null,
        },
      ],
    };
    render(<GraphView />);

    expect(screen.getAllByLabelText(/ task$/)).toHaveLength(2);
    expect(screen.getByTestId("stage-canvas")).toHaveAttribute(
      "data-edge-count",
      "1",
    );

    fireEvent.change(screen.getByLabelText("Edge type to draw"), {
      target: { value: "decomposes" },
    });
    fireEvent.click(screen.getByTestId("mock-connect"));

    expect(mocks.createEdge).toHaveBeenCalledWith({
      board_id: "b_1",
      source_node_id: "w_1",
      target_node_id: "w_2",
      type: "decomposes",
      required: true,
    });
  });

  it("badges a task with what its latest run is doing, and strokes an informative edge dashed", () => {
    mocks.board.graphLayer = "dependencies";
    mocks.board.graph = {
      ...graphWith(
        [stage("s_todo", "To do", "todo", 0)],
        [workNode("w_1", "s_todo"), workNode("w_2", "s_todo")],
        [
          // Two attempts on w_1: the newest one is what the badge reports.
          { id: 1, node_id: "w_1", status: "failed", attempt: 1 },
          { id: 2, node_id: "w_1", status: "running", attempt: 2 },
        ],
      ),
      edges: [
        {
          id: "e_blocks",
          board_id: "b_1",
          source_node_id: "w_1",
          target_node_id: "w_2",
          type: "blocks",
          required: true,
          label: null,
        },
        {
          id: "e_informs",
          board_id: "b_1",
          source_node_id: "w_2",
          target_node_id: "w_1",
          type: "informs",
          required: false,
          label: null,
        },
      ],
    };
    render(<GraphView />);

    expect(
      within(screen.getByLabelText("Work w_1 task")).getByText("active"),
    ).toBeInTheDocument();
    // A task with no run says nothing rather than "idle".
    expect(
      within(screen.getByLabelText("Work w_2 task")).queryByText("idle"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("flow-edge-e_blocks")).toHaveAttribute(
      "data-edge-class",
      "dependency-edge dependency-edge-required",
    );
    expect(screen.getByTestId("flow-edge-e_informs")).toHaveAttribute(
      "data-edge-class",
      "dependency-edge dependency-edge-informs",
    );
  });

  it("selects a dependency edge and deletes it from the keyboard", async () => {
    mocks.board.graphLayer = "dependencies";
    mocks.board.graph = {
      ...graphWith(
        [stage("s_todo", "To do", "todo", 0)],
        [workNode("w_1", "s_todo"), workNode("w_2", "s_todo")],
      ),
      edges: [
        {
          id: "e_1",
          board_id: "b_1",
          source_node_id: "w_1",
          target_node_id: "w_2",
          type: "blocks",
          required: true,
          label: null,
        },
      ],
    };
    render(<GraphView />);

    fireEvent.click(screen.getByTestId("flow-edge-e_1"));

    // Selecting says what is selected before it deletes anything: the popover
    // names the relation and offers the one action.
    expect(
      screen.getByRole("group", { name: "Selected dependency" }),
    ).toHaveTextContent("blocks");
    expect(mocks.deleteEdge).not.toHaveBeenCalled();

    fireEvent.keyDown(document, { key: "Delete" });

    await waitFor(() => expect(mocks.deleteEdge).toHaveBeenCalledWith("e_1"));
  });

  it("keeps Delete inert while a field has the caret", () => {
    mocks.board.graphLayer = "dependencies";
    mocks.board.graph = {
      ...graphWith(
        [stage("s_todo", "To do", "todo", 0)],
        [workNode("w_1", "s_todo"), workNode("w_2", "s_todo")],
      ),
      edges: [
        {
          id: "e_1",
          board_id: "b_1",
          source_node_id: "w_1",
          target_node_id: "w_2",
          type: "blocks",
          required: true,
          label: null,
        },
      ],
    };
    render(<GraphView />);

    fireEvent.click(screen.getByTestId("flow-edge-e_1"));
    const field = document.createElement("input");
    document.body.appendChild(field);
    field.focus();
    fireEvent.keyDown(field, { key: "Backspace" });

    expect(mocks.deleteEdge).not.toHaveBeenCalled();
  });

  it("shows the minimap only once the layer holds more than eight cards", () => {
    render(<GraphView />);
    // Two stages: the whole board is on screen, so a map would be furniture.
    expect(screen.queryByTestId("minimap")).toBeNull();

    mocks.board.graphLayer = "dependencies";
    mocks.board.graph = graphWith(
      [stage("s_todo", "To do", "todo", 0)],
      Array.from({ length: 9 }, (_, index) => workNode(`w_${index}`, "s_todo")),
    );
    render(<GraphView />);

    expect(screen.getByTestId("minimap")).toBeInTheDocument();
  });

  it("keeps the layer on the board, so switching projection does not reset it", () => {
    render(<GraphView />);

    fireEvent.click(screen.getByRole("button", { name: "Dependencies" }));

    expect(mocks.setGraphLayer).toHaveBeenCalledWith("dependencies");
  });

  it("says no board is loaded before any graph arrives", () => {
    mocks.board.graph = null;

    render(<GraphView />);

    expect(screen.getByRole("status")).toHaveTextContent("No board loaded");
  });

  it("shows an empty state when the board has no stages", () => {
    mocks.board.graph = graphWith([]);

    render(<GraphView />);

    expect(screen.getByRole("status")).toHaveTextContent(
      "No stages on this board yet",
    );
    expect(screen.queryByTestId("stage-canvas")).toBeNull();
  });
});
