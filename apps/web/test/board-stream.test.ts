import { eventTypeSchema } from "@work-graph/contracts";
import { describe, expect, it } from "vitest";
import { isBoardStateEvent } from "../src/lib/board-stream";

describe("board state events", () => {
  it("asks the board to refresh when a dialog is raised", () => {
    // A run that blocks on a dialog changed shape for the human who answers it.
    // Without this the panel appeared only after an unrelated run event, so a
    // waiting approval was invisible while it waited (found by the live gate).
    expect(isBoardStateEvent({ type: "interaction.requested" })).toBe(true);
  });

  it("skips a progress frame, which is a heartbeat inside one state", () => {
    expect(isBoardStateEvent({ type: "run.progress" })).toBe(false);
  });

  it("asks the board to refresh when a run moves the card to another lane", () => {
    // The engine moves the card into Running when a run starts from a lane that
    // allows it, and back when the run settles. Both frames are
    // node.transition_accepted, and the board kept the old column until a manual
    // refresh put the card where the engine already had it.
    expect(isBoardStateEvent({ type: "node.transition_accepted" })).toBe(true);
  });

  it("answers for every event the contract defines, so a new one cannot default to no", () => {
    // The list used to be a set of the interesting events, which made every other
    // answer "no" without anybody deciding it: an event that moved a card could
    // be added to the contract and the board would keep drawing where it was.
    for (const type of eventTypeSchema.options) {
      expect(typeof isBoardStateEvent({ type })).toBe("boolean");
    }
    expect(eventTypeSchema.options.length).toBeGreaterThan(40);
  });
});
