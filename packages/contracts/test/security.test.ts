import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ALLOWLISTED_SHAPES,
  SECURITY_MAX_DEPTH,
  collectSecurityIssues,
  isEnvironmentReferenceKey,
  isEnvironmentVariableName,
  isSecretLikeKey,
  normalizeConfigKey,
  type SecurityIssue,
  validateNoSecrets,
} from "../src/security";

function issueMessages(issues: SecurityIssue[]): string[] {
  return issues.map((issue) => issue.message);
}

function cyclicConfig(): Record<string, unknown> {
  const config: Record<string, unknown> = { endpoint: "redacted" };
  config.self = config;
  return config;
}

function nestedConfig(levels: number): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  let cursor = root;
  for (let level = 0; level < levels; level += 1) {
    const next: Record<string, unknown> = {};
    cursor.child = next;
    cursor = next;
  }
  return root;
}

describe("normalizeConfigKey", () => {
  it("lowercases a config key", () => {
    expect(normalizeConfigKey("API_KEY")).toBe("apikey");
  });

  it("removes non-alphanumeric separators", () => {
    expect(normalizeConfigKey("x-api_key.v2")).toBe("xapikeyv2");
  });
});

describe("isSecretLikeKey", () => {
  it("detects openai_api_key", () => {
    expect(isSecretLikeKey("openai_api_key")).toBe(true);
  });

  it("detects x-api-key", () => {
    expect(isSecretLikeKey("x-api-key")).toBe(true);
  });

  it("detects aws_secret_access_key", () => {
    expect(isSecretLikeKey("aws_secret_access_key")).toBe(true);
  });

  it("detects secret_key", () => {
    expect(isSecretLikeKey("secret_key")).toBe(true);
  });

  it("detects access_key", () => {
    expect(isSecretLikeKey("access_key")).toBe(true);
  });

  it("detects bearer_token", () => {
    expect(isSecretLikeKey("bearer_token")).toBe(true);
  });

  it("detects passphrase", () => {
    expect(isSecretLikeKey("passphrase")).toBe(true);
  });

  it("detects authorization", () => {
    expect(isSecretLikeKey("authorization")).toBe(true);
  });

  it("detects private_key", () => {
    expect(isSecretLikeKey("private_key")).toBe(true);
  });

  it("detects cookie", () => {
    expect(isSecretLikeKey("cookie")).toBe(true);
  });

  it("detects session_key", () => {
    expect(isSecretLikeKey("session_key")).toBe(true);
  });

  it("detects a camelCase api key", () => {
    expect(isSecretLikeKey("apiKey")).toBe(true);
  });

  it("detects client_secret", () => {
    expect(isSecretLikeKey("client_secret")).toBe(true);
  });

  it("detects password", () => {
    expect(isSecretLikeKey("password")).toBe(true);
  });

  it("detects proxy-authorization", () => {
    expect(isSecretLikeKey("proxy-authorization")).toBe(true);
  });

  it("detects set-cookie", () => {
    expect(isSecretLikeKey("set-cookie")).toBe(true);
  });

  it("allows api_key_env", () => {
    expect(isSecretLikeKey("api_key_env")).toBe(false);
  });

  it("allows token_env", () => {
    expect(isSecretLikeKey("token_env")).toBe(false);
  });

  it("allows credentials_env", () => {
    expect(isSecretLikeKey("credentials_env")).toBe(false);
  });

  it("allows token_limit", () => {
    expect(isSecretLikeKey("token_limit")).toBe(false);
  });

  it("allows max_tokens", () => {
    expect(isSecretLikeKey("max_tokens")).toBe(false);
  });

  it("allows secret_name", () => {
    expect(isSecretLikeKey("secret_name")).toBe(false);
  });

  it("allows credential_path", () => {
    expect(isSecretLikeKey("credential_path")).toBe(false);
  });

  it("allows a public_key", () => {
    expect(isSecretLikeKey("public_key")).toBe(false);
  });

  it("allows endpoint", () => {
    expect(isSecretLikeKey("endpoint")).toBe(false);
  });
});

