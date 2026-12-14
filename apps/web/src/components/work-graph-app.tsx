"use client";
import "@/app/board.css";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Circle,
  Command,
  GitBranch,
  KanbanSquare,
  PanelLeft,
  Plus,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";
import {
  BoardProvider,
  readUrlState,
  useBoard,
  writeUrlState,
  type BoardFilters,
  type TaskStatusFilter,
} from "./board-context";
import { AttentionBell, AttentionInbox } from "./attention-inbox";
import { AddTaskDialog, CreateBoardDialog } from "./create-dialogs";
import { BoardSwitcher } from "./board-switcher";
import { BoardView } from "./board-view";
import { CommandPalette, type PaletteCommand } from "./command-palette";
import { GraphView } from "./graph-view";
import { NodeWorkspace } from "./node-workspace";
import { SettingsDialog, type SettingsTab } from "./settings";
import { deriveAttention } from "../lib/attention";
import { latestRunsByNode, taskStatusOf } from "../lib/dependency-graph";
import { isActiveRun, platformLabel } from "../lib/view-model";

const STATUS_FILTERS: ReadonlyArray<{
  value: TaskStatusFilter;
  label: string;
}> = [
  { value: "all", label: "Any status" },
  { value: "active", label: "Active" },
  { value: "waiting", label: "Waiting" },
  { value: "failed", label: "Failed" },
  { value: "idle", label: "Not started" },
];

/**
 * A key pressed while a field has the caret is text, not a shortcut. The two
 * exceptions are stated where they are handled: `Escape` and `⌘Enter`.
 */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    target.isContentEditable
  );
}

/** The nearest form a composer or dialog body was typed into. */
function formOf(target: EventTarget | null): HTMLFormElement | null {
  return target instanceof HTMLElement ? target.closest("form") : null;
}

/**
 * The quick filter over the board's tasks: words, the state of their latest run,
 * and the executor they resolve to. It narrows the drawing, not the board's
 * data — clearing it brings every task back without a reload.
 */
