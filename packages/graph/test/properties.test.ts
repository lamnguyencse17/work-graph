import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { topologicalOrder } from "../src/adjacency";

/**
 * Properties over the ordering code, because the cases that find its bugs are the
 * graphs nobody writes by hand: a duplicate edge, a node mentioned once, a chain
 * that is a permutation of itself.
 *
 * 200 draws per property (fast-check's default), and every generator is bounded to
 * a handful of nodes so the whole file stays inside the suite's time budget.
 */

const NODES = 8;

/** A node id, distinct from every other in the draw. */
const nodeId = fc
  .integer({ min: 0, max: NODES - 1 })
  .map((index) => `n${index}`);

/**
 * A directed graph whose edges only ever point from a lower index to a higher one.
 * That makes it acyclic by construction, which is what the ordering properties need
 * before they can assume an order exists.
 */
const acyclicGraph = fc
  .uniqueArray(nodeId, { maxLength: NODES })
  .chain((ids) => {
    const ordered = [...ids].sort();
    const edges = ordered.flatMap((from, index) =>
      ordered.slice(index + 1).map((to) => ({ from, to })),
    );
    return fc
      .array(
        fc.constantFrom(
          ...(edges.length === 0 ? [{ from: "", to: "" }] : edges),
        ),
        {
          maxLength: edges.length,
        },
      )
      .map((chosen) => ({
        ids: ordered,
        edges: chosen.filter((edge) => edge.from !== ""),
      }));
  })
  .map(({ ids, edges }) => {
    const adjacency = new Map<string, string[]>(ids.map((id) => [id, []]));
    for (const edge of edges) {
      adjacency.get(edge.from)?.push(edge.to);
    }
    return { ids, edges, adjacency };
  });

describe("the topological order", () => {
  it("returns every node exactly once", () => {
    fc.assert(
      fc.property(acyclicGraph, ({ ids, adjacency }) => {
        const order = topologicalOrder(adjacency, { onCycle: "throw" });

        expect(new Set(order)).toEqual(new Set(ids));
        expect(order).toHaveLength(ids.length);
      }),
    );
  });

  it("places a node after everything that points at it", () => {
    fc.assert(
      fc.property(acyclicGraph, ({ edges, adjacency }) => {
        const order = topologicalOrder(adjacency, { onCycle: "throw" });
        const position = new Map(order.map((id, index) => [id, index]));

        for (const edge of edges) {
          const from = position.get(edge.from) ?? -1;
          const to = position.get(edge.to) ?? -1;
          expect(from).toBeLessThan(to);
        }
      }),
    );
  });

  it("is deterministic for the same graph", () => {
    // Two runs of the same input have to agree, or a board that redraws reorders
    // itself and every diff of it is noise.
    fc.assert(
      fc.property(acyclicGraph, ({ adjacency }) => {
        expect(topologicalOrder(adjacency, { onCycle: "throw" })).toEqual(
          topologicalOrder(adjacency, { onCycle: "throw" }),
        );
      }),
    );
  });

  it("refuses a cycle instead of silently dropping the nodes in it", () => {
    fc.assert(
      fc.property(
        fc
          .uniqueArray(nodeId, { minLength: 2, maxLength: NODES })
          .map((ids) => {
            const adjacency = new Map<string, string[]>(
              ids.map((id) => [id, []]),
            );
            // A ring through every node: each one points at the next, and the last
            // points back at the first.
            ids.forEach((id, index) => {
              adjacency.get(id)?.push(ids[(index + 1) % ids.length] ?? id);
            });
            return adjacency;
          }),
        (adjacency) => {
          expect(() =>
            topologicalOrder(adjacency, { onCycle: "throw" }),
          ).toThrow();
        },
      ),
    );
  });
});
