// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkNode } from "@work-graph/contracts";
import type { BoardGraph, BoardSummary } from "../src/lib/types";
import * as ids from "./support/ids";

vi.mock("../src/lib/api", () => ({
  ApiError: class ApiError extends Error {},
  api: {
    listBoards: vi.fn(),
    listProviderProfiles: vi.fn(),
    getGraph: vi.fn(),
    updateNode: vi.fn(),
    updateStage: vi.fn(),
    createNode: vi.fn(),
    createEdge: vi.fn(),
    deleteEdge: vi.fn(),
  },
}));

import { api } from "../src/lib/api";
import {
  applyBoardFilters,
  BoardProvider,
  readUrlState,
  useBoard,
} from "../src/components/board-context";

const board = (id: string): BoardSummary => ({
  id: ids.boardId(id),
  name: id,
  goal: "",
  default_executor_profile_id: null,
  default_reviewer_profile_id: null,
  allow_decompose: false,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
});

const graph = (
  id: string,
  overrides: Partial<BoardGraph> = {},
): BoardGraph => ({
  board: board(id),
  // `columns` and `nodes` were the duplicate aliases and the surface was
  // deliberately removed: the graph carries `stage_nodes` and `work_nodes` only.
  stage_nodes: [],
  work_nodes: [],
  edges: [],
  runs: [],
  interactions: [],
  readiness: [],
  latest_event_id: 0,
  ...overrides,
});

function Probe() {
  const state = useBoard();
  return (
    <>
      <output data-testid="board">{state.boardId ?? "none"}</output>
      <output data-testid="error">{state.error ?? ""}</output>
      <output data-testid="loading">{String(state.loading)}</output>
      <output data-testid="selected">{state.selectedNodeId ?? "none"}</output>
      <output data-testid="graph-name">
        {state.graph?.board.name ?? "none"}
      </output>
      <output data-testid="view">{state.view}</output>
      <output data-testid="visible">
        {state.graph?.work_nodes.length ?? 0}
      </output>
      <output data-testid="all">
        {state.allGraph?.work_nodes.length ?? 0}
      </output>
      <button onClick={() => state.setView("graph")}>Show graph</button>
      <button
        onClick={() =>
          state.setFilters({ text: "matches", status: "all", executor: null })
        }
      >
        Filter
      </button>
      <button onClick={state.clearFilters}>Clear filter</button>
      <button onClick={() => void state.selectBoard("b_a")}>A</button>
      <button onClick={() => void state.selectBoard("b_b")}>B</button>
      <button onClick={() => state.selectNode("n_between")}>
        Select interstitial
      </button>
      <button onClick={() => void state.refresh()}>Refresh</button>
      <button
        onClick={() =>
          void state
            .insertNodeOnEdge("e_1", {
              title: "Second",
              body: "Bridge",
            })
            .catch(() => undefined)
        }
      >
        Insert on edge
      </button>
      <button
        onClick={() =>
          void state
            .updateNode("n_1", { title: "Updated" })
            .catch(() => undefined)
        }
      >
        Update
      </button>
      <button
        onClick={() =>
          void state
            .updateStage("s_1", {
              title: "Saved stage",
              description: "",
              guide_markdown: "Guide",
              order: 0,
              workflow_state: "todo",
              policy: {} as never,
              default_executor_profile_id: null,
              default_reviewer_profile_id: null,
              retry_policy: {} as never,
            })
            .catch(() => undefined)
        }
      >
        Update stage
      </button>
    </>
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.listBoards).mockResolvedValue({ boards: [] });
  vi.mocked(api.listProviderProfiles).mockResolvedValue({ profiles: [] });
});

afterEach(cleanup);

