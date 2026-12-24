#!/usr/bin/env node
/**
 * The gate for the desktop shell, on every platform this repository runs on.
 *
 * `pnpm check` sees the JS packages only, so a packaging regression — a relative
 * engine path, a module the bundle cannot resolve, a shell that never becomes
 * healthy — landed silently and was found by opening the app. This script is the
 * gate that would have caught it.
 *
 *   pnpm check:desktop                     # cargo check, fmt, clippy, test
 *   pnpm verify:app                        # --build --launch
 *   node scripts/verify-desktop.mjs --launch --force
 *
 * It was a bash script, which made the gate macOS-only: the bundle path, `open`,
 * `lsof` and `pgrep` all named one platform. Node is already a prerequisite here,
 * so the same steps run unchanged on macOS and Windows and the platform-specific
 * parts are the three short functions that answer "what did the OS start, and what
 * is it listening on".
 *
 * --launch needs a bundle that is already built. --force quits an app that is
 * already running; without it the script refuses rather than kill your window.
 */
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CRATE = join(ROOT, "apps/desktop", "src-tauri");
const MANIFEST = join(CRATE, "Cargo.toml");
const APP_BIN = "work-graph-desktop";
const WINDOWS = process.platform === "win32";
const MACOS = process.platform === "darwin";

const MAC_BUNDLE = join(
  CRATE,
  "target",
  "release",
  "bundle",
  "macos",
  "Work Graph.app",
);
const WINDOWS_BUNDLE = join(CRATE, "target", "release", `${APP_BIN}.exe`);

function step(name) {
  process.stdout.write(`\n== ${name}\n`);
}

function fail(message) {
  process.stderr.write(`FAIL: ${message}\n`);
  process.exit(1);
}

function run(command, args, cwd = ROOT, env = process.env) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: false,
    env,
  });
  if (result.error !== undefined) {
    fail(`${command} could not run: ${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`${command} ${args.join(" ")} exited ${String(result.status)}`);
  }
}

/** Runs a command and returns its stdout, or an empty string when it fails. */
function capture(command, args, cwd = ROOT) {
  const result = spawnSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0 || typeof result.stdout !== "string") return "";
  return result.stdout;
}

function parseFlags(argv) {
  const flags = { build: false, launch: false, force: false };
  for (const argument of argv) {
    switch (argument) {
      case "--build":
        flags.build = true;
        break;
      case "--launch":
        flags.launch = true;
        break;
      case "--force":
        flags.force = true;
        break;
      default:
        process.stderr.write(`unknown flag: ${argument}\n`);
        process.exit(2);
    }
  }
  if (flags.force && !flags.launch) {
    process.stderr.write("--force only means something with --launch\n");
    process.exit(2);
  }
  return flags;
}

/**
 * The environment the cargo steps run under.
 *
 * The bundle's resource globs point at staged assets, and a fresh checkout has
 * none: staging them needs a web build and a bundled engine that a type-check of
 * the shell does not read. Tauri reads this override as a patch on the config
 * file, so an absent asset tree empties the glob for the check only — the bundle,
 * which is what actually needs the assets, is built after they are staged.
 */
function cargoEnvironment() {
  const staged = [
    join(CRATE, "engine-resources", "engine"),
    join(CRATE, "web-resources", "web"),
  ];
  if (staged.every((directory) => existsSync(directory))) return process.env;
  step("no staged assets yet; the packaging globs are emptied for this check");
  return {
    ...process.env,
    TAURI_CONFIG: JSON.stringify({ bundle: { resources: [] } }),
  };
}

function cargoGate() {
  const env = cargoEnvironment();

  step("cargo check");
  run("cargo", ["check", "--quiet", "--manifest-path", MANIFEST], ROOT, env);

  step("cargo fmt --check");
  // `cargo fmt` needs the crate root as its working directory.
  run("cargo", ["fmt", "--check"], CRATE, env);

  step("cargo clippy");
  // A clippy warning is a failure: this gate is the only place the shell's Rust is
  // read for correctness, and a warning accepted here is a warning nobody reads.
  run(
    "cargo",
    ["clippy", "--quiet", "--all-targets", "--", "-D", "warnings"],
    CRATE,
    env,
  );

  step("cargo test");
  run("cargo", ["test", "--quiet"], CRATE, env);
}

function pnpm(args, cwd = ROOT) {
  // `pnpm` is a shell script on POSIX and a `.cmd` on Windows, and Node refuses to
  // spawn the latter without a shell, so the Windows branch goes through the one
  // command processor that can run it.
  if (WINDOWS) {
    const shell = process.env.ComSpec ?? "cmd.exe";
    // Every word is quoted: cmd treats ^ & | < > as operators, and one of the
    // arguments here is a version range that starts with a caret.
    const line = ["pnpm", ...args]
      .map((argument) => `"${argument.replaceAll('"', '""')}"`)
      .join(" ");
    run(shell, ["/d", "/s", "/c", line], cwd);
    return;
  }
  run("pnpm", args, cwd);
}

