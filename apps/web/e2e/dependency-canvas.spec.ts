import { expect, test } from "@playwright/test";
import { createBoard, createNode } from "./fixtures";

/**
 * The dependency layer, exercised the way a person uses it: two tasks, one
 * dragged connection, and a reload that has to find the edge still there.
 * The stage layer's own contract — it draws no task edge — stays in
 * `stage-canvas.spec.ts`.
 */

test("draws a dependency between two tasks and keeps it after a reload", async ({
  page,
}) => {
  await createBoard(
    page,
    `E2E Dependency canvas ${Date.now()}`,
    "Draw a dependency on the canvas.",
  );
  await createNode(page, "Upstream task");
  await createNode(page, "Downstream task");

  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Dependencies", exact: true }).click();
  await expect(page.locator(".task-node")).toHaveCount(2);
  await expect(page.locator(".react-flow__edge")).toHaveCount(0);
  // The canvas fits itself to the layer it just drew (a 180 ms animation); a box
  // measured mid-fit points at where the handle used to be.
  await page.waitForTimeout(600);

  const source = page
    .locator(".react-flow__node")
    .first()
    .locator(".react-flow__handle.source");
  const target = page
    .locator(".react-flow__node")
    .nth(1)
    .locator(".react-flow__handle.target");
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  expect(from).not.toBeNull();
  expect(to).not.toBeNull();

  const created = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.endsWith("/edges") &&
      response.request().method() === "POST",
  );
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  // React Flow attaches its move listener in an effect after the pointerdown
  // state update, so a move dispatched in the same tick is dropped and the drag
  // never starts.
  await page.waitForTimeout(150);
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, {
    steps: 12,
  });
  await page.waitForTimeout(150);
  await page.mouse.up();

  // The gesture has to reach the route the inspector posts; a canvas that only
  // painted a line locally would leave the graph unchanged.
  const response = await created;
  expect(response.status()).toBe(201);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);

  await page.reload();
  await page
    .getByRole("button", { name: /^E2E Dependency canvas/, exact: false })
    .first()
    .click();
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Dependencies", exact: true }).click();

  await expect(page.locator(".task-node")).toHaveCount(2);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
});
