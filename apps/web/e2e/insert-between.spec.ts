import { expect, test } from "@playwright/test";
import {
  closeInspector,
  createBoard,
  createNode,
  openInspector,
} from "./fixtures";

test("inserting on a dependency creates interstitial work without a stage", async ({
  page,
}) => {
  await createBoard(page, `E2E Insert ${Date.now()}`, "Verify edge insertion.");
  // Count only once the lanes are on screen: a count taken while the board is
  // still hydrating reads zero, and the assertion at the end then compares the
  // real lanes against that zero.
  await expect(page.locator(".board-column").first()).toBeVisible();
  const stageCount = await page.locator(".board-column").count();

  await createNode(page, "First node");
  await createNode(page, "Third node");

  const workspace = await openInspector(page, "First node");
  await workspace.getByRole("button", { name: "Dependencies" }).click();
  await workspace.getByLabel("Target node").selectOption({
    label: "Third node",
  });
  await workspace.getByRole("button", { name: "Add edge" }).click();
  await expect(workspace.getByText("blocks Third node")).toBeVisible();

  // Bridging lives on the dependency row now that the canvas draws stages.
  await workspace
    .getByRole("button", { name: "Insert a node on the blocks edge" })
    .click();
  const insertDialog = page.getByRole("dialog", { name: "Insert node" });
  await insertDialog.getByLabel("Title").fill("Second node");
  await insertDialog
    .getByRole("button", { name: "Insert node", exact: true })
    .click();
  await expect(insertDialog).toBeHidden();
  await closeInspector(page);

  await expect(
    page.locator(".node-card", { hasText: "Second node" }),
  ).toBeVisible();
  // The interstitial node reaches both ends of the edge it was inserted into.
  const inserted = await openInspector(page, "Second node");
  await expect(inserted.getByText("Between stages")).toBeVisible();
  await expect(inserted.getByText(/Interstitial work/)).toBeVisible();

  // And the board still shows its own lanes, without an extra one for it.
  await expect(page.locator(".board-column:not(.interstitial)")).toHaveCount(
    stageCount,
  );
});
