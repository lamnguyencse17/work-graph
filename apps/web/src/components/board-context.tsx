"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ApiError, api, type RunRetryInput } from "@/lib/api";
import { isBoardStateEvent, openBoardStream } from "@/lib/board-stream";
import { splitEdgeForInsertion } from "@/lib/edge-insertion";
import {
  latestRunsByNode,
  taskStatusOf,
  type TaskStatus,
} from "@/lib/dependency-graph";
import type {
  BoardGraph,
  BoardSummary,
  CreateBoardInput,
  CreateEdgeInput,
  CreateNodeInput,
  CreateProviderProfileInput,
  CreateStageInput,
  InsertNodeOnEdgeInput,
  ProviderProfileSummary,
  TransitionInput,
  UpdateBoardInput,
  UpdateNodeInput,
  UpdateProviderProfileInput,
  UpdateStageInput,
} from "@/lib/types";
import type { Event, Run } from "@work-graph/contracts";

export type ViewMode = "board" | "graph";

/** Which layer the graph canvas draws, kept here so it survives a view switch. */
export type GraphLayer = "stages" | "dependencies";

/**
 * How a task's latest run reads, in the same buckets the board lane counts.
 * `idle` is a task with no run, or one that finished.
 */
export type TaskStatusFilter = "all" | TaskStatus;

/**
 * The quick filter over the board. `executor` is a provider-profile id, a
 * platform (`hermes` / `claude`), or `unassigned` for a task that names neither
 * and so inherits whatever its stage or board resolves.
 */
export interface BoardFilters {
  text: string;
  status: TaskStatusFilter;
  executor: string | null;
}

export const EMPTY_FILTERS: BoardFilters = {
  text: "",
  status: "all",
  executor: null,
};

/**
 * The board's own projection with the filter applied to its tasks, and nothing
 * else touched: stages keep their lanes so a filter narrows what is in them
 * rather than rearranging the board. A filter that names nothing is the graph
 * itself, so an unfiltered board is referentially equal to the engine's answer
 * and no view re-renders for a filter nobody set.
 */
export function applyBoardFilters(
  graph: BoardGraph | null,
  filters: BoardFilters,
  runs: readonly Run[] = graph?.runs ?? [],
): BoardGraph | null {
  if (graph === null) return null;
  const needle = filters.text.trim().toLowerCase();
  if (needle === "" && filters.status === "all" && filters.executor === null) {
    return graph;
  }
  const latest = latestRunsByNode(runs);
  const workNodes = graph.work_nodes.filter((node) => {
    if (
      needle !== "" &&
      !`${node.title} ${node.body}`.toLowerCase().includes(needle)
    ) {
      return false;
    }
    if (
      filters.status !== "all" &&
      taskStatusOf(latest.get(node.id)) !== filters.status
    ) {
      return false;
    }
    if (filters.executor !== null) {
      const namesExecutor =
        node.executor_profile_id !== null
          ? node.executor_profile_id === filters.executor
          : node.executor_platform !== null &&
            node.executor_platform === filters.executor;
      const unassigned =
        filters.executor === "unassigned" &&
        node.executor_profile_id === null &&
        node.executor_platform === null;
      if (!namesExecutor && !unassigned) return false;
    }
    return true;
  });
  return workNodes.length === graph.work_nodes.length
    ? graph
    : { ...graph, work_nodes: workNodes };
}

/**
 * What a reload has to bring back: the board, the projection, the open task, and
 * the settings tab a person was on. It is read from the address bar rather than
 * from storage so a link is the state and Back is a real move.
 */
export interface UrlState {
  board: string | null;
  view: ViewMode;
  node: string | null;
  /** The settings tab, which is also what makes the dialog open at all. */
  tab: "executors" | "board" | null;
}

const KNOWN_TABS: ReadonlySet<string> = new Set(["executors", "board"]);

