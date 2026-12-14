"use client";
import "@/app/board.css";

import { useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Circle,
  GitBranch,
  KanbanSquare,
  PanelLeft,
  Plus,
  RefreshCw,
  Settings,
  X,
} from "lucide-react";
import { BoardProvider, useBoard } from "./board-context";
import { AttentionBell, AttentionInbox } from "./attention-inbox";
import { AddTaskDialog, CreateBoardDialog } from "./create-dialogs";
import { BoardSwitcher } from "./board-switcher";
import { BoardView } from "./board-view";
import { GraphView } from "./graph-view";
import { NodeWorkspace } from "./node-workspace";
import { SettingsDialog, type SettingsTab } from "./settings";
import { deriveAttention } from "../lib/attention";
import { isActiveRun } from "../lib/view-model";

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
  const [acknowledgedRunIds, setAcknowledgedRunIds] = useState<number[]>([]);
  // The rail gives its width to the board when it is collapsed; the choice lives
  // for the session, which is as long as a person stays on one board.
  const [railOpen, setRailOpen] = useState(true);
  // The collapsed rail's bell stands in for the inbox; opening it focuses the
  // panel so the click lands where the person was looking.
  const inboxRef = useRef<HTMLElement | null>(null);
  const selectedNode =
    board.graph?.work_nodes.find((node) => node.id === board.selectedNodeId) ??
    board.graph?.stage_nodes.find((node) => node.id === board.selectedNodeId) ??
    null;
  // Stages in board order: the task dialog offers them as a list, and the
  // topbar action is only meaningful when at least one exists.
  const stages = [...(board.graph?.stage_nodes ?? [])].sort(
    (left, right) => left.order - right.order,
  );
  // Derived per render so the staleness judgment uses the current clock.
  const attention =
    board.graph === null
      ? []
      : deriveAttention({
          runs: board.graph.runs,
          interactions: board.graph.interactions,
          nodes: [...board.graph.work_nodes, ...board.graph.stage_nodes],
          selectedNodeId: board.selectedNodeId,
          acknowledgedRunIds,
          now: new Date().toISOString(),
        });
  const activeRuns = board.graph?.runs.filter(isActiveRun).length ?? 0;

  return (
    <div className={`app-shell ${railOpen ? "" : "rail-collapsed"}`}>
      <aside className="sidebar" aria-label="Workspace rail">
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
          onClick={() => setDialog("board")}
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
        <header className="topbar">
          <div className="board-heading">
            <BoardSwitcher
              onOpenSettings={(tab) => {
                setSettingsTab(tab);
                setDialog("settings");
              }}
            />
            <p
              title={
                board.graph?.board.goal ??
                (board.loading ? "Loading board…" : "Create a graph to begin.")
              }
            >
              {board.graph?.board.goal ??
                (board.loading ? "Loading board…" : "Create a graph to begin.")}
            </p>
          </div>
          <div className="topbar-actions">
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
              onClick={() => {
                setSettingsTab(undefined);
                setDialog("settings");
              }}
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
              onClick={() => setDialog("task")}
            >
              <Plus size={16} /> New task
            </button>
          </div>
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
              <p>Create a board, then add nodes and edges.</p>
              <button
                type="button"
                className="button primary"
                onClick={() => setDialog("board")}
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

      {dialog === "board" ? (
        <CreateBoardDialog
          onClose={() => setDialog(null)}
          onCreate={board.createBoard}
        />
      ) : null}
      {dialog === "settings" ? (
        <SettingsDialog
          {...(settingsTab === undefined ? {} : { initialTab: settingsTab })}
          onClose={() => setDialog(null)}
        />
      ) : null}
      {dialog === "task" && board.boardId !== null && stages.length > 0 ? (
        <AddTaskDialog
          boardId={board.boardId}
          stages={stages}
          onClose={() => setDialog(null)}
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
