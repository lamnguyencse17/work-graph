import { describe, expect, it } from "vitest";
import {
  JSON_MAX_ARRAY_ITEMS,
  JSON_MAX_BYTES,
  JSON_MAX_DEPTH,
  JSON_MAX_OBJECT_KEYS,
  isRecord,
  jsonRecordSchema,
  jsonValueSchema,
} from "../src/json";

function nestedArrays(levels: number): unknown {
  let value: unknown = "leaf";
  for (let level = 0; level < levels; level += 1) {
    value = [value];
  }
  return value;
}

function objectWithKeys(count: number): Record<string, number> {
  const result: Record<string, number> = {};
  for (let index = 0; index < count; index += 1) {
    result[`key_${index}`] = index;
  }
  return result;
}

function arrayWithItems(count: number): number[] {
  return Array.from({ length: count }, (_, index) => index);
}

function utf8Bytes(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value)).length;
}

const BYTE_FIXTURE_OVERHEAD = utf8Bytes({ data: "" });

function payloadOfBytes(bytes: number): { data: string } {
  return { data: "a".repeat(bytes - BYTE_FIXTURE_OVERHEAD) };
}

class UnsupportedValue {
  readonly kind = "unsupported";
}

describe("jsonValueSchema", () => {
  it("accepts null", () => {
    expect(jsonValueSchema.safeParse(null).success).toBe(true);
  });

  it("accepts a string", () => {
    expect(jsonValueSchema.safeParse("redacted").success).toBe(true);
  });

  it("accepts a boolean", () => {
    expect(jsonValueSchema.safeParse(true).success).toBe(true);
  });

  it("accepts a finite number", () => {
    expect(jsonValueSchema.safeParse(12.5).success).toBe(true);
  });

  it("accepts nested arrays and objects", () => {
    const payload = {
      list: [1, "two", null, { enabled: false }],
      nested: { value: true },
    };

    expect(jsonValueSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects undefined", () => {
    expect(jsonValueSchema.safeParse(undefined).success).toBe(false);
  });

  it("rejects a bigint", () => {
    expect(jsonValueSchema.safeParse(1n).success).toBe(false);
  });

  it("rejects a function", () => {
    expect(jsonValueSchema.safeParse(() => "redacted").success).toBe(false);
  });

  it("rejects a symbol", () => {
    expect(jsonValueSchema.safeParse(Symbol("redacted")).success).toBe(false);
  });

  it("rejects NaN", () => {
    expect(jsonValueSchema.safeParse(Number.NaN).success).toBe(false);
  });

  it("rejects Infinity", () => {
    expect(jsonValueSchema.safeParse(Number.POSITIVE_INFINITY).success).toBe(
      false,
    );
  });

  it("rejects a Date instance", () => {
    expect(
      jsonValueSchema.safeParse(new Date("2026-11-28T10:00:00Z")).success,
    ).toBe(false);
  });

  it("rejects a Map instance", () => {
    expect(jsonValueSchema.safeParse(new Map([["a", 1]])).success).toBe(false);
  });

  it("rejects a class instance", () => {
    expect(jsonValueSchema.safeParse(new UnsupportedValue()).success).toBe(
      false,
    );
  });

  it("rejects an object with an undefined property", () => {
    expect(jsonValueSchema.safeParse({ value: undefined }).success).toBe(false);
  });

  it("rejects a cyclic object", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    expect(jsonValueSchema.safeParse(cyclic).success).toBe(false);
  });

  it("rejects a cyclic array", () => {
    const cyclic: unknown[] = [];
    cyclic.push(cyclic);

    expect(jsonValueSchema.safeParse(cyclic).success).toBe(false);
  });

  it("accepts the same object referenced twice without a cycle", () => {
    const shared = { value: 1 };

    expect(
      jsonValueSchema.safeParse({ left: shared, right: shared }).success,
    ).toBe(true);
  });

  it("accepts nesting at the depth limit", () => {
    expect(
      jsonValueSchema.safeParse(nestedArrays(JSON_MAX_DEPTH)).success,
    ).toBe(true);
  });

  it("rejects nesting beyond the depth limit", () => {
    expect(
      jsonValueSchema.safeParse(nestedArrays(JSON_MAX_DEPTH + 1)).success,
    ).toBe(false);
  });

  it("accepts an object at the key limit", () => {
    expect(
      jsonValueSchema.safeParse(objectWithKeys(JSON_MAX_OBJECT_KEYS)).success,
    ).toBe(true);
  });

  it("rejects an object beyond the key limit", () => {
    expect(
      jsonValueSchema.safeParse(objectWithKeys(JSON_MAX_OBJECT_KEYS + 1))
        .success,
    ).toBe(false);
  });

  it("accepts an array at the item limit", () => {
    expect(
      jsonValueSchema.safeParse(arrayWithItems(JSON_MAX_ARRAY_ITEMS)).success,
    ).toBe(true);
  });

  it("rejects an array beyond the item limit", () => {
    expect(
      jsonValueSchema.safeParse(arrayWithItems(JSON_MAX_ARRAY_ITEMS + 1))
        .success,
    ).toBe(false);
  });

  it("accepts a payload at the serialized byte limit", () => {
    expect(
      jsonValueSchema.safeParse(payloadOfBytes(JSON_MAX_BYTES)).success,
    ).toBe(true);
  });

  it("rejects a payload beyond the serialized byte limit", () => {
    expect(
      jsonValueSchema.safeParse(payloadOfBytes(JSON_MAX_BYTES + 1)).success,
    ).toBe(false);
  });

  it("does not throw on cyclic input", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    expect(() => jsonValueSchema.safeParse(cyclic)).not.toThrow();
  });

  it("does not throw on input far beyond the depth limit", () => {
    expect(() => jsonValueSchema.safeParse(nestedArrays(5000))).not.toThrow();
  });
});

describe("jsonRecordSchema", () => {
  it("accepts an empty record", () => {
    expect(jsonRecordSchema.parse({})).toEqual({});
  });

  it("accepts a record of scalar values", () => {
    const payload = { enabled: true, retries: 2, label: "redacted" };

    expect(jsonRecordSchema.parse(payload)).toEqual(payload);
  });

  it("accepts a record of nested JSON values", () => {
    const payload = { nested: { list: [1, "two", null] } };

    expect(jsonRecordSchema.parse(payload)).toEqual(payload);
  });

  it("rejects an array root", () => {
    expect(jsonRecordSchema.safeParse(["redacted"]).success).toBe(false);
  });

  it("rejects a string root", () => {
    expect(jsonRecordSchema.safeParse("redacted").success).toBe(false);
  });

  it("rejects an undefined record value", () => {
    expect(jsonRecordSchema.safeParse({ value: undefined }).success).toBe(
      false,
    );
  });

  it("rejects a record beyond the serialized byte limit", () => {
    expect(
      jsonRecordSchema.safeParse(payloadOfBytes(JSON_MAX_BYTES + 1)).success,
    ).toBe(false);
  });

  it("rejects a cyclic record without throwing", () => {
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;

    expect(jsonRecordSchema.safeParse(cyclic).success).toBe(false);
  });
});

describe("isRecord", () => {
  it("accepts a plain object and refuses everything else", () => {
    // Five copies of this existed, and they disagreed: one counted an array as a
    // record, which let a list payload reach code that indexed it by key.
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord([])).toBe(false);
    expect(isRecord(null)).toBe(false);
    expect(isRecord("a")).toBe(false);
    expect(isRecord(0)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
  });
});
