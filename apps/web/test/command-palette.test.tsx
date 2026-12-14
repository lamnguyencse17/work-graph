// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  CommandPalette,
  filterCommands,
  type PaletteCommand,
} from "../src/components/command-palette";

const runBoard = vi.fn();
const runBrief = vi.fn();
const runPalette = vi.fn();
const runSettings = vi.fn();

const commands: PaletteCommand[] = [
  {
    id: "board:1",
    label: "Editing",
    hint: "current board",
    keywords: "board switch",
    group: "boards",
    run: runBoard,
  },
  {
    id: "task:1",
    label: "Write the brief",
    hint: "open task",
    keywords: "task open jump",
    group: "tasks",
    run: runBrief,
  },
  {
    id: "task:2",
    label: "Ship the palette",
    hint: "start a run",
    keywords: "run start execute",
    group: "tasks",
    run: runPalette,
  },
  {
    id: "action:settings",
    label: "Open settings",
    keywords: "settings executors",
    group: "actions",
    run: runSettings,
  },
];

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("the command palette", () => {
  it("matches a command by its words, its hint, or what it is for", () => {
    expect(filterCommands(commands, "brief").map((item) => item.id)).toEqual([
      "task:1",
    ]);
    expect(filterCommands(commands, "run").map((item) => item.id)).toEqual([
      "task:2",
    ]);
    expect(
      filterCommands(commands, "executors").map((item) => item.id),
    ).toEqual(["action:settings"]);
    expect(filterCommands(commands, "")).toHaveLength(commands.length);
  });

  it("opens on the field and groups what it offers", () => {
    render(<CommandPalette commands={commands} onClose={() => {}} />);

    expect(screen.getByLabelText("Search commands")).toHaveFocus();
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeVisible();
    expect(screen.getByText("Boards")).toBeInTheDocument();
    expect(screen.getByText("Tasks")).toBeInTheDocument();
    expect(screen.getByText("Actions")).toBeInTheDocument();
  });

  it("walks the list with the arrows and runs the highlighted command on Enter", () => {
    const onClose = vi.fn();
    render(<CommandPalette commands={commands} onClose={onClose} />);

    const field = screen.getByLabelText("Search commands");
    fireEvent.change(field, { target: { value: "pa" } });

    // One match: the palette command whose label holds "pa".
    expect(screen.getAllByRole("option")).toHaveLength(1);
    fireEvent.keyDown(field, { key: "Enter" });

    expect(runPalette).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("moves the highlight down and back up, and wraps at the ends", () => {
    render(<CommandPalette commands={commands} onClose={() => {}} />);

    const field = screen.getByLabelText("Search commands");
    const options = screen.getAllByRole("option");
    expect(options[0]).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(field, { key: "ArrowDown" });
    expect(screen.getAllByRole("option")[1]).toHaveAttribute(
      "aria-selected",
      "true",
    );

    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(screen.getAllByRole("option")[0]).toHaveAttribute(
      "aria-selected",
      "true",
    );

    // Up from the first row is the last row: a short list is a ring.
    fireEvent.keyDown(field, { key: "ArrowUp" });
    expect(screen.getAllByRole("option").at(-1)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("runs the command that was clicked", () => {
    const onClose = vi.fn();
    render(<CommandPalette commands={commands} onClose={onClose} />);

    fireEvent.click(screen.getByRole("option", { name: /Open settings/ }));

    expect(runSettings).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes on Escape without running anything, and stops the key there", () => {
    const onClose = vi.fn();
    const behind = vi.fn();
    document.addEventListener("keydown", behind);
    render(<CommandPalette commands={commands} onClose={onClose} />);

    fireEvent.keyDown(screen.getByLabelText("Search commands"), {
      key: "Escape",
    });

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(
      [runBoard, runBrief, runPalette, runSettings].every(
        (run) => run.mock.calls.length === 0,
      ),
    ).toBe(true);
    // The palette covers the app, so the surface behind it must not also act.
    expect(behind).not.toHaveBeenCalled();
    document.removeEventListener("keydown", behind);
  });

  it("says so when nothing matches", () => {
    render(<CommandPalette commands={commands} onClose={() => {}} />);

    fireEvent.change(screen.getByLabelText("Search commands"), {
      target: { value: "zzz" },
    });

    expect(screen.getByText(/No command matches/)).toBeInTheDocument();
    expect(screen.queryAllByRole("option")).toHaveLength(0);
  });
});
