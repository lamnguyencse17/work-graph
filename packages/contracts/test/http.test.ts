import { describe, expect, it } from "vitest";

import {
  boardCreateSchema,
  nodeCreateSchema,
  providerProfileCreateSchema,
  providerProfilePatchSchema,
  runRetrySchema,
} from "../src/http";

const model = { id: "sonnet" };

const profile = {
  platform: "claude",
  name: "Workers",
  models: [model],
  tool_permissions: {
    allowed_tools: ["file"],
    denied_tools: [],
    filesystem_scope: "workspace",
    network_access: false,
  },
};

describe("the request schemas one definition serves the engine and the client", () => {
  it("carries the role efforts a profile may set", () => {
    // The web copy of this payload never had the field, so a form that set a
    // role's effort sent a body the engine dropped on the floor.
    const parsed = providerProfileCreateSchema.parse({
      ...profile,
      role_efforts: { worker: "high", orchestrator: null, reviewer: null },
    });

    expect(parsed.role_efforts).toEqual({
      worker: "high",
      orchestrator: null,
      reviewer: null,
    });
  });

  it("defaults the role efforts rather than requiring a client to send them", () => {
    expect(providerProfileCreateSchema.parse(profile).role_efforts).toEqual({
      worker: null,
      orchestrator: null,
      reviewer: null,
    });
  });

  it("lets a retry ask for a session of its own", () => {
    // A resumed session keeps the policy it was launched under, including a turn
    // budget that is already spent, so the retry route accepts the flag. The web
    // copy of this body could not express it.
    expect(runRetrySchema.parse({ fresh_session: true }).fresh_session).toBe(
      true,
    );
  });

  it("refuses the column a card no longer carries", () => {
    // `column_id` was the pre-migration name for the lane a card sits in. A
    // client still sending it is sending a field the engine stopped reading, and
    // a strict schema is what makes that a loud failure instead of a silent drop.
    expect(() =>
      nodeCreateSchema.parse({
        board_id: "b_1",
        title: "A card",
        column_id: "c_1",
      }),
    ).toThrow(/column_id/);
  });

  it("treats a card's lane as optional, because the engine defaults it", () => {
    // The client required workflow_state; the engine never did, so a create
    // without it was a type error on the screen and a valid request on the wire.
    const parsed = nodeCreateSchema.parse({
      board_id: "b_1",
      title: "A card",
    });

    expect(parsed).toHaveProperty("kind", "work");
    expect(
      (parsed as { workflow_state?: string }).workflow_state,
    ).toBeUndefined();
  });

  it("only offers the templates the seeder knows", () => {
    expect(boardCreateSchema.parse({ name: "B", goal: "G" }).template).toBe(
      "default",
    );
    expect(() =>
      boardCreateSchema.parse({ name: "B", goal: "G", template: "kanban" }),
    ).toThrow(/template/);
  });

  it("keeps a patch to the fields a profile may change", () => {
    expect(() =>
      providerProfilePatchSchema.parse({ platform: "claude" }),
    ).toThrow(/platform/);
  });
});