function knownTab(tab: string | null): UrlState["tab"] {
  return tab !== null && KNOWN_TABS.has(tab)
    ? tab === "board"
      ? "board"
      : "executors"
    : null;
}

export function readUrlState(href?: string): UrlState {
  const search =
    href === undefined
      ? typeof window === "undefined"
        ? ""
        : window.location.search
      : new URL(href).search;
  const params = new URLSearchParams(search);
  const view = params.get("view");
  const board = params.get("board");
  const node = params.get("node");
  return {
    board: board === null || board === "" ? null : board,
    view: view === "graph" ? "graph" : "board",
    node: node === null || node === "" ? null : node,
    tab: knownTab(params.get("tab")),
  };
}

/**
 * Writes the state a view knows about into the address bar and leaves the rest
 * of the query alone, so the settings tab and the board do not overwrite each
 * other's parameter. `push` makes a move a history entry — a board switch or a
 * projection switch, which is what Back should undo — and `replace` folds a
 * change into the current entry, which is what opening a task is.
 */
export function writeUrlState(
  next: Partial<UrlState>,
  mode: "push" | "replace" = "replace",
): void {
  if (typeof window === "undefined") return;
  const params = new URLSearchParams(window.location.search);
  const entries: Array<[keyof UrlState, string | null | undefined]> = [
    ["board", next.board],
    ["view", next.view],
    ["node", next.node],
    ["tab", next.tab],
  ];
  for (const [key, value] of entries) {
    if (value === undefined) continue;
    // The default projection is the absence of the parameter, so a board and a
    // view read the same in the address bar as they did before.
    if (
      value === null ||
      value === "" ||
      (key === "view" && value === "board")
    ) {
      params.delete(key);
    } else {
      params.set(key, value);
    }
  }
  const search = params.toString();
  const url = `${window.location.pathname}${search === "" ? "" : `?${search}`}${window.location.hash}`;
  if (
    url ===
    `${window.location.pathname}${window.location.search}${window.location.hash}`
  ) {
    return;
  }
  if (mode === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}

interface BoardState {
  boards: BoardSummary[];
  boardId: string | null;
  /**
   * The engine's answer for the open board, whole. The palette searches it, so a
   * task hidden by the filter is still reachable from the keyboard.
   */
  allGraph: BoardGraph | null;
  /** What the views draw: `allGraph` with the board filter applied. */
  graph: BoardGraph | null;
  profiles: ProviderProfileSummary[];
  selectedNodeId: string | null;
  view: ViewMode;
  graphLayer: GraphLayer;
  filters: BoardFilters;
  loading: boolean;
  error: string | null;
  /**
   * The board list could not be read. The switcher hides itself rather than
   * offering a menu that would always be empty.
   */
  boardListFailed: boolean;
}

/**
 * The state the provider holds. The graph is not in it: what the views draw is
 * derived from the engine's answer and the filter, so there is one place a
 * filtered board can come from.
 */
type BoardStoreState = Omit<BoardState, "graph">;

interface BoardActions {
  selectBoard: (id: string) => Promise<void>;
  selectNode: (id: string | null) => void;
  setView: (view: ViewMode) => void;
  setGraphLayer: (layer: GraphLayer) => void;
  /** Replaces the quick filter over the board's tasks. */
  setFilters: (filters: BoardFilters) => void;
  clearFilters: () => void;
  createBoard: (input: CreateBoardInput) => Promise<void>;
  createNode: (input: CreateNodeInput) => Promise<void>;
  createStage: (input: CreateStageInput) => Promise<void>;
  updateNode: (id: string, input: UpdateNodeInput) => Promise<void>;
  updateStage: (id: string, input: UpdateStageInput) => Promise<void>;
  deleteNode: (id: string, options?: { archive?: boolean }) => Promise<void>;
  /** Removes a card for good: it leaves every view and cannot come back. */
  purgeNode: (id: string) => Promise<void>;
  deleteStage: (id: string) => Promise<void>;
  createEdge: (input: CreateEdgeInput) => Promise<void>;
  deleteEdge: (id: string) => Promise<void>;
  insertNodeOnEdge: (
    edgeId: string,
    input: InsertNodeOnEdgeInput,
  ) => Promise<void>;
  transitionNode: (id: string, input: TransitionInput) => Promise<void>;
  retryRun: (runId: number, input: RunRetryInput) => Promise<void>;
  startRun: (nodeId: string) => Promise<Run>;
  createProfile: (
    input: CreateProviderProfileInput,
  ) => Promise<ProviderProfileSummary>;
  updateProfile: (
    id: string,
    input: UpdateProviderProfileInput,
  ) => Promise<ProviderProfileSummary>;
  deleteProfile: (id: string) => Promise<void>;
  updateBoardSettings: (input: UpdateBoardInput) => Promise<BoardSummary>;
  refresh: () => Promise<void>;
  clearError: () => void;
  /**
   * Follow the board stream without opening a second connection. A panel folds the
   * events it needs — a question settling, for one — and the board keeps reading
   * the graph for the events that change its own state.
   */
  subscribe: (listener: (event: Event) => void) => () => void;
}

const BoardContext = createContext<(BoardState & BoardActions) | null>(null);

function messageFor(error: unknown): string {
  return error instanceof Error ? error.message : "The request failed.";
}

export function BoardProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<BoardStoreState>({
    boards: [],
    boardId: null,
    allGraph: null,
    profiles: [],
    selectedNodeId: null,
    view: "board",
    graphLayer: "stages",
    filters: EMPTY_FILTERS,
    loading: true,
    error: null,
    boardListFailed: false,
  });

  const requestGeneration = useRef(0);
  const activeBoardId = useRef<string | null>(null);
  const listeners = useRef(new Set<(event: Event) => void>());

  const subscribe = useCallback((listener: (event: Event) => void) => {
    listeners.current.add(listener);
    return () => {
      listeners.current.delete(listener);
    };
  }, []);

  const loadGraph = useCallback(async (boardId: string, generation: number) => {
    const graph = await api.getGraph(boardId);
    if (
      generation !== requestGeneration.current ||
      activeBoardId.current !== boardId
    ) {
      return;
    }
    setState((current) =>
      current.boardId === boardId
        ? {
            ...current,
            allGraph: graph,
            selectedNodeId:
              (current.selectedNodeId !== null &&
                graph.work_nodes.some(
                  (node) => node.id === current.selectedNodeId,
                )) ||
              graph.stage_nodes.some(
                (node) => node.id === current.selectedNodeId,
              )
                ? current.selectedNodeId
                : null,
            loading: false,
            error: null,
          }
        : current,
    );
  }, []);

  const beginBoardLoad = useCallback(
    (id: string | null, preserveGraph: boolean) => {
      const generation = ++requestGeneration.current;
      activeBoardId.current = id;
      setState((current) => ({
        ...current,
        boardId: id,
        allGraph: preserveGraph ? current.allGraph : null,
        selectedNodeId: preserveGraph ? current.selectedNodeId : null,
        loading: id !== null,
        error: null,
      }));
      return generation;
    },
    [],
  );

  const selectBoard = useCallback(
    async (id: string) => {
      const generation = beginBoardLoad(id, activeBoardId.current === id);
      try {
        await loadGraph(id, generation);
      } catch (error) {
        if (generation !== requestGeneration.current) return;
        setState((current) => ({
          ...current,
          loading: false,
          error: messageFor(error),
        }));
      }
    },
    [beginBoardLoad, loadGraph],
  );

  const refresh = useCallback(async () => {
    const id = activeBoardId.current;
    if (id === null) return;
    const generation = beginBoardLoad(id, true);
    try {
      await loadGraph(id, generation);
    } catch (error) {
      if (generation !== requestGeneration.current) return;
      setState((current) => ({
        ...current,
        loading: false,
        error: messageFor(error),
      }));
    }
  }, [beginBoardLoad, loadGraph]);

  /**
   * A started run moves on the engine, not on this screen. The board stream
   * says when its state changed; one graph read after a burst of frames keeps
   * the card's run state, the active count, and the task panel in step.
   */
  useEffect(() => {
    const boardId = state.boardId;
    if (boardId === null || typeof EventSource === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const unsubscribe = openBoardStream(boardId, (event) => {
      for (const listener of listeners.current) listener(event);
      if (!isBoardStateEvent(event) || timer !== null) return;
      timer = setTimeout(() => {
        timer = null;
        void refresh().catch(() => undefined);
      }, 250);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [state.boardId, refresh]);

  const reloadAfterAction = useCallback(
    async (boardId: string) => {
      if (activeBoardId.current !== boardId) return;
      const generation = ++requestGeneration.current;
      try {
        await loadGraph(boardId, generation);
      } catch (error) {
        if (
          generation === requestGeneration.current &&
          activeBoardId.current === boardId
        ) {
          setState((current) => ({
            ...current,
            loading: false,
            error: messageFor(error),
          }));
        }
        throw error;
      }
    },
    [loadGraph],
  );

  useEffect(() => {
    let active = true;
    const generation = requestGeneration.current;
    void (async () => {
      // The board list decides whether the switcher exists at all, so its
      // failure is tracked separately from a provider-profile failure that
      // still leaves a usable board.
      const [boardsResult, profilesResult] = await Promise.allSettled([
        api.listBoards(),
        api.listProviderProfiles(),
      ]);
      if (!active || generation !== requestGeneration.current) return;
      if (boardsResult.status === "rejected") {
        setState((current) => ({
          ...current,
          loading: false,
          boardListFailed: true,
          error: messageFor(boardsResult.reason),
        }));
        return;
      }
      const failure =
        profilesResult.status === "rejected"
          ? messageFor(profilesResult.reason)
          : null;
      // The address bar names the board a reload returns to; a board that is no
      // longer in the list falls back to the first one rather than to nothing.
      const wanted = readUrlState().board;
      const firstBoard =
        boardsResult.value.boards.find((board) => board.id === wanted) ??
        boardsResult.value.boards[0] ??
        null;
      const loadGeneration = beginBoardLoad(firstBoard?.id ?? null, false);
      setState((current) => ({
        ...current,
        boards: boardsResult.value.boards,
        boardListFailed: false,
        profiles:
          profilesResult.status === "fulfilled"
            ? profilesResult.value.profiles
            : current.profiles,
        ...(failure === null ? {} : { error: failure }),
      }));
      if (firstBoard !== null) await loadGraph(firstBoard.id, loadGeneration);
    })();
    return () => {
      active = false;
    };
  }, [beginBoardLoad, loadGraph]);

  // The address bar is the workspace: a reload returns to the board, the
  // projection, and the task that were open. What was last written is held in a
  // ref so a re-render for some other reason cannot push a second history entry
  // for a state that did not change.
  const lastUrl = useRef<{
    board: string | null;
    view: ViewMode;
    node: string | null;
  } | null>(null);
  // A task named by a link is applied once the board it lives on has answered;
  // writing the address bar before then would erase the link being honoured.
  const pendingNode = useRef<string | null>(null);
  const hydrated = useRef(false);

  useEffect(() => {
    const url = readUrlState();
    lastUrl.current = { board: url.board, view: url.view, node: url.node };
    pendingNode.current = url.node;
    hydrated.current = true;
    if (url.view === "graph") {
      setState((current) => ({ ...current, view: "graph" }));
    }
  }, []);

  useEffect(() => {
    if (!hydrated.current) return;
    if (pendingNode.current !== null) return;
    const current = {
      board: state.boardId,
      view: state.view,
      node: state.selectedNodeId,
    };
    const last = lastUrl.current;
    if (
      last !== null &&
      last.board === current.board &&
      last.view === current.view &&
      last.node === current.node
    ) {
      return;
    }
    if (current.board === null) {
      lastUrl.current = current;
      return;
    }
    // A board switch or a projection switch is a move Back should undo. Opening
    // a task is not: it folds into the entry that was already there, so the
    // history does not fill with one entry per card a person looked at.
    const push =
      last !== null &&
      (last.board !== current.board || last.view !== current.view);
    writeUrlState(current, push ? "push" : "replace");
    lastUrl.current = current;
  }, [state.boardId, state.view, state.selectedNodeId]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    function onPopState(): void {
      const url = readUrlState();
      lastUrl.current = { board: url.board, view: url.view, node: url.node };
      pendingNode.current = url.node;
      setState((current) => ({
        ...current,
        view: url.view,
        selectedNodeId: url.node,
      }));
      if (url.board !== null && url.board !== activeBoardId.current) {
        void selectBoard(url.board);
      }
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [selectBoard]);

  useEffect(() => {
    const pending = pendingNode.current;
    if (pending === null || state.allGraph === null) return;
    const graph = state.allGraph;
    const known =
      graph.work_nodes.some((node) => node.id === pending) ||
      graph.stage_nodes.some((node) => node.id === pending);
    // Once the board that answered defines the task, or clearly does not, the
    // link has been honoured either way.
    if (state.loading) return;
    pendingNode.current = null;
    if (!known) return;
    setState((current) =>
      current.selectedNodeId === pending
        ? current
        : { ...current, selectedNodeId: pending },
    );
  }, [state.allGraph, state.loading]);

  const runAction = useCallback(async (action: () => Promise<void>) => {
    const generation = ++requestGeneration.current;
    const boardId = activeBoardId.current;
    setState((current) => ({ ...current, loading: true, error: null }));
    try {
      await action();
    } catch (error) {
      if (
        generation !== requestGeneration.current ||
        activeBoardId.current !== boardId
      ) {
        throw error;
      }
      setState((current) => ({
        ...current,
        loading: false,
        error: messageFor(error),
      }));
      throw error;
    }
  }, []);

  const createBoard = useCallback(
    async (input: CreateBoardInput) => {
      await runAction(async () => {
        const board = await api.createBoard(input);
        setState((current) => ({
          ...current,
          boards: [...current.boards, board],
        }));
        await selectBoard(board.id);
      });
    },
    [selectBoard, runAction],
  );

  const createNode = useCallback(
    async (input: CreateNodeInput) => {
      await runAction(async () => {
        await api.createNode(input);
        await reloadAfterAction(input.board_id);
      });
    },
    [reloadAfterAction, runAction],
  );

  const createStage = useCallback(
    async (input: CreateStageInput) => {
      await runAction(async () => {
        await api.createStage(input);
        await reloadAfterAction(input.board_id);
      });
    },
    [reloadAfterAction, runAction],
  );

  const updateStage = useCallback(
    async (id: string, input: UpdateStageInput) => {
      await runAction(async () => {
        const boardId = activeBoardId.current;
        await api.updateStage(id, input);
        if (boardId !== null) await reloadAfterAction(boardId);
      });
    },
    [reloadAfterAction, runAction],
  );

  const updateNode = useCallback(
    async (id: string, input: UpdateNodeInput) => {
      await runAction(async () => {
        const boardId = activeBoardId.current;
        await api.updateNode(id, input);
        if (boardId !== null) await reloadAfterAction(boardId);
      });
    },
    [reloadAfterAction, runAction],
  );

  /**
   * Deletes any node by id. With `archive` the engine keeps the node and its
   * runs and marks it archived; without it, run history is refused with
   * `NODE_HAS_RUNS` and the screen's confirmation has already offered archive.
   */
  const deleteNode = useCallback(
    async (id: string, options: { archive?: boolean } = {}) => {
      await runAction(async () => {
        const boardId = activeBoardId.current;
        await api.deleteNode(id, options);
        if (boardId !== null) await reloadAfterAction(boardId);
        setState((current) =>
          current.selectedNodeId === id
            ? { ...current, selectedNodeId: null }
            : current,
        );
      });
    },
    [reloadAfterAction, runAction],
  );

  const purgeNode = useCallback(
    async (id: string) => {
      await runAction(async () => {
        const boardId = activeBoardId.current;
        await api.purgeNode(id);
        if (boardId !== null) await reloadAfterAction(boardId);
        setState((current) =>
          current.selectedNodeId === id
            ? { ...current, selectedNodeId: null }
            : current,
        );
      });
    },
    [reloadAfterAction, runAction],
  );

  const deleteStage = useCallback(
    async (id: string) => {
      await deleteNode(id);
    },
    [deleteNode],
  );

  const createEdge = useCallback(
    async (input: CreateEdgeInput) => {
      await runAction(async () => {
        await api.createEdge(input);
        await reloadAfterAction(input.board_id);
      });
    },
    [reloadAfterAction, runAction],
  );

  const deleteEdge = useCallback(
    async (id: string) => {
      await runAction(async () => {
        const boardId = activeBoardId.current;
        await api.deleteEdge(id);
        if (boardId !== null) await reloadAfterAction(boardId);
      });
    },
    [reloadAfterAction, runAction],
  );

  const insertNodeOnEdge = useCallback(
    async (edgeId: string, input: InsertNodeOnEdgeInput) => {
      await runAction(async () => {
        const graph = state.allGraph;
        const edge = graph?.edges.find((candidate) => candidate.id === edgeId);
        if (graph === null || edge === undefined) {
          throw new Error("The selected edge is unavailable.");
        }
        // `work_nodes` is the one list of cards: the `nodes` alias that repeated
        // a placed subset of it was removed with the column projection.
        const source = graph.work_nodes.find(
          (node) => node.id === edge.source_node_id,
        );
        if (source === undefined) {
          throw new Error("The source node is unavailable.");
        }
        const created = await api.createNode({
          board_id: edge.board_id,
          stage_node_id: null,
          workflow_state: source.workflow_state,
          title: input.title,
          body: input.body,
        });
        const [incoming, outgoing] = splitEdgeForInsertion(edge, created.id);
        try {
          await api.createEdge(incoming);
          await api.createEdge(outgoing);
          await api.deleteEdge(edge.id);
        } catch (error) {
          await reloadAfterAction(edge.board_id).catch(() => undefined);
          throw error;
        }
        await reloadAfterAction(edge.board_id);
      });
    },
    [state.allGraph, reloadAfterAction, runAction],
  );

  const transitionNode = useCallback(
    async (id: string, input: TransitionInput) => {
      await runAction(async () => {
        const boardId = activeBoardId.current;
        const result = await api.transitionNode(id, input);
        if (!result.accepted) {
          throw new Error(`Transition rejected: ${result.reason}`);
        }
        if (boardId !== null) await reloadAfterAction(boardId);
      });
    },
    [reloadAfterAction, runAction],
  );

  const retryRun = useCallback(
    async (runId: number, input: RunRetryInput) => {
      await runAction(async () => {
        const boardId = activeBoardId.current;
        await api.retryRun(runId, input);
        if (boardId !== null) await reloadAfterAction(boardId);
      });
    },
    [reloadAfterAction, runAction],
  );

  /**
   * Starts a run and returns it, so the panel can show the queued run before
   * the graph reload lands. The reload is what puts it on the board.
   */
  const startRun = useCallback(
    async (nodeId: string) => {
      const result = await api.startRun(nodeId);
      const boardId = activeBoardId.current;
      if (boardId !== null) await reloadAfterAction(boardId);
      return result.run;
    },
    [reloadAfterAction],
  );

  const createProfile = useCallback(
    async (input: CreateProviderProfileInput) => {
      const profile = await api.createProviderProfile(input);
      setState((current) => ({
        ...current,
        profiles: [...current.profiles, profile],
      }));
      return profile;
    },
    [],
  );

  const updateProfile = useCallback(
    async (id: string, input: UpdateProviderProfileInput) => {
      const profile = await api.updateProviderProfile(id, input);
      setState((current) => ({
        ...current,
        profiles: current.profiles.map((candidate) =>
          candidate.id === profile.id ? profile : candidate,
        ),
      }));
      return profile;
    },
    [],
  );

  const deleteProfile = useCallback(async (id: string) => {
    await api.deleteProviderProfile(id);
    setState((current) => ({
      ...current,
      profiles: current.profiles.filter((profile) => profile.id !== id),
    }));
  }, []);

  /**
   * Board settings change the board's name, goal, and default executor. The
   * board list and the open graph are both taken from the engine's 200 so the
   * header and the swatch of default-executor text cannot disagree.
   */
  const updateBoardSettings = useCallback(async (input: UpdateBoardInput) => {
    const boardId = activeBoardId.current;
    if (boardId === null) throw new Error("No board is selected.");
    const updated = await api.updateBoard(boardId, input);
    setState((current) => ({
      ...current,
      boards: current.boards.map((board) =>
        board.id === updated.id ? updated : board,
      ),
      graph:
        current.allGraph !== null && current.allGraph.board.id === updated.id
          ? { ...current.allGraph, board: updated }
          : current.allGraph,
    }));
    return updated;
  }, []);

  // What the views draw. A filter is a lens over the board, so it is derived
  // here rather than written into the state the engine answered with.
  const visibleGraph = useMemo(
    () =>
      applyBoardFilters(
        state.allGraph,
        state.filters,
        state.allGraph?.runs ?? [],
      ),
    [state.allGraph, state.filters],
  );

  const value = useMemo<BoardState & BoardActions>(
    () => ({
      ...state,
      graph: visibleGraph,
      selectBoard,
      selectNode: (id) =>
        setState((current) => ({ ...current, selectedNodeId: id })),
      setView: (view) => setState((current) => ({ ...current, view })),
      setGraphLayer: (graphLayer) =>
        setState((current) => ({ ...current, graphLayer })),
      setFilters: (filters) => setState((current) => ({ ...current, filters })),
      clearFilters: () =>
        setState((current) => ({ ...current, filters: EMPTY_FILTERS })),
      createBoard,
      createNode,
      createStage,
      updateNode,
      updateStage,
      deleteNode,
      purgeNode,
      deleteStage,
      createEdge,
      deleteEdge,
      insertNodeOnEdge,
      transitionNode,
      retryRun,
      startRun,
      createProfile,
      updateProfile,
      deleteProfile,
      updateBoardSettings,
      refresh,
      subscribe,
      clearError: () => setState((current) => ({ ...current, error: null })),
    }),
    [
      state,
      visibleGraph,
      selectBoard,
      createBoard,
      createNode,
      createStage,
      updateNode,
      updateStage,
      deleteNode,
      purgeNode,
      deleteStage,
      createEdge,
      deleteEdge,
      insertNodeOnEdge,
      transitionNode,
      retryRun,
      startRun,
      createProfile,
      updateProfile,
      deleteProfile,
      updateBoardSettings,
      refresh,
      subscribe,
    ],
  );

  return (
    <BoardContext.Provider value={value}>{children}</BoardContext.Provider>
  );
}

export function useBoard(): BoardState & BoardActions {
  const value = useContext(BoardContext);
  if (value === null) {
    throw new Error("useBoard must be used inside BoardProvider");
  }
  return value;
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}
