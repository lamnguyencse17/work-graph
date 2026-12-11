import { describe, expect, it } from "vitest";
import { writeLine, writeLineAwaited } from "../../src/providers/claude/stdin";
import type { ClaudeChild } from "../../src/providers/claude/provider";

/**
 * A stdin whose `write()` accepts the bytes and reports the failure later: that
 * is what an EPIPE on a half-closed pipe looks like, and it is the reason a
 * boolean from `write()` cannot stand for delivery.
 */
function childWith(behaviour: "clean" | "epipe-after-buffer" | "closed") {
  const calls: string[] = [];
  const stdin = {
    destroyed: behaviour === "closed",
    writableEnded: false,
    write(line: string, callback?: (error?: Error | null) => void): boolean {
      calls.push(line);
      if (callback !== undefined) {
        callback(
          behaviour === "epipe-after-buffer"
            ? Object.assign(new Error("EPIPE: broken pipe"), { code: "EPIPE" })
            : undefined,
        );
      }
      // The point of the case: Node returns true because it buffered the bytes.
      return true;
    },
  };
  return { child: { stdin } as unknown as ClaudeChild, calls };
}

describe("writing to the child", () => {
  it("reports a write that the child never read, even though it was buffered", async () => {
    const { child } = childWith("epipe-after-buffer");
    // `write()` said true; the callback is the only place the EPIPE appears.
    expect(writeLine(child, '{"type":"control_response"}')).toBe(true);
    await expect(
      writeLineAwaited(child, '{"type":"control_response"}'),
    ).resolves.toBe(false);
  });

  it("reports a completed write", async () => {
    const { child, calls } = childWith("clean");
    await expect(writeLineAwaited(child, "line")).resolves.toBe(true);
    expect(calls).toEqual(["line\n"]);
  });

  it("writes nothing to a stdin the child already closed", async () => {
    const { child, calls } = childWith("closed");
    await expect(writeLineAwaited(child, "line")).resolves.toBe(false);
    expect(writeLine(child, "line")).toBe(false);
    expect(calls).toEqual([]);
  });
});
