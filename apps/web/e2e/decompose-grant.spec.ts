import { expect, test } from "@playwright/test";
import { createBoard, createNode, openInspector } from "./fixtures";

/**
 * The grant is a per-card decision, so it has to survive a save and be visible on
 * the lane. The card is created in Ready, not Triage, so no pickup run is queued
 * and the case measures the grant alone.
 */
test("grants a card the right to be split and shows it on the card", async ({
  page,
}) => {
  const boardName = `E2E Decompose ${Date.now()}`;
  await createBoard(page, boardName, "Verify the decomposition grant.");
  const title = `Split me ${Date.now()}`;
  await createNode(page, title);

  const inspector = await openInspector(page, title);
  await inspector.getByLabel("Decomposition").selectOption("allow");
  await inspector.getByRole("button", { name: "Save changes" }).click();

  const card = page.locator(".node-card", { hasText: title });
  await expect(card.getByText("may split")).toBeVisible();

  await page.reload();
  // The address bar carried the open task, so the reload lands back in it — and
  // the panel covers the rail, which is why there is no board to click back to.
  const reopened = page.getByRole("dialog", {
    name: `Workspace for ${title}`,
  });
  await expect(reopened).toBeVisible();
  await expect(reopened.getByLabel("Decomposition")).toHaveValue("allow");
});