describe("isEnvironmentReferenceKey", () => {
  it("detects api_key_env", () => {
    expect(isEnvironmentReferenceKey("api_key_env")).toBe(true);
  });

  it("detects token_env", () => {
    expect(isEnvironmentReferenceKey("token_env")).toBe(true);
  });

  it("detects credentials_env", () => {
    expect(isEnvironmentReferenceKey("credentials_env")).toBe(true);
  });

  it("rejects endpoint", () => {
    expect(isEnvironmentReferenceKey("endpoint")).toBe(false);
  });

  it("rejects a bare env key", () => {
    expect(isEnvironmentReferenceKey("env")).toBe(false);
  });
});

describe("isEnvironmentVariableName", () => {
  it("accepts an uppercase name", () => {
    expect(isEnvironmentVariableName("HERMES_API_KEY")).toBe(true);
  });

  it("accepts a name beginning with an underscore", () => {
    expect(isEnvironmentVariableName("_INTERNAL")).toBe(true);
  });

  it("rejects a lowercase name", () => {
    expect(isEnvironmentVariableName("hermes_api_key")).toBe(false);
  });

  it("rejects an empty name", () => {
    expect(isEnvironmentVariableName("")).toBe(false);
  });

  it("rejects a name beginning with a digit", () => {
    expect(isEnvironmentVariableName("1API_KEY")).toBe(false);
  });

  it("rejects a hyphenated name", () => {
    expect(isEnvironmentVariableName("API-KEY")).toBe(false);
  });

  it("rejects a name containing a space", () => {
    expect(isEnvironmentVariableName("API KEY")).toBe(false);
  });

  it("rejects a name with a trailing newline", () => {
    expect(isEnvironmentVariableName("API_KEY\n")).toBe(false);
  });
});

