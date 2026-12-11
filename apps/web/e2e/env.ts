/**
 * One source of truth for the addresses the e2e stack binds. The config and
 * the global setup both read it, so a port change cannot leave the harness
 * pointing at a server nobody started.
 *
 * These ports are deliberately not the developer defaults (4317/4318): the
 * suite refuses to reuse an existing server, so it must never compete with the
 * dev stack a developer already has running — the web dev server is hard-wired
 * to 4318 by its package script.
 */
import { fileURLToPath } from "node:url";

export const enginePort = 4417;
export const webPort = 4418;

export const engineUrl = `http://127.0.0.1:${enginePort}`;
export const webUrl = `http://127.0.0.1:${webPort}`;

/**
 * A scratch data root, wiped at every boot. `fileURLToPath` is what keeps a
 * repository path with a space (or any URL-escaped character) from turning
 * into a `%20` literal that the engine would happily create.
 */
export const dataRoot = fileURLToPath(new URL("../.e2e-data", import.meta.url));

export const localToken = "e2e-local-token";

/**
 * The names the seed writes, owned here because the assertions live here: the
 * clean-root check and every spec compare against these strings, and the seed
 * receives them through the environment it is launched with. One literal, one
 * owner — a spec that hardcodes a title is a false-green waiting to happen.
 */
export const seedBoardName = "Seeded retry board";
export const seedNodeTitle = "Seeded retry node";
/** The second seeded board: one run blocked on a permission approval. */
export const dialogBoardName = "Seeded dialog board";
export const dialogNodeTitle = "Seeded dialog node";
/**
 * The live fixture, present only when the seed runs with
 * `E2E_SEED_LIVE_CLAUDE=1`: a ready node and no run, so the browser's Run
 * button is what starts a real CLI turn.
 */
export const liveBoardName = "Live dialog board";
export const liveNodeTitle = "Live dialog node";
/** The same fixture, refused instead of approved. */
export const liveRefuseNodeTitle = "Live refuse node";

/**
 * The engine's launch prelude. The seed runs first and owns the reset, because it
 * is already the process that must precede the engine opening its SQLite file —
 * `webServer` processes start before `globalSetup`, and the engine opens its WAL
 * database before it answers `/health`, so a wipe in `globalSetup` would unlink a
 * database the run is writing.
 *
 * It also seeds, because a settled run cannot be created over HTTP: the engine has
 * no route that starts a run, and the replacement control has no state to act on
 * until one is written before the engine boots.
 */
/**
 * The engine's launch prelude: the seed, which wipes the data root before the engine
 * opens it. Freeing the harness's ports happens earlier still, in `test:e2e`, because
 * Playwright checks a webServer's URL before it runs that server's command.
 */
export const prepareDataRootCommand = "pnpm exec tsx scripts/seed-e2e-run.ts";
