import { expect, test } from "@playwright/test";
import { createBoard, createNode } from "./fixtures";

/**
 * The filter is a lens over the board, so the proof is that cards leave the
 * lanes and come back — not that a query string was set. Each of the three
 * dimensions is exercised on a board the spec made, with tasks it can name.
 */
test("narrows the board to the tasks a filter names, and puts them back", async ({
  page,
}) => {
  await createBoard(page, `E2E board filter ${Date.now()}`);
  await createNode(page, "Upstream review");
  await createNode(page, "Downstream deploy");
  await expect(page.locator(".node-card")).toHaveCount(2);

  const text = page.getByLabel("Filter tasks by text");
  await text.fill("upstream");

  await expect(
    page.locator(".node-card", { hasText: "Upstream review" }),
  ).toBeVisible();
  await expect(
    page.locator(".node-card", { hasText: "Downstream deploy" }),
  ).toHaveCount(0);
  await expect(page.getByText("1 of 2 tasks")).toBeVisible();

  // A task that has never run is "not started", so the same card survives that
  // bucket and the other one empties.
  await page.getByLabel("Filter by status").selectOption("idle");
  await expect(page.locator(".node-card")).toHaveCount(1);
  await page.getByLabel("Filter by status").selectOption("failed");
  await expect(page.locator(".node-card")).toHaveCount(0);
  await expect(page.getByText("0 of 2 tasks")).toBeVisible();

  // Neither card names an executor, so both are unassigned once the words are
  // out of the way again.
  await page.getByLabel("Filter by status").selectOption("all");
  await text.fill("");
  await page.getByLabel("Filter by executor").selectOption("unassigned");
  await expect(page.locator(".node-card")).toHaveCount(2);

  await page.getByRole("button", { name: "Clear" }).click();
  await expect(page.locator(".node-card")).toHaveCount(2);
  await expect(page.getByText("2 tasks")).toBeVisible();
});
