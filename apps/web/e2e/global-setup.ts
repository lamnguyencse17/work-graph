import { existsSync, readdirSync } from "node:fs";
import {
  dataRoot,
  dialogBoardName,
  dialogNodeTitle,
  liveBoardName,
  engineUrl,
  localToken,
  seedBoardName,
  seedNodeTitle,
  standingBoardName,
  standingNodeTitle,
  standingReplayNodeTitle,
  standingResumeNodeTitle,
} from "./env";

interface BoardListResponse {
  boards: { id: string; name: string }[];
}

interface GraphResponse {
  work_nodes: { title: string; id: string }[];
  runs: { node_id: string }[];
}

/**
 * Fails the run unless the engine came up holding exactly the seeded fixture.
 *
 * The root is wiped by the seed, which runs in the engine's launch command before
 * the engine opens SQLite: Playwright starts `webServer` processes before it runs
 * this hook, and the engine opens its WAL database before it answers `/health`, so
 * deleting the root here would unlink a database the run is already writing. What
 * this hook can do is prove the result — a board surviving from an earlier run, or
 * a seed that never ran, is a hard failure rather than a locator timeout three
 * specs later.
 */
/**
 * Which stack this hook is checking. The deterministic suite and the live one
 * bind different ports, and this hook runs in the Playwright process, which does
 * not inherit a webServer's environment — so the config that owns the ports
 * names the one to check.
 */
const engineUnderTest = process.env.WG_E2E_ENGINE_URL ?? engineUrl;

export default async function globalSetup(): Promise<void> {
  const boards = await listBoards();
  // The live board is a known fixture name, present only when the seed ran with
  // `E2E_SEED_LIVE_CLAUDE=1`; accepting the name keeps it from reading as a
  // survivor. This process does not inherit the webServer's environment, so the
  // name is allowed rather than required.
  const seededNames = [
    seedBoardName,
    dialogBoardName,
    standingBoardName,
    liveBoardName,
  ];
  const requiredNames = [seedBoardName, dialogBoardName, standingBoardName];
  const seeded = boards.find((board) => board.name === seedBoardName);
  for (const name of requiredNames) {
    if (!boards.some((board) => board.name === name)) {
      throw new Error(
        `e2e seed did not land: no board named "${name}" at ${engineUrl}. ` +
          `The seed runs in the engine's launch command — check its output for the cause.`,
      );
    }
  }
  if (seeded === undefined) {
    throw new Error(
      `e2e seed did not land: no board named "${seedBoardName}".`,
    );
  }
  const survivors = boards.filter((board) => !seededNames.includes(board.name));
  if (survivors.length > 0) {
    throw new Error(
      `e2e data root is not clean: ${survivors.length} board(s) survived the reset (` +
        `${survivors.map((board) => board.name).join(", ")}). Do not delete ${dataRoot} by hand — ` +
        `the seed's reset did not run.`,
    );
  }
  const graph = await readGraph(seeded.id);
  const node = graph.work_nodes.find((item) => item.title === seedNodeTitle);
  if (
    node === undefined ||
    !graph.runs.some((run) => run.node_id === node.id)
  ) {
    throw new Error(
      `e2e seed did not land: "${seedNodeTitle}" has no recorded run on ${engineUrl}.`,
    );
  }

  const dialog = boards.find((board) => board.name === dialogBoardName);
  if (dialog === undefined) {
    throw new Error(
      `e2e seed did not land: no board named "${dialogBoardName}".`,
    );
  }
  const dialogGraph = await readGraph(dialog.id);
  const dialogNode = dialogGraph.work_nodes.find(
    (item) => item.title === dialogNodeTitle,
  );
  if (
    dialogNode === undefined ||
    !dialogGraph.runs.some((run) => run.node_id === dialogNode.id)
  ) {
    throw new Error(
      `e2e seed did not land: "${dialogNodeTitle}" has no run to answer on ${engineUrl}.`,
    );
  }

  // The standing board's three nodes are three states its two specs drive: an
  // ask waiting on a command, a card parked behind a person's step, and a card
  // with no run at all. A seed that half-landed fails here by name instead of as
  // a locator timeout inside whichever spec reached it first.
  const standing = boards.find((board) => board.name === standingBoardName);
  if (standing === undefined) {
    throw new Error(
      `e2e seed did not land: no board named "${standingBoardName}".`,
    );
  }
  const standingGraph = await readGraph(standing.id);
  for (const title of [standingNodeTitle, standingResumeNodeTitle]) {
    const node = standingGraph.work_nodes.find((item) => item.title === title);
    if (
      node === undefined ||
      !standingGraph.runs.some((run) => run.node_id === node.id)
    ) {
      throw new Error(
        `e2e seed did not land: "${title}" has no recorded run on ${engineUrl}.`,
      );
    }
  }
  // The replayed ask is the one node with no run on purpose: the probe starts
  // it. A run here would be the seed's own mistake, not the probe's.
  const replay = standingGraph.work_nodes.find(
    (item) => item.title === standingReplayNodeTitle,
  );
  if (replay === undefined) {
    throw new Error(
      `e2e seed did not land: no node named "${standingReplayNodeTitle}" on ${engineUrl}.`,
    );
  }
  if (standingGraph.runs.some((run) => run.node_id === replay.id)) {
    throw new Error(
      `e2e seed is wrong: "${standingReplayNodeTitle}" already has a run, so the probe cannot start the one it replays.`,
    );
  }

  const files = existsSync(dataRoot) ? readdirSync(dataRoot) : [];
  console.log(
    `e2e: ${engineUnderTest} holds the seeded board, its node, and its settled run; ` +
      `${dataRoot} holds ${files.length} file(s)`,
  );
}

/**
 * Playwright already blocks on `${engineUrl}/health` before this hook runs, so one
 * fetch is honest: a failure here is a real answer from a live engine, not a race.
 */
async function listBoards(): Promise<{ id: string; name: string }[]> {
  const response = await fetch(`${engineUnderTest}/api/boards`, {
    headers: { authorization: `Bearer ${localToken}` },
  });
  if (!response.ok) {
    throw new Error(
      `could not read the board list from ${engineUrl}: ${response.status} ${response.statusText}`,
    );
  }
  return ((await response.json()) as BoardListResponse).boards;
}

async function readGraph(boardId: string): Promise<GraphResponse> {
  const response = await fetch(
    `${engineUnderTest}/api/boards/${encodeURIComponent(boardId)}/graph`,
    { headers: { authorization: `Bearer ${localToken}` } },
  );
  if (!response.ok) {
    throw new Error(
      `could not read the seeded board's graph: ${response.status} ${response.statusText}`,
    );
  }
  return (await response.json()) as GraphResponse;
}
