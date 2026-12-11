import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  dataRoot,
  liveBoardName,
  liveNodeTitle,
  liveRefuseNodeTitle,
  localToken,
} from "./env";
import { openBoard, openInspector } from "./fixtures";
import { liveEngineUrl } from "./live-env";

/**
 * The last seam: a real browser decision reaching a real CLI.
 *
 * The seed leaves ready nodes and no runs, so the Run button starts the turn; the
 * CLI withholds a workspace write it was not allowed, the engine surfaces that as
 * an interaction, the panel renders it, and the human's decision travels the
 * prompt channel back to the child that asked. Approval must let the command run;
 * refusal must stop it, and the file is the proof of which happened.
 *
 * Costs one short turn on Haiku per case. Run with `-c playwright.live.config.ts`.
 */

interface GraphResponse {
  runs: { id: number; node_id: string; status: string }[];
  work_nodes: { id: string; title: string }[];
  interactions: {
    id: string;
    run_id: number;
    type: string;
    status: string;
    response: Record<string, unknown> | null;
  }[];
}

const headers = { authorization: `Bearer ${localToken}` };

async function readGraph(request: APIRequestContext): Promise<GraphResponse> {
  const response = await request.get(
    `${liveEngineUrl}/api/boards/b_live_dialog/graph`,
    { headers },
  );
  expect(response.ok(), "the live engine answers the board graph").toBe(true);
  return (await response.json()) as GraphResponse;
}

/** Starts the node's run from the browser and returns the panel it raises. */
async function runFromThePanel(page: Page, nodeTitle: string) {
  await openBoard(page, liveBoardName);
  await openInspector(page, nodeTitle);
  await page.getByRole("button", { name: "Run", exact: true }).click();
  const panel = page.getByRole("region", { name: "Waiting dialog" });
  await expect(panel).toBeVisible();
  await expect(panel.locator(".interaction-type")).toHaveText("Approval");
  // The decision is about the action: the CLI's own command travels with it.
  await expect(panel.locator(".interaction-details-body")).toContainText(
    ".txt",
  );
  return panel;
}

async function settledRun(
  request: APIRequestContext,
  nodeTitle: string,
): Promise<{ runId: number; status: string }> {
  let runId = 0;
  let status = "no run";
  await expect
    .poll(
      async () => {
        const graph = await readGraph(request);
        const node = graph.work_nodes.find((item) => item.title === nodeTitle);
        const run = graph.runs
          .filter((item) => item.node_id === node?.id)
          .sort((left, right) => right.id - left.id)[0];
        if (run === undefined) return "no run";
        runId = run.id;
        status = run.status;
        return status;
      },
      { message: `${nodeTitle}'s run settles once its dialog is answered` },
    )
    .toBe("completed");
  return { runId, status };
}

function workspaceFile(nodeId: string, runId: number, name: string): string {
  return join(
    dataRoot,
    "workspaces",
    "b_live_dialog",
    nodeId,
    `run-${runId}`,
    name,
  );
}

test("approving in the panel answers the live CLI's ask and its command runs", async ({
  page,
  request,
}) => {
  const panel = await runFromThePanel(page, liveNodeTitle);
  await panel.getByRole("button", { name: "Approve" }).click();
  const { runId } = await settledRun(request, liveNodeTitle);
  const file = workspaceFile("n_live_dialog", runId, "wg-live-ui.txt");
  expect(existsSync(file), `the approved command wrote ${file}`).toBe(true);
});

test("refusing in the panel stops the live CLI's command and records the refusal", async ({
  page,
  request,
}) => {
  const panel = await runFromThePanel(page, liveRefuseNodeTitle);
  // The reason is the refusal's message to the model, so it is part of the ask.
  await panel.getByLabel("Note (optional)").fill("Not this file, thanks.");
  await panel.getByRole("button", { name: "Refuse" }).click();

  const { runId } = await settledRun(request, liveRefuseNodeTitle);
  const file = workspaceFile("n_live_refuse", runId, "wg-live-refused.txt");
  expect(
    existsSync(file),
    `the refused command must not have written ${file}`,
  ).toBe(false);

  // The answer travelled: the interaction is settled, with the refusal in it.
  const graph = await readGraph(request);
  const interaction = graph.interactions.find(
    (item) => item.run_id === runId && item.type === "approval",
  );
  expect(interaction, "the refusal's interaction is on the run").toBeDefined();
  expect(interaction!.status).not.toBe("waiting");
  expect(interaction!.response).toMatchObject({ approved: false });
});
