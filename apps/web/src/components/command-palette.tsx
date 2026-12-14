"use client";

import { CornerDownLeft, Search } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

/**
 * The palette is the keyboard's way around the workbench: every board, every
 * task, and the actions that are otherwise a trip to the toolbar, behind one
 * keystroke and one text field.
 *
 * It renders a list rather than deciding anything: the commands are built by the
 * shell from the board it holds, so the palette cannot offer a board that is not
 * there or a task that does not exist.
 */

export type PaletteGroup = "boards" | "tasks" | "actions";

export interface PaletteCommand {
  id: string;
  /** What the row reads. Two commands may share a label and differ in hint. */
  label: string;
  /** Words that also match, so "run" finds Start, and "graph" finds the canvas. */
  keywords?: string;
  group: PaletteGroup;
  hint?: string;
  run: () => void;
}

const GROUP_ORDER: readonly PaletteGroup[] = ["boards", "tasks", "actions"];
const GROUP_LABEL: Record<PaletteGroup, string> = {
  boards: "Boards",
  tasks: "Tasks",
  actions: "Actions",
};

/** Case-insensitive substring match over the label, the hint, and the keywords. */
export function filterCommands(
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const needle = query.trim().toLowerCase();
  if (needle === "") return [...commands];
  return commands.filter((command) =>
    `${command.label} ${command.hint ?? ""} ${command.keywords ?? ""}`
      .toLowerCase()
      .includes(needle),
  );
}

export function CommandPalette({
  commands,
  onClose,
}: {
  commands: readonly PaletteCommand[];
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const restoreTo = useRef<Element | null>(null);
  const listId = useId();
  const optionId = (index: number): string => `${listId}-option-${index}`;

  const matching = useMemo(
    () => filterCommands(commands, query),
    [commands, query],
  );
  // A query that shrinks the list must not leave the highlight past its end.
  const highlighted = Math.min(active, Math.max(matching.length - 1, 0));
  const current = matching[highlighted];

  useEffect(() => {
    restoreTo.current = document.activeElement;
    inputRef.current?.focus();
    return () => {
      const target = restoreTo.current;
      if (target instanceof HTMLElement && target.isConnected) target.focus();
    };
  }, []);

  function choose(command: PaletteCommand | undefined): void {
    if (command === undefined) return;
    onClose();
    command.run();
  }

  function onKeyDown(
    event: ReactKeyboardEvent<HTMLInputElement | HTMLUListElement>,
  ): void {
    if (event.key === "Escape") {
      // Escape belongs to the palette while it is open: nothing behind it
      // should also react to the key that dismissed it. The dialog underneath
      // listens on `document`, and React's root listener can be that same node,
      // so stopping the synthetic event alone would still let it through.
      event.preventDefault();
      event.stopPropagation();
      event.nativeEvent.stopImmediatePropagation();
      onClose();
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      choose(current);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (matching.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const next = (highlighted + step + matching.length) % matching.length;
      setActive(next);
      // jsdom has no layout, so the scroll is optional rather than assumed.
      document
        .getElementById(optionId(next))
        ?.scrollIntoView?.({ block: "nearest" });
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      setActive(event.key === "Home" ? 0 : Math.max(matching.length - 1, 0));
    }
  }

  return (
    <div
      className="palette-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
      >
        <div className="palette-search">
          <Search size={16} aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-label="Search commands"
            placeholder="Switch board, jump to a task, run it…"
            value={query}
            aria-activedescendant={
              current === undefined ? undefined : optionId(highlighted)
            }
            onKeyDown={onKeyDown}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setActive(0);
            }}
          />
          <kbd className="palette-key">esc</kbd>
        </div>
        <ul
          className="palette-list"
          id={listId}
          role="listbox"
          aria-label="Commands"
          onKeyDown={onKeyDown}
        >
          {GROUP_ORDER.flatMap((group) => {
            const inGroup = matching.filter(
              (command) => command.group === group,
            );
            if (inGroup.length === 0) return [];
            return [
              <li
                key={`group-${group}`}
                role="presentation"
                className="palette-group-title"
              >
                {GROUP_LABEL[group]}
              </li>,
              ...inGroup.map((command) => {
                const index = matching.indexOf(command);
                return (
                  <li key={command.id} role="presentation">
                    <button
                      type="button"
                      id={optionId(index)}
                      role="option"
                      aria-selected={index === highlighted}
                      className={`palette-option ${index === highlighted ? "active" : ""}`}
                      onMouseMove={() => setActive(index)}
                      onClick={() => choose(command)}
                    >
                      <span className="palette-option-label">
                        {command.label}
                      </span>
                      {command.hint === undefined ? null : (
                        <span className="palette-option-hint">
                          {command.hint}
                        </span>
                      )}
                    </button>
                  </li>
                );
              }),
            ];
          })}
          {matching.length === 0 ? (
            <li role="presentation" className="palette-empty">
              No command matches “{query}”.
            </li>
          ) : null}
        </ul>
        <footer className="palette-footer">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> to move
          </span>
          <span>
            <kbd>
              <CornerDownLeft size={11} aria-hidden="true" />
            </kbd>{" "}
            to choose
          </span>
        </footer>
      </div>
    </div>
  );
}
