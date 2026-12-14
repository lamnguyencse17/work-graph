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

interface BoardState {
  boards: BoardSummary[];
  boardId: string | null;
  graph: BoardGraph | null;
  profiles: ProviderProfileSummary[];
  selectedNodeId: string | null;
  view: ViewMode;
  loading: boolean;
  error: string | null;
  /**
   * The board list could not be read. The switcher hides itself rather than
   * offering a menu that would always be empty.
   */
  boardListFailed: boolean;
}

interface BoardActions {
  selectBoard: (id: string) => Promise<void>;
  selectNode: (id: string | null) => void;
  setView: (view: ViewMode) => void;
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
  const [state, setState] = useState<BoardState>({
    boards: [],
    boardId: null,
    graph: null,
    profiles: [],
    selectedNodeId: null,
    view: "board",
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
            graph,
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
        graph: preserveGraph ? current.graph : null,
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
      const firstBoard = boardsResult.value.boards[0] ?? null;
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
        const graph = state.graph;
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
    [state.graph, reloadAfterAction, runAction],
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
        current.graph !== null && current.graph.board.id === updated.id
          ? { ...current.graph, board: updated }
          : current.graph,
    }));
    return updated;
  }, []);

  const value = useMemo<BoardState & BoardActions>(
    () => ({
      ...state,
      selectBoard,
      selectNode: (id) =>
        setState((current) => ({ ...current, selectedNodeId: id })),
      setView: (view) => setState((current) => ({ ...current, view })),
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
