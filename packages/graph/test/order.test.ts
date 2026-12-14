import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { MinHeap, compareIdSequences, compareStrings } from "../src/order";

/**
 * The comparators in `order.ts` decide the order a board is drawn in and the order
 * a ready queue is drained in, and both are read as "the same every time". The
 * assertions below are sign-based because only the sign of a comparator is a
 * contract; a caller that depended on `-1` rather than "before" would be reading a
 * magnitude the function never promised.
 */

const sign = (value: number): number => Math.sign(value);

describe("compareStrings", () => {
  it("orders by code unit, not by locale", () => {
    // `n_10` before `n_2` is the case a locale collator gets "right" and this one
    // gets deliberately wrong: ids are not words, and a board that sorted them by
    // locale would reorder itself between machines.
    expect(sign(compareStrings("n_10", "n_2"))).toBe(-1);
    expect(sign(compareStrings("n_2", "n_10"))).toBe(1);
    expect(sign(compareStrings("Z", "a"))).toBe(-1);
  });

  it("returns zero only for equal strings", () => {
    expect(compareStrings("n_a", "n_a")).toBe(0);
    expect(compareStrings("", "")).toBe(0);
    expect(sign(compareStrings("", "a"))).toBe(-1);
  });

  it("is antisymmetric over arbitrary pairs", () => {
    fc.assert(
      fc.property(fc.string(), fc.string(), (left, right) => {
        // `+ 0` collapses `-0` into `+0`: `Math.sign(0)` is `+0`, so negating it
        // yields a `-0` that `toBe` treats as a different number.
        expect(sign(compareStrings(left, right)) + 0).toBe(
          -sign(compareStrings(right, left)) + 0,
        );
        expect(compareStrings(left, right) === 0).toBe(left === right);
      }),
    );
  });
});

describe("compareIdSequences", () => {
  it("puts a shorter sequence first when it is a prefix of the longer", () => {
    expect(sign(compareIdSequences(["n_a"], ["n_a", "n_b"]))).toBe(-1);
    expect(sign(compareIdSequences(["n_a", "n_b"], ["n_a"]))).toBe(1);
    expect(compareIdSequences([], [])).toBe(0);
    expect(sign(compareIdSequences([], ["n_a"]))).toBe(-1);
  });

  it("compares the first element that differs and ignores what follows", () => {
    // The later element must not decide anything once an earlier one has: that is
    // the difference between lexicographic order and "whichever looks smaller".
    expect(sign(compareIdSequences(["n_a", "n_z"], ["n_b", "n_a"]))).toBe(-1);
    expect(sign(compareIdSequences(["n_b", "n_a"], ["n_a", "n_z"]))).toBe(1);
    expect(sign(compareIdSequences(["n_a", "n_b"], ["n_a", "n_c"]))).toBe(-1);
  });

  it("returns zero only for identical sequences", () => {
    expect(compareIdSequences(["n_a", "n_b"], ["n_a", "n_b"])).toBe(0);
  });

  it("orders a shuffled list the same way every time", () => {
    fc.assert(
      fc.property(
        fc.uniqueArray(
          fc.array(fc.constantFrom("n_a", "n_b", "n_c"), { maxLength: 3 }),
          {
            maxLength: 6,
            selector: (ids) => ids.join("/"),
          },
        ),
        (sequences) => {
          const sorted = [...sequences].sort(compareIdSequences);
          const again = [...sequences].reverse().sort(compareIdSequences);
          expect(sorted).toEqual(again);
        },
      ),
    );
  });
});

describe("MinHeap", () => {
  it("drains in comparison order whatever the insertion order", () => {
    fc.assert(
      fc.property(fc.array(fc.string(), { maxLength: 20 }), (values) => {
        const heap = new MinHeap();
        for (const value of values) {
          heap.push(value);
        }

        expect(heap.size).toBe(values.length);

        const drained: string[] = [];
        for (let index = 0; index < values.length; index += 1) {
          const next = heap.pop();
          if (next === undefined) break;
          drained.push(next);
        }

        expect(drained).toEqual([...values].sort(compareStrings));
        expect(heap.size).toBe(0);
        expect(heap.pop()).toBeUndefined();
      }),
    );
  });

  it("honours a custom comparator", () => {
    const heap = new MinHeap((left, right) => compareStrings(right, left));
    for (const value of ["n_a", "n_c", "n_b"]) {
      heap.push(value);
    }

    expect([heap.pop(), heap.pop(), heap.pop()]).toEqual(["n_c", "n_b", "n_a"]);
  });

  it("reports an empty heap and a single value", () => {
    const heap = new MinHeap();
    expect(heap.size).toBe(0);
    expect(heap.pop()).toBeUndefined();

    heap.push("n_only");
    expect(heap.size).toBe(1);
    expect(heap.pop()).toBe("n_only");
    expect(heap.size).toBe(0);
  });

  it("keeps duplicates rather than collapsing them", () => {
    const heap = new MinHeap();
    heap.push("n_a");
    heap.push("n_a");

    expect([heap.pop(), heap.pop(), heap.pop()]).toEqual([
      "n_a",
      "n_a",
      undefined,
    ]);
  });
});