describe("BoardProvider request ownership", () => {
  it("preserves interstitial selection when the graph reloads", async () => {
    const interstitial = { id: "n_between" } as WorkNode;
    vi.mocked(api.getGraph).mockImplementation(async (id) =>
      id === "b_a" ? graph(id, { work_nodes: [interstitial] }) : graph(id),
    );
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());

    fireEvent.click(screen.getByText("A"));
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByText("Select interstitial"));
    expect(screen.getByTestId("selected").textContent).toBe("n_between");

    fireEvent.click(screen.getByText("Refresh"));
    await act(async () => Promise.resolve());

    expect(api.getGraph).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("selected").textContent).toBe("n_between");
  });

  it("inserts an interstitial work node by splitting the selected edge", async () => {
    const source = {
      id: "n_a",
      title: "First",
      workflow_state: "todo",
    } as BoardGraph["work_nodes"][number];
    const edge = {
      id: "e_1",
      board_id: "b_a",
      source_node_id: "n_a",
      target_node_id: "n_c",
      type: "blocks",
      required: true,
      label: null,
      metadata: {},
      created_at: "2026-01-01T00:00:00.000Z",
    } as BoardGraph["edges"][number];
    vi.mocked(api.listBoards).mockResolvedValue({ boards: [board("b_a")] });
    vi.mocked(api.getGraph).mockResolvedValue(
      graph("b_a", { work_nodes: [source], edges: [edge] }),
    );
    vi.mocked(api.createNode).mockResolvedValue({ id: "n_b" } as never);

    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByText("A"));
    await act(async () => Promise.resolve());

    fireEvent.click(screen.getByText("Insert on edge"));
    await act(async () => Promise.resolve());

    expect(api.createNode).toHaveBeenCalledWith({
      board_id: "b_a",
      stage_node_id: null,
      workflow_state: "todo",
      title: "Second",
      body: "Bridge",
    });
    expect(api.deleteEdge).toHaveBeenCalledWith("e_1");
    expect(api.createEdge).toHaveBeenNthCalledWith(1, {
      board_id: "b_a",
      source_node_id: "n_a",
      target_node_id: "n_b",
      type: "blocks",
      required: true,
    });
    expect(api.createEdge).toHaveBeenNthCalledWith(2, {
      board_id: "b_a",
      source_node_id: "n_b",
      target_node_id: "n_c",
      type: "blocks",
      required: true,
    });
    const [deleteOrder] = vi.mocked(api.deleteEdge).mock.invocationCallOrder;
    const [, createOrder] = vi.mocked(api.createEdge).mock.invocationCallOrder;
    if (deleteOrder === undefined || createOrder === undefined) {
      throw new Error(
        "both edge calls must have run before their order is compared",
      );
    }
    expect(deleteOrder).toBeGreaterThan(createOrder);
    expect(api.getGraph).toHaveBeenLastCalledWith("b_a");
  });

  it("keeps the latest board when an earlier graph response finishes last", async () => {
    const a = deferred<BoardGraph>();
    const b = deferred<BoardGraph>();
    vi.mocked(api.getGraph).mockImplementation((id) =>
      id === "b_a" ? a.promise : b.promise,
    );
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());

    fireEvent.click(screen.getByText("A"));
    fireEvent.click(screen.getByText("B"));
    await act(async () => {
      b.resolve(graph("b_b"));
      await b.promise;
    });
    expect(screen.getByTestId("board").textContent).toBe("b_b");

    await act(async () => {
      a.resolve(graph("b_a"));
      await a.promise;
    });
    expect(screen.getByTestId("board").textContent).toBe("b_b");
  });

  it("does not let an earlier refresh overwrite a saved stage", async () => {
    const stale = deferred<BoardGraph>();
    const initial = graph("b_a", {
      board: { ...board("b_a"), name: "initial" },
    });
    const saved = graph("b_a", { board: { ...board("b_a"), name: "saved" } });
    vi.mocked(api.getGraph)
      .mockResolvedValueOnce(initial)
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(saved);
    const update = deferred<never>();
    vi.mocked(api.updateStage).mockReturnValue(update.promise);
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByText("A"));
    await act(async () => Promise.resolve());

    fireEvent.click(screen.getByText("Update stage"));
    fireEvent.click(screen.getByText("Refresh"));
    await act(async () => Promise.resolve());
    await act(async () => {
      update.resolve(undefined as never);
      await update.promise;
    });
    expect(screen.getByTestId("graph-name").textContent).toBe("saved");

    await act(async () => {
      stale.resolve(
        graph("b_a", { board: { ...board("b_a"), name: "stale" } }),
      );
      await stale.promise;
    });
    expect(screen.getByTestId("graph-name").textContent).toBe("saved");
    expect(api.getGraph).toHaveBeenCalledTimes(3);
  });

  it("clears loading and surfaces a failed post-save reload", async () => {
    vi.mocked(api.getGraph)
      .mockResolvedValueOnce(graph("b_a"))
      .mockRejectedValueOnce(new Error("Reload failed"));
    vi.mocked(api.updateStage).mockResolvedValue({} as never);
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByText("A"));
    await act(async () => Promise.resolve());

    fireEvent.click(screen.getByText("Update stage"));

    await waitFor(() =>
      expect(screen.getByTestId("error").textContent).toBe("Reload failed"),
    );
    expect(screen.getByTestId("loading").textContent).toBe("false");
  });

  it("does not reload an old board after a mutation crosses a board switch", async () => {
    vi.mocked(api.getGraph).mockImplementation(async (id) => graph(id));
    vi.mocked(api.updateNode).mockResolvedValue({} as never);
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByText("A"));
    await act(async () => Promise.resolve());

    const update = deferred<never>();
    vi.mocked(api.updateNode).mockReturnValue(update.promise);
    fireEvent.click(screen.getByText("Update"));
    fireEvent.click(screen.getByText("B"));
    await act(async () => Promise.resolve());
    await act(async () => {
      update.resolve(undefined as never);
      await update.promise;
    });

    expect(screen.getByTestId("board").textContent).toBe("b_b");
    expect(api.getGraph).toHaveBeenCalledTimes(2);
    expect(api.getGraph).toHaveBeenNthCalledWith(1, "b_a");
    expect(api.getGraph).toHaveBeenNthCalledWith(2, "b_b");
  });

  it("does not let late bootstrap replace a user board selection", async () => {
    const boards = deferred<{ boards: BoardSummary[] }>();
    vi.mocked(api.listBoards).mockReturnValue(boards.promise);
    vi.mocked(api.getGraph).mockImplementation(async (id) => graph(id));
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );

    fireEvent.click(screen.getByText("B"));
    await act(async () => Promise.resolve());
    expect(screen.getByTestId("board").textContent).toBe("b_b");

    await act(async () => {
      boards.resolve({ boards: [board("b_a")] });
      await boards.promise;
    });
    expect(screen.getByTestId("board").textContent).toBe("b_b");
  });

  it("does not let a stale mutation failure overwrite the active board", async () => {
    vi.mocked(api.getGraph).mockImplementation(async (id) => graph(id));
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByText("A"));
    await act(async () => Promise.resolve());

    const update = deferred<never>();
    vi.mocked(api.updateNode).mockReturnValue(update.promise);
    fireEvent.click(screen.getByText("Update"));
    fireEvent.click(screen.getByText("B"));
    await act(async () => Promise.resolve());
    await act(async () => {
      update.reject(new Error("Board A update failed."));
      await update.promise.catch(() => undefined);
    });

    expect(screen.getByTestId("board").textContent).toBe("b_b");
    expect(screen.getByTestId("error").textContent).toBe("");
    expect(screen.getByTestId("loading").textContent).toBe("false");
  });
});

