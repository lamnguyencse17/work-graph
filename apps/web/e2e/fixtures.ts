import { expect, type Locator, type Page } from "@playwright/test";
import { seedBoardName } from "./env";

/**
 * The flows every spec needs, in one place, so a spec body says what it
 * verifies and says nothing about how a board or a node gets made.
 *
 * Dialogs are always matched by their accessible name. A bare
 * `getByRole("dialog")` goes ambiguous as soon as a second dialog can exist —
 * and an insert dialog can now open from inside the inspector.
 */

/** Creates a board from the home page and returns once its view is up. */
export async function createBoard(
  page: Page,
  name: string,
  goal = "Exercise the board from the e2e suite.",
): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name: "New board", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create board" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Goal").fill(goal);
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
}

/** Creates a work node in the board's first stage and waits for its card. */
export async function createNode(page: Page, title: string): Promise<void> {
  await page.getByRole("button", { name: "New task" }).click();
  const dialog = page.getByRole("dialog", { name: "Add task" });
  await dialog.getByLabel("Title").fill(title);
  await dialog.getByRole("button", { name: "Add task" }).click();
  await expect(page.locator(".node-card", { hasText: title })).toBeVisible();
}

/** Selects a node's card and returns its inspector, which must be showing it. */
export async function openInspector(
  page: Page,
  title: string,
): Promise<Locator> {
  await page.locator(".node-card", { hasText: title }).click();
  const inspector = page.getByRole("dialog", {
    name: `Workspace for ${title}`,
  });
  await expect(inspector).toBeVisible();
  return inspector;
}

/**
 * The task surface is a dialog: it covers the board while it is open, so a spec
 * that wants to click a card or the canvas after reading it closes it first.
 */
export async function closeInspector(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.locator(".node-workspace")).toBeHidden();
}

/**
 * Opens the board the seed wrote. Unlike `createBoard`, this board exists before
 * the run starts, so a spec finds it in the sidebar rather than making one.
 */
export async function openSeededBoard(page: Page): Promise<void> {
  await openBoard(page, seedBoardName);
}

/** Opens any board the seed wrote by its name, from the home page. */
export async function openBoard(page: Page, name: string): Promise<void> {
  await page.goto("/");
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("heading", { name })).toBeVisible();
}
