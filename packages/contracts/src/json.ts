import { z, type RefinementCtx } from "zod";
import { validateNoSecrets } from "./security";
import {
  MAX_TRAVERSAL_DEPTH,
  traverseBounded,
  type BoundedVisit,
  type ValidationIssue,
} from "./walk";

/**
 * Whether a value is a plain JSON object.
 *
 * One definition, because five copies drifted apart in what they rejected — an
 * array counted as a record in one of them, which is how a list payload reached
 * code that indexed it by key.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue =
  JsonPrimitive | JsonValue[] | { [key: string]: JsonValue };
export type JsonRecord = { [key: string]: JsonValue };

/**
 * Structural bounds for untrusted JSON. They keep every accepted payload
 * cheap to serialize, store, and compare.
 */
export { MAX_TRAVERSAL_DEPTH as JSON_MAX_DEPTH };
export const JSON_MAX_OBJECT_KEYS = 256;
export const JSON_MAX_ARRAY_ITEMS = 1024;
export const JSON_MAX_BYTES = 65536;

/** JSON issues share the shape produced by the bounded traversal. */
export type JsonIssue = ValidationIssue;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function utf8ByteLength(value: unknown): number {
  const serialized = JSON.stringify(value) ?? "";
  return new TextEncoder().encode(serialized).length;
}

/**
 * Structural checks applied to every visited value. Container checks prune the
 * walk (return false) exactly where the original walker stopped descending.
 */
function checkJsonVisit(visit: BoundedVisit): boolean | void {
  const { value, report } = visit;

  switch (typeof value) {
    case "string":
    case "boolean":
      return;
    case "number":
      if (!Number.isFinite(value)) {
        report("must be a finite number");
      }
      return;
    case "object":
      break;
    // `typeof` can be any of these; none of them is a JSON value.
    case "undefined":
    case "bigint":
    case "function":
    case "symbol":
      report("must be a JSON value");
      return;
  }

  if (value === null) {
    return;
  }

  if (Array.isArray(value)) {
    if (value.length > JSON_MAX_ARRAY_ITEMS) {
      report(`must not contain more than ${JSON_MAX_ARRAY_ITEMS} items`);
      return false;
    }
    return;
  }

  if (!isPlainObject(value)) {
    report("must be a plain object");
    return false;
  }

  if (Object.keys(value).length > JSON_MAX_OBJECT_KEYS) {
    report(`must not contain more than ${JSON_MAX_OBJECT_KEYS} keys`);
    return false;
  }
}

function collectJsonIssues(value: unknown): JsonIssue[] {
  const issues = traverseBounded(value, {
    maxDepth: MAX_TRAVERSAL_DEPTH,
    visit: checkJsonVisit,
  });

  if (issues.length > 0) {
    return issues;
  }

  if (utf8ByteLength(value) > JSON_MAX_BYTES) {
    issues.push({
      path: [],
      message: `must serialize to at most ${JSON_MAX_BYTES} bytes`,
    });
  }

  return issues;
}

function addIssues(issues: JsonIssue[], ctx: RefinementCtx): void {
  for (const issue of issues) {
    ctx.addIssue({
      code: "custom",
      message: issue.message,
      path: issue.path,
    });
  }
}

/**
 * A single JSON value within the structural and size bounds. Non-JSON types,
 * cycles, and over-limit payloads are rejected without throwing.
 */
export const jsonValueSchema = z
  .unknown()
  .superRefine((value, ctx) => {
    addIssues(collectJsonIssues(value), ctx);
  })
  .transform((value) => value as JsonValue);

/**
 * A string-keyed record of bounded JSON values. The whole record, including
 * nested values, must serialize within the same byte bound.
 */
export const jsonRecordSchema = z
  .unknown()
  .superRefine((value, ctx) => {
    if (!isPlainObject(value)) {
      ctx.addIssue({
        code: "custom",
        message: "must be an object",
        path: [],
      });
      return;
    }

    addIssues(collectJsonIssues(value), ctx);
  })
  .transform((value) => value as JsonRecord);

/**
 * Durable metadata is bounded JSON and must never contain credentials.
 */
export const metadataSchema = jsonRecordSchema.superRefine((value, ctx) => {
  validateNoSecrets(value, ctx);
});
export type Metadata = z.infer<typeof metadataSchema>;
