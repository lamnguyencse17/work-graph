/**
 * Shared bounded traversal for untrusted values.
 *
 * JSON validation and secret scanning both need to reach every leaf of a
 * caller-supplied value without trusting it. The mechanics are identical:
 * report cycles instead of following them, cap nesting, accumulate the path to
 * each value, and offer each value to a visitor before walking its children.
 * This module owns those mechanics so the validators only describe what is
 * wrong with a value.
 */

/**
 * The single owner of the traversal depth bound. Consumers re-export this
 * value under their domain names so the limits cannot drift apart.
 */
export const MAX_TRAVERSAL_DEPTH = 32;

/** A problem found at a path inside a traversed value. */
export interface ValidationIssue {
  path: (string | number)[];
  message: string;
}

/**
 * The state handed to a visitor for one visited value.
 */
export interface BoundedVisit {
  /** Value being visited. */
  value: unknown;
  /** Path from the walk root, including the configured base path. */
  path: (string | number)[];
  /**
   * Number of containers between the walk root and this value. The root is 0
   * and each container entry adds one.
   */
  depth: number;
  /** Object key that led here; undefined for the root and array elements. */
  key: string | undefined;
  /** Array index that led here; undefined for the root and object entries. */
  index: number | undefined;
  /** Records an issue at this value's path. */
  report: (message: string) => void;
}

export interface BoundedTraversalOptions {
  /** Maximum number of nested containers; defaults to MAX_TRAVERSAL_DEPTH. */
  maxDepth?: number;
  /** Prefix added to every reported path. */
  basePath?: (string | number)[];
  /**
   * Called for every reachable value before its children are walked. Returning
   * false skips the children. Cycles and over-deep containers are reported
   * before the visitor runs, so they are never offered to it.
   */
  visit?: (visit: BoundedVisit) => boolean | void;
}

const CYCLE_MESSAGE = "must not contain a cycle";

function nestingMessage(maxDepth: number): string {
  return `must not exceed ${maxDepth} levels of nesting`;
}

/**
 * Walks `value`, returning one issue per cycle or depth violation. Every other
 * issue is produced by the visitor through `report`.
 */
export function traverseBounded(
  value: unknown,
  options: BoundedTraversalOptions = {},
): ValidationIssue[] {
  const { basePath = [], maxDepth = MAX_TRAVERSAL_DEPTH, visit } = options;
  const issues: ValidationIssue[] = [];
  const ancestors = new WeakSet<object>();

  const enter = (
    current: unknown,
    path: (string | number)[],
    depth: number,
    key: string | undefined,
    index: number | undefined,
  ): boolean => {
    if (visit === undefined) {
      return true;
    }

    const report = (message: string): void => {
      issues.push({ path, message });
    };

    return visit({ value: current, path, depth, key, index, report }) !== false;
  };

  const walk = (
    current: unknown,
    path: (string | number)[],
    depth: number,
    key: string | undefined,
    index: number | undefined,
  ): void => {
    if (typeof current === "object" && current !== null) {
      if (ancestors.has(current)) {
        issues.push({ path, message: CYCLE_MESSAGE });
        return;
      }

      if (depth + 1 > maxDepth) {
        issues.push({ path, message: nestingMessage(maxDepth) });
        return;
      }

      if (!enter(current, path, depth, key, index)) {
        return;
      }

      ancestors.add(current);

      if (Array.isArray(current)) {
        const items = current as unknown[];
        items.forEach((item, itemIndex) => {
          walk(item, [...path, itemIndex], depth + 1, undefined, itemIndex);
        });
      } else {
        const entries = Object.entries(current as Record<string, unknown>);
        for (const [entryKey, nested] of entries) {
          walk(nested, [...path, entryKey], depth + 1, entryKey, undefined);
        }
      }

      ancestors.delete(current);
      return;
    }

    // A leaf has no children, so only the visitor's own checks apply.
    enter(current, path, depth, key, index);
  };

  walk(value, basePath, 0, undefined, undefined);
  return issues;
}
