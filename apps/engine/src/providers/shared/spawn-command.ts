/**
 * What to hand `spawn` for a provider CLI, per platform.
 *
 * Both adapters spawn a command a person installed, and the command a person
 * installed is not the same shape everywhere. On POSIX it is an executable file
 * with a shebang. On Windows it is either a native `.exe` (Hermes' installer,
 * Claude Code's native installer) or a `.cmd` shim (any npm global install), and
 * Node refuses to spawn a batch file directly: `spawn("claude.cmd", args)` fails
 * with EINVAL because a batch file is interpreted by `cmd.exe`, not executed as an
 * image. Guessing `shell: true` there is worse than it looks — Node's own
 * deprecation notice is about exactly this — so the command line is composed for
 * `cmd.exe` explicitly and each argument is quoted for it.
 */

export interface SpawnTarget {
  readonly command: string;
  readonly args: readonly string[];
  /**
   * Windows only. `cmd` does not understand backslash-escaped quotes, and Node's
   * own argument quoting produces them, so the line is handed over exactly as
   * composed instead.
   */
  readonly windowsVerbatimArguments: boolean;
}

const WINDOWS_BATCH = /\.(cmd|bat)$/i;

/**
 * Quotes one argument for `cmd.exe /s /c`.
 *
 * `cmd` splits on whitespace and treats `&`, `|`, `>`, `<`, `^` as operators, but
 * not inside double quotes — so every argument is quoted, and an argument that
 * already contains a quote has it doubled. `%` is left alone: a percent sign in a
 * path is expanded only in `%NAME%` form and a doubled `%%` would corrupt an
 * ordinary file name.
 */
function quote(argument: string): string {
  return `"${argument.replaceAll('"', '""')}"`;
}

export function spawnTarget(
  binary: string,
  args: readonly string[],
): SpawnTarget {
  if (process.platform !== "win32" || !WINDOWS_BATCH.test(binary)) {
    return {
      command: binary,
      args,
      windowsVerbatimArguments: false,
    };
  }
  const line = [binary, ...args].map(quote).join(" ");
  return {
    command: process.env.ComSpec ?? "cmd.exe",
    // `/d` skips AutoRun, `/s` makes cmd strip exactly the one outer quote pair
    // added below, and `/c` runs the single command line.
    args: ["/d", "/s", "/c", `"${line}"`],
    windowsVerbatimArguments: true,
  };
}
