import { defineConfig } from "@playwright/test";
import {
  dataRoot,
  dialogBoardName,
  dialogNodeTitle,
  enginePort,
  engineUrl,
  localToken,
  prepareDataRootCommand,
  seedBoardName,
  seedNodeTitle,
  standingBoardName,
  standingCommand,
  standingNodeTitle,
  standingReplayNodeTitle,
  standingResumeNodeTitle,
  webPort,
  webUrl,
} from "./e2e/env";

/**
 * The suite is self-contained: it wipes and owns one scratch data root, starts
 * its own engine and web dev server on 4417/4418, and fails the run if a board
 * from an earlier run survived. Ports are not the developer defaults, so a
 * developer with the normal dev stack up does not have to stop it to run this.
 *
 * The wipe and the seed happen in the engine's launch command rather than in globalSetup:
 * Playwright starts `webServer` processes before global setup, and the engine
 * opens its database before it answers `/health`, so a later delete would
 * unlink a live database. `globalSetup` then asserts the result instead of
 * assuming it.
 */
export default defineConfig({
  testDir: "./e2e",
  // The live specs spawn a real CLI turn and need their own config; keeping them
  // out of this suite is what makes `pnpm e2e` deterministic and free.
  testIgnore: ["live-*.spec.ts"],
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  reporter: "list",
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: webUrl,
    browserName: "chromium",
    headless: true,
    viewport: { width: 1440, height: 900 },
    trace: "retain-on-failure",
  },
  webServer: [
    {
      // The seed wipes the data root, writes its fixtures, and exits; then the
      // engine starts. Both must happen before SQLite is opened, and this is the
      // last such moment.
      command: `${prepareDataRootCommand} && pnpm dev`,
      // A failing seed is otherwise a 120-second "timed out waiting for /health"
      // with the cause thrown away.
      stdout: "pipe",
      stderr: "pipe",
      cwd: "../engine",
      url: `${engineUrl}/health`,
      reuseExistingServer: false,
      timeout: 120_000,
      env: {
        // The engine prefers WORK_GRAPH_ENGINE_PORT and falls back to PORT; it
        // derives the browser origin it accepts from WORK_GRAPH_WEB_PORT.
        WORK_GRAPH_ENGINE_PORT: String(enginePort),
        PORT: String(enginePort),
        WORK_GRAPH_WEB_PORT: String(webPort),
        LOCAL_ORIGIN: webUrl,
        LOCAL_TOKEN: localToken,
        WORK_GRAPH_DATA_ROOT: dataRoot,
        // The seed reads the names the assertions compare against, so the harness
        // owns them once instead of three modules agreeing by luck.
        E2E_SEED_BOARD_NAME: seedBoardName,
        E2E_SEED_NODE_TITLE: seedNodeTitle,
        E2E_SEED_DIALOG_BOARD_NAME: dialogBoardName,
        E2E_SEED_DIALOG_NODE_TITLE: dialogNodeTitle,
        // The standing-approval fixture: the board, the three nodes its two
        // specs drive, and the one command every ask on it is about.
        E2E_SEED_STANDING_BOARD_NAME: standingBoardName,
        E2E_SEED_STANDING_NODE_TITLE: standingNodeTitle,
        E2E_SEED_STANDING_RESUME_NODE_TITLE: standingResumeNodeTitle,
        E2E_SEED_STANDING_REPLAY_NODE_TITLE: standingReplayNodeTitle,
        E2E_SEED_STANDING_COMMAND: standingCommand,
      },
    },
    {
      // An explicit port, not the package script: `pnpm dev` is hard-wired to
      // 4318, which is where a developer's own web server lives.
      command: `pnpm exec next dev -H 127.0.0.1 -p ${webPort}`,
      stdout: "pipe",
      stderr: "pipe",
      url: webUrl,
      reuseExistingServer: false,
      timeout: 180_000,
      env: {
        WORK_GRAPH_ENGINE_URL: engineUrl,
        // The proxy route's own allow-list defaults to 4318, so the origin the
        // browser sends from 4418 is only accepted when it is named here.
        LOCAL_ORIGIN: webUrl,
        LOCAL_TOKEN: localToken,
      },
    },
  ],
});
