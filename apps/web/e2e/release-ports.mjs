/**
 * Frees the harness's own ports before the stack starts.
 *
 * `reuseExistingServer: false` is the right setting — the suite must own its ports — but
 * Playwright checks a webServer's URL before it runs that server's command, so it reports
 * the collision as "already used" and never gets far enough to clean up. A crashed run
 * leaves its engine listening, and the next run then fails before it starts, which is a
 * failure that reproduces itself until someone kills a process by hand.
 *
 * A process is released only when its working directory is inside this repository: a
 * process's own command line is often relative (`pnpm exec tsx src/server.ts`), while its
 * cwd names where it was started from. Anything else is reported and left alone, because
 * a port collision with a stranger is not this script's to resolve.
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Defaults to the deterministic suite's pair; the live suite passes its own.
const PORTS =
  process.argv.slice(2).length === 0
    ? [4417, 4418]
    : process.argv.slice(2).map((value) => Number.parseInt(value, 10));
// This file lives in apps/web/e2e, so the repository root is three levels up.
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

function listeners(port) {
  try {
    const output = execFileSync(
      "lsof",
      ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    return output
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch {
    // lsof exits non-zero when nothing matches, which is the ordinary case.
    return [];
  }
}

function workingDirectory(pid) {
  try {
    const output = execFileSync("lsof", ["-a", "-p", pid, "-d", "cwd", "-Fn"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return output
      .split("\n")
      .filter((line) => line.startsWith("n"))
      .map((line) => line.slice(1))[0];
  } catch {
    return undefined;
  }
}

let blocked = false;
for (const port of PORTS) {
  for (const pid of listeners(port)) {
    const cwd = workingDirectory(pid);
    if (cwd === undefined || !cwd.startsWith(REPO)) {
      console.error(
        `port ${port} is held by pid ${pid} (cwd ${cwd ?? "unknown"}), which is not this repository`,
      );
      blocked = true;
      continue;
    }
    // A leftover from a crashed run of this harness: it owns this port by origin, so it
    // goes.
    try {
      process.kill(Number(pid), "SIGTERM");
      console.log(`released port ${port} from pid ${pid}`);
    } catch {
      // Already gone between the listing and the signal.
    }
  }
}

if (blocked) process.exit(1);