describe("credential value detection", () => {
  function credentialSamples(): { label: string; value: string }[] {
    return [
      {
        label: "an openai-style key",
        value: "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx",
      },
      {
        label: "a github classic token",
        value: "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz012345",
      },
      {
        label: "a github fine-grained token",
        value: "github_pat_11ABCDEFG0123456789_abcdefghijklmnop",
      },
      { label: "an aws access key id", value: "AKIAIOSFODNN7EXAMPLE" },
      {
        label: "an aws temporary access key id",
        value: "ASIAIOSFODNN7EXAMPLE",
      },
      {
        label: "a bearer token",
        value: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      },
      {
        label: "a pem private key header",
        value: ["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" "),
      },
      {
        label: "an openssh private key header",
        value: ["-----BEGIN", "OPENSSH", "PRIVATE", "KEY-----"].join(" "),
      },
    ];
  }

  for (const sample of credentialSamples()) {
    it(`reports ${sample.label} under a neutral key`, () => {
      const issues = collectSecurityIssues({ description: sample.value });

      expect(issues.map((issue) => issue.path)).toEqual([["description"]]);
      expect(issueMessages(issues).join(" ")).toContain("credential");
    });
  }

  it("reports a credential value nested below neutral keys and arrays", () => {
    const issues = collectSecurityIssues({
      transport: {
        notes: ["ok", "ghp_AbCdEfGhIjKlMnOpQrStUvWxYz012345"],
      },
    });

    expect(issues.map((issue) => issue.path)).toEqual([
      ["transport", "notes", 1],
    ]);
  });

  it("reports an openai-style key under token_limit", () => {
    const issues = collectSecurityIssues({
      token_limit: "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx",
    });

    expect(
      issues.some(
        (issue) =>
          issue.path.join(".") === "token_limit" &&
          issue.message.includes("credential"),
      ),
    ).toBe(true);
  });

  it("reports an openai-style key under secret_name", () => {
    const issues = collectSecurityIssues({
      secret_name: "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx",
    });

    expect(
      issues.some(
        (issue) =>
          issue.path.join(".") === "secret_name" &&
          issue.message.includes("credential"),
      ),
    ).toBe(true);
  });

  it("reports an openai-style key under credential_path", () => {
    const issues = collectSecurityIssues({
      credential_path: "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx",
    });

    expect(
      issues.some(
        (issue) =>
          issue.path.join(".") === "credential_path" &&
          issue.message.includes("credential"),
      ),
    ).toBe(true);
  });

  it("reports a bearer token nested below an allowlisted key", () => {
    const issues = collectSecurityIssues({
      limits: {
        max_tokens: "Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9",
      },
    });

    expect(
      issues.some(
        (issue) =>
          issue.path.join(".") === "limits.max_tokens" &&
          issue.message.includes("credential"),
      ),
    ).toBe(true);
  });

  it("accepts redacted markers and ordinary prose", () => {
    expect(
      collectSecurityIssues({
        status: "redacted",
        marker: "«redacted:sk-…»",
        note: "The bearer of this message may retry once.",
        docs: "Set token_limit to 4096 and store keys under secrets/.",
      }),
    ).toEqual([]);
  });
});

describe("allowlisted key shapes", () => {
  it("accepts valid allowlisted shapes", () => {
    expect(
      collectSecurityIssues({
        token_limit: 0,
        max_tokens: 8192,
        secret_name: "OPENAI_API_KEY",
        credential_path: "secrets/openai.key",
      }),
    ).toEqual([]);
  });

  it("rejects a negative token limit", () => {
    const issues = collectSecurityIssues({ token_limit: -1 });

    expect(issues.map((issue) => issue.path)).toEqual([["token_limit"]]);
    expect(issueMessages(issues).join(" ")).toContain("non-negative integer");
  });

  it("rejects a fractional max_tokens value", () => {
    const issues = collectSecurityIssues({ max_tokens: 1.5 });

    expect(issues.map((issue) => issue.path)).toEqual([["max_tokens"]]);
    expect(issueMessages(issues).join(" ")).toContain("non-negative integer");
  });

  it("rejects a string token limit", () => {
    const issues = collectSecurityIssues({ token_limit: "4096" });

    expect(issues.map((issue) => issue.path)).toEqual([["token_limit"]]);
    expect(issueMessages(issues).join(" ")).toContain("non-negative integer");
  });

  it("rejects a secret name containing spaces", () => {
    const issues = collectSecurityIssues({ secret_name: "openai api key" });

    expect(issues.map((issue) => issue.path)).toEqual([["secret_name"]]);
    expect(issueMessages(issues).join(" ")).toContain("safe identifier");
  });

  it("rejects an absolute credential path", () => {
    const issues = collectSecurityIssues({ credential_path: "/etc/passwd" });

    expect(issues.map((issue) => issue.path)).toEqual([["credential_path"]]);
    expect(issueMessages(issues).join(" ")).toContain("relative path");
  });

  it("rejects a credential path with parent traversal", () => {
    const issues = collectSecurityIssues({
      credential_path: "secrets/../../id_rsa",
    });

    expect(issues.map((issue) => issue.path)).toEqual([["credential_path"]]);
    expect(issueMessages(issues).join(" ")).toContain("relative path");
  });

  it("rejects a backslash credential path with parent traversal", () => {
    const issues = collectSecurityIssues({
      credential_path: "secrets\\..\\id_rsa",
    });

    expect(issues.map((issue) => issue.path)).toEqual([["credential_path"]]);
    expect(issueMessages(issues).join(" ")).toContain("relative path");
  });

  it("never echoes a credential value in an issue message", () => {
    const secret = "sk-proj-AbCdEfGhIjKlMnOpQrStUvWx";
    const issues = collectSecurityIssues({
      description: secret,
      token_limit: secret,
      secret_name: secret,
      credential_path: secret,
    });

    const messages = issueMessages(issues).join(" ");
    expect(messages).not.toContain(secret);
    expect(messages).not.toContain("AbCdEfGhIjKlMnOpQrStUvWx");
  });
});

describe("canonical allowlist table", () => {
  it("exempts every registered shape key from the secret-like gate", () => {
    expect(ALLOWLISTED_SHAPES.size).toBeGreaterThan(0);

    for (const key of ALLOWLISTED_SHAPES.keys()) {
      expect(isSecretLikeKey(key)).toBe(false);
    }
  });

  it("applies the registered shape validation to every allowlisted key", () => {
    for (const [key, shape] of ALLOWLISTED_SHAPES) {
      const issues = collectSecurityIssues({ [key]: { unexpected: true } });

      expect(issueMessages(issues)).toContain(shape.rejection);
    }
  });

  it("allows a key added to the shape table through the secret-like gate", () => {
    expect(isSecretLikeKey("prompt_token")).toBe(true);

    const extended = new Map(ALLOWLISTED_SHAPES);
    extended.set("prompttoken", {
      accepts: (value: unknown) => typeof value === "number",
      rejection: "must be a number",
    });

    expect(isSecretLikeKey("prompt_token", extended)).toBe(false);
  });
});

describe("collectSecurityIssues", () => {
  it("returns no issues for non-secret configuration", () => {
    expect(
      collectSecurityIssues({
        endpoint: "redacted",
        limits: { token_limit: 4096 },
      }),
    ).toEqual([]);
  });

  it("reports a top-level secret-like key", () => {
    const issues = collectSecurityIssues({ openai_api_key: "redacted" });

    expect(issues.map((issue) => issue.path)).toEqual([["openai_api_key"]]);
  });

  it("reports a nested secret-like key", () => {
    const issues = collectSecurityIssues({
      transport: { auth: { access_key: "redacted" } },
    });

    expect(issues.map((issue) => issue.path)).toEqual([
      ["transport", "auth", "access_key"],
    ]);
  });

  it("reports a secret-like key inside an array element", () => {
    const issues = collectSecurityIssues({
      hops: [{ access_token: "redacted" }],
    });

    expect(issues.map((issue) => issue.path)).toEqual([
      ["hops", 0, "access_token"],
    ]);
  });

  it("reports a header-style secret key", () => {
    const issues = collectSecurityIssues({
      headers: { "x-api-key": "redacted" },
    });

    expect(issues.map((issue) => issue.path)).toEqual([
      ["headers", "x-api-key"],
    ]);
  });

  it("accepts a valid environment reference", () => {
    expect(collectSecurityIssues({ api_key_env: "HERMES_API_KEY" })).toEqual(
      [],
    );
  });

  it("reports an invalid environment reference value", () => {
    const issues = collectSecurityIssues({ api_key_env: "hermes_api_key" });

    expect(issues.map((issue) => issue.path)).toEqual([["api_key_env"]]);
  });

  it("reports a non-string environment reference value", () => {
    const issues = collectSecurityIssues({ token_env: 42 });

    expect(issues.map((issue) => issue.path)).toEqual([["token_env"]]);
  });

  it("never includes the offending value in an issue message", () => {
    const secret = "redacted-placeholder-value";
    const issues = collectSecurityIssues({ api_key: secret });

    expect(issueMessages(issues).join(" ")).not.toContain(secret);
  });

  it("reports every secret-like key", () => {
    const issues = collectSecurityIssues({
      api_key: "redacted",
      password: "redacted",
    });

    expect(issues.map((issue) => issue.path)).toEqual([
      ["api_key"],
      ["password"],
    ]);
  });

  it("does not throw on a cyclic object", () => {
    expect(() => collectSecurityIssues(cyclicConfig())).not.toThrow();
  });

  it("reports a cycle", () => {
    const messages = issueMessages(collectSecurityIssues(cyclicConfig()));

    expect(messages.some((message) => message.includes("cycle"))).toBe(true);
  });

  it("does not throw on nesting far beyond the depth limit", () => {
    expect(() =>
      collectSecurityIssues(nestedConfig(SECURITY_MAX_DEPTH + 100)),
    ).not.toThrow();
  });

  it("reports excessive nesting", () => {
    const messages = issueMessages(
      collectSecurityIssues(nestedConfig(SECURITY_MAX_DEPTH + 1)),
    );

    expect(messages.some((message) => message.includes("nesting"))).toBe(true);
  });
});

describe("validateNoSecrets", () => {
  it("adds no issues for safe configuration", () => {
    const schema = z
      .object({ config: z.unknown() })
      .superRefine((value, ctx) => {
        validateNoSecrets(value.config, ctx, ["config"]);
      });

    expect(schema.safeParse({ config: { endpoint: "redacted" } }).success).toBe(
      true,
    );
  });

  it("adds an issue at the provided base path", () => {
    const schema = z
      .object({ config: z.unknown() })
      .superRefine((value, ctx) => {
        validateNoSecrets(value.config, ctx, ["config"]);
      });

    const result = schema.safeParse({ config: { api_key: "redacted" } });
    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues.map((issue) => issue.path)).toContainEqual([
      "config",
      "api_key",
    ]);
  });

  it("adds an issue at the root when no base path is given", () => {
    const schema = z.unknown().superRefine((value, ctx) => {
      validateNoSecrets(value, ctx);
    });

    const result = schema.safeParse({ session_key: "redacted" });
    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    expect(result.error.issues.map((issue) => issue.path)).toContainEqual([
      "session_key",
    ]);
  });

  it("does not throw on cyclic input", () => {
    const schema = z.unknown().superRefine((value, ctx) => {
      validateNoSecrets(value, ctx);
    });

    expect(() => schema.safeParse(cyclicConfig())).not.toThrow();
  });
});
