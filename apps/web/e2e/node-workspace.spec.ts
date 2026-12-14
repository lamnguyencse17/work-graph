import { expect, test } from "@playwright/test";
import { createBoard, createNode } from "./fixtures";

test("discloses inherited stage policy and gates work overrides", async ({
  page,
}) => {
  await createBoard(
    page,
    `E2E Node workspace ${Date.now()}`,
    "Verify node policy.",
  );

  await page.getByRole("button", { name: "Settings for Triage" }).click();
  const stageWorkspace = page.getByRole("dialog", {
    name: "Workspace for Triage",
  });
  await stageWorkspace.getByLabel("WIP limit").fill("3");
  await stageWorkspace.getByRole("button", { name: "Save stage" }).click();
  await expect(stageWorkspace).toBeHidden();

  await createNode(page, "Verify node");

  await page.getByRole("button", { name: /^Verify node/ }).click();
  const workWorkspace = page.getByRole("dialog", {
    name: "Workspace for Verify node",
  });
  await expect(workWorkspace.getByText("Inherited from Triage")).toBeVisible();
  await expect(workWorkspace.getByText("WIP limit: 3")).toBeVisible();
  await expect(workWorkspace.getByLabel("Platform")).toHaveCount(0);

  await workWorkspace
    .getByRole("button", { name: "Override stage policy" })
    .click();
  await expect(workWorkspace.getByLabel("Platform")).toBeVisible();
  await workWorkspace
    .getByRole("button", { name: "Use inherited policy" })
    .click();
  await expect(workWorkspace.getByLabel("Platform")).toHaveCount(0);
  // The override was reverted, so the form is back to where it opened and holds
  // nothing to save: a Save that fires here would be an empty write.
  await expect(
    workWorkspace.getByRole("button", { name: "Save changes" }),
  ).toBeDisabled();
});
