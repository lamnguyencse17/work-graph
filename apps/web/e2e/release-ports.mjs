/**
 * Frees the harness's own ports before the stack starts.
 *
 * `reuseExistingServer: false` is the right setting — the suite must own its ports — but
 * Playwright checks a webServer's URL before it runs that server's command, so it reports
 * the collision as "already used" and never gets far enough to clean up. A crashed run
 * leaves its engine listening, and the next run then fails before it starts, which is a
 * failure that reproduces itself until someone kills a process by hand.
 *
 * A process is released only when it is identified as this repository's: on POSIX its
 * working directory is inside the checkout, because a process's own command line is often
 * relative (`pnpm exec tsx src/server.ts`) while its cwd names where it was started from.
 * Windows has no per-process cwd to read, so there the command line and the executable's
 * own path are the evidence. Anything else is reported and left alone, because a port
 * collision with a stranger is not this script's to resolve.
 */
import { execFileSync } from "node:child_process";
import { dirname, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Defaults to the deterministic suite's pair; the live suite passes its own.
const PORTS =
  process.argv.slice(2).length === 0
    ? [4417, 4418]
    : process.argv.slice(2).map((value) => Number.parseInt(value, 10));
// This file lives in apps/web/e2e, so the repository root is three levels up.
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const WINDOWS = process.platform === "win32";

function lastField(text, pattern) {
  const match = pattern.exec(text);
  return match === null ? undefined : match[1];
}

/** `lsof` output is one process per line and its first line is a header. */
function posixListeners(port) {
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

/**
 * Windows reports the owning pid in `netstat -ano`, in the last column of every
 * LISTENING row. `-p tcp` keeps the table short enough to scan.
 */
function windowsListeners(port) {
  let output;
  try {
    output = execFileSync("netstat", ["-ano", "-p", "tcp"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return [];
  }
  const pids = new Set();
  for (const line of output.split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields[0] !== "TCP" || fields[3] !== "LISTENING") continue;
    const local = fields[1] ?? "";
    if (lastField(local, /:(\d+)$/) !== String(port)) continue;
    const pid = Number.parseInt(fields[4] ?? "", 10);
    if (Number.isInteger(pid) && pid > 0) pids.add(String(pid));
  }
  return [...pids];
}

function listeners(port) {
  return WINDOWS ? windowsListeners(port) : posixListeners(port);
}

function posixWorkingDirectory(pid) {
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

/** The executable path and command line of one Windows process. */
function windowsProcess(pid) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `Get-CimInstance Win32_Process -Filter 'ProcessId = ${Number(pid)}' | Select-Object -Property ExecutablePath,CommandLine | ConvertTo-Json -Compress`,
  ].join("; ");
  try {
    const output = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    );
    const parsed = JSON.parse(output.trim());
    return {
      executable: parsed.ExecutablePath ?? undefined,
      commandLine: parsed.CommandLine ?? undefined,
    };
  } catch {
    return { executable: undefined, commandLine: undefined };
  }
}

/** Both separators, case-folded: a Windows path may arrive either way. */
function normalized(path) {
  return path.replaceAll("\\", "/").toLowerCase();
}

const REPO_PREFIX = normalized(REPO.endsWith(sep) ? REPO : `${REPO}${sep}`);

/** A path inside the checkout. */
function isUnderRepo(evidence) {
  return evidence !== undefined && normalized(evidence).startsWith(REPO_PREFIX);
}

/**
 * A command line that names the checkout anywhere in it, which is where a
 * repository path actually appears: after the executable, among the arguments.
 */
function mentionsRepo(evidence) {
  return evidence !== undefined && normalized(evidence).includes(REPO_PREFIX);
}

function belongsToThisRepository(pid) {
  if (!WINDOWS) return isUnderRepo(posixWorkingDirectory(pid));
  const { executable, commandLine } = windowsProcess(pid);
  if (commandLine === undefined) return false;
  // Both halves are required: the process is a Node one, and the repository path
  // is in its arguments. Either alone would be too broad — every node.exe on the
  // machine matches the first, and an unrelated command line that happens to name
  // this path matches the second.
  const runsNode = executable !== undefined && /\\node\.exe$/i.test(executable);
  return runsNode && mentionsRepo(commandLine);
}

let blocked = false;
for (const port of PORTS) {
  for (const pid of listeners(port)) {
    if (!belongsToThisRepository(pid)) {
      console.error(
        `port ${port} is held by pid ${pid}, which is not this repository`,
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
