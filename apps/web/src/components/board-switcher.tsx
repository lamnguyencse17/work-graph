"use client";

import { Check, ChevronDown } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useBoard } from "./board-context";

/**
 * The board name is a switcher, not a label. The chevron only exists when the
 * board list is known: an affordance that opens an empty menu is worse than no
 * affordance at all.
 *
 * Settings belongs in the same menu. A chevron beside the title is where a
 * person looks for it, so the menu that chevron opens carries the two settings
 * surfaces rather than sending them hunting across the toolbar for a model.
 */
export function BoardSwitcher({
  onOpenSettings,
}: {
  onOpenSettings?: (tab: "executors" | "board") => void;
} = {}) {
  const board = useBoard();
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rowRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const listed = board.boards.find((item) => item.id === board.boardId) ?? null;
  const title = board.graph?.board.name ?? listed?.name ?? "Work Graph";
  const canSwitch = !board.boardListFailed && board.boards.length > 0;
  // The board tab cannot be edited before a board is open; its entry says so
  // rather than opening a tab that is disabled.
  const canEditBoard = board.graph != null;

  useEffect(() => {
    if (!open) return;
    const row = rowRef.current;
    const current = row?.querySelector<HTMLElement>('[aria-checked="true"]');
    const first = row?.querySelector<HTMLElement>("[role=menuitemradio]");
    (current ?? first)?.focus();

    function closeOnOutside(event: MouseEvent) {
      if (row?.contains(event.target as Node) ?? false) return;
      setOpen(false);
    }
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
    }
    /**
     * The menu is a list, so the arrows walk it: a person who opened it with the
     * keyboard should not have to Tab past every board to reach the one below.
     * The boards and the two settings entries are one sequence, because they are
     * one menu.
     */
    function moveFocus(event: KeyboardEvent) {
      const keys = ["ArrowDown", "ArrowUp", "Home", "End"];
      if (!keys.includes(event.key)) return;
      const items = [
        ...(row?.querySelectorAll<HTMLElement>("[role^=menuitem]") ?? []),
      ];
      if (items.length === 0) return;
      event.preventDefault();
      const at = items.indexOf(document.activeElement as HTMLElement);
      if (event.key === "Home") {
        items[0]?.focus();
        return;
      }
      if (event.key === "End") {
        items.at(-1)?.focus();
        return;
      }
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = at === -1 ? 0 : (at + step + items.length) % items.length;
      items[next]?.focus();
    }

    document.addEventListener("mousedown", closeOnOutside);
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("keydown", moveFocus);
    return () => {
      document.removeEventListener("mousedown", closeOnOutside);
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("keydown", moveFocus);
    };
  }, [open]);

  return (
    <div className="board-name-row" ref={rowRef}>
      <h1>{title}</h1>
      {canSwitch ? (
        <button
          ref={triggerRef}
          type="button"
          className="board-switcher-trigger"
          aria-label="Board menu"
          aria-haspopup="menu"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          onClick={() => setOpen((value) => !value)}
        >
          <ChevronDown size={16} aria-hidden="true" />
        </button>
      ) : null}
      {open && canSwitch ? (
        <div className="board-menu" id={menuId} role="menu" aria-label="Boards">
          {board.boards.map((item) => {
            const current = item.id === board.boardId;
            return (
              <button
                key={item.id}
                type="button"
                role="menuitemradio"
                aria-checked={current}
                className={`board-menu-item ${current ? "current" : ""}`}
                onClick={() => {
                  setOpen(false);
                  void board.selectBoard(item.id);
                }}
              >
                <span className="board-menu-name">{item.name}</span>
                {current ? (
                  <span className="board-menu-current">
                    <Check size={13} aria-hidden="true" />
                    Current
                  </span>
                ) : null}
              </button>
            );
          })}
          {onOpenSettings === undefined ? null : (
            <>
              <hr className="board-menu-separator" />
              <button
                type="button"
                role="menuitem"
                className="board-menu-item"
                onClick={() => {
                  setOpen(false);
                  onOpenSettings("executors");
                }}
              >
                <span className="board-menu-name">Provider profiles</span>
                <span className="board-menu-hint">models and tools</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className="board-menu-item"
                disabled={!canEditBoard}
                onClick={() => {
                  setOpen(false);
                  onOpenSettings("board");
                }}
              >
                <span className="board-menu-name">Board settings</span>
                <span className="board-menu-hint">defaults</span>
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
