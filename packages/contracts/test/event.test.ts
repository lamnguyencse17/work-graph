import { describe, expect, it } from "vitest";
import {
  EVENT_PAYLOAD_SCHEMA,
  EVENT_SCOPE,
  eventSchema,
  eventTypeSchema,
} from "../src/event";
import { JSON_MAX_BYTES } from "../src/json";

type EventInput = Record<string, unknown>;

const SECRET_PLACEHOLDER = "redacted";

function validEvent(type: string): EventInput {
  const payload: EventInput = {};

  if (type.startsWith("run.") && !type.startsWith("run.command.")) {
    payload.platform = "hermes";
    payload.model = "hermes-large";
  }

  if (type === "run.command.accepted" || type === "run.command.applied") {
    payload.command_id = 7;
    payload.kind = "steer";
    payload.state = type === "run.command.accepted" ? "accepted" : "applied";
  }

  if (type === "run.queued") {
    payload.attempt = 1;
    payload.retry_policy = {
      max_attempts: 2,
      auto_retry: false,
      prefer_checkpoint_resume: false,
      requires_human_approval: false,
      allowed_platforms: [],
      allowed_models: [],
      non_retriable_reasons: [],
    };
  }

  if (type === "run.retry_scheduled" || type === "run.retried") {
    payload.retryability = "retriable";
    payload.strategy = "retry_same";
    payload.attempt = 2;
    payload.prior_run_id = 41;
  }

  if (type === "run.completed") {
    payload.summary = "Implementation completed";
  }

  if (type === "run.failed") {
    payload.error = { code: "provider_timeout", message: "Provider timed out" };
  }

  if (type === "node.reviewer_assigned") {
    payload.reviewer_profile_id = "pp_reviewer";
    payload.reviewed_run_id = 41;
  }

  if (type === "node.invalidated") {
    payload.ancestor_node_id = "n_00";
    payload.reason = "ancestor reopened";
  }

  if (type.startsWith("interaction.")) {
    payload.interaction_id = "i_01";
  }

  if (type === "edge.created" || type === "edge.removed") {
    payload.edge_id = "e_01";
    payload.source_node_id = "n_01";
    payload.target_node_id = "n_02";
    payload.type = "blocks";
  }

  if (type === "artifact.created") {
    payload.artifact_id = "a_01";
    payload.node_id = "n_01";
    payload.run_id = 42;
  }

  if (type === "check.finished") {
    payload.name = "contract-tests";
    payload.status = "passed";
    payload.node_id = "n_01";
    payload.run_id = 42;
  }

  if (type === "file.changed") {
    payload.path = "packages/contracts/src/event.ts";
    payload.node_id = "n_01";
    payload.run_id = 42;
  }

  if (type === "usage.recorded") {
    payload.usage = { input_tokens: 120, output_tokens: 45 };
  }

  if (type === "tool.started" || type === "tool.finished") {
    payload.tool_name = "terminal";
  }

  return {
    id: 123,
    board_id: "b_01",
    node_id: "n_01",
    run_id: 42,
    type,
    actor_type: "engine",
    actor_id: "engine",
    payload,
    created_at: "2026-11-28T10:00:00.000Z",
  };
}

function issuePaths(input: unknown): string[][] {
  const result = eventSchema.safeParse(input);

  if (result.success) {
    return [];
  }

  return result.error.issues.map((issue) => issue.path.map(String));
}

function messagesAt(input: unknown, path: (string | number)[]): string[] {
  const result = eventSchema.safeParse(input);

  if (result.success) {
    return [];
  }

  const target = path.join(".");
  return result.error.issues
    .filter((issue) => issue.path.join(".") === target)
    .map((issue) => issue.message);
}

