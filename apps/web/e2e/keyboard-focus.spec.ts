import { expect, test, type Locator } from "@playwright/test";
import {
  createBoard,
  createNode,
  openInspector,
  openSeededBoard,
} from "./fixtures";

/**
 * A profile with no model has no picker to open — it offers a text field until
 * one model is named. One id is enough to put the pickers on screen.
 */
async function addModel(form: Locator): Promise<void> {
  if ((await form.getByRole("button", { name: /model/ }).count()) > 0) return;
  await form.getByLabel("Add a model the search missed").fill("e2e/model");
  await form.getByRole("button", { name: "Add", exact: true }).click();
}

/**
 * The keys that used to fight each other. The model picker is opened inside
 * Settings, whose own Escape handler listens on the document; and a menu is a
 * list, so the arrows have to walk it. Both are only real in a browser, where
 * one key press can reach two handlers.
 */

test("Escape in the model picker closes the list and leaves Settings open", async ({
  page,
}) => {
  await openSeededBoard(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await expect(settings).toBeVisible();

  await settings.getByRole("tab", { name: "Executors" }).click();
  await settings.getByRole("button", { name: "Add profile" }).click();
  const form = page.getByRole("dialog", { name: "Add provider profile" });
  await expect(form).toBeVisible();
  await addModel(form);

  await form.getByRole("button", { name: /Worker model/ }).click();
  const list = form.getByRole("listbox", { name: "Worker model" });
  await expect(list).toBeVisible();

  await page.keyboard.press("Escape");

  // The list goes; the surface the list was opened in stays, with the caret
  // back on the trigger it came from.
  await expect(list).toBeHidden();
  await expect(form).toBeVisible();
  await expect(
    form.getByRole("button", { name: /Worker model/ }),
  ).toBeFocused();
});

test("the arrows walk the model list from the search field", async ({
  page,
}) => {
  await openSeededBoard(page);
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("tab", { name: "Executors" }).click();
  await settings.getByRole("button", { name: "Add profile" }).click();
  const form = page.getByRole("dialog", { name: "Add provider profile" });
  await addModel(form);

  await form.getByRole("button", { name: /Reviewer model/ }).click();
  const list = form.getByRole("listbox", { name: "Reviewer model" });
  await form.getByLabel("Search reviewer model models").fill("");
  await page.keyboard.press("ArrowDown");

  // Down from the field lands on the first row, whichever models the machine
  // happens to have; every profile offers at least the "No default" row.
  await expect(list.getByRole("option").first()).toBeFocused();

  await page.keyboard.press("ArrowUp");
  await expect(form.getByLabel("Search reviewer model models")).toBeFocused();
});

test("Escape in the picker inside a task closes the list, not the task", async ({
  page,
}) => {
  await createBoard(page, `E2E picker escape ${Date.now()}`);
  await createNode(page, "Picker task");
  const workspace = await openInspector(page, "Picker task");

  // The override form is where a task carries a model of its own.
  await workspace
    .getByRole("button", { name: "Override stage policy" })
    .click();
  await workspace.getByRole("button", { name: "Model", exact: true }).click();
  const list = workspace.getByRole("listbox", { name: "Model" });
  await expect(list).toBeVisible();

  await page.keyboard.press("Escape");

  // The task panel's own Escape handler does not ask whether the key was
  // already handled, so the picker has to stop the key itself — otherwise
  // dismissing a list would close the task behind it.
  await expect(list).toBeHidden();
  await expect(workspace).toBeVisible();
});

test("the arrows walk the board menu", async ({ page }) => {
  await openSeededBoard(page);
  await page.getByRole("button", { name: "Board menu" }).click();
  const menu = page.getByRole("menu", { name: "Boards" });
  await expect(menu).toBeVisible();
  // The boards and the two settings entries are one sequence, because they are
  // one menu: the arrows walk all of it.
  const items = menu.locator('[role^="menuitem"]');
  await expect(items.first()).toBeVisible();
  expect(await menu.getByRole("menuitemradio").count()).toBeGreaterThan(1);

  await page.keyboard.press("Home");
  await expect(items.first()).toBeFocused();

  await page.keyboard.press("ArrowDown");
  await expect(items.nth(1)).toBeFocused();

  await page.keyboard.press("End");
  await expect(items.last()).toBeFocused();
});
