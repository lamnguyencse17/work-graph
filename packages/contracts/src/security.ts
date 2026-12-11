import type { RefinementCtx } from "zod";
import {
  MAX_TRAVERSAL_DEPTH,
  traverseBounded,
  type BoundedVisit,
  type ValidationIssue,
} from "./walk";

/** Security issues share the shape produced by the bounded traversal. */
export type SecurityIssue = ValidationIssue;

/**
 * Bound for walking untrusted configuration. Exceeding it is reported as an
 * issue rather than allowed to exhaust the call stack.
 */
export { MAX_TRAVERSAL_DEPTH as SECURITY_MAX_DEPTH };

const ENVIRONMENT_REFERENCE_SUFFIX = "env";
const ENVIRONMENT_VARIABLE_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;

/**
 * Credential forms recognizable by value alone. They are matched against
 * every string leaf, so a secret cannot hide behind a neutral key or one of
 * the allowlisted non-secret keys below.
 */
const CREDENTIAL_VALUE_PATTERNS: readonly RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bghp_[A-Za-z0-9]{16,}\b/,
  /\bgithub_pat_[A-Za-z0-9_]{16,}\b/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{16,}/,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/,
];

/**
 * Names are identifiers, not free-form text: a leading letter or underscore,
 * then letters, digits, dots, underscores, or hyphens.
 */
const SAFE_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

/**
 * Absolute POSIX paths, UNC/rooted Windows paths, home-relative paths, and
 * drive-letter paths are all excluded from relative credential paths.
 */
const ABSOLUTE_PATH_PATTERN = /^(?:[/\\~]|[A-Za-z]:)/;

function isSafeIdentifier(value: string): boolean {
  return SAFE_IDENTIFIER_PATTERN.test(value);
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    if (codePoint !== undefined && (codePoint < 0x20 || codePoint === 0x7f)) {
      return true;
    }
  }
  return false;
}

function isSafeRelativePath(value: string): boolean {
  if (value.length === 0) {
    return false;
  }

  if (ABSOLUTE_PATH_PATTERN.test(value)) {
    return false;
  }

  if (hasControlCharacter(value)) {
    return false;
  }

  return value.split(/[\\/]+/).every((segment) => segment !== "..");
}

/**
 * One non-secret key form: how values under such a key must look, and the
 * issue reported when they do not.
 */
export interface AllowlistedShape {
  /** True when the value has the form a key of this shape may carry. */
  readonly accepts: (value: unknown) => boolean;
  /** Issue reported when the value does not have the accepted form. */
  readonly rejection: string;
}

const TOKEN_LIMIT_SHAPE: AllowlistedShape = {
  accepts: (value) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0,
  rejection: "must be a non-negative integer",
};

const SECRET_NAME_SHAPE: AllowlistedShape = {
  accepts: (value) => typeof value === "string" && isSafeIdentifier(value),
  rejection: "must be a safe identifier",
};

const CREDENTIAL_PATH_SHAPE: AllowlistedShape = {
  accepts: (value) => typeof value === "string" && isSafeRelativePath(value),
  rejection: "must be a relative path without parent traversal",
};

/**
 * The single source of truth for keys that describe secrets instead of
 * holding one. Registering a key here both exempts it from the secret-like
 * gate and subjects its value to the registered shape, so the gate and the
 * shape lookup can never disagree and a new shape is added in one place.
 *
 * Keys are stored in normalized form (see `normalizeConfigKey`).
 */
export const ALLOWLISTED_SHAPES: ReadonlyMap<string, AllowlistedShape> =
  new Map([
    ["tokenlimit", TOKEN_LIMIT_SHAPE],
    ["maxtoken", TOKEN_LIMIT_SHAPE],
    ["maxtokens", TOKEN_LIMIT_SHAPE],
    ["secretname", SECRET_NAME_SHAPE],
    ["credentialpath", CREDENTIAL_PATH_SHAPE],
  ]);

/**
 * Whole-key secret names. Matching is done on the normalized key so case and
 * punctuation variants such as `API-Key` collapse to the same form.
 */
const SECRET_KEY_EXACT = new Set([
  "apikey",
  "accesskey",
  "secretkey",
  "privatekey",
  "sessionkey",
  "clientsecret",
  "credentials",
  "token",
  "secret",
  "password",
  "passphrase",
  "authorization",
  "cookie",
  "bearer",
]);

/**
 * Vendor prefixes (`openai_api_key`, `aws_secret_access_key`) and header
 * styles (`x-api-key`) append the secret concept at the end of the key, so a
 * suffix match catches them without flagging unrelated keys.
 */
const SECRET_KEY_SUFFIXES = new Set([
  "apikey",
  "accesskey",
  "secretkey",
  "privatekey",
  "sessionkey",
  "token",
  "secret",
  "password",
  "passphrase",
  "authorization",
  "cookie",
  "credentials",
]);

