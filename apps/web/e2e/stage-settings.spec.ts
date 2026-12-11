import { expect, test } from "@playwright/test";
import { createBoard } from "./fixtures";

test("creates a stage and persists stage policy settings", async ({ page }) => {
  const boardName = `E2E Stage settings ${Date.now()}`;
  await createBoard(page, boardName, "Verify stages.");

  await page.getByRole("button", { name: "Add stage" }).click();
  const createDialog = page.getByRole("dialog", { name: "Add stage" });
  await createDialog.getByLabel("Title").fill("QA");
  await createDialog.getByLabel("Workflow state").fill("qa");
  await createDialog
    .getByLabel("Guide")
    .fill("Verify the release candidate against acceptance evidence.");
  await createDialog.getByRole("button", { name: "Create stage" }).click();
  await expect(page.getByRole("region", { name: "QA" })).toBeVisible();

  await page.getByRole("button", { name: "Settings for QA" }).click();
  const settingsWorkspace = page.getByRole("dialog", {
    name: "Workspace for QA",
  });
  await settingsWorkspace.getByLabel("WIP limit").fill("3");
  await settingsWorkspace.getByRole("button", { name: "Save stage" }).click();
  await expect(settingsWorkspace).toBeHidden();

  await page.reload();
  await page.getByRole("button", { name: boardName, exact: true }).click();
  await page.getByRole("button", { name: "Settings for QA" }).click();
  await expect(
    page
      .getByRole("dialog", { name: "Workspace for QA" })
      .getByLabel("WIP limit"),
  ).toHaveValue("3");
});
