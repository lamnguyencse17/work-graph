import { expect, test } from "@playwright/test";
import { standingBoardName, standingNodeTitle } from "./env";
import { createBoard, createNode, openBoard } from "./fixtures";

/**
 * What the canvas hides, what it adds, and what it says about a card. Each of
 * these is a claim about a drawn element, so each is read off the rendered DOM
 * of the real canvas rather than inferred from props.
 */

test("a stage card hides the handles it cannot use and the counters at zero", async ({
  page,
}) => {
  await createBoard(page, `E2E graph layer ${Date.now()}`);
  await createNode(page, "Only task");
  await page.getByRole("button", { name: "Graph", exact: true }).click();

  const stage = page.locator(".stage-node").first();
  await expect(stage).toBeVisible();
  // The stage layer is a sequence: nothing connects to anything, so the card's
  // handles are hidden and inert — never offered as something to drag from.
  const handles = stage.locator(".react-flow__handle");
  await expect(handles).toHaveCount(8);
  for (const handle of await handles.all()) {
    await expect(handle).toHaveCSS("opacity", "0");
    await expect(handle).toHaveCSS("pointer-events", "none");
  }
  await expect(stage).toContainText("1 total");
  // No failed, waiting, or retry counter: this lane has none of them.
  await expect(stage.locator(".stage-count")).toHaveCount(1);

  // The task layer, where wiring is the point, keeps its two live handles.
  await page.getByRole("button", { name: "Dependencies", exact: true }).click();
  const task = page.locator(".task-node").first();
  await expect(task).toBeVisible();
  await expect(task.locator(".react-flow__handle")).toHaveCount(2);
  await expect(task.locator(".react-flow__handle").first()).toHaveCSS(
    "opacity",
    "1",
  );
});

test("the minimap arrives once the layer holds more than eight cards", async ({
  page,
}) => {
  await createBoard(page, `E2E minimap ${Date.now()}`);
  await createNode(page, "First task");
  const boardId = new URL(page.url()).searchParams.get("board");
  expect(boardId).not.toBeNull();

  const graph = await page.request.get(`/api/engine/boards/${boardId}/graph`);
  expect(graph.ok()).toBeTruthy();
  const body = (await graph.json()) as {
    stage_nodes: Array<{ id: string; workflow_state: string }>;
  };
  const stage = body.stage_nodes[0];
  expect(stage).toBeDefined();

  // Eight more through the engine's own route, so the board the canvas reads is
  // the board the engine holds.
  for (let index = 0; index < 8; index += 1) {
    const created = await page.request.post("/api/engine/nodes", {
      data: {
        board_id: boardId,
        kind: "work",
        stage_node_id: stage!.id,
        workflow_state: stage!.workflow_state,
        title: `Filler task ${index + 1}`,
        body: "",
      },
    });
    expect(created.status()).toBe(201);
  }

  await page.reload();
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Dependencies", exact: true }).click();
  await expect(page.locator(".task-node")).toHaveCount(9);

  await expect(page.locator(".react-flow__minimap")).toBeVisible();
});

test("a task whose run is waiting on a person is badged on the canvas", async ({
  page,
}) => {
  await openBoard(page, standingBoardName);
  await page.getByRole("button", { name: "Graph", exact: true }).click();
  await page.getByRole("button", { name: "Dependencies", exact: true }).click();

  const task = page.locator(".task-node", { hasText: standingNodeTitle });
  await expect(task).toBeVisible();
  // The card's latest run is parked on an approval, and the card says so
  // without being opened.
  await expect(task.locator(".task-node-badge")).toHaveText("waiting");
});
