import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { resolveBinaryPath } from "../../src/providers/binary-lookup";

let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-binary-lookup-"));
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

function executable(name: string): string {
  const path = join(directory, name);
  writeFileSync(path, "#!/bin/sh\nexit 0\n");
  chmodSync(path, 0o755);
  return path;
}

describe("resolveBinaryPath", () => {
  it("takes an absolute path as given when it is executable", () => {
    const binary = executable("hermes");

    expect(resolveBinaryPath(binary)).toEqual({
      path: binary,
      source: "absolute",
    });
  });

  it("reports an absolute path that is not executable instead of pretending it works", () => {
    expect(resolveBinaryPath(join(directory, "absent"))).toEqual({
      path: join(directory, "absent"),
      source: "not_found",
    });
  });

  it("finds a bare name on the process PATH", () => {
    executable("claude");

    const resolved = resolveBinaryPath("claude", {
      pathVariable: directory,
      loginShellLookup: () => {
        throw new Error(
          "the login shell must not be consulted when PATH answers",
        );
      },
    });

    expect(resolved).toEqual({
      path: join(directory, "claude"),
      source: "path",
    });
  });

  it("falls back to the login shell, which is how a Finder launch finds the person's CLIs", () => {
    // A Finder-launched app gets launchd's PATH, not the person's: `hermes` under the home
    // directory is invisible until the login shell is asked.
    const binary = executable("hermes");

    const resolved = resolveBinaryPath("hermes", {
      pathVariable: "/usr/bin:/bin",
      homeDirectory: directory,
      loginShellLookup: () => binary,
    });

    expect(resolved).toEqual({ path: binary, source: "login_shell" });
  });

  it("leaves the refusal to the adapter when nobody can find the name", () => {
    expect(
      resolveBinaryPath("hermes", {
        pathVariable: "/usr/bin:/bin",
        homeDirectory: directory,
        loginShellLookup: () => null,
      }),
    ).toEqual({ path: "hermes", source: "not_found" });
  });

  it("prefers the shell's answer over a copy in a directory we guessed at", () => {
    // A stale install in ~/.local/bin must not outrank what the person's PATH names.
    const guessed = join(directory, ".local", "bin");
    mkdirSync(guessed, { recursive: true });
    writeFileSync(join(guessed, "hermes"), "#!/bin/sh\nexit 0\n");
    chmodSync(join(guessed, "hermes"), 0o755);
    const intended = executable("hermes-intended");

    const resolved = resolveBinaryPath("hermes", {
      pathVariable: "/usr/bin:/bin",
      homeDirectory: directory,
      loginShellLookup: () => intended,
    });

    expect(resolved).toEqual({ path: intended, source: "login_shell" });
  });

  it("does not take a directory named like the CLI for the CLI", () => {
    mkdirSync(join(directory, "hermes"));

    const resolved = resolveBinaryPath("hermes", {
      pathVariable: directory,
      homeDirectory: directory,
      loginShellLookup: () => null,
    });

    expect(resolved).toEqual({ path: "hermes", source: "not_found" });
  });

  it("finds a CLI under ~/.local/bin when neither PATH nor the shell knows it", () => {
    // This machine installs `hermes` and `claude` there; a launchd PATH never includes it.
    const bin = join(directory, ".local", "bin");
    mkdirSync(bin, { recursive: true });
    const binary = join(bin, "hermes");
    writeFileSync(binary, "#!/bin/sh\nexit 0\n");
    chmodSync(binary, 0o755);

    const resolved = resolveBinaryPath("hermes", {
      pathVariable: "/usr/bin:/bin",
      homeDirectory: directory,
      loginShellLookup: () => null,
    });

    expect(resolved).toEqual({ path: binary, source: "known_directory" });
  });
});
