import { expect, type Locator, test } from "@playwright/test";
import { createBoard, createNode, openInspector } from "./fixtures";

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Waits until the element's box stops changing and returns it.
 *
 * The panel is laid out on the frame after it mounts, and a single measurement
 * can land on that half-mounted box — narrower than the settled one, so it
 * passes a "fits in the viewport" check for the wrong reason. Two samples have
 * to agree before the geometry is trusted.
 */
async function settledBox(locator: Locator): Promise<Box> {
  let previous: Box | null = null;
  const round = (value: number) => Math.round(value * 100) / 100;

  await expect
    .poll(
      async () => {
        const box = await locator.boundingBox();
        const current =
          box === null
            ? null
            : {
                x: round(box.x),
                y: round(box.y),
                width: round(box.width),
                height: round(box.height),
              };
        const stable =
          current !== null &&
          previous !== null &&
          current.x === previous.x &&
          current.y === previous.y &&
          current.width === previous.width &&
          current.height === previous.height;
        previous = current;
        return stable;
      },
      { intervals: [150], timeout: 10_000 },
    )
    .toBe(true);

  if (previous === null) throw new Error("the element never laid out");
  return previous;
}

test("node workspace opens as a dialog over the board", async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 900 });
  await createBoard(
    page,
    `Inspector board ${Date.now()}`,
    "Verify inspector layout.",
  );
  await createNode(page, "Inspector node");

  const inspector = await openInspector(page, "Inspector node");
  const box = await settledBox(inspector);

  // The task surface is a dialog: wide enough for a command line and the run
  // console, still inside the viewport, and the board behind it is untouched.
  expect(box.x + box.width).toBeLessThanOrEqual(820.5);
  expect(box.width).toBeGreaterThanOrEqual(600);
  expect(box.width).toBeLessThanOrEqual(920.5);

  const boardWidth = await page
    .locator(".board-view")
    .evaluate((element) => element.getBoundingClientRect().width);
  expect(boardWidth).toBeGreaterThan(500);
});

test("new board stays available on mobile and Escape restores focus", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  const newBoard = page.getByRole("button", { name: "New board", exact: true });
  await expect(newBoard).toBeVisible();
  await newBoard.click();

  const dialog = page.getByRole("dialog", { name: "Create board" });
  await expect(dialog.getByLabel("Name")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(newBoard).toBeFocused();

  await newBoard.click();
  await dialog.getByLabel("Name").fill("Mobile board");
  await dialog.getByLabel("Goal").fill("Verify mobile board creation.");
  await dialog.getByRole("button", { name: "Create board" }).click();
  await expect(
    page.getByRole("button", { name: "Mobile board", exact: true }),
  ).toBeVisible();
});
