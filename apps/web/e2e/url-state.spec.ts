import { expect, test } from "@playwright/test";
import { seedBoardName, seedNodeTitle } from "./env";
import { openSeededBoard } from "./fixtures";

/**
 * The address bar is the workspace. The proof is a reload: the same board, the
 * same projection, and the same open task come back without a single click, and
 * Back undoes the move that put them there.
 */

test("a reload returns to the same board, projection, and open task", async ({
  page,
}) => {
  await openSeededBoard(page);
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Dependencies", exact: true }).click();
  await expect(page.locator(".task-node")).not.toHaveCount(0);

  await page.locator(".task-node", { hasText: seedNodeTitle }).first().click();
  const inspector = page.getByRole("dialog", {
    name: `Workspace for ${seedNodeTitle}`,
  });
  await expect(inspector).toBeVisible();

  // All three are in the link before the reload, or the reload cannot be said to
  // have restored anything.
  const link = page.url();
  expect(link).toContain("board=");
  expect(link).toContain("view=graph");
  expect(link).toContain("node=");

  await page.reload();

  await expect(
    page.getByRole("heading", { name: seedBoardName }),
  ).toBeVisible();
  await expect(page.locator(".graph-view")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Graph", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(
    page.getByRole("dialog", { name: `Workspace for ${seedNodeTitle}` }),
  ).toBeVisible();
});

test("Back returns to the projection that was open before", async ({
  page,
}) => {
  await openSeededBoard(page);
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Graph", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");

  await page.evaluate(() => window.history.back());

  await expect(
    page.getByRole("button", { name: "Board", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".graph-view")).toBeHidden();
  expect(page.url()).not.toContain("view=graph");
});