describe("the address bar as the workspace", () => {
  beforeEach(() => {
    window.history.replaceState(null, "", "/");
  });

  it("reads the board, the projection, the open task and the tab out of a link", () => {
    expect(
      readUrlState(
        "http://127.0.0.1:4318/?board=b_1&view=graph&node=n_1&tab=executors",
      ),
    ).toEqual({ board: "b_1", view: "graph", node: "n_1", tab: "executors" });
  });

  it("ignores a projection or a tab it does not know", () => {
    expect(
      readUrlState("http://127.0.0.1:4318/?view=canvas&tab=secrets&board="),
    ).toEqual({ board: null, view: "board", node: null, tab: null });
  });

  it("returns to the board and the open task a reload names", async () => {
    window.history.replaceState(null, "", "/?board=b_b&view=graph&node=n_x");
    vi.mocked(api.listBoards).mockResolvedValue({
      boards: [board("b_a"), board("b_b")],
    });
    vi.mocked(api.getGraph).mockImplementation(async (id) =>
      id === "b_b"
        ? graph(id, { work_nodes: [{ id: "n_x" } as WorkNode] })
        : graph(id),
    );

    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    await act(async () => Promise.resolve());

    expect(screen.getByTestId("board").textContent).toBe("b_b");
    expect(screen.getByTestId("view").textContent).toBe("graph");
    expect(screen.getByTestId("selected").textContent).toBe("n_x");
    // The link is not rewritten by the act of honouring it.
    expect(window.location.search).toContain("node=n_x");
  });

  it("writes the board and the projection as history entries, and a task without one", async () => {
    vi.mocked(api.listBoards).mockResolvedValue({
      boards: [board("b_a"), board("b_b")],
    });
    vi.mocked(api.getGraph).mockImplementation(async (id) =>
      id === "b_a"
        ? graph(id, { work_nodes: [{ id: "n_1" } as WorkNode] })
        : graph(id),
    );
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    await act(async () => Promise.resolve());

    // The first board is a replacement: arriving somewhere is not a move to undo.
    expect(window.location.search).toBe("?board=b_a");
    const arrived = window.history.length;

    fireEvent.click(screen.getByText("Show graph"));
    expect(window.location.search).toBe("?board=b_a&view=graph");
    expect(window.history.length).toBe(arrived + 1);

    fireEvent.click(screen.getByText("Select interstitial"));
    expect(window.location.search).toBe("?board=b_a&view=graph&node=n_between");
    // Opening a task is not a navigation: Back still returns to the board.
    expect(window.history.length).toBe(arrived + 1);
  });

  it("moves the projection and the open task when the history does", async () => {
    vi.mocked(api.listBoards).mockResolvedValue({
      boards: [board("b_a"), board("b_b")],
    });
    vi.mocked(api.getGraph).mockImplementation(async (id) =>
      id === "b_a"
        ? graph(id, { work_nodes: [{ id: "n_1" } as WorkNode] })
        : graph(id),
    );
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    await act(async () => Promise.resolve());
    fireEvent.click(screen.getByText("Show graph"));
    fireEvent.click(screen.getByText("Select interstitial"));

    window.history.replaceState(null, "", "/?board=b_a");
    await act(async () => {
      window.dispatchEvent(new PopStateEvent("popstate"));
      await Promise.resolve();
    });

    expect(screen.getByTestId("view").textContent).toBe("board");
    expect(screen.getByTestId("selected").textContent).toBe("none");
    expect(screen.getByTestId("board").textContent).toBe("b_a");
  });
});

