import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireOwnerLock } from "../../src/runtime/owner-lock";

/**
 * The claim on the database file is what makes "this engine is the only writer"
 * a fact. Two failure modes matter and neither is visible from the happy path:
 * a claim that can be read while it is still being written, and a release that
 * removes a claim someone else wrote.
 */
let directory: string;
let path: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "work-graph-owner-"));
  path = join(directory, "work-graph.sqlite.owner");
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe("owner lock", () => {
  it("writes a complete claim and releases only its own", () => {
    const lock = acquireOwnerLock(path, "engine-a");

    expect(lock.held).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({
      owner: "engine-a",
      pid: process.pid,
    });

    lock.release();

    expect(readdirSync(directory)).toEqual([]);
  });

  it("leaves a claim another owner wrote, even when the pid matches", () => {
    // A restarted engine can be handed the pid the previous one had. The claim
    // file still names the old owner, and that owner's release is not this
    // process's to perform: unlinking it would hand the database to whoever
    // wrote next while the real holder is still running.
    writeFileSync(
      path,
      JSON.stringify({ owner: "engine-b", pid: process.pid }),
    );
    const lock = acquireOwnerLock(path, "engine-a");
    expect(lock.held).toBe(false);

    lock.release();

    expect(readFileSync(path, "utf8")).toContain("engine-b");
  });

  it("refuses a claim a live process holds", () => {
    writeFileSync(
      path,
      JSON.stringify({ owner: "engine-b", pid: process.pid }),
    );

    expect(acquireOwnerLock(path, "engine-a").held).toBe(false);
  });

  it("takes over a claim whose process is gone", () => {
    // A pid this large is not running, so the claim is the crash the lock exists
    // to recover from.
    writeFileSync(
      path,
      JSON.stringify({ owner: "engine-b", pid: 2_147_483_646 }),
    );

    const lock = acquireOwnerLock(path, "engine-a");

    expect(lock.held).toBe(true);
    expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
      owner: "engine-a",
      pid: process.pid,
    });
  });

  it("treats a claim that was never finished as stale", () => {
    // What a crash between create and write leaves behind.
    writeFileSync(path, "");

    expect(acquireOwnerLock(path, "engine-a").held).toBe(true);
  });

  it("leaves no scratch file behind when the claim is refused", () => {
    const held = acquireOwnerLock(path, "engine-b");
    expect(held.held).toBe(true);

    expect(acquireOwnerLock(path, "engine-a").held).toBe(false);

    // The only file in the directory is the claim itself: a write that failed
    // must not leave a partial copy for the next reader to trip over.
    expect(readdirSync(directory)).toEqual(["work-graph.sqlite.owner"]);
  });
});
