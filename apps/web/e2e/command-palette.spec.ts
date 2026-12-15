import { expect, test } from "@playwright/test";
import { dialogBoardName, seedBoardName, seedNodeTitle } from "./env";
import { openSeededBoard } from "./fixtures";

/**
 * The palette is the keyboard's way around the workbench, so the only proof of
 * it that means anything is a real key press in a real browser followed by the
 * board actually changing. A jsdom test can mount the list; it cannot show that
 * `⌘K` reaches it, that the list is built from the board the engine answered
 * with, or that choosing a row does what the row says.
 */

test("opens on the keyboard shortcut and switches board from the palette", async ({
  page,
}) => {
  await openSeededBoard(page);
  await expect(
    page.getByRole("heading", { name: seedBoardName }),
  ).toBeVisible();

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();
  await expect(palette.getByLabel("Search commands")).toBeFocused();

  // The palette is built from the engine's board list, not from a constant.
  await expect(
    palette.getByRole("option", { name: new RegExp(dialogBoardName) }).first(),
  ).toBeVisible();

  await palette.getByLabel("Search commands").fill(dialogBoardName);
  await page.keyboard.press("Enter");

  await expect(
    page.getByRole("heading", { name: dialogBoardName }),
  ).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: "Command palette" }),
  ).toBeHidden();
  // The board that was chosen is the one the address bar names.
  expect(page.url()).toContain("board=");
});

test("jumps to a task from the palette, and Escape puts the palette away", async ({
  page,
}) => {
  await openSeededBoard(page);

  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: "Command palette" });
  await expect(palette).toBeVisible();

  await palette.getByLabel("Search commands").fill(seedNodeTitle);
  await expect(
    palette.getByRole("option", { name: /open task/ }).first(),
  ).toBeVisible();

  await page.keyboard.press("Enter");

  await expect(
    page.getByRole("dialog", { name: `Workspace for ${seedNodeTitle}` }),
  ).toBeVisible();

  // Escape closes the palette and nothing else: the task stays open behind it.
  await page.keyboard.press("Control+k");
  await expect(palette).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(palette).toBeHidden();
  await expect(
    page.getByRole("dialog", { name: `Workspace for ${seedNodeTitle}` }),
  ).toBeVisible();
});

test("leaves the single-key shortcuts alone while a field has the caret", async ({
  page,
}) => {
  await openSeededBoard(page);
  const boardButton = page.getByRole("button", { name: "Board", exact: true });
  const graphButton = page.getByRole("button", { name: "Graph", exact: true });

  const filter = page.getByLabel("Filter tasks by text");
  await filter.fill("g");
  await filter.press("g");

  // The letter went into the filter, not into the projection.
  await expect(filter).toHaveValue("gg");
  await expect(boardButton).toHaveAttribute("aria-pressed", "true");
  await expect(graphButton).toHaveAttribute("aria-pressed", "false");
});