function stageWeb() {
  step("stage the web app");
  const staged = join(CRATE, "web-resources", "web");
  rmSync(staged, { recursive: true, force: true });
  mkdirSync(dirname(staged), { recursive: true });
  cpSync(join(ROOT, "apps/web/.next/standalone"), staged, { recursive: true });
  cpSync(
    join(ROOT, "apps/web/.next/static"),
    join(staged, "apps/web/.next/static"),
    {
      recursive: true,
    },
  );
  const publicDirectory = join(ROOT, "apps/web/public");
  if (existsSync(publicDirectory)) {
    cpSync(publicDirectory, join(staged, "apps/web/public"), {
      recursive: true,
    });
  }
  const python =
    capture("python3", ["--version"]) === "" ? "python" : "python3";
  run(python, [join(ROOT, "apps/desktop/scripts/stage-web-app.py")]);
}

function tauriBuild() {
  step("bundle the app");
  // The Tauri CLI is not a JS dependency of this repository (apps/desktop has no
  // package.json), so the gate uses whichever install the machine has.
  const installed = capture("cargo", ["tauri", "--version"]);
  if (installed.trim() !== "") {
    run("cargo", ["tauri", "build"], CRATE);
    return;
  }
  pnpm(["dlx", "@tauri-apps/cli@^2", "build"], CRATE);
}

function build() {
  step("stage the engine");
  run(process.execPath, [join(ROOT, "apps/desktop/scripts/stage-engine.mjs")]);

  step("build the web app");
  pnpm(["--filter", "@work-graph/web", "build"]);

  stageWeb();
  tauriBuild();
}

/** Listening TCP ports owned by `pids`, as numbers. */
function listeningPorts(pids) {
  if (pids.length === 0) return [];
  if (WINDOWS) {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Where-Object { ${pids
        .map((pid) => `$_.OwningProcess -eq ${pid}`)
        .join(" -or ")} } | Select-Object -ExpandProperty LocalPort`,
    ].join("; ");
    const output = capture("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    return [
      ...new Set(
        output
          .split(/\r?\n/)
          .map((line) => Number.parseInt(line.trim(), 10))
          .filter((port) => Number.isInteger(port) && port > 0),
      ),
    ];
  }
  const byPid = capture("lsof", [
    "-nP",
    "-iTCP",
    "-sTCP:LISTEN",
    ...pids.flatMap((pid) => ["-a", "-p", String(pid)]),
  ]);
  const ports = [];
  for (const line of byPid.split("\n").slice(1)) {
    const match = /:(\d+)\s+\(LISTEN\)\s*$/.exec(line.trim());
    if (match !== null) ports.push(Number.parseInt(match[1] ?? "", 10));
  }
  return [...new Set(ports)];
}

/** The child pids of `pid`: the shell's engine and web children. */
function childrenOf(pid) {
  if (WINDOWS) {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq ${pid} } | Select-Object -ExpandProperty ProcessId`,
    ].join("; ");
    const output = capture("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      script,
    ]);
    return output
      .split(/\r?\n/)
      .map((line) => Number.parseInt(line.trim(), 10))
      .filter((value) => Number.isInteger(value) && value > 0);
  }
  const output = capture("ps", ["-ax", "-o", "pid,ppid"]);
  return output
    .split("\n")
    .slice(1)
    .map((line) => line.trim().split(/\s+/))
    .filter((fields) => Number.parseInt(fields[1] ?? "", 10) === pid)
    .map((fields) => Number.parseInt(fields[0] ?? "", 10))
    .filter((value) => Number.isInteger(value));
}

/** Pids of the app this script starts, found by the bundle's executable name. */
function runningAppPids() {
  if (WINDOWS) {
    const output = capture("powershell.exe", [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `Get-Process -Name '${APP_BIN}' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Id`,
    ]);
    return output
      .split(/\r?\n/)
      .map((line) => Number.parseInt(line.trim(), 10))
      .filter((value) => Number.isInteger(value) && value > 0);
  }
  const output = capture("ps", ["-ax", "-o", "pid,command"]);
  return output
    .split("\n")
    .filter(
      (line) =>
        line.includes(`MacOS/${APP_BIN}`) && !line.trim().startsWith("-"),
    )
    .map((line) => Number.parseInt(line.trim().split(/\s+/)[0] ?? "", 10))
    .filter((value) => Number.isInteger(value));
}

