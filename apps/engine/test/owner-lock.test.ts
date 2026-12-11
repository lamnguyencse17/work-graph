import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { acquireOwnerLock } from "../src/runtime/owner-lock";

const directories: string[] = [];

function lockPath(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-graph-owner-lock-"));
  directories.push(directory);
  return join(directory, "engine.owner");
}

afterEach(() => {
  directories.length = 0;
});

describe("acquireOwnerLock", () => {
  it("refuses a second claim while the holding process is alive", () => {
    const path = lockPath();
    const first = acquireOwnerLock(path, "engine_first");
    const second = acquireOwnerLock(path, "engine_second");

    expect(first.held).toBe(true);
    expect(second.held).toBe(false);
    first.release();
  });

  it("takes over a claim whose process is gone", () => {
    const path = lockPath();
    // A pid that cannot exist: pid 0 is the kernel's own, and process.kill(999999, 0)
    // fails with ESRCH on any machine this runs on.
    writeFileSync(path, JSON.stringify({ owner: "engine_dead", pid: 999_999 }));

    const lock = acquireOwnerLock(path, "engine_next");

    expect(lock.held).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
      owner: "engine_next",
      pid: process.pid,
    });
    lock.release();
  });

  it("treats a truncated claim as stale rather than refusing to start", () => {
    const path = lockPath();
    writeFileSync(path, '{"owner":"engine_crash"');

    const lock = acquireOwnerLock(path, "engine_next");

    expect(lock.held).toBe(true);
    lock.release();
  });

  it("hands the claim to the next process when released", () => {
    const path = lockPath();
    const first = acquireOwnerLock(path, "engine_first");
    expect(first.held).toBe(true);

    first.release();

    const second = acquireOwnerLock(path, "engine_second");
    expect(second.held).toBe(true);
    second.release();
    expect(() => readFileSync(path, "utf8")).toThrow(/ENOENT/);
  });
});
