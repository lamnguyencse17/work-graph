#!/usr/bin/env node
/**
 * Runs the end-to-end suites with the two steps that surround them.
 *
 * The harness needs three things in one order: free its own ports, run Playwright,
 * then put back what `next dev` rewrote. That ordering used to be a POSIX shell
 * one-liner (`(playwright test; rc=$?; ...; exit $rc)`), which `cmd.exe` cannot run,
 * so the suite was macOS-only by accident. Stated as a script, it is the same three
 * steps everywhere.
 *
 *   node e2e/run-e2e.mjs          # the deterministic suite (ports 4417, 4418)
 *   node e2e/run-e2e.mjs --live   # the live suite, which spends real provider turns
 */
import { spawnSync } from "node:child_process";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const WEB = resolve(HERE, "..");
const WINDOWS = process.platform === "win32";
const live = process.argv.includes("--live");

function node(script, args = []) {
  const result = spawnSync(process.execPath, [join(HERE, script), ...args], {
    cwd: WEB,
    stdio: "inherit",
  });
  return result.status ?? 1;
}

function pnpm(args) {
  const command = WINDOWS ? (process.env.ComSpec ?? "cmd.exe") : "pnpm";
  const argv = WINDOWS ? ["/d", "/s", "/c", ["pnpm", ...args].join(" ")] : args;
  const result = spawnSync(command, argv, { cwd: WEB, stdio: "inherit" });
  return result.status ?? 1;
}

// A crashed run leaves its engine listening; Playwright would then refuse to start.
if (live) node("release-ports.mjs", ["4427", "4428"]);
else node("release-ports.mjs");

const playwright = pnpm(
  live
    ? ["exec", "playwright", "test", "-c", "playwright.live.config.ts"]
    : ["exec", "playwright", "test"],
);

// `next dev` rewrites `next-env.d.ts`; restore it whether the suite passed or not,
// and let the suite's own verdict decide the exit code.
node("restore-generated.mjs");
process.exit(playwright);
