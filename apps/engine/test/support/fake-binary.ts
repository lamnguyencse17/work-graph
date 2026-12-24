import { chmodSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Writes a stand-in provider CLI and returns the path to hand the adapter.
 *
 * POSIX runs a script file directly, so the source keeps its shebang and gets the
 * execute bit. Windows cannot execute a script file at all — `cmd` runs a batch
 * shim — so the source is written beside a `.cmd` that launches it with this
 * process's own `node`, and the adapter is given the shim. That is the shape an
 * npm-installed CLI actually has there, which is why the adapters learn to spawn
 * it rather than the tests learning to avoid it.
 */
export function writeFakeBinary(input: {
  readonly directory: string;
  readonly name: string;
  readonly source: string;
}): string {
  const { directory, name, source } = input;
  if (process.platform !== "win32") {
    const path = join(directory, name);
    writeFileSync(path, source, { mode: 0o700 });
    chmodSync(path, 0o700);
    return path;
  }

  // CommonJS, because the stand-in scripts are written with require: a .mjs file
  // would be parsed as a module and fail on its first line.
  const script = join(directory, `${name}-cli.cjs`);
  writeFileSync(script, source.replace(/^#![^\n]*\r?\n/, ""), "utf8");
  const shim = join(directory, `${name}.cmd`);
  writeFileSync(shim, `@echo off\r\nnode "${script}" %*\r\n`, "utf8");
  return shim;
}
