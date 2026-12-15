import { expect, test } from "@playwright/test";
import { seedNodeTitle } from "./env";
import { openInspector, openSeededBoard } from "./fixtures";

/**
 * The replacement control, driven from the browser against the run the seed
 * wrote: a node that has moved to Claude Code, whose one recorded run failed on
 * Hermes. The inspector offers to replace that run on the node's executor; the
 * engine resolves the target, queues attempt 2, and the offer disappears because
 * the newest run is now the queued attempt rather than the failed one.
 *
 * The attempt cannot start — the suite has no provider — which is the point:
 * the spec proves the control queues a coherent replacement, not that a provider
 * runs it.
 */

test("replaces a settled run on the node's executor, once", async ({
  page,
}) => {
  await openSeededBoard(page);
  const workspace = await openInspector(page, seedNodeTitle);

  // The console is a tab of the workspace, not a panel stacked under the form.
  await workspace.getByRole("tab", { name: "Run" }).click();
  const console_ = page.getByRole("region", { name: "Run console" });
  await expect(console_.getByText("Attempt 1")).toBeVisible();

  // The retry sits in the overview, beside the readiness that justifies it; the
  // console that records what the attempt did is its own tab.
  await workspace.getByRole("tab", { name: "Overview" }).click();
  const retry = workspace.getByRole("button", {
    name: "Retry run #1 on Claude Code",
  });
  await expect(retry).toBeVisible();
  await retry.click();

  // Once the replacement is queued, it is the newest run: a second button would
  // start a third run nobody asked for.
  await expect(retry).toHaveCount(0);

  // Attempt 2 is the replacement of attempt 1, on the executor the node names.
  await workspace.getByRole("tab", { name: "Run" }).click();
  await expect(console_.getByText("Attempt 2")).toBeVisible();
  await expect(console_.getByText("Retry of run #1")).toBeVisible();
});