async function probe(url, marker) {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    const body = await response.text();
    return response.ok && (marker === null || body.includes(marker));
  } catch {
    return false;
  }
}

function sleep(milliseconds) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, milliseconds));
}

function killTree(pids) {
  if (WINDOWS) {
    for (const pid of pids) {
      spawnSync("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
      });
    }
    return;
  }
  for (const pid of pids) {
    for (const child of childrenOf(pid)) {
      try {
        process.kill(child, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
}

async function launch(force) {
  const bundle = MACOS ? MAC_BUNDLE : WINDOWS_BUNDLE;
  if (!existsSync(bundle)) {
    fail(`no bundle at ${bundle} — run with --build first`);
  }

  const alreadyRunning = runningAppPids();
  if (alreadyRunning.length > 0) {
    if (!force) {
      fail("the app is already running; pass --force to quit it first");
    }
    step("quitting the running app (--force)");
    killTree(alreadyRunning);
    for (let attempt = 0; attempt < 40; attempt += 1) {
      if (runningAppPids().length === 0) break;
      await sleep(500);
    }
    if (runningAppPids().length > 0) fail("the running app did not quit");
    await sleep(1_000);
  }

  step("launch the bundle");
  let appPid;
  if (MACOS) {
    run("open", [bundle]);
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const pids = runningAppPids();
      if (pids.length > 0) {
        appPid = pids[0];
        break;
      }
      await sleep(500);
    }
  } else {
    // On Windows the release binary is the app: no bundle indirection to open.
    const child = spawn(bundle, [], { detached: true, stdio: "ignore" });
    child.unref();
    appPid = child.pid;
  }
  if (appPid === undefined) fail("the bundle launched no process");

  const cleanup = () => {
    if (appPid !== undefined) killTree([appPid]);
  };
  process.on("exit", cleanup);

  step("wait for the engine to answer, and the window's origin to reach it");
  let healthPort;
  let webPort;
  for (let attempt = 0; attempt < 120; attempt += 1) {
    const pids = childrenOf(appPid);
    for (const port of listeningPorts(pids)) {
      if (
        healthPort === undefined &&
        (await probe(`http://127.0.0.1:${port}/health`, '"status":"ok"'))
      ) {
        healthPort = port;
      }
      // Prove the whole path, not just that HTML is served: the window's origin
      // must reach the engine through the web app's own proxy, which is what a
      // wrong base URL or a missing client module takes out.
      if (
        webPort === undefined &&
        (await probe(`http://127.0.0.1:${port}/`, "<title>Work Graph</title>"))
      ) {
        if (
          await probe(`http://127.0.0.1:${port}/api/engine/boards`, '"boards"')
        ) {
          webPort = port;
        }
      }
    }
    if (healthPort !== undefined && webPort !== undefined) break;
    await sleep(1_000);
  }

  if (healthPort === undefined)
    fail("no child answered /health with status ok");
  if (webPort === undefined) {
    fail(
      "no child served the app and answered /api/engine/boards through its proxy",
    );
  }

  process.stdout.write(
    `engine healthy on 127.0.0.1:${healthPort}\nweb serving and proxying on 127.0.0.1:${webPort}\n`,
  );

  step("done");
  process.stdout.write(
    "the bundle launches, its engine answers, and its window's origin reaches that engine.\n",
  );
  cleanup();
  process.exit(0);
}

const flags = parseFlags(process.argv.slice(2));
cargoGate();
if (flags.build) build();

if (!flags.launch) {
  step("done");
  process.stdout.write(
    "shell type-checks, formats, lints and tests. Pass --build --launch to prove the bundle opens.\n",
  );
  process.exit(0);
}

if (flags.build === false) {
  const bundle = MACOS ? MAC_BUNDLE : WINDOWS_BUNDLE;
  if (existsSync(bundle)) {
    // A stale bundle launches old code and passes; say so instead of pretending.
    const newestCommit = Number.parseInt(
      capture("git", ["-C", ROOT, "log", "-1", "--format=%ct"]).trim(),
      10,
    );
    const bundleAge = Math.floor(statSync(bundle).mtimeMs / 1_000);
    if (Number.isInteger(newestCommit) && bundleAge < newestCommit) {
      process.stderr.write(
        "NOTE: this bundle predates the newest commit; --build would test current code.\n",
      );
    }
  }
}

await launch(flags.force);
