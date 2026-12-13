import { defineConfig } from "@playwright/test";
import {
  dialogBoardName,
  dialogNodeTitle,
  liveBoardName,
  liveNodeTitle,
  liveRefuseNodeTitle,
  localToken,
  prepareDataRootCommand,
  seedBoardName,
  seedNodeTitle,
} from "./e2e/env";
import {
  liveDataRoot,
  liveEnginePort,
  liveEngineUrl,
  liveWebPort,
  liveWebUrl,
} from "./e2e/live-env";

// `globalSetup` runs in this process and cannot see a webServer's environment,
// so the stack it must check is named here.
process.env.WG_E2E_ENGINE_URL = liveEngineUrl;

/**
 * The live stack: the same engine and web app as `playwright.config.ts`, with
 * Claude enabled and one extra fixture board. A spec here starts a real CLI turn
 * and answers the approval it raises, so a run costs money and needs a signed-in
 * CLI — which is why it is a separate config rather than a case in the suite.
 *
 *   pnpm --filter @work-graph/web exec playwright test -c playwright.live.config.ts
 */
export default defineConfig({
  testDir: "./e2e",
  testMatch: ["live-*.spec.ts"],
  timeout: 240_000,
  expect: { timeout: 120_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: liveWebUrl,
    browserName: "chromium",
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  webServer: [
    {
      command: `${prepareDataRootCommand} && pnpm dev`,
      stdout: "pipe",
      stderr: "pipe",
      cwd: "../engine",
      url: `${liveEngineUrl}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        WORK_GRAPH_ENGINE_PORT: String(liveEnginePort),
        PORT: String(liveEnginePort),
        WORK_GRAPH_WEB_PORT: String(liveWebPort),
        LOCAL_ORIGIN: liveWebUrl,
        LOCAL_TOKEN: localToken,
        WORK_GRAPH_DATA_ROOT: liveDataRoot,
        // The live half: the adapter may spawn the CLI, and the bounds are what
        // keep one test turn cheap.
        WORK_GRAPH_CLAUDE_ENABLED: "1",
        WORK_GRAPH_CLAUDE_MAX_TURNS: "3",
        WORK_GRAPH_CLAUDE_MAX_BUDGET_USD: "0.75",
        WORK_GRAPH_CLAUDE_RUN_BUDGET_SECONDS: "180",
        // The seed always writes the deterministic fixtures; the live board and
        // node are written only when their names are present.
        E2E_SEED_BOARD_NAME: seedBoardName,
        E2E_SEED_NODE_TITLE: seedNodeTitle,
        E2E_SEED_DIALOG_BOARD_NAME: dialogBoardName,
        E2E_SEED_DIALOG_NODE_TITLE: dialogNodeTitle,
        E2E_SEED_LIVE_BOARD_NAME: liveBoardName,
        E2E_SEED_LIVE_NODE_TITLE: liveNodeTitle,
        E2E_SEED_LIVE_REFUSE_NODE_TITLE: liveRefuseNodeTitle,
      },
    },
    {
      command: `pnpm exec next dev -H 127.0.0.1 -p ${liveWebPort}`,
      stdout: "pipe",
      stderr: "pipe",
      url: liveWebUrl,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        WORK_GRAPH_ENGINE_URL: liveEngineUrl,
        LOCAL_ORIGIN: liveWebUrl,
        LOCAL_TOKEN: localToken,
      },
    },
  ],
});
