import { describe, expect, it } from "vitest";

import type { CreateNodeInput, CreateProviderProfileInput } from "@/lib/types";
import type { RunRetryInput } from "@/lib/api";

/**
 * The screen's request types are the engine's schemas, checked at compile time.
 *
 * These are `@ts-expect-error` assertions rather than runtime ones because the
 * drift they prevent was never a runtime failure: a hand-written copy accepted a
 * field the engine ignored, or refused one it wanted, and the only place that
 * showed up was a form that silently did less than it said.
 */
describe("the screen's request bodies", () => {
  it("no longer carries the lane id a create cannot send", () => {
    const legacy: CreateNodeInput = {
      board_id: "b_1",
      title: "A card",
      // @ts-expect-error a card is placed by stage_node_id; column_id is retired
      column_id: "c_1",
    };
    expect(legacy).toBeDefined();
  });

  it("carries the fresh-session flag a retry may set", () => {
    const retry: RunRetryInput = {
      model: "sonnet",
      fresh_session: true,
    };
    expect(retry.fresh_session).toBe(true);
  });

  it("carries role efforts on a profile create", () => {
    const input: CreateProviderProfileInput = {
      platform: "claude",
      name: "Workers",
      models: [{ id: "sonnet" }],
      role_defaults: { worker: "sonnet", orchestrator: null, reviewer: null },
      role_efforts: { worker: "high", orchestrator: null, reviewer: null },
      tool_permissions: {
        allowed_tools: ["file"],
        denied_tools: [],
        filesystem_scope: "workspace",
        network_access: false,
      },
    };
    expect(input.role_efforts?.worker).toBe("high");
  });
});