describe("the board filter", () => {
  const task = (
    id: string,
    title: string,
    overrides: Record<string, unknown> = {},
  ) =>
    ({
      id,
      title,
      body: "",
      executor_profile_id: null,
      executor_platform: null,
      ...overrides,
    }) as unknown as WorkNode;

  it("narrows the tasks by words in the title or the body", () => {
    const filtered = applyBoardFilters(
      graph("b_a", {
        work_nodes: [
          task("n_1", "Ship the palette", { body: "keyboard first" }),
          task("n_2", "Read the logs"),
        ],
      }),
      { text: "keyboard", status: "all", executor: null },
    );

    expect(filtered?.work_nodes.map((node) => node.id)).toEqual(["n_1"]);
    // The stages are not the filter's business: a narrowed lane is still a lane.
    expect(filtered?.stage_nodes).toEqual([]);
  });

  it("narrows by the state of each task's latest run", () => {
    const filtered = applyBoardFilters(
      graph("b_a", {
        work_nodes: [task("n_1", "One"), task("n_2", "Two")],
        runs: [
          { id: 1, node_id: "n_1", status: "failed" },
          { id: 2, node_id: "n_1", status: "running" },
          { id: 3, node_id: "n_2", status: "failed" },
        ] as never,
      }),
      { text: "", status: "failed", executor: null },
    );

    // n_1 is running now, however many times it failed before.
    expect(filtered?.work_nodes.map((node) => node.id)).toEqual(["n_2"]);
  });

  it("narrows by the executor a task names, or by it naming none", () => {
    const tasks = [
      task("n_1", "Profile", { executor_profile_id: "p_1" }),
      task("n_2", "Platform", { executor_platform: "claude" }),
      task("n_3", "Inherited"),
    ];
    const byProfile = applyBoardFilters(graph("b_a", { work_nodes: tasks }), {
      text: "",
      status: "all",
      executor: "p_1",
    });
    const unassigned = applyBoardFilters(graph("b_a", { work_nodes: tasks }), {
      text: "",
      status: "all",
      executor: "unassigned",
    });

    expect(byProfile?.work_nodes.map((node) => node.id)).toEqual(["n_1"]);
    expect(unassigned?.work_nodes.map((node) => node.id)).toEqual(["n_3"]);
  });

  it("hands back the engine's own graph when no filter is set", () => {
    const original = graph("b_a", { work_nodes: [task("n_1", "One")] });

    expect(
      applyBoardFilters(original, { text: "", status: "all", executor: null }),
    ).toBe(original);
  });

  it("narrows what the views draw and leaves the engine's answer whole", async () => {
    vi.mocked(api.listBoards).mockResolvedValue({ boards: [board("b_a")] });
    vi.mocked(api.getGraph).mockResolvedValue(
      graph("b_a", {
        work_nodes: [task("n_1", "It matches"), task("n_2", "It does not")],
      }),
    );
    render(
      <BoardProvider>
        <Probe />
      </BoardProvider>,
    );
    await act(async () => Promise.resolve());
    await act(async () => Promise.resolve());
    expect(screen.getByTestId("visible").textContent).toBe("2");

    fireEvent.click(screen.getByText("Filter"));

    expect(screen.getByTestId("visible").textContent).toBe("1");
    expect(screen.getByTestId("all").textContent).toBe("2");

    fireEvent.click(screen.getByText("Clear filter"));
    expect(screen.getByTestId("visible").textContent).toBe("2");
  });
});
