// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { BoardSwitcher } from "../src/components/board-switcher";

const selectBoard = vi.fn(async () => {});
const state = {
  boardListFailed: false,
  boards: [
    { id: "b_1", name: "Editing" },
    { id: "b_2", name: "Release train" },
  ],
};

vi.mock("../src/components/board-context", () => ({
  useBoard: () => ({
    boardId: "b_1",
    boards: state.boards,
    boardListFailed: state.boardListFailed,
    graph: { board: { id: "b_1", name: "Editing" } },
    selectBoard,
  }),
}));

afterEach(() => {
  cleanup();
  selectBoard.mockClear();
  state.boardListFailed = false;
});

describe("board switcher", () => {
  it("marks the board being shown", async () => {
    render(<BoardSwitcher />);

    fireEvent.click(screen.getByRole("button", { name: /board menu/i }));

    await waitFor(() => {
      expect(
        screen.getByRole("menuitemradio", { name: /Editing/ }),
      ).toHaveAttribute("aria-checked", "true");
    });
    expect(
      screen.getByRole("menuitemradio", { name: /Release train/ }),
    ).toHaveAttribute("aria-checked", "false");
  });

  it("loads the board that was chosen", async () => {
    render(<BoardSwitcher />);

    fireEvent.click(screen.getByRole("button", { name: /board menu/i }));
    fireEvent.click(
      screen.getByRole("menuitemradio", { name: /Release train/ }),
    );

    await waitFor(() => expect(selectBoard).toHaveBeenCalledWith("b_2"));
  });

  it("offers the settings surfaces from the menu the chevron opens", async () => {
    const onOpenSettings = vi.fn();
    render(<BoardSwitcher onOpenSettings={onOpenSettings} />);

    fireEvent.click(screen.getByRole("button", { name: /board menu/i }));
    fireEvent.click(
      screen.getByRole("menuitem", { name: /Provider profiles/ }),
    );

    // The model is configured where the chevron was clicked, so this entry
    // opens Settings on the tab that holds provider profiles.
    expect(onOpenSettings).toHaveBeenCalledWith("executors");
    await waitFor(() =>
      expect(screen.queryByRole("menu")).not.toBeInTheDocument(),
    );
  });

  it("does not offer settings when no opener was given", () => {
    render(<BoardSwitcher />);

    fireEvent.click(screen.getByRole("button", { name: /board menu/i }));

    expect(
      screen.queryByRole("menuitem", { name: /Provider profiles/ }),
    ).not.toBeInTheDocument();
  });

  it("is not rendered when the board list could not be read", () => {
    state.boardListFailed = true;

    render(<BoardSwitcher />);

    expect(
      screen.queryByRole("button", { name: /board menu/i }),
    ).not.toBeInTheDocument();
  });
});

describe("board switcher keys", () => {
  it("walks the menu items with the arrows", async () => {
    render(<BoardSwitcher />);

    fireEvent.click(screen.getByRole("button", { name: /board menu/i }));
    // Opening the menu puts focus on the board being shown.
    await waitFor(() =>
      expect(
        screen.getByRole("menuitemradio", { name: /Editing/ }),
      ).toHaveFocus(),
    );

    fireEvent.keyDown(document, { key: "ArrowDown" });
    expect(
      screen.getByRole("menuitemradio", { name: /Release train/ }),
    ).toHaveFocus();

    fireEvent.keyDown(document, { key: "ArrowUp" });
    expect(
      screen.getByRole("menuitemradio", { name: /Editing/ }),
    ).toHaveFocus();

    // Up from the first item wraps to the last, which keeps a short menu a
    // single sequence rather than a dead end.
    fireEvent.keyDown(document, { key: "ArrowUp" });
    expect(
      screen.getByRole("menuitemradio", { name: /Release train/ }),
    ).toHaveFocus();
  });
});