function BoardFilterBar() {
  const board = useBoard();
  const graph = board.graph;
  if (graph === null) return null;
  const filters = board.filters;
  const filtered =
    filters.text !== "" ||
    filters.status !== "all" ||
    filters.executor !== null;
  const visible = graph.work_nodes.length;
  const total = board.allGraph?.work_nodes.length ?? visible;
  const executors = [
    ...board.profiles.map((profile) => ({
      value: profile.id,
      label: profile.name,
    })),
    { value: "hermes", label: platformLabel("hermes") },
    { value: "claude", label: platformLabel("claude") },
    { value: "unassigned", label: "Unassigned" },
  ];
  const update = (next: Partial<BoardFilters>): void => {
    board.setFilters({ ...filters, ...next });
  };

  return (
    <div className="board-filter" role="search" aria-label="Filter tasks">
      <input
        type="search"
        className="board-filter-text"
        aria-label="Filter tasks by text"
        placeholder="Filter tasks…"
        value={filters.text}
        onChange={(event) => update({ text: event.currentTarget.value })}
        onKeyDown={(event) => {
          if (event.key === "Escape" && filters.text !== "") {
            // Escape in the filter clears it rather than leaving the board with
            // a filter nobody can see the cause of.
            event.preventDefault();
            event.stopPropagation();
            update({ text: "" });
          }
        }}
      />
      <label className="board-filter-field">
        <span className="visually-hidden">Filter by status</span>
        <select
          aria-label="Filter by status"
          value={filters.status}
          onChange={(event) =>
            update({ status: event.currentTarget.value as TaskStatusFilter })
          }
        >
          {STATUS_FILTERS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      <label className="board-filter-field">
        <span className="visually-hidden">Filter by executor</span>
        <select
          aria-label="Filter by executor"
          value={filters.executor ?? ""}
          onChange={(event) =>
            update({
              executor:
                event.currentTarget.value === ""
                  ? null
                  : event.currentTarget.value,
            })
          }
        >
          <option value="">Any executor</option>
          {executors.map((executor) => (
            <option key={executor.value} value={executor.value}>
              {executor.label}
            </option>
          ))}
        </select>
      </label>
      <output className="board-filter-count" aria-live="polite">
        {filtered ? `${visible} of ${total} tasks` : `${total} tasks`}
      </output>
      {filtered ? (
        <button
          type="button"
          className="board-filter-clear"
          onClick={board.clearFilters}
        >
          Clear
        </button>
      ) : null}
    </div>
  );
}

function Shell() {
  const board = useBoard();
  // One Settings surface, not two: the toolbar carries a single button and the
  // dialog itself decides which tab it opens on.
  const [dialog, setDialog] = useState<"board" | "task" | "settings" | null>(
    null,
  );
  // Where Settings opens: the toolbar button leaves the dialog to choose, the
  // board menu names the surface it was asked for.
  const [settingsTab, setSettingsTab] = useState<SettingsTab | undefined>(
    undefined,
  );
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [acknowledgedRunIds, setAcknowledgedRunIds] = useState<number[]>([]);
  // The rail gives its width to the board when it is collapsed; the choice lives
  // for the session, which is as long as a person stays on one board.
  const [railOpen, setRailOpen] = useState(true);
  // The collapsed rail's bell stands in for the inbox; opening it focuses the
  // panel so the click lands where the person was looking.
  const inboxRef = useRef<HTMLElement | null>(null);
  // The engine's answer, not the filtered projection: the rail keeps reporting a
  // task that needs attention even while the board is filtered down to others.
  const graph = board.allGraph;
  const selectedNode =
    graph?.work_nodes.find((node) => node.id === board.selectedNodeId) ??
    graph?.stage_nodes.find((node) => node.id === board.selectedNodeId) ??
    null;
  // Stages in board order: the task dialog offers them as a list, and the
  // topbar action is only meaningful when at least one exists.
  const stages = useMemo(
    () =>
      [...(graph?.stage_nodes ?? [])].sort(
        (left, right) => left.order - right.order,
      ),
    [graph],
  );
  // Derived per render so the staleness judgment uses the current clock.
  const attention =
    graph === null
      ? []
      : deriveAttention({
          runs: graph.runs,
          interactions: graph.interactions,
          nodes: [...graph.work_nodes, ...graph.stage_nodes],
          selectedNodeId: board.selectedNodeId,
          acknowledgedRunIds,
          now: new Date().toISOString(),
        });
  const activeRuns = graph?.runs.filter(isActiveRun).length ?? 0;

  /**
   * The dialogs and the address bar move together. A settings tab is what
   * `?tab=` holds, so closing the dialog clears it and opening one names it —
   * written here rather than in an effect, because an effect fires once with the
   * dialog still closed and would erase a link it was about to honour.
   */
  const closeDialog = useCallback(() => {
    setDialog(null);
    writeUrlState({ tab: null });
  }, []);

  const openSettings = useCallback(
    (tab?: SettingsTab) => {
      const resolved = tab ?? (board.allGraph !== null ? "board" : "executors");
      setSettingsTab(resolved);
      setDialog("settings");
      writeUrlState({ tab: resolved });
    },
    [board.allGraph],
  );

  const openDialog = useCallback((next: "board" | "task") => {
    setDialog(next);
    writeUrlState({ tab: null });
  }, []);

  useEffect(() => {
    // A reload that carries a settings tab returns to that dialog, and Back and
    // Forward move the dialog with the rest of the address bar.
    const url = readUrlState();
    if (url.tab !== null) {
      setSettingsTab(url.tab);
      setDialog("settings");
    }
    function onPopState(): void {
      const next = readUrlState();
      if (next.tab === null) {
        setDialog((current) => (current === "settings" ? null : current));
        return;
      }
      setSettingsTab(next.tab);
      setDialog("settings");
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  /**
   * One key handler for the workbench. The modifiers come first because they are
   * valid with the caret in a field; the single letters come after the typing
   * guard, so a note that begins with "n" is a note.
   */
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      const modifier = event.metaKey || event.ctrlKey;
      if (modifier && event.key.toLowerCase() === "k") {
        // A dialog owns the keyboard while it covers the app.
        if (dialog !== null && !paletteOpen) return;
        event.preventDefault();
        setPaletteOpen((open) => !open);
        return;
      }
      if (modifier && event.key === "Enter") {
        // Submitting from the keyboard works in any composer, including the
        // textarea ones, which is why it is the form that is submitted and not
        // the field that is blamed for holding the caret.
        const form = formOf(event.target);
        if (form !== null) {
          event.preventDefault();
          form.requestSubmit();
        }
        return;
      }
      if (event.defaultPrevented || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      if (dialog !== null || paletteOpen) return;
      switch (event.key) {
        case "n":
        case "N":
          if (stages.length === 0) return;
          event.preventDefault();
          openDialog("task");
          return;
        case "b":
        case "B":
          board.setView("board");
          return;
        case "g":
        case "G":
          board.setView("graph");
          return;
        case "[":
          setRailOpen((open) => !open);
          return;
        default:
          return;
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [board, dialog, openDialog, paletteOpen, stages.length]);

  /**
   * Every board, every task, and the moves that are otherwise a trip to the
   * toolbar. Built from the engine's answer so a filtered-out task is still
   * reachable, and a task with a run in flight is offered "open", not "run".
   */
  const commands = useMemo<PaletteCommand[]>(() => {
    const list: PaletteCommand[] = [];
    for (const item of board.boards) {
      list.push({
        id: `board:${item.id}`,
        label: item.name,
        hint: item.id === board.boardId ? "current board" : "switch board",
        keywords: "board switch",
        group: "boards",
        run: () => void board.selectBoard(item.id),
      });
    }
    const latest = latestRunsByNode(graph?.runs ?? []);
    for (const task of graph?.work_nodes ?? []) {
      const state = taskStatusOf(latest.get(task.id));
      list.push({
        id: `task:${task.id}`,
        label: task.title,
        hint: "open task",
        keywords: `task open jump show ${task.workflow_state}`,
        group: "tasks",
        run: () => board.selectNode(task.id),
      });
      if (state !== "active" && task.workflow_state !== "archived") {
        list.push({
          id: `run:${task.id}`,
          label: task.title,
          hint: "start a run",
          keywords: "run start execute task",
          group: "tasks",
          run: () => {
            board.selectNode(task.id);
            void board.startRun(task.id).catch(() => undefined);
          },
        });
      }
    }
    list.push(
      {
        id: "action:new-task",
        label: "New task",
        hint: stages.length === 0 ? "needs a stage" : "N",
        keywords: "add create task",
        group: "actions",
        run: () => {
          if (stages.length > 0) openDialog("task");
        },
      },
      {
        id: "action:settings",
        label: "Open settings",
        keywords: "settings executors profiles",
        group: "actions",
        run: () => openSettings(),
      },
      {
        id: "action:board",
        label: "Show the board",
        hint: "B",
        keywords: "board kanban",
        group: "actions",
        run: () => board.setView("board"),
      },
      {
        id: "action:graph",
        label: "Show the graph",
        hint: "G",
        keywords: "graph canvas dependencies stages",
        group: "actions",
        run: () => board.setView("graph"),
      },
      {
        id: "action:refresh",
        label: "Refresh the board",
        keywords: "reload sync",
        group: "actions",
        run: () => void board.refresh(),
      },
    );
    return list;
  }, [board, graph, openDialog, openSettings, stages.length]);

  return (
    <div className={`app-shell ${railOpen ? "" : "rail-collapsed"}`}>
      <aside
        className="sidebar"
        aria-label="Workspace rail"
        data-tauri-drag-region
      >
        <div className="brand">
          <GitBranch size={20} />
          <span>Work Graph</span>
          <button
            type="button"
            className="rail-toggle"
            aria-label={railOpen ? "Collapse sidebar" : "Expand sidebar"}
            aria-expanded={railOpen}
            onClick={() => setRailOpen((open) => !open)}
          >
            <PanelLeft size={16} />
          </button>
        </div>
        <AttentionBell
          items={attention}
          onOpen={() => {
            setRailOpen(true);
            requestAnimationFrame(() => inboxRef.current?.focus());
          }}
        />
        <div className="sidebar-section-title">Boards</div>
        <nav className="board-list">
          {board.boards.map((item) => (
            <button
              key={item.id}
              type="button"
              className={`board-link ${item.id === board.boardId ? "active" : ""}`}
              aria-label={item.name}
              onClick={() => void board.selectBoard(item.id)}
            >
              <KanbanSquare size={16} />
              <span>{item.name}</span>
            </button>
          ))}
        </nav>
        <button
          type="button"
          className="sidebar-action"
          onClick={() => openDialog("board")}
        >
          <Plus size={16} />
          {/* The label lives in a span so a collapsed rail can hide it; as a bare
              text node it wrapped under the icon and spilled out of 64px. */}
          <span>New board</span>
        </button>
        <AttentionInbox
          sectionRef={inboxRef}
          items={attention}
          onSelect={board.selectNode}
          onAcknowledge={(runId) =>
            setAcknowledgedRunIds((current) => [...current, runId])
          }
          onApproveAdvances={(advances) => {
            for (const item of advances) {
              if (item.advance_to_state === null) continue;
              // Each card is moved on its own proposal, with the state its own
              // lane named: a batch is a shortcut through the clicks, not a
              // shortcut through the validation a single move gets.
              void board.transitionNode(item.node_id, {
                run_id: item.run_id,
                proposed_state: item.advance_to_state,
                summary: `Advanced from the attention inbox after run ${item.run_id} completed.`,
              });
            }
          }}
        />
        <div className="sidebar-footer">
          <span className="local-indicator">
            <Circle size={8} fill="currentColor" /> Local only
          </span>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar" data-tauri-drag-region>
          <div className="topbar-main">
            <div className="board-heading">
              <BoardSwitcher
                onOpenSettings={(tab) => {
                  openSettings(tab);
                }}
              />
              <p
                title={
                  graph?.board.goal ??
                  (board.loading
                    ? "Loading board…"
                    : "Create a graph to begin.")
                }
              >
                {graph?.board.goal ??
                  (board.loading
                    ? "Loading board…"
                    : "Create a graph to begin.")}
              </p>
            </div>
            <div className="topbar-actions">
              <button
                type="button"
                className="command-trigger"
                aria-label="Open the command palette"
                aria-keyshortcuts="Meta+K Control+K"
                onClick={() => setPaletteOpen(true)}
              >
                <Command size={15} aria-hidden="true" />
                <span>Commands</span>
                <kbd>⌘K</kbd>
              </button>
              <div
                className="live-summary"
                aria-label={`${activeRuns} active runs`}
              >
                <Activity size={15} />
                <span>{activeRuns} active</span>
              </div>
              <button
                type="button"
                className="button secondary"
                onClick={() => openSettings()}
              >
                <Settings size={15} aria-hidden="true" />
                Settings
              </button>
              <div className="view-switch" aria-label="Projection">
                <button
                  type="button"
                  className={board.view === "board" ? "active" : ""}
                  onClick={() => board.setView("board")}
                  aria-pressed={board.view === "board"}
                >
                  <KanbanSquare size={16} /> Board
                </button>
                <button
                  type="button"
                  className={board.view === "graph" ? "active" : ""}
                  onClick={() => board.setView("graph")}
                  aria-pressed={board.view === "graph"}
                >
                  <GitBranch size={16} /> Graph
                </button>
              </div>
              <button
                type="button"
                className="icon-button"
                onClick={() => void board.refresh()}
                aria-label="Refresh"
              >
                <RefreshCw
                  size={17}
                  className={board.loading ? "spinning" : ""}
                />
              </button>
              <button
                type="button"
                className="button primary"
                disabled={stages.length === 0}
                onClick={() => openDialog("task")}
              >
                <Plus size={16} /> New task
              </button>
            </div>
          </div>
          {board.view === "board" && board.graph !== null ? (
            <BoardFilterBar />
          ) : null}
        </header>

        {board.error !== null ? (
          <div className="error-banner" role="alert">
            <AlertTriangle size={17} />
            <span>{board.error}</span>
            <button
              type="button"
              className="icon-button"
              onClick={board.clearError}
              aria-label="Dismiss error"
            >
              <X size={16} />
            </button>
          </div>
        ) : null}

        <div className="workspace">
          {board.loading && board.graph === null ? (
            <div className="loading-board" role="status" aria-live="polite">
              <span className="visually-hidden">Loading graph…</span>
              {[0, 1, 2].map((lane) => (
                <div className="loading-column" key={lane} aria-hidden="true">
                  <span className="skeleton-line skeleton-name" />
                  <span className="skeleton-line skeleton-guide" />
                  <span className="skeleton-card">
                    <span className="skeleton-line skeleton-card-title" />
                    <span className="skeleton-line skeleton-card-body" />
                  </span>
                  <span className="skeleton-card">
                    <span className="skeleton-line skeleton-card-title" />
                    <span className="skeleton-line skeleton-card-body" />
                  </span>
                </div>
              ))}
            </div>
          ) : board.graph === null ? (
            <div className="empty-state">
              <GitBranch size={34} />
              <h2>No board selected</h2>
              <p>Create a board, then add tasks and the edges between them.</p>
              <button
                type="button"
                className="button primary"
                onClick={() => openDialog("board")}
              >
                <Plus size={16} /> Create board
              </button>
            </div>
          ) : board.view === "board" ? (
            <BoardView />
          ) : (
            <GraphView />
          )}
          {selectedNode === null ? null : (
            <div
              className="inspector-backdrop"
              role="presentation"
              onClick={(event) => {
                // A click on the backdrop closes; one inside the panel does not.
                if (event.target === event.currentTarget)
                  board.selectNode(null);
              }}
            >
              <NodeWorkspace key={selectedNode.id} node={selectedNode} />
            </div>
          )}
        </div>
      </main>

      {paletteOpen ? (
        <CommandPalette
          commands={commands}
          onClose={() => setPaletteOpen(false)}
        />
      ) : null}
      {dialog === "board" ? (
        <CreateBoardDialog onClose={closeDialog} onCreate={board.createBoard} />
      ) : null}
      {dialog === "settings" ? (
        <SettingsDialog
          {...(settingsTab === undefined ? {} : { initialTab: settingsTab })}
          onClose={closeDialog}
        />
      ) : null}
      {dialog === "task" && board.boardId !== null && stages.length > 0 ? (
        <AddTaskDialog
          boardId={board.boardId}
          stages={stages}
          onClose={closeDialog}
          onCreate={board.createNode}
        />
      ) : null}
    </div>
  );
}

export function WorkGraphApp() {
  return (
    <BoardProvider>
      <Shell />
    </BoardProvider>
  );
}
