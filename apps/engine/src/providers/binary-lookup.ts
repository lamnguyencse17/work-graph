import { spawnSync } from "node:child_process";
import { accessSync, constants, statSync } from "node:fs";
import { delimiter, extname, isAbsolute, join } from "node:path";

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
const WINDOWS = process.platform === "win32";
/** What Windows would append to a bare name, in `cmd`'s own preference order. */
const WINDOWS_DEFAULT_EXTENSIONS = [".com", ".exe", ".bat", ".cmd"];
const WINDOWS_EXTENSION = /\.(com|exe|bat|cmd)$/i;

function isExecutable(candidate: string): boolean {
  try {
    // A directory named `hermes` is executable too; only a regular file can be spawned.
    if (!statSync(candidate).isFile()) return false;
    // Windows has no execute bit: a readable regular file is what `cmd` will run, and
    // `accessSync(X_OK)` there is only a file-exists check with a misleading name.
    if (WINDOWS) return true;
    accessSync(candidate, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The file names a bare `name` may resolve to.
 *
 * POSIX runs the name as given. Windows runs an extension-less name only through
 * `PATHEXT`, and the CLI a person installs with npm lands as `claude.cmd` while the
 * native installer lands as `claude.exe`, so the order here is the order Windows
 * itself would search. The bare name is tried last: a file with no extension is not
 * how either installer ships, but it is how a test or a wrapper script may.
 */
function candidateNames(name: string): string[] {
  if (!WINDOWS) return [name];
  if (WINDOWS_EXTENSION.test(name) || extname(name) !== "") return [name];
  const extensions = (process.env.PATHEXT ?? "")
    .split(";")
    .map((extension) => extension.trim().toLowerCase())
    .filter((extension) => extension !== "");
  const order = extensions.length > 0 ? extensions : WINDOWS_DEFAULT_EXTENSIONS;
  return [...order.map((extension) => `${name}${extension}`), name];
}

function onPath(name: string, pathVariable: string): string | null {
  for (const directory of pathVariable.split(delimiter)) {
    if (directory === "") continue;
    for (const candidate of candidateNames(name)) {
      const path = join(directory, candidate);
      if (isExecutable(path)) return path;
    }
  }
  return null;
}

/**
 * Directories a person's CLI plausibly lands in when PATH never saw it: the ones installed
 * by `pip --user`, Homebrew, the Hermes installer, and npm's global prefix. Checked before
 * spawning a shell, because they answer for most machines without one.
 */
function knownDirectories(home: string): string[] {
  const tree = (...relative: string[]): string =>
    home === "" ? "" : join(home, ...relative);
  const windows = [
    process.env.APPDATA === undefined ? "" : join(process.env.APPDATA, "npm"),
    process.env.LOCALAPPDATA === undefined
      ? ""
      : join(process.env.LOCALAPPDATA, "Programs"),
  ];
  return [
    tree(".local", "bin"),
    tree(".hermes", "hermes-agent", ".hermes", "bin"),
    ...(WINDOWS ? windows : ["/opt/homebrew/bin", "/usr/local/bin"]),
  ];
}

/**
 * The shell is the one place that knows the person's PATH, but on macOS the PATH additions
 * usually live in `~/.zshrc`, which only an *interactive* shell reads: `zsh -lc` finds
 * nothing where `zsh -lic` finds both CLIs. stderr is ignored — an interactive shell prints
 * its own complaints there — and only an executable absolute path counts.
 *
 * Windows has the same question and its own answer: `where` searches the PATH the person
 * sees in a terminal, including the entries a GUI launch may not have inherited.
 */
function shellLookup(name: string): string | null {
  if (!SAFE_NAME.test(name)) return null;
  if (WINDOWS) {
    const found = spawnSync("where.exe", [name], {
      encoding: "utf8",
      timeout: 5_000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    if (found.status !== 0 || typeof found.stdout !== "string") return null;
    for (const line of found.stdout.split(/\r?\n/)) {
      const candidate = line.trim();
      if (isAbsolute(candidate) && isExecutable(candidate)) return candidate;
    }
    return null;
  }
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
 * looked for on this process's PATH, then through the shell. Discovery is attempted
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
  const viaShell = (options.loginShellLookup ?? shellLookup)(name);
  if (viaShell !== null) return { path: viaShell, source: "login_shell" };

  for (const directory of knownDirectories(
    options.homeDirectory ?? process.env.HOME ?? process.env.USERPROFILE ?? "",
  )) {
    if (directory === "") continue;
    for (const candidate of candidateNames(name)) {
      const path = join(directory, candidate);
      if (isExecutable(path)) {
        return { path, source: "known_directory" };
      }
    }
  }

  return { path: name, source: "not_found" };
}
