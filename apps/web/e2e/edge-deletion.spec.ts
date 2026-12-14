import { expect, test, type Page } from "@playwright/test";
import { createBoard, createNode } from "./fixtures";

/**
 * An edge is deleted where it is drawn. The spec proves it three ways: the
 * engine answered the DELETE, the line left the canvas, and a reload does not
 * bring it back. A canvas that only removed the line locally would pass the
 * second and fail the third.
 */

/** Waits for the canvas viewport to stop fitting itself to the layer it drew. */
async function settleViewport(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const viewport = document.querySelector(".react-flow__viewport");
        if (viewport === null) {
          resolve();
          return;
        }
        let previous = viewport.getAttribute("style") ?? "";
        let stable = 0;
        const tick = (): void => {
          const current = viewport.getAttribute("style") ?? "";
          stable = current === previous ? stable + 1 : 0;
          previous = current;
          if (stable >= 2) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

/**
 * Clicks the middle of the drawn line. A bounding box is not the edge — the two
 * tasks sit in one column, so the edge loops out and back, and the centre of its
 * box is empty canvas.
 */
async function clickOnEdgePath(page: Page): Promise<void> {
  const point = await page.evaluate(() => {
    const path = document.querySelector(
      ".react-flow__edge .react-flow__edge-interaction, .react-flow__edge .react-flow__edge-path",
    );
    if (!(path instanceof SVGPathElement)) return null;
    const matrix = path.getScreenCTM();
    if (matrix === null) return null;
    const along = path.getPointAtLength(path.getTotalLength() / 2);
    const screen = new DOMPoint(along.x, along.y).matrixTransform(matrix);
    return { x: screen.x, y: screen.y };
  });
  expect(point).not.toBeNull();
  await page.mouse.click(point!.x, point!.y);
}

/** Draws one edge between the two tasks on the dependency layer. */
async function drawEdge(page: Page): Promise<void> {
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
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, {
    steps: 12,
  });
  await page.mouse.up();
  expect((await created).status()).toBe(201);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
}

async function boardWithTwoTasks(page: Page): Promise<string> {
  const name = `E2E edge deletion ${Date.now()}`;
  await createBoard(page, name, "Delete a dependency from the canvas.");
  await createNode(page, "Upstream task");
  await createNode(page, "Downstream task");
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Dependencies", exact: true }).click();
  await expect(page.locator(".task-node")).toHaveCount(2);
  await settleViewport(page);
  await drawEdge(page);
  return name;
}

test("deletes the selected dependency with Delete, and it stays deleted", async ({
  page,
}) => {
  const name = await boardWithTwoTasks(page);

  await clickOnEdgePath(page);
  const popover = page.getByRole("group", { name: "Selected dependency" });
  await expect(popover).toBeVisible();
  await expect(popover).toContainText("blocks");

  const deleted = page.waitForResponse(
    (response) =>
      /\/edges\/[^/]+$/.test(new URL(response.url()).pathname) &&
      response.request().method() === "DELETE",
  );
  await page.keyboard.press("Delete");
  expect((await deleted).ok()).toBeTruthy();

  await expect(page.locator(".react-flow__edge")).toHaveCount(0);
  await expect(popover).toBeHidden();

  // The engine is the record: a reload that still shows the edge would mean the
  // canvas forgot a line rather than deleted one.
  await page.reload();
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Dependencies", exact: true }).click();
  await expect(page.locator(".task-node")).toHaveCount(2);
  await expect(page.locator(".react-flow__edge")).toHaveCount(0);
});

test("deletes the selected dependency from its popover", async ({ page }) => {
  await boardWithTwoTasks(page);

  await clickOnEdgePath(page);
  const popover = page.getByRole("group", { name: "Selected dependency" });
  await expect(popover).toBeVisible();

  const deleted = page.waitForResponse(
    (response) =>
      /\/edges\/[^/]+$/.test(new URL(response.url()).pathname) &&
      response.request().method() === "DELETE",
  );
  await popover.getByRole("button", { name: "Delete edge" }).click();
  expect((await deleted).ok()).toBeTruthy();

  await expect(page.locator(".react-flow__edge")).toHaveCount(0);
});
