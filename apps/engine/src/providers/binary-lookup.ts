import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export type BinarySource =
  "absolute" | "path" | "known_directory" | "login_shell" | "not_found";

export interface ResolvedBinary {
  /** What to spawn: the absolute path when one was found, else the name as given. */
  readonly path: string;
  readonly source: BinarySource;
}

export interface BinaryLookupOptions {
  /** Overridable so tests never depend on this machine's PATH. */
  readonly pathVariable?: string;
  /** Overridable so tests never spawn a shell. */
  readonly loginShellLookup?: (name: string) => string | null;
  /** Overridable so tests never read this machine's home directory. */
  readonly homeDirectory?: string;
}

const SAFE_NAME = /^[A-Za-z0-9._/@+-]+$/;

function isExecutable(candidate: string): boolean {
  try {
    // A directory named `hermes` is executable too; only a regular file can be spawned.
    if (!statSync(candidate).isFile()) return false;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function onPath(name: string, pathVariable: string): string | null {
  for (const directory of pathVariable.split(":")) {
    if (directory === "") continue;
    const candidate = join(directory, name);
    if (isExecutable(candidate)) return candidate;
  }
  return null;
}

/**
 * Directories a person's CLI plausibly lands in when PATH never saw it: the ones installed
 * by `pip --user`, Homebrew, and the Hermes installer. Checked before spawning a shell,
 * because they answer for most machines without one.
 */
function knownDirectories(home: string): string[] {
  return [
    home === "" ? "" : join(home, ".local", "bin"),
    home === "" ? "" : join(home, ".hermes", "hermes-agent", ".hermes", "bin"),
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ];
}

/**
 * The login shell is the one place that knows the person's PATH, but on macOS the PATH
 * additions usually live in `~/.zshrc`, which only an *interactive* shell reads: `zsh -lc`
 * finds nothing where `zsh -lic` finds both CLIs. stderr is ignored — an interactive shell
 * prints its own complaints there — and only an executable absolute path counts.
 */
function loginShellLookup(name: string): string | null {
  if (!SAFE_NAME.test(name)) return null;
  const result = spawnSync("/bin/zsh", ["-lic", `command -v -- ${name}`], {
    encoding: "utf8",
    timeout: 5_000,
  });
  const lines = (result.stdout ?? "")
    .split("\n")
    .map((line) => line.trim())
    .reverse();
  for (const line of lines) {
    if (isAbsolute(line) && isExecutable(line)) return line;
  }
  return null;
}

/**
 * Resolves the CLI an adapter spawns: an absolute path is taken as given, a bare name is
 * looked for on this process's PATH, then through the login shell. Discovery is attempted
 * once at startup — a miss is reported, not retried per run.
 */
export function resolveBinaryPath(
  name: string,
  options: BinaryLookupOptions = {},
): ResolvedBinary {
  if (isAbsolute(name)) {
    return {
      path: name,
      source: isExecutable(name) ? "absolute" : "not_found",
    };
  }

  const found = onPath(name, options.pathVariable ?? process.env.PATH ?? "");
  if (found !== null) return { path: found, source: "path" };

  // The person's own PATH is the best evidence of which install they mean, and the
  // directories below are only a guess. Asking the shell first also means a stale copy
  // in `~/.local/bin` cannot silently outrank the CLI the person actually uses.
  const viaShell = (options.loginShellLookup ?? loginShellLookup)(name);
  if (viaShell !== null) return { path: viaShell, source: "login_shell" };

  for (const directory of knownDirectories(
    options.homeDirectory ?? process.env.HOME ?? "",
  )) {
    if (directory === "") continue;
    const candidate = join(directory, name);
    if (isExecutable(candidate)) {
      return { path: candidate, source: "known_directory" };
    }
  }

  return { path: name, source: "not_found" };
}