describe("eventSchema", () => {
  it("lets a progress event carry one sentence, and no more", () => {
    const base = validEvent("run.progress");
    const payload = { ...(base.payload as Record<string, unknown>) };
    const message = "Automatic retry not queued: the profile names no model.";

    expect(
      eventSchema.parse({ ...base, payload: { ...payload, message } }).payload,
    ).toMatchObject({ message });

    // The sentence is for the run log, not for a transcript: it stays bounded.
    expect(
      issuePaths({
        ...base,
        payload: { ...payload, message: "x".repeat(281) },
      }),
    ).toContainEqual(["payload", "message"]);
  });

  it.each([
    "run.retry_scheduled",
    "run.retried",
    "run.recovered",
    "node.executor_changed",
    "node.reviewer_assigned",
    "node.invalidated",
  ])("accepts the %s event type", (type) => {
    const event = eventSchema.parse(validEvent(type));

    expect(event.type).toBe(type);
  });

  it("accepts a board-scoped event with null node and run ids", () => {
    const event = eventSchema.parse({
      ...validEvent("engine.ready"),
      node_id: null,
      run_id: null,
      actor_type: "engine",
    });

    expect(event.node_id).toBeNull();
    expect(event.run_id).toBeNull();
  });

  it("rejects an unknown event type", () => {
    const payload = validEvent("run.exploded");

    expect(eventSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an unknown actor type", () => {
    const payload = { ...validEvent("run.queued"), actor_type: "robot" };

    expect(eventSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an event without an actor type", () => {
    const payload = validEvent("run.queued");
    delete payload.actor_type;

    expect(eventSchema.safeParse(payload).success).toBe(false);
  });
});

describe("eventSchema audit vocabulary", () => {
  it.each(["node.reopened", "interaction.cancelled", "interaction.stale"])(
    "accepts the %s audit event type",
    (type) => {
      const event = eventSchema.parse(validEvent(type));

      expect(event.type).toBe(type);
    },
  );

  it("accepts a system event attributed to the engine actor", () => {
    const event = eventSchema.parse({
      ...validEvent("engine.warning"),
      node_id: null,
      run_id: null,
      actor_id: "engine",
    });

    expect(event.actor_id).toBe("engine");
  });

  it("accepts a run event without a node id", () => {
    const event = eventSchema.parse({
      ...validEvent("run.completed"),
      node_id: null,
    });

    expect(event.node_id).toBeNull();
  });

  it("accepts a node event without a run id", () => {
    const event = eventSchema.parse({
      ...validEvent("node.reopened"),
      run_id: null,
    });

    expect(event.run_id).toBeNull();
  });

  it("defaults a missing payload to an empty record", () => {
    const payload = validEvent("node.reopened");
    delete payload.payload;

    const event = eventSchema.parse(payload);

    expect(event.payload).toEqual({});
  });
});

describe("eventSchema actor attribution", () => {
  it("rejects a null actor id", () => {
    const payload = { ...validEvent("engine.ready"), actor_id: null };

    expect(issuePaths(payload)).toContainEqual(["actor_id"]);
  });

  it("rejects a missing actor id", () => {
    const payload = validEvent("run.queued");
    delete payload.actor_id;

    expect(issuePaths(payload)).toContainEqual(["actor_id"]);
  });

  it("rejects a blank actor id", () => {
    const payload = { ...validEvent("run.queued"), actor_id: "" };

    expect(issuePaths(payload)).toContainEqual(["actor_id"]);
  });
  it("rejects an engine event attributed to another actor", () => {
    const payload = { ...validEvent("engine.ready"), actor_id: "worker_1" };

    expect(messagesAt(payload, ["actor_id"])).toEqual([
      "engine events require actor_id engine",
    ]);
  });

  it("rejects a worker actor claiming the reserved engine id", () => {
    const payload = {
      ...validEvent("run.queued"),
      actor_type: "worker",
      actor_id: "engine",
    };

    expect(messagesAt(payload, ["actor_type"])).toEqual([
      "actor_id engine requires actor_type engine",
    ]);
  });

  it("rejects an orchestrator actor claiming the reserved engine id", () => {
    const payload = {
      ...validEvent("node.reopened"),
      actor_type: "orchestrator",
      actor_id: "engine",
    };

    expect(messagesAt(payload, ["actor_type"])).toEqual([
      "actor_id engine requires actor_type engine",
    ]);
  });
});

describe("eventSchema payload contract", () => {
  it.each(["platform", "model"])(
    "rejects a run event without payload.%s",
    (field) => {
      const event = validEvent("run.queued");
      delete (event.payload as EventInput)[field];

      expect(issuePaths(event)).toContainEqual(["payload", field]);
    },
  );

  it.each(["retryability", "strategy", "attempt", "prior_run_id"])(
    "rejects a retry event without payload.%s",
    (field) => {
      const event = validEvent("run.retried");
      delete (event.payload as EventInput)[field];

      expect(issuePaths(event)).toContainEqual(["payload", field]);
    },
  );

  it("rejects a completed run event without a summary", () => {
    const event = validEvent("run.completed");
    delete (event.payload as EventInput).summary;

    expect(issuePaths(event)).toContainEqual(["payload", "summary"]);
  });

  it("rejects a failed run event without an error", () => {
    const event = validEvent("run.failed");
    delete (event.payload as EventInput).error;

    expect(issuePaths(event)).toContainEqual(["payload", "error"]);
  });

  it.each(["reviewer_profile_id", "reviewed_run_id"])(
    "rejects a reviewer assignment without payload.%s",
    (field) => {
      const event = validEvent("node.reviewer_assigned");
      delete (event.payload as EventInput)[field];

      expect(issuePaths(event)).toContainEqual(["payload", field]);
    },
  );

  it("rejects an interaction event without an interaction id", () => {
    const event = validEvent("interaction.cancelled");
    delete (event.payload as EventInput).interaction_id;

    expect(issuePaths(event)).toContainEqual(["payload", "interaction_id"]);
  });
});

describe("eventSchema attributed activity payloads", () => {
  it.each<[string, string[]]>([
    ["edge.created", ["edge_id", "source_node_id", "target_node_id", "type"]],
    ["edge.removed", ["edge_id", "source_node_id", "target_node_id", "type"]],
    ["artifact.created", ["artifact_id", "node_id", "run_id"]],
    ["check.finished", ["name", "status", "node_id", "run_id"]],
    ["file.changed", ["path", "node_id", "run_id"]],
    ["usage.recorded", ["usage"]],
    ["tool.started", ["tool_name"]],
    ["tool.finished", ["tool_name"]],
  ])("rejects a %s event with an empty payload", (type, fields) => {
    const event = { ...validEvent(type), payload: {} };

    expect(issuePaths(event)).toEqual(
      expect.arrayContaining(fields.map((field) => ["payload", field])),
    );
  });

  it.each<[string, EventInput]>([
    [
      "edge.created",
      {
        edge_id: "e_01",
        source_node_id: "n_01",
        target_node_id: "n_02",
        type: "blocks",
      },
    ],
    [
      "edge.removed",
      {
        edge_id: "e_01",
        source_node_id: "n_01",
        target_node_id: "n_02",
        type: "blocks",
      },
    ],
    ["artifact.created", { artifact_id: "a_01", node_id: "n_01", run_id: 42 }],
    [
      "check.finished",
      { name: "contract-tests", status: "passed", node_id: "n_01", run_id: 42 },
    ],
    [
      "file.changed",
      {
        path: "packages/contracts/src/event.ts",
        node_id: "n_01",
        run_id: 42,
      },
    ],
    ["usage.recorded", { usage: { input_tokens: 120, output_tokens: 45 } }],
    ["tool.started", { tool_name: "terminal" }],
    ["tool.finished", { tool_name: "terminal" }],
  ])("accepts a %s event with its attributed payload", (type, payload) => {
    const event = eventSchema.parse(validEvent(type));

    expect(event.payload).toEqual(payload);
  });
});

describe("eventSchema retry evidence", () => {
  it.each(["run.retry_scheduled", "run.retried"])(
    "rejects a %s event for the first attempt",
    (type) => {
      const event = validEvent(type);
      (event.payload as EventInput).attempt = 1;

      expect(messagesAt(event, ["payload", "attempt"])).toEqual([
        "must be at least 2",
      ]);
    },
  );

  it.each(["run.retry_scheduled", "run.retried"])(
    "rejects a %s event naming the current run as the prior run",
    (type) => {
      const event = validEvent(type);
      (event.payload as EventInput).prior_run_id = event.run_id;

      expect(messagesAt(event, ["payload", "prior_run_id"])).toEqual([
        "must name a run other than the current run",
      ]);
    },
  );

  it("accepts a retry event for a later attempt with an earlier prior run", () => {
    const event = validEvent("run.retried");
    (event.payload as EventInput).attempt = 3;
    (event.payload as EventInput).prior_run_id = 17;

    const parsed = eventSchema.parse(event);

    expect(parsed.payload).toMatchObject({ attempt: 3, prior_run_id: 17 });
  });
});

describe("eventSchema invalidation evidence", () => {
  it("rejects an invalidated node event with an empty payload", () => {
    const event = { ...validEvent("node.invalidated"), payload: {} };

    expect(issuePaths(event)).toEqual(
      expect.arrayContaining([
        ["payload", "ancestor_node_id"],
        ["payload", "reason"],
      ]),
    );
  });

  it("rejects an invalidated node event without an ancestor node id", () => {
    const event = validEvent("node.invalidated");
    delete (event.payload as EventInput).ancestor_node_id;

    expect(issuePaths(event)).toContainEqual(["payload", "ancestor_node_id"]);
  });

  it("rejects an invalidated node event without a reason", () => {
    const event = validEvent("node.invalidated");
    delete (event.payload as EventInput).reason;

    expect(issuePaths(event)).toContainEqual(["payload", "reason"]);
  });

  it("rejects an invalidated node event with a blank reason", () => {
    const event = validEvent("node.invalidated");
    (event.payload as EventInput).reason = "";

    expect(issuePaths(event)).toContainEqual(["payload", "reason"]);
  });

  it("rejects an invalidated node event with a whitespace-only reason", () => {
    const event = validEvent("node.invalidated");
    (event.payload as EventInput).reason = "   ";

    expect(messagesAt(event, ["payload", "reason"])).toEqual([
      "must not be blank",
    ]);
  });

  it("rejects an invalidation naming the invalidated node as its own ancestor", () => {
    const event = validEvent("node.invalidated");
    (event.payload as EventInput).ancestor_node_id = event.node_id;

    expect(messagesAt(event, ["payload", "ancestor_node_id"])).toEqual([
      "must name a node other than the invalidated node",
    ]);
  });

  it("accepts an invalidation naming the ancestor and the reason", () => {
    const parsed = eventSchema.parse(validEvent("node.invalidated"));

    expect(parsed.payload).toEqual({
      ancestor_node_id: "n_00",
      reason: "ancestor reopened",
    });
  });
});

describe("eventSchema command payloads", () => {
  it.each(["run.command.accepted", "run.command.applied"] as const)(
    "accepts a %s event naming its command",
    (type) => {
      const event = eventSchema.parse(validEvent(type));

      expect(event.payload).toEqual({
        command_id: 7,
        kind: "steer",
        state: type === "run.command.accepted" ? "accepted" : "applied",
      });
    },
  );

  it("rejects a command event carrying an executor field", () => {
    const input = validEvent("run.command.applied");
    (input.payload as EventInput).executor_id = "engine_other";
    const result = eventSchema.safeParse(input);

    expect(result.success).toBe(false);
    expect(
      result.success
        ? []
        : result.error.issues.map((issue) => issue.message).join(" "),
    ).toContain("Unrecognized key");
  });

  it("rejects a command event with an unknown kind", () => {
    const input = validEvent("run.command.accepted");
    (input.payload as EventInput).kind = "pause";

    expect(issuePaths(input)).toContainEqual(["payload", "kind"]);
  });

  it("rejects a command event with an unknown state", () => {
    const input = validEvent("run.command.applied");
    (input.payload as EventInput).state = "done";

    expect(issuePaths(input)).toContainEqual(["payload", "state"]);
  });

  it("rejects an acceptance event that claims the command was applied", () => {
    const input = validEvent("run.command.accepted");
    (input.payload as EventInput).state = "applied";

    expect(issuePaths(input)).toContainEqual(["payload", "state"]);
  });

  it("rejects a command event without a command id", () => {
    const input = validEvent("run.command.accepted");
    delete (input.payload as EventInput).command_id;

    expect(issuePaths(input)).toContainEqual(["payload", "command_id"]);
  });
});

describe("eventSchema payload bounds", () => {
  it("rejects a secret-like payload key", () => {
    const payload = {
      ...validEvent("tool.finished"),
      payload: { api_key: SECRET_PLACEHOLDER },
    };

    expect(messagesAt(payload, ["payload", "api_key"])).toEqual([
      "must not contain a secret-like field",
    ]);
  });

  it("rejects a nested secret-like payload key", () => {
    const payload = {
      ...validEvent("tool.finished"),
      payload: { auth: { token: SECRET_PLACEHOLDER } },
    };

    expect(messagesAt(payload, ["payload", "auth", "token"])).toEqual([
      "must not contain a secret-like field",
    ]);
  });

  it("rejects an oversized payload", () => {
    const payload = {
      ...validEvent("assistant.message.completed"),
      payload: { data: "a".repeat(JSON_MAX_BYTES) },
    };

    expect(messagesAt(payload, ["payload"])).toEqual([
      `must serialize to at most ${JSON_MAX_BYTES} bytes`,
    ]);
  });

  it("rejects a non-JSON payload value", () => {
    const payload = {
      ...validEvent("tool.finished"),
      payload: { value: () => SECRET_PLACEHOLDER },
    };

    expect(messagesAt(payload, ["payload", "value"])).toEqual([
      "must be a JSON value",
    ]);
  });

  it("rejects a payload that is not a record", () => {
    const payload = {
      ...validEvent("tool.finished"),
      payload: [SECRET_PLACEHOLDER],
    };

    expect(messagesAt(payload, ["payload"])).toEqual(["must be an object"]);
  });
});

describe("eventSchema scope refinements", () => {
  it("rejects a run event without a run id", () => {
    const payload = { ...validEvent("run.completed"), run_id: null };

    expect(messagesAt(payload, ["run_id"])).toEqual([
      "is required for run events",
    ]);
  });

  it("rejects a node event without a node id", () => {
    const payload = { ...validEvent("node.reopened"), node_id: null };

    expect(messagesAt(payload, ["node_id"])).toEqual([
      "is required for node events",
    ]);
  });

  it("rejects an interaction event without a node id", () => {
    const payload = { ...validEvent("interaction.cancelled"), node_id: null };

    expect(messagesAt(payload, ["node_id"])).toEqual([
      "is required for interaction events",
    ]);
  });

  it("rejects an interaction event without a run id", () => {
    const payload = { ...validEvent("interaction.stale"), run_id: null };

    expect(messagesAt(payload, ["run_id"])).toEqual([
      "is required for interaction events",
    ]);
  });

  it("reports both missing ids for an unscoped interaction event", () => {
    const payload = {
      ...validEvent("interaction.requested"),
      node_id: null,
      run_id: null,
    };

    expect(issuePaths(payload)).toEqual(
      expect.arrayContaining([["node_id"], ["run_id"]]),
    );
  });

  it("accepts an event outside the scoped vocabularies with null ids", () => {
    const event = eventSchema.parse({
      ...validEvent("edge.created"),
      node_id: null,
      run_id: null,
    });

    expect(event.node_id).toBeNull();
    expect(event.run_id).toBeNull();
  });

  it.each([
    "artifact.created",
    "check.finished",
    "file.changed",
    "usage.recorded",
  ])("rejects a %s event without a run id", (type) => {
    const payload = { ...validEvent(type), run_id: null };

    expect(messagesAt(payload, ["run_id"])).toEqual([
      "is required for run events",
    ]);
  });

  it("accepts run-scoped agent activity without a node id", () => {
    const event = eventSchema.parse({
      ...validEvent("artifact.created"),
      node_id: null,
    });

    expect(event.run_id).toBe(42);
  });
});

describe("EVENT_SCOPE", () => {
  it("assigns a scope to every event type in the vocabulary", () => {
    expect(Object.keys(EVENT_SCOPE).sort()).toEqual(
      [...eventTypeSchema.options].sort(),
    );
  });

  it.each([
    "artifact.created",
    "check.finished",
    "file.changed",
    "usage.recorded",
    "run.command.accepted",
    "run.command.applied",
  ] as const)("scopes %s to its run", (type) => {
    expect(EVENT_SCOPE[type]).toBe("run");
  });

  it.each([
    "assistant.message.completed",
    "tool.finished",
    "engine.warning",
    "edge.created",
    "policy.versioned",
  ] as const)("keeps %s board-scoped", (type) => {
    expect(EVENT_SCOPE[type]).toBe("board");
  });
});

describe("EVENT_PAYLOAD_SCHEMA", () => {
  it("declares a payload contract for every event type in the vocabulary", () => {
    expect(Object.keys(EVENT_PAYLOAD_SCHEMA).sort()).toEqual(
      [...eventTypeSchema.options].sort(),
    );
  });
});
