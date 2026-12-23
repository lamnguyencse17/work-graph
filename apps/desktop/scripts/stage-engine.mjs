#!/usr/bin/env node
/**
 * Refresh the engine the app bundle carries: its bundle and its migrations.
 *
 * The engine is bundled, not installed, so nothing else refreshes these two. Twice
 * now a rebuilt app shipped a stale copy — once a stale engine.mjs, once migrations
 * that stopped at 0004 while the code expected 0005 — and both looked like
 * application bugs at runtime. Run this before `cargo tauri build`.
 *
 * This was a bash script; the three copy steps are the same on every platform, and
 * the only thing the shell added was a `cp -R` that Windows does not have.
 */
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO = resolve(HERE, "..", "..");
const DEST = join(HERE, "src-tauri", "engine-resources", "engine");
const WINDOWS = process.platform === "win32";

function pnpm(args) {
  if (WINDOWS) {
    const shell = process.env.ComSpec ?? "cmd.exe";
    const result = spawnSync(
      shell,
      ["/d", "/s", "/c", ["pnpm", ...args].join(" ")],
      {
        cwd: REPO,
        stdio: "inherit",
      },
    );
    return result.status ?? 1;
  }
  const result = spawnSync("pnpm", args, { cwd: REPO, stdio: "inherit" });
  return result.status ?? 1;
}

if (pnpm(["--filter", "@work-graph/engine", "build"]) !== 0) {
  process.stderr.write("the engine build failed; nothing was staged\n");
  process.exit(1);
}

mkdirSync(DEST, { recursive: true });
rmSync(join(DEST, "engine.mjs"), { force: true });
rmSync(join(DEST, "migrations"), { recursive: true, force: true });
cpSync(
  join(REPO, "apps/engine/dist/server.bundle.mjs"),
  join(DEST, "engine.mjs"),
);
cpSync(join(REPO, "apps/engine/dist/migrations"), join(DEST, "migrations"), {
  recursive: true,
});

// The shell spawns the node binary it ships, so the bundle has to carry one: the
// `.app` has no PATH to inherit, and on Windows the executable is `node.exe`.
const nodeDestination = join(DEST, WINDOWS ? "node.exe" : "node");
if (!carriesFile(nodeDestination)) {
  cpSync(process.execPath, nodeDestination);
}

function carriesFile(path) {
  try {
    return statSync(path).size > 0;
  } catch {
    return false;
  }
}

const migrations = readdirSync(join(DEST, "migrations")).filter((file) =>
  file.endsWith(".sql"),
);
process.stdout.write(
  `engine staged: ${statSync(join(DEST, "engine.mjs")).size} bytes, ${migrations.length} migrations, node from ${process.execPath}\n`,
);
