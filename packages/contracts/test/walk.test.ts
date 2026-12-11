import { describe, expect, it } from "vitest";
import { MAX_TRAVERSAL_DEPTH, traverseBounded } from "../src/walk";

function cyclicObject(): Record<string, unknown> {
  const value: Record<string, unknown> = {};
  value.self = value;
  return value;
}

function cyclicArray(): unknown[] {
  const value: unknown[] = [];
  value.push(value);
  return value;
}

function nestedArrays(levels: number): unknown {
  let value: unknown = "leaf";
  for (let level = 0; level < levels; level += 1) {
    value = [value];
  }
  return value;
}

function issueMessages(issues: { message: string }[]): string[] {
  return issues.map((issue) => issue.message);
}

describe("traverseBounded cycles", () => {
  it("reports an object cycle at the back reference", () => {
    const issues = traverseBounded({ outer: cyclicObject() });

    expect(issues).toEqual([
      { path: ["outer", "self"], message: "must not contain a cycle" },
    ]);
  });

  it("reports an array cycle with numeric indexes", () => {
    const issues = traverseBounded([cyclicArray()]);

    expect(issues).toEqual([
      { path: [0, 0], message: "must not contain a cycle" },
    ]);
  });

  it("accepts a shared value that is not its own ancestor", () => {
    const shared = { value: 1 };

    expect(traverseBounded({ left: shared, right: shared })).toEqual([]);
  });

  it("reports a cycle before consulting the visitor", () => {
    const visited: (string | number)[][] = [];

    const issues = traverseBounded(cyclicObject(), {
      visit: (entry) => {
        visited.push(entry.path);
      },
    });

    expect(visited).toEqual([[]]);
    expect(issues).toEqual([
      { path: ["self"], message: "must not contain a cycle" },
    ]);
  });
});

describe("traverseBounded depth", () => {
  it("accepts nesting up to the depth limit", () => {
    expect(traverseBounded(nestedArrays(MAX_TRAVERSAL_DEPTH))).toEqual([]);
  });

  it("reports nesting beyond the depth limit", () => {
    const issues = traverseBounded(nestedArrays(MAX_TRAVERSAL_DEPTH + 1));

    expect(issueMessages(issues)).toEqual([
      `must not exceed ${MAX_TRAVERSAL_DEPTH} levels of nesting`,
    ]);
  });

  it("honors a caller-supplied depth limit", () => {
    const issues = traverseBounded({ a: { b: "leaf" } }, { maxDepth: 1 });

    expect(issues).toEqual([
      { path: ["a"], message: "must not exceed 1 levels of nesting" },
    ]);
  });
});

describe("traverseBounded visitor", () => {
  it("visits every value with its path and depth", () => {
    const visited: { path: (string | number)[]; depth: number }[] = [];

    traverseBounded(
      { list: [{ value: true }] },
      {
        visit: (entry) => {
          visited.push({ path: entry.path, depth: entry.depth });
        },
      },
    );

    expect(visited).toEqual([
      { path: [], depth: 0 },
      { path: ["list"], depth: 1 },
      { path: ["list", 0], depth: 2 },
      { path: ["list", 0, "value"], depth: 3 },
    ]);
  });

  it("skips children when the visitor returns false", () => {
    const visited: (string | number)[][] = [];

    const issues = traverseBounded(cyclicObject(), {
      visit: (entry) => {
        visited.push(entry.path);
        return false;
      },
    });

    expect(visited).toEqual([[]]);
    expect(issues).toEqual([]);
  });

  it("reports a visitor issue at the visited path below the base path", () => {
    const issues = traverseBounded(
      { outer: { inner: 1 } },
      {
        basePath: ["config"],
        visit: (entry) => {
          if (entry.key === "inner") {
            entry.report("is not allowed");
          }
        },
      },
    );

    expect(issues).toEqual([
      { path: ["config", "outer", "inner"], message: "is not allowed" },
    ]);
  });

  it("reports a visitor issue at an array element path", () => {
    const issues = traverseBounded(["first"], {
      visit: (entry) => {
        if (entry.index === 0) {
          entry.report("is not allowed");
        }
      },
    });

    expect(issues).toEqual([{ path: [0], message: "is not allowed" }]);
  });

  it("separates object keys from array indexes", () => {
    const keys: (string | undefined)[] = [];
    const indexes: (number | undefined)[] = [];

    traverseBounded(
      { items: ["first"] },
      {
        visit: (entry) => {
          keys.push(entry.key);
          indexes.push(entry.index);
        },
      },
    );

    expect(keys).toEqual([undefined, "items", undefined]);
    expect(indexes).toEqual([undefined, undefined, 0]);
  });

  it("does not visit containers beyond the depth limit", () => {
    const visited: (string | number)[][] = [];

    const issues = traverseBounded(nestedArrays(3), {
      maxDepth: 1,
      visit: (entry) => {
        visited.push(entry.path);
      },
    });

    expect(visited).toEqual([[]]);
    expect(issues).toEqual([
      { path: [0], message: "must not exceed 1 levels of nesting" },
    ]);
  });

  it("visits a non-container root", () => {
    const issues = traverseBounded("leaf", {
      visit: (entry) => {
        entry.report(`saw ${typeof entry.value}`);
      },
    });

    expect(issues).toEqual([{ path: [], message: "saw string" }]);
  });
});
