import { expect, test } from "@playwright/test";
import { dialogBoardName } from "./env";
import { openBoard } from "./fixtures";

/**
 * A waiting approval must survive a collapsed rail.
 *
 * The inbox is a panel in the rail, and the rail collapses to 64px to give the
 * board its width. Before this, collapsing the rail hid the panel and with it
 * every waiting approval and failed run: the surface that exists to say "a
 * human is needed" disappeared when the person made room to look at the work.
 * The bell is the same count in the space that is left, and it opens the panel
 * it stands in for.
 */
test("keeps the attention count visible when the rail is collapsed", async ({
  page,
}) => {
  await openBoard(page, dialogBoardName);

  const inbox = page.getByRole("region", { name: "Attention inbox" });
  await expect(inbox).toBeVisible();
  const panelCount = await inbox
    .getByRole("status")
    .innerText()
    .then((text) => Number.parseInt(text, 10));
  expect(panelCount).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Collapse sidebar" }).click();

  // The panel is gone and the bell carries its number.
  await expect(inbox).toBeHidden();
  const bell = page.getByRole("button", { name: /^Attention: / });
  await expect(bell).toBeVisible();
  await expect(bell).toHaveAccessibleName(
    panelCount === 1
      ? "Attention: 1 item waiting"
      : `Attention: ${panelCount} items waiting`,
  );
  await expect(bell.locator(".attention-bell-count")).toHaveText(
    String(panelCount),
  );

  // Clicking it restores the rail and lands focus in the panel.
  await bell.click();
  await expect(inbox).toBeVisible();
  await expect(inbox).toBeFocused();
  await expect(
    page.getByRole("button", { name: "Collapse sidebar" }),
  ).toBeVisible();
});
