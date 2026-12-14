"use client";
import "@/app/inspector.css";

import type { StageNode, WorkNode } from "@work-graph/contracts";
import { Trash2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { hasRunHistory } from "@/lib/view-model";
import { useBoard } from "./board-context";
import { DeleteTaskDialog } from "./create-dialogs";
import { InteractionPanel } from "./interaction-panel";
import { RunConsole } from "./run-console";
import { NodeStagePanel } from "./node-stage-panel";
import { NodeWorkPanel } from "./node-work-panel";

const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The workspace is one rail, not three grid cells: the node form, the dialog a
 * run is waiting on, and the run console stack and scroll together.
 *
 * It covers the board, so it behaves like a dialog rather than looking like one:
 * it is announced as a dialog, focus moves into it, Tab stays inside, Escape
 * closes, and closing returns focus to whatever opened it.
 */
export function NodeWorkspace({ node }: { node: StageNode | WorkNode }) {
  const board = useBoard();
  const panelRef = useRef<HTMLDivElement>(null);
  const restoreTo = useRef<Element | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  // A stage node carries no runs of its own; only a card can have history, and
  // history is what decides between archiving and purging.
  const hasRuns =
    node.kind === "stage"
      ? false
      : hasRunHistory(node, board.graph?.runs ?? []);

  useEffect(() => {
    restoreTo.current = document.activeElement;
    const panel = panelRef.current;
    const first = panel?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel)?.focus();
    return () => {
      const target = restoreTo.current;
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    };
  }, []);

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent): void {
      if (event.key === "Escape") {
        event.stopPropagation();
        board.selectNode(null);
        return;
      }
      if (event.key !== "Tab") return;
      const panel = panelRef.current;
      if (panel === null) return;
      const focusable = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)];
      if (focusable.length === 0) return;
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const active = document.activeElement;
      // Tab never leaves the surface that covers the board: without this the
      // keyboard walks header controls the user cannot see.
      if (!event.shiftKey && active === last) {
        event.preventDefault();
        first.focus();
      } else if (event.shiftKey && (active === first || active === panel)) {
        event.preventDefault();
        last.focus();
      }
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [board]);

  return (
    <div
      className="node-workspace"
      ref={panelRef}
      role="dialog"
      aria-modal="true"
      aria-label={`Workspace for ${node.title}`}
      tabIndex={-1}
    >
      {node.kind === "stage" ? (
        <NodeStagePanel stage={node} />
      ) : (
        <>
          {/* A run waiting on a human comes first: answering it is the reason
              this node was opened from the attention inbox. */}
          <InteractionPanel node={node} />
          <NodeWorkPanel node={node} />
          <RunConsole node={node} />
          {/* Deleting a card sits at the bottom of the surface a person opened to
              look at it. It used to be the top-right corner of every card on the
              board, where a mis-aimed click cost a task. */}
          <footer className="inspector-footer">
            <button
              type="button"
              className="danger-quiet"
              onClick={() => setConfirmingDelete(true)}
            >
              <Trash2 size={14} aria-hidden="true" />
              Delete task
            </button>
          </footer>
        </>
      )}
      {confirmingDelete ? (
        <DeleteTaskDialog
          title={node.title}
          hasRuns={hasRuns}
          onClose={() => setConfirmingDelete(false)}
          onConfirm={async () => {
            await board.deleteNode(node.id, { archive: hasRuns });
            board.selectNode(null);
          }}
          onPurge={async () => {
            await board.purgeNode(node.id);
            board.selectNode(null);
          }}
        />
      ) : null}
    </div>
  );
}
