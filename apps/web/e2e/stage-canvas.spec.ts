import { expect, test } from "@playwright/test";
import {
  closeInspector,
  createBoard,
  createNode,
  openInspector,
} from "./fixtures";

/**
 * The canvas draws the board's stages, not its work. These cases pin that
 * contract from the browser: one react-flow node per lane in lane order, a
 * card that carries its lane's numbers, and no node or edge for a work node's
 * dependency — the inspector owns those.
 */

test("draws one card per board stage, in the board's order", async ({
  page,
}) => {
  await createBoard(page, `E2E Canvas ${Date.now()}`, "Verify the canvas.");

  const laneHeadings = page.locator(".board-column h2");
  await expect(laneHeadings.first()).toBeVisible();
  const lanes = await laneHeadings.allTextContents();
  expect(lanes.length).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Graph", exact: true }).click();

  // Count what the canvas drew, not the panel beside it: the panel is computed
  // from the stage list, so it still says "N stages" when React Flow renders
  // nothing at all.
  await expect(page.locator(".react-flow__node")).toHaveCount(lanes.length);
  const cards = page.locator(".stage-node .stage-node-title");
  await expect.poll(async () => cards.allTextContents()).toEqual(lanes);
});

test("shows on the card the numbers its lane shows", async ({ page }) => {
  await createBoard(
    page,
    `E2E Canvas counts ${Date.now()}`,
    "Verify the canvas counts.",
  );
  await createNode(page, "Counted node");

  const lane = page.getByRole("region", { name: "Triage" });
  const laneNodeCount = lane.locator(".column-meta > span").first();
  await expect(laneNodeCount).toHaveText("1 node");
  const total = Number.parseInt((await laneNodeCount.innerText()).trim(), 10);

  // The lane prints an active count only when there is one, so the number to
  // hold the card to is the one the lane actually shows — 0 when it shows none.
  const laneActive = await lane
    .locator(".column-summary .active")
    .allTextContents();
  const active =
    laneActive.length === 0 ? 0 : Number.parseInt(laneActive[0] ?? "0", 10);
  expect(Number.isNaN(active)).toBe(false);

  await page.getByRole("button", { name: "Graph", exact: true }).click();
  const card = page.locator(".stage-node", { hasText: "Triage" });
  await expect(card.locator(".stage-count-total")).toHaveText(`${total} total`);
  // The card hides a counter that reads zero, because a lane saying "0 active"
  // four times is four lines of nothing. The contract is agreement: whatever the
  // lane prints, the card prints — including nothing.
  if (active === 0) {
    await expect(card.locator(".stage-count-active")).toHaveCount(0);
  } else {
    await expect(card.locator(".stage-count-active")).toHaveText(
      `${active} active`,
    );
  }
});

test("draws no card and no edge for a work node's dependency", async ({
  page,
}) => {
  await createBoard(
    page,
    `E2E Canvas dependencies ${Date.now()}`,
    "Verify the canvas wiring.",
  );
  await createNode(page, "Upstream work");
  await createNode(page, "Downstream work");

  const workspace = await openInspector(page, "Upstream work");
  await workspace.getByRole("tab", { name: "Dependencies" }).click();
  await workspace.getByLabel("Target node").selectOption({
    label: "Downstream work",
  });
  await workspace.getByRole("button", { name: "Add edge" }).click();
  await expect(workspace.getByText("blocks Downstream work")).toBeVisible();
  await closeInspector(page);

  const stages = await page.locator(".board-column").count();
  await page.getByRole("button", { name: "Graph", exact: true }).click();

  // The dependency exists in the work graph and must be drawn nowhere. The
  // canvas holds exactly one react-flow node per stage, so a work node drawn
  // under any class of its own pushes this count above the stage count — the
  // contract is the total, not the absence of one particular class name.
  await expect(page.locator(".react-flow__node")).toHaveCount(stages);

  // Edges carry their endpoints in the accessible name React Flow gives them
  // ("Edge from <source> to <target>"), and both ends have to be stages: the
  // canvas draws the moves the lanes allow, so the edge set is the board's own
  // policy rather than a fixed chain — but a work node is never one of its ends.
  const nodeIds = (
    await page
      .locator(".react-flow__node")
      .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-id")))
  ).filter((id): id is string => id !== null);
  expect(nodeIds).toHaveLength(stages);
  await expect
    .poll(() => page.locator(".react-flow__edge").count())
    .toBeGreaterThan(0);
  const edgeLabels = await page
    .locator(".react-flow__edge")
    .evaluateAll((edges) =>
      edges.map((edge) => edge.getAttribute("aria-label") ?? ""),
    );
  for (const label of edgeLabels) {
    const endpoints = /^Edge from (.+) to (.+)$/.exec(label);
    expect(endpoints, label).not.toBeNull();
    expect(nodeIds).toContain(endpoints?.[1]);
    expect(nodeIds).toContain(endpoints?.[2]);
  }
});
