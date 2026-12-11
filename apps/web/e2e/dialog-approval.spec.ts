import { expect, test } from "@playwright/test";
import { dialogBoardName, dialogNodeTitle, engineUrl, localToken } from "./env";
import { openBoard, openInspector } from "./fixtures";

/**
 * The approval surface, driven from the browser against a run the seed left
 * blocked on a permission ask. The run's manifest is the one Claude advertises:
 * permission prompts yes, mid-run input no — the shape whose answer the command
 * route used to refuse. Clicking Approve must reach the engine as one durable
 * answer naming that interaction.
 *
 * The answer is recorded, not applied: the suite has no provider, so no child is
 * blocked on the tool. That is the boundary this spec proves — the panel, the
 * proxy, the route gate, and the durable command — while the provider half is
 * `scripts/live-engine-dialog.ts`.
 */

interface GraphResponse {
  work_nodes: { id: string; title: string }[];
  runs: { id: number; node_id: string }[];
}

interface CommandsResponse {
  commands: {
    kind: string;
    state: string;
    payload: { interaction_id?: string };
  }[];
}

const headers = { authorization: `Bearer ${localToken}` };

test("approves a permission dialog from the panel, and the engine records the answer", async ({
  page,
  request,
}) => {
  await openBoard(page, dialogBoardName);
  await openInspector(page, dialogNodeTitle);

  const panel = page.getByRole("region", { name: "Waiting dialog" });
  await expect(panel).toBeVisible();
  await expect(panel.locator(".interaction-type")).toHaveText("Approval");
  // The decision is about the action: the tool and its arguments travel with it.
  await expect(panel.locator(".interaction-details-body")).toContainText(
    "seeded-dialog.txt",
  );

  const approve = panel.getByRole("button", { name: "Approve" });
  await expect(approve).toBeEnabled();
  await approve.click();

  // A refusal would say so; the panel reports an error rather than silence.
  await expect(panel.locator(".interaction-error")).toHaveCount(0);

  const graph = (await (
    await request.get(`${engineUrl}/api/boards/b_e2e_dialog/graph`, {
      headers,
    })
  ).json()) as GraphResponse;
  const node = graph.work_nodes.find((item) => item.title === dialogNodeTitle);
  expect(node, "the seeded dialog node is in the board graph").toBeDefined();
  const run = graph.runs
    .filter((item) => item.node_id === node!.id)
    .sort((left, right) => right.id - left.id)[0];
  expect(run, "the dialog node has a run to answer").toBeDefined();

  await expect
    .poll(
      async () => {
        const body = (await (
          await request.get(`${engineUrl}/api/runs/${run!.id}/commands`, {
            headers,
          })
        ).json()) as CommandsResponse;
        return body.commands.map((command) => ({
          kind: command.kind,
          state: command.state,
          interaction_id: command.payload.interaction_id,
        }));
      },
      {
        message: "the browser's answer reached the engine as a durable command",
      },
    )
    .toEqual([
      { kind: "answer", state: "accepted", interaction_id: "i_e2e_approval" },
    ]);
});
