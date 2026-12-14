import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  collectSecurityIssues,
  containsCredentialValue,
  isEnvironmentReferenceKey,
} from "../src/security";

/**
 * Every property here is about a value a person did not intend to store: a token
 * pasted into a profile field, one level down or five. The bug this file exists to
 * prevent is a detector that only looks at the top of an object, so the depth is
 * generated rather than fixed.
 */

const bodyChars = "abcdefghijklmnopqrstuvwxyz0123456789";

/** A value the patterns recognise, chosen per call so no two draws match alike. */
const credential = fc
  .tuple(
    fc.constantFrom("sk-", "ghp_", "github_pat_"),
    fc.string({
      minLength: 20,
      maxLength: 32,
      unit: fc.constantFrom(...bodyChars),
    }),
  )
  .map(([prefix, body]) => `${prefix}${body}`);

/** A word that carries no credential shape. */
const innocent = fc
  .string({ minLength: 1, maxLength: 40, unit: fc.constantFrom(...bodyChars) })
  .filter((value) => !containsCredentialValue(value));

/** Wraps a value `depth` levels down, alternating objects and arrays. */
function bury(value: unknown, depth: number): unknown {
  let buried = value;
  for (let level = 0; level < depth; level += 1) {
    buried = level % 2 === 0 ? { nested: buried } : [buried];
  }
  return buried;
}

describe("credential detection", () => {
  it("recognises a credential-shaped value wherever it sits", () => {
    fc.assert(
      fc.property(
        credential,
        fc.integer({ min: 0, max: 6 }),
        (secret, depth) => {
          const issues = collectSecurityIssues(bury({ token: secret }, depth));
          expect(issues.length).toBeGreaterThan(0);
        },
      ),
    );
  });

  it("reports the path the value was found at, so the person can fix it", () => {
    fc.assert(
      fc.property(
        credential,
        fc.integer({ min: 1, max: 4 }),
        (secret, depth) => {
          const issues = collectSecurityIssues(bury({ token: secret }, depth));
          const issue = issues[0];
          expect(issue).toBeDefined();
          // One segment per wrapping level, plus the object key holding the value.
          expect(issue?.path.length).toBeGreaterThanOrEqual(depth);
          expect(issue?.path.at(-1)).toBe("token");
        },
      ),
    );
  });

  it("leaves an innocent value alone at any depth", () => {
    fc.assert(
      fc.property(innocent, fc.integer({ min: 0, max: 6 }), (value, depth) => {
        expect(collectSecurityIssues(bury({ note: value }, depth))).toEqual([]);
      }),
    );
  });

  it("treats a key that names an environment reference as one, and its value as opaque", () => {
    // The reference lives in the KEY (`..._env`), not in the value: the value is a
    // `${NAME}` the engine substitutes, and the literal it points at is what must
    // never be stored. Measured, not assumed — the first version of this case
    // asserted the reference form against the value and failed on `"a"`.
    fc.assert(
      fc.property(
        // The normaliser strips the separator, so the name before `_env` has to
        // carry at least one character of its own: `"_env"` normalises to `"env"`,
        // which is the suffix alone and not a reference.
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9.]{0,15}$/),
        fc.stringMatching(/^[A-Z][A-Z0-9_]{0,15}$/),
        (name, variable) => {
          expect(isEnvironmentReferenceKey(`${name}_env`)).toBe(true);
          expect(containsCredentialValue(`\${${variable}}`)).toBe(false);
        },
      ),
    );

    // And the plain form is not a reference, which is why the suffix has to be there.
    expect(isEnvironmentReferenceKey("api_key")).toBe(false);
    expect(isEnvironmentReferenceKey("env")).toBe(false);
  });
});
