import { describe, expect, it } from "vitest";
import {
  idSchema,
  intIdSchema,
  platformSchema,
  prioritySchema,
  timestampSchema,
} from "../src/scalars";

describe("idSchema", () => {
  it("accepts a non-empty identifier", () => {
    expect(idSchema.parse("node_01")).toBe("node_01");
  });

  it("rejects an empty identifier", () => {
    expect(idSchema.safeParse("").success).toBe(false);
  });

  it("rejects a non-string identifier", () => {
    expect(idSchema.safeParse(7).success).toBe(false);
  });
});

describe("intIdSchema", () => {
  it("accepts a positive integer", () => {
    expect(intIdSchema.parse(42)).toBe(42);
  });

  it("rejects zero", () => {
    expect(intIdSchema.safeParse(0).success).toBe(false);
  });

  it("rejects a negative integer", () => {
    expect(intIdSchema.safeParse(-1).success).toBe(false);
  });

  it("rejects a fractional number", () => {
    expect(intIdSchema.safeParse(1.5).success).toBe(false);
  });

  it("rejects a numeric string", () => {
    expect(intIdSchema.safeParse("42").success).toBe(false);
  });
});

describe("platformSchema", () => {
  it("accepts hermes", () => {
    expect(platformSchema.parse("hermes")).toBe("hermes");
  });

  it("accepts claude", () => {
    expect(platformSchema.parse("claude")).toBe("claude");
  });

  it("accepts an OpenAI-compatible endpoint", () => {
    expect(platformSchema.parse("openai")).toBe("openai");
  });

  it("rejects a platform no adapter declares", () => {
    expect(platformSchema.safeParse("cursor").success).toBe(false);
  });
});

describe("prioritySchema", () => {
  it("accepts zero", () => {
    expect(prioritySchema.parse(0)).toBe(0);
  });

  it("accepts a positive integer", () => {
    expect(prioritySchema.parse(3)).toBe(3);
  });

  it("rejects a negative integer", () => {
    expect(prioritySchema.safeParse(-2).success).toBe(false);
  });

  it("rejects a fractional number", () => {
    expect(prioritySchema.safeParse(2.5).success).toBe(false);
  });
});

describe("timestampSchema", () => {
  it("canonicalizes a UTC timestamp", () => {
    expect(timestampSchema.parse("2026-11-28T10:00:00Z")).toBe(
      "2026-11-28T10:00:00.000Z",
    );
  });

  it("converts an offset timestamp to UTC", () => {
    expect(timestampSchema.parse("2026-11-28T17:00:00+07:00")).toBe(
      "2026-11-28T10:00:00.000Z",
    );
  });

  it("preserves milliseconds when converting an offset", () => {
    expect(timestampSchema.parse("2026-11-28T17:00:00.123+07:00")).toBe(
      "2026-11-28T10:00:00.123Z",
    );
  });

  it("rejects a date without a time", () => {
    expect(timestampSchema.safeParse("2026-11-28").success).toBe(false);
  });

  it("rejects a timestamp without an offset", () => {
    expect(timestampSchema.safeParse("2026-11-28T10:00:00").success).toBe(
      false,
    );
  });

  it("rejects a non-ISO timestamp", () => {
    expect(timestampSchema.safeParse("28/11/2026 10:00").success).toBe(false);
  });
});