/**
 * Normalizes a config key by lowercasing and removing every non-alphanumeric
 * character, so `api_key`, `API-KEY`, and `apiKey` share one representation.
 */
export function normalizeConfigKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * True for keys that hold the name of an environment variable instead of a
 * secret value, for example `api_key_env` and `token_env`. A bare `env` key
 * is not a reference.
 */
export function isEnvironmentReferenceKey(key: string): boolean {
  const normalized = normalizeConfigKey(key);
  return (
    normalized.length > ENVIRONMENT_REFERENCE_SUFFIX.length &&
    normalized.endsWith(ENVIRONMENT_REFERENCE_SUFFIX)
  );
}

/**
 * True for keys whose name indicates a secret value. Environment references
 * and keys registered in the canonical shape allowlist are excluded first.
 * `shapes` defaults to the canonical table; it is injectable so callers and
 * tests can evaluate the gate against an extended table, which is what keeps
 * the gate derived from the table rather than from a parallel list.
 */
export function isSecretLikeKey(
  key: string,
  shapes: ReadonlyMap<string, AllowlistedShape> = ALLOWLISTED_SHAPES,
): boolean {
  const normalized = normalizeConfigKey(key);

  if (normalized.length === 0) {
    return false;
  }

  if (isEnvironmentReferenceKey(key)) {
    return false;
  }

  if (shapes.has(normalized)) {
    return false;
  }

  if (SECRET_KEY_EXACT.has(normalized)) {
    return true;
  }

  for (const suffix of SECRET_KEY_SUFFIXES) {
    if (normalized.endsWith(suffix)) {
      return true;
    }
  }

  return false;
}

/**
 * Environment variable names are uppercase ASCII identifiers. The explicit
 * whitespace check closes the `$`-matches-before-final-newline gap in the
 * pattern.
 */
export function isEnvironmentVariableName(name: string): boolean {
  return ENVIRONMENT_VARIABLE_NAME_PATTERN.test(name) && !/\s/.test(name);
}

/**
 * True for a string that carries a recognizable credential by value. Used on
 * every string leaf regardless of its key so neutral keys cannot smuggle a
 * secret past the key heuristics.
 */
export function containsCredentialValue(value: string): boolean {
  return CREDENTIAL_VALUE_PATTERNS.some((pattern) => pattern.test(value));
}

/**
 * Issue for an allowlisted key whose value does not match its registered
 * shape. Returns null for keys that are not registered or values that match.
 */
function allowlistedShapeIssue(key: string, value: unknown): string | null {
  const shape = ALLOWLISTED_SHAPES.get(normalizeConfigKey(key));

  if (shape === undefined) {
    return null;
  }

  return shape.accepts(value) ? null : shape.rejection;
}

/**
 * Classifies object entries by key, then checks string leaves by value.
 * Returning false prunes a subtree exactly where the original walker stopped
 * descending: an environment reference or a secret-like key ends the walk for
 * its value.
 */
function visitSecurityValue(visit: BoundedVisit): boolean | void {
  const { value, key, report } = visit;

  if (key !== undefined) {
    if (isEnvironmentReferenceKey(key)) {
      if (typeof value !== "string" || !isEnvironmentVariableName(value)) {
        report("must be an environment variable name");
        if (typeof value === "string" && containsCredentialValue(value)) {
          report("must not contain a credential value");
        }
        return false;
      }
    } else if (isSecretLikeKey(key)) {
      report("must not contain a secret-like field");
      return false;
    } else {
      const shapeIssue = allowlistedShapeIssue(key, value);
      if (shapeIssue !== null) {
        report(shapeIssue);
      }
    }
  }

  if (typeof value === "string" && containsCredentialValue(value)) {
    report("must not contain a credential value");
  }
}

/**
 * Collects secret-related issues from a nested configuration value. Issues
 * carry only a path and a message; offending values are never echoed back.
 * Cycles and excessive depth are reported instead of thrown.
 */
export function collectSecurityIssues(
  value: unknown,
  basePath: (string | number)[] = [],
): SecurityIssue[] {
  return traverseBounded(value, {
    basePath,
    maxDepth: MAX_TRAVERSAL_DEPTH,
    visit: visitSecurityValue,
  });
}

/**
 * Adapter for Zod `superRefine` callers. Adds one custom issue per collected
 * problem, rooted at `basePath`.
 */
export function validateNoSecrets(
  value: unknown,
  ctx: RefinementCtx,
  basePath: (string | number)[] = [],
): void {
  for (const issue of collectSecurityIssues(value, basePath)) {
    ctx.addIssue({
      code: "custom",
      message: issue.message,
      path: issue.path,
    });
  }
}
