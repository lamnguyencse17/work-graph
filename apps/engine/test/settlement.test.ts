import { describe, expect, it } from "vitest";
import {
  classifySettlement,
  type SettlementInput,
} from "../src/runtime/settlement";

/**
 * The order these cases pin is the contract: it is what the settlement ladder used
 * to encode across ~190 lines, where each branch was only reachable through a whole
 * supervisor and a fake provider.
 */
function settle(overrides: Partial<SettlementInput> = {}) {
  return classifySettlement({
    cancelReason: null,
    aborted: false,
    leaseLost: false,
    failed: false,
    failure: null,
    terminal: null,
    status: "running",
    ...overrides,
  });
}

describe("classifySettlement", () => {
  it("settles a cancelled run as cancelled even when the turn also threw", () => {
    expect(settle({ cancelReason: "user", failed: true })).toEqual({
      kind: "cancelled",
      leaseLost: false,
    });
  });

  it("marks a cancel that raced a lost lease, so the caller does not settle it", () => {
    expect(settle({ aborted: true, leaseLost: true })).toEqual({
      kind: "cancelled",
      leaseLost: true,
    });
  });

  it("settles nothing when the lease was lost and nothing asked to stop", () => {
    expect(settle({ leaseLost: true })).toEqual({ kind: "lease_lost" });
  });

  it("reports a failure over a terminal record that arrived first", () => {
    expect(
      settle({ failed: true, failure: "boom", terminal: { summary: "done" } }),
    ).toEqual({ kind: "failed", error: "boom" });
  });

  it("records a completion only when the adapter produced a terminal record", () => {
    expect(settle({ terminal: { summary: "Worked." } })).toEqual({
      kind: "completed",
      summary: "Worked.",
    });
  });

  it("distinguishes a question left open from a stream that just stopped", () => {
    expect(settle({ status: "waiting_input" })).toEqual({ kind: "turn_ended" });
    expect(settle({ status: "waiting_approval" })).toEqual({
      kind: "turn_ended",
    });
    expect(settle({ status: "running" })).toEqual({
      kind: "no_terminal_record",
    });
  });
});
