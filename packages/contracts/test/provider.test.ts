import { describe, expect, it } from "vitest";
import { platformSchema } from "../src/scalars";
import {
  effortForModel,
  effortForRole,
  providerEffortSchema,
  providerProfileSchema,
  runProviderOutputSchema,
  type ProviderModel,
} from "../src/provider";

/**
 * A synthetic credential shaped like an OpenAI key. It is assembled at runtime
 * so the fixture is not itself stored as a secret-shaped literal, and it can
 * never be a usable credential.
 */
const CREDENTIAL_VALUE = ["sk", "proj", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-");

function validToolPermissions(): Record<string, unknown> {
  return {
    allowed_tools: ["filesystem.read", "filesystem.write", "shell.exec"],
    denied_tools: ["shell.network"],
    filesystem_scope: "workspace",
    network_access: false,
  };
}

function validProvider(): Record<string, unknown> {
  return {
    id: "pp_hermes_main",
    platform: "hermes",
    name: "Hermes default",
    config: {
      endpoint: "http://127.0.0.1:8080",
      permission_mode: "workspace-write",
    },
    tool_permissions: validToolPermissions(),
    models: [
      { id: "hermes-large", label: "Hermes Large", context_window: 200000 },
      { id: "hermes-small", label: "Hermes Small", context_window: 32000 },
    ],
    role_defaults: {
      worker: "hermes-large",
      orchestrator: "hermes-large",
      reviewer: null,
    },
    capabilities: { streaming: true, tools: true, checkpoint_resume: false },
    created_at: "2026-11-28T10:00:00.000Z",
    updated_at: "2026-11-28T10:00:00.000Z",
  };
}

/** Paths of every issue reported for a rejected profile payload. */
function failedIssuePaths(payload: Record<string, unknown>): string[] {
  const result = providerProfileSchema.safeParse(payload);
  expect(result.success).toBe(false);
  if (result.success) {
    return [];
  }
  return result.error.issues.map((issue) => issue.path.join("."));
}

describe("runProviderOutputSchema", () => {
  it("parses every normalized provider output variant", () => {
    const output = [
      { type: "progress", payload: { step: 1 } },
      { type: "assistant.message.delta", payload: { text: "hello" } },
      {
        type: "assistant.message.completed",
        payload: { text: "hello" },
      },
      {
        type: "tool.started",
        payload: { tool_name: "read_file", tool_call_id: "call-1" },
      },
      {
        type: "tool.finished",
        payload: { tool_name: "read_file", tool_call_id: "call-1" },
      },
      {
        type: "usage.recorded",
        payload: { usage: { input_tokens: 3, output_tokens: 2 } },
      },
      { type: "session", payload: { session_id: "session-1" } },
      { type: "completion", payload: { summary: "Done." } },
    ];

    expect(output.map((item) => runProviderOutputSchema.parse(item))).toEqual(
      output,
    );
  });

  it("carries the line a tool call ran as its detail", () => {
    expect(
      runProviderOutputSchema.safeParse({
        type: "tool.started",
        payload: {
          tool_name: "terminal",
          tool_call_id: "call-1",
          detail: "acli jira workitem view PROJ-489 --json",
        },
      }).success,
    ).toBe(true);
    // Same bound as every other provider field: the adapter and the schema agree,
    // so a long command is clipped before it reaches an append.
    expect(
      runProviderOutputSchema.safeParse({
        type: "tool.started",
        payload: { tool_name: "terminal", detail: "x".repeat(301) },
      }).success,
    ).toBe(false);
  });

  it("rejects an oversized provider tool call id", () => {
    expect(
      runProviderOutputSchema.safeParse({
        type: "tool.started",
        payload: { tool_name: "read_file", tool_call_id: "x".repeat(257) },
      }).success,
    ).toBe(false);
  });

  it("rejects a credential-shaped provider session id", () => {
    expect(
      runProviderOutputSchema.safeParse({
        type: "session",
        payload: { session_id: CREDENTIAL_VALUE },
      }).success,
    ).toBe(false);
  });

  it("rejects an unsafe provider session id format", () => {
    expect(
      runProviderOutputSchema.safeParse({
        type: "session",
        payload: { session_id: "../session" },
      }).success,
    ).toBe(false);
  });

  it("rejects an oversized completion summary", () => {
    expect(
      runProviderOutputSchema.safeParse({
        type: "completion",
        payload: { summary: "x".repeat(8_193) },
      }).success,
    ).toBe(false);
  });

  it("rejects an unknown provider output type", () => {
    expect(
      runProviderOutputSchema.safeParse({
        type: "node.updated",
        payload: {},
      }).success,
    ).toBe(false);
  });

  it("rejects an empty provider session id", () => {
    expect(
      runProviderOutputSchema.safeParse({
        type: "session",
        payload: { session_id: "" },
      }).success,
    ).toBe(false);
  });
});

describe("effortForRole", () => {
  const profile = {
    models: [
      {
        id: "fast",
        label: undefined,
        context_window: undefined,
        effort: "low" as const,
        provider: null,
      },
    ],
    effort: "high" as const,
    role_efforts: {
      worker: "max" as const,
      orchestrator: null,
      reviewer: null,
    },
  };

  it("answers with the role's own level", () => {
    expect(effortForRole(profile, "worker", "fast")).toBe("max");
  });

  it("falls through to the model when the role names none", () => {
    expect(effortForRole(profile, "orchestrator", "fast")).toBe("low");
  });

  it("falls through to the profile when neither names one", () => {
    expect(effortForRole({ ...profile, models: [] }, "reviewer", "other")).toBe(
      "high",
    );
  });
});

describe("effortForModel", () => {
  const models: ProviderModel[] = [
    {
      id: "fast",
      label: undefined,
      context_window: undefined,
      effort: "low",
      provider: null,
    },
    {
      id: "deep",
      label: undefined,
      context_window: undefined,
      effort: null,
      provider: null,
    },
  ];

  it("answers with the model's own level", () => {
    expect(effortForModel({ models, effort: "high" }, "fast")).toBe("low");
  });

  it("falls back to the profile's level when the model names none", () => {
    expect(effortForModel({ models, effort: "high" }, "deep")).toBe("high");
  });

  it("answers null when neither names a level", () => {
    expect(effortForModel({ models, effort: null }, "deep")).toBeNull();
  });

  it("answers null for a model the profile does not list", () => {
    expect(effortForModel({ models, effort: null }, "absent")).toBeNull();
  });
});

describe("providerProfileSchema", () => {
  it("accepts a valid provider profile", () => {
    const profile = providerProfileSchema.parse(validProvider());

    expect(profile.platform).toBe("hermes");
    expect(profile.models).toHaveLength(2);
    expect(profile.role_defaults.worker).toBe("hermes-large");
    expect(profile.tool_permissions.filesystem_scope).toBe("workspace");
    expect(profile.tool_permissions.allowed_tools).toContain("filesystem.read");
    expect(profile.tool_permissions.network_access).toBe(false);
  });

  it("rejects a provider profile without tool permissions", () => {
    const payload = validProvider();
    delete payload.tool_permissions;

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects tool permissions without a filesystem scope", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        allowed_tools: [],
        denied_tools: [],
        network_access: false,
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects tool permissions without network access", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        allowed_tools: [],
        denied_tools: [],
        filesystem_scope: "none",
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown filesystem scope", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        ...validToolPermissions(),
        filesystem_scope: "root",
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a non-boolean network access flag", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        ...validToolPermissions(),
        network_access: "false",
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a non-string tool name", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        ...validToolPermissions(),
        allowed_tools: ["filesystem.read", 42],
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown tool permissions key", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        ...validToolPermissions(),
        allow_all: true,
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a tool that is both allowed and denied", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        ...validToolPermissions(),
        allowed_tools: ["filesystem.read", "shell.exec"],
        denied_tools: ["shell.exec"],
      },
    };

    const result = providerProfileSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const issue = result.error.issues.find(
      (candidate) =>
        candidate.path.join(".") === "tool_permissions.denied_tools.0",
    );
    expect(issue?.message).toContain("allowed_tools");
  });

  it("accepts disjoint allowed and denied tools", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        ...validToolPermissions(),
        allowed_tools: ["filesystem.read"],
        denied_tools: ["shell.exec", "filesystem.write"],
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(true);
  });

  it("accepts an OpenAI-compatible endpoint profile", () => {
    const payload = { ...validProvider(), platform: "openai" };

    expect(providerProfileSchema.parse(payload).platform).toBe("openai");
  });

  it("rejects a provider platform no adapter declares", () => {
    const payload = { ...validProvider(), platform: "cursor" };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown role default key", () => {
    const payload = {
      ...validProvider(),
      role_defaults: { worker: "hermes-large", observer: "hermes-small" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects provider config that embeds an api key", () => {
    const payload = {
      ...validProvider(),
      config: { endpoint: "http://127.0.0.1:8080", api_key: "redacted" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("accepts provider config that names an api key environment variable", () => {
    const payload = {
      ...validProvider(),
      config: { api_key_env: "HERMES_API_KEY" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects a secret key nested inside a nested object", () => {
    const payload = {
      ...validProvider(),
      config: {
        endpoint: "http://127.0.0.1:8080",
        transport: { auth: { api_key: "redacted" } },
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a secret key nested inside an array element", () => {
    const payload = {
      ...validProvider(),
      config: {
        transport: { hops: [{ access_token: "redacted" }] },
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a secret key after normalizing case and punctuation", () => {
    const payload = {
      ...validProvider(),
      config: {
        transport: { auth: { "API-Key": "redacted" } },
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("accepts nested environment references for secrets", () => {
    const payload = {
      ...validProvider(),
      config: {
        transport: {
          auth: {
            api_key_env: "HERMES_API_KEY",
            credentials_env: "HERMES_CREDENTIALS",
          },
          hops: [{ token_env: "HERMES_TOKEN" }],
        },
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(true);
  });

  it("accepts a nested non-secret key that contains a secret-like word", () => {
    const payload = {
      ...validProvider(),
      config: {
        limits: { token_limit: 4096 },
      },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects cyclic provider config without recursing indefinitely", () => {
    const config: Record<string, unknown> = {};
    config.self = config;

    const result = providerProfileSchema.safeParse({
      ...validProvider(),
      config,
    });

    expect(result.success).toBe(false);
  });

  it("rejects provider config nested beyond the safe depth", () => {
    let config: unknown = "http://127.0.0.1:8080";
    for (let depth = 0; depth < 70; depth += 1) {
      config = { nested: config };
    }

    const result = providerProfileSchema.safeParse({
      ...validProvider(),
      config,
    });

    expect(result.success).toBe(false);
  });

  it("rejects a provider profile without models", () => {
    const payload = { ...validProvider(), models: [] };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an openai_api_key config field", () => {
    const payload = {
      ...validProvider(),
      config: { openai_api_key: "redacted" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an x-api-key header config field", () => {
    const payload = {
      ...validProvider(),
      config: { headers: { "x-api-key": "redacted" } },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an aws_secret_access_key config field", () => {
    const payload = {
      ...validProvider(),
      config: { aws_secret_access_key: "redacted" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a secret_key config field", () => {
    const payload = {
      ...validProvider(),
      config: { secret_key: "redacted" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a bearer_token config field", () => {
    const payload = {
      ...validProvider(),
      config: { bearer_token: "redacted" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a passphrase config field", () => {
    const payload = {
      ...validProvider(),
      config: { passphrase: "redacted" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a literal value in api_key_env", () => {
    const payload = {
      ...validProvider(),
      config: { api_key_env: "sk-literal-provider-secret" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(false);
  });

  it("accepts a well-formed api_key_env reference", () => {
    const payload = {
      ...validProvider(),
      config: { api_key_env: "HERMES_API_KEY" },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(true);
  });

  it("rejects a credential value in the profile name", () => {
    const payload = {
      ...validProvider(),
      name: `Hermes ${CREDENTIAL_VALUE}`,
    };

    expect(failedIssuePaths(payload)).toContain("name");
  });

  it("rejects a credential value in a model id", () => {
    const payload = {
      ...validProvider(),
      models: [{ id: "hermes-large" }, { id: CREDENTIAL_VALUE }],
    };

    expect(failedIssuePaths(payload)).toContain("models.1.id");
  });

  it("rejects a credential value in a model label", () => {
    const payload = {
      ...validProvider(),
      models: [
        { id: "hermes-large", label: `Large ${CREDENTIAL_VALUE}` },
        { id: "hermes-small", label: "Hermes Small" },
      ],
    };

    expect(failedIssuePaths(payload)).toContain("models.0.label");
  });

  it("rejects a credential value in a role default", () => {
    const payload = {
      ...validProvider(),
      role_defaults: {
        worker: CREDENTIAL_VALUE,
        orchestrator: "hermes-large",
        reviewer: null,
      },
    };

    const result = providerProfileSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const credentialIssue = result.error.issues.find(
      (issue) =>
        issue.path.join(".") === "role_defaults.worker" &&
        issue.message.includes("credential"),
    );
    expect(credentialIssue).toBeDefined();
  });

  it("rejects a credential value in a tool permission entry", () => {
    const payload = {
      ...validProvider(),
      tool_permissions: {
        ...validToolPermissions(),
        allowed_tools: ["filesystem.read", CREDENTIAL_VALUE],
      },
    };

    expect(failedIssuePaths(payload)).toContain(
      "tool_permissions.allowed_tools.1",
    );
  });

  it("rejects a secret-like capability key", () => {
    const payload = {
      ...validProvider(),
      capabilities: { api_key: true },
    };

    expect(failedIssuePaths(payload)).toContain("capabilities.api_key");
  });

  it("rejects duplicate model ids", () => {
    const payload = {
      ...validProvider(),
      models: [{ id: "hermes-large" }, { id: "hermes-large" }],
    };

    const result = providerProfileSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const issue = result.error.issues.find(
      (candidate) => candidate.path.join(".") === "models.1.id",
    );
    expect(issue?.message).toContain("unique");
  });

  it("rejects a role default that names an undeclared model", () => {
    const payload = {
      ...validProvider(),
      role_defaults: {
        worker: "hermes-missing",
        orchestrator: "hermes-large",
        reviewer: null,
      },
    };

    const result = providerProfileSchema.safeParse(payload);

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const issue = result.error.issues.find(
      (candidate) => candidate.path.join(".") === "role_defaults.worker",
    );
    expect(issue?.message).toContain("declared model");
  });

  it("accepts null role defaults", () => {
    const payload = {
      ...validProvider(),
      role_defaults: { worker: null, orchestrator: null, reviewer: null },
    };

    expect(providerProfileSchema.safeParse(payload).success).toBe(true);
  });

  it("never echoes a secret value in validation messages", () => {
    const secret = "sk-redacted-fixture-value";
    const result = providerProfileSchema.safeParse({
      ...validProvider(),
      config: { openai_api_key: secret },
    });

    expect(result.success).toBe(false);
    if (result.success) {
      return;
    }

    const messages = result.error.issues
      .map((issue) => issue.message)
      .join(" ");
    expect(messages).not.toContain(secret);
  });

  it("names every platform as a durable slug the registry can register", () => {
    // The contract owns the slug vocabulary because it is durable data: a run row
    // and a profile row carry it, and the database's CHECK constraints are
    // generated from this enum. Which levels a platform takes is the adapter's
    // own declaration (see `providers/registry.ts` in the engine), so the two
    // lists are no longer one table that can drift.
    expect(platformSchema.options.length).toBeGreaterThan(0);
    for (const platform of platformSchema.options) {
      expect(platform).toMatch(/^[a-z][a-z0-9_-]*$/);
      expect(providerEffortSchema.options.length).toBeGreaterThan(0);
    }
  });
});
