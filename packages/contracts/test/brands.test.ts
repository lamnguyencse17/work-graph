import { describe, expect, expectTypeOf, it } from "vitest";
import {
  boardIdSchema,
  eventIdSchema,
  nodeIdSchema,
  runIdSchema,
  stageNodeIdSchema,
} from "../src/index";
import type {
  Board,
  Edge,
  Event,
  Interaction,
  Run,
  WorkNode,
} from "../src/index";

/**
 * A brand is worth having only if mixing two kinds of id is a compile error.
 * These assertions are the acceptance criterion from the plan: swapping
 * `BoardId` and `NodeId` must fail `tsc --noEmit`, so the `@ts-expect-error`
 * below is the test — if the brand ever stops distinguishing them, the directive
 * becomes unused and `pnpm check` fails with TS2578.
 */
describe("branded ids", () => {
  it("keeps two kinds of id apart at the type level", () => {
    const boardId = boardIdSchema.parse("b_1");
    const nodeId = nodeIdSchema.parse("n_1");

    // Both are strings at runtime: the brand is a tag, not a wrapper.
    expect(typeof boardId).toBe("string");
    expect(typeof nodeId).toBe("string");

    // A board id cannot stand in for a node id.
    // @ts-expect-error a BoardId is not a NodeId
    const asNode: WorkNode["id"] = boardId;
    // @ts-expect-error a NodeId is not a BoardId
    const asBoard: Board["id"] = nodeId;

    expect([asNode, asBoard]).toHaveLength(2);
  });

  it("keeps a stage id apart from a work node id", () => {
    const stageId = stageNodeIdSchema.parse("s_1");

    // @ts-expect-error a StageNodeId is not a NodeId
    const asNode: WorkNode["id"] = stageId;

    expect(typeof asNode).toBe("string");
  });

  it("keeps an event id apart from a run id, which are both integers", () => {
    // The numeric brands matter most: `run_id` and `event_id` are both positive
    // integers, so nothing but the brand tells them apart.
    const runId = runIdSchema.parse(7);
    const eventId = eventIdSchema.parse(7);

    // @ts-expect-error a RunId is not an EventId
    const asEvent: Event["id"] = runId;
    // @ts-expect-error an EventId is not a RunId
    const asRun: Run["id"] = eventId;

    expect([asEvent, asRun]).toEqual([7, 7]);
  });

  it("still carries the runtime rules it was branded from", () => {
    // A brand is not a license to skip validation: the run id is positive, and a
    // board id is a non-empty string, exactly as before.
    expect(() => runIdSchema.parse(0)).toThrow();
    expect(() => boardIdSchema.parse("")).toThrow();
  });

  it("types every id that crosses an entity boundary", () => {
    expectTypeOf<Edge["source_node_id"]>().toEqualTypeOf<WorkNode["id"]>();
    expectTypeOf<Interaction["node_id"]>().toEqualTypeOf<WorkNode["id"]>();
    expectTypeOf<Run["node_id"]>().toEqualTypeOf<WorkNode["id"]>();
    expectTypeOf<Event["board_id"]>().toEqualTypeOf<Board["id"]>();
  });
});
