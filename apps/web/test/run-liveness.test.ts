import { describe, expect, it } from "vitest";
import type { Event } from "@work-graph/contracts";
import {
  STALL_THRESHOLD_MS,
  formatSilence,
  runLiveness,
} from "../src/lib/run-events";

function event(createdAt: string): Event {
  return {
    id: 1,
    board_id: "b_1",
    node_id: "n_1",
    run_id: 7,
    type: "run.progress",
    actor_type: "engine",
    actor_id: "engine",
    payload: {},
    created_at: createdAt,
  } as Event;
}

const NOW = Date.parse("2026-12-07T12:00:00.000Z");

describe("runLiveness", () => {
  it("calls a live run stalled once it has been quiet past the threshold", () => {
    const quiet = new Date(NOW - STALL_THRESHOLD_MS - 15_000).toISOString();

    expect(runLiveness([event(quiet)], "running", NOW)).toEqual({
      silentForMs: STALL_THRESHOLD_MS + 15_000,
      stalled: true,
    });
  });

  it("keeps a live run that reported recently out of the stalled state", () => {
    const recent = new Date(NOW - 5_000).toISOString();

    expect(runLiveness([event(recent)], "running", NOW)).toEqual({
      silentForMs: 5_000,
      stalled: false,
    });
  });

  it("never calls a finished run stalled, however long it has been quiet", () => {
    // A completed run's silence is what finishing looks like; reporting it as a
    // stall would teach the operator to ignore the one signal that matters.
    const old = new Date(NOW - 3_600_000).toISOString();

    expect(runLiveness([event(old)], "completed", NOW)).toEqual({
      silentForMs: null,
      stalled: false,
    });
  });

  it("measures silence from the start when the run has reported nothing yet", () => {
    const startedAt = new Date(NOW - 90_000).toISOString();

    expect(runLiveness([], "queued", NOW, startedAt)).toEqual({
      silentForMs: 90_000,
      stalled: true,
    });
  });
});

describe("formatSilence", () => {
  it("reads as seconds below a minute and as minutes above", () => {
    expect(formatSilence(45_000)).toBe("45s");
    expect(formatSilence(125_000)).toBe("2m 05s");
  });
});
