import { describe, expect, it } from "vitest";
import { edgeSchema } from "../src/edge";

function validEdge(): Record<string, unknown> {
  return {
    id: "e_01",
    board_id: "b_01",
    source_node_id: "n_01",
    target_node_id: "n_02",
    type: "blocks",
    required: true,
    label: null,
    metadata: {},
    created_at: "2026-11-28T10:00:00.000Z",
  };
}

function issuePaths(payload: unknown): string[] {
  const parsed = edgeSchema.safeParse(payload);

  if (parsed.success) {
    return [];
  }

  return parsed.error.issues.map((issue) => issue.path.join("."));
}

const EDGE_TYPES = [
  { type: "blocks", required: true },
  { type: "decomposes", required: false },
  { type: "informs", required: false },
  { type: "follows", required: false },
  { type: "relates", required: false },
] as const;

describe("edgeSchema", () => {
  it("accepts a required blocks edge", () => {
    const edge = edgeSchema.parse(validEdge());

    expect(edge.type).toBe("blocks");
    expect(edge.required).toBe(true);
  });

  it("accepts a non-required informs edge", () => {
    const edge = edgeSchema.parse({
      ...validEdge(),
      type: "informs",
      required: false,
    });

    expect(edge.required).toBe(false);
  });

  it("accepts non-required follows and relates edges", () => {
    for (const type of ["follows", "relates"]) {
      const edge = edgeSchema.parse({
        ...validEdge(),
        type,
        required: false,
      });

      expect(edge.type).toBe(type);
      expect(edge.required).toBe(false);
    }
  });

  it("accepts required and optional decomposes edges", () => {
    for (const required of [true, false]) {
      const edge = edgeSchema.parse({
        ...validEdge(),
        type: "decomposes",
        required,
      });

      expect(edge.type).toBe("decomposes");
      expect(edge.required).toBe(required);
    }
  });

  it("rejects the edge types that went with node types", () => {
    for (const type of ["reviews", "produces"]) {
      expect(edgeSchema.safeParse({ ...validEdge(), type }).success).toBe(
        false,
      );
    }
  });

  it("rejects an unknown edge type", () => {
    const payload = { ...validEdge(), type: "duplicates" };

    expect(edgeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an edge without the required flag", () => {
    const payload = validEdge();
    delete payload.required;

    expect(edgeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects an edge without a target node", () => {
    const payload = validEdge();
    delete payload.target_node_id;

    expect(edgeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a non-boolean required flag", () => {
    const payload = { ...validEdge(), required: "yes" };

    expect(edgeSchema.safeParse(payload).success).toBe(false);
  });

  it("rejects a self-edge for every edge type", () => {
    for (const { type, required } of EDGE_TYPES) {
      const payload = {
        ...validEdge(),
        type,
        required,
        source_node_id: "n_01",
        target_node_id: "n_01",
      };

      expect(issuePaths(payload)).toContain("target_node_id");
    }
  });

  it("rejects a self blocks edge", () => {
    const payload = { ...validEdge(), target_node_id: "n_01" };

    const parsed = edgeSchema.safeParse(payload);

    expect(parsed.success).toBe(false);
    if (parsed.success) {
      return;
    }

    const issue = parsed.error.issues.find(
      (candidate) => candidate.path.join(".") === "target_node_id",
    );
    expect(issue?.message).toContain("must differ from source_node_id");
  });

  it("accepts edges between distinct nodes of every type", () => {
    for (const { type, required } of EDGE_TYPES) {
      const edge = edgeSchema.parse({
        ...validEdge(),
        type,
        required,
      });

      expect(edge.source_node_id).toBe("n_01");
      expect(edge.target_node_id).toBe("n_02");
    }
  });

  it("rejects a blocks edge that is not required", () => {
    const payload = { ...validEdge(), type: "blocks", required: false };

    expect(issuePaths(payload)).toContain("required");
  });

  it("rejects a required informs edge", () => {
    const payload = { ...validEdge(), type: "informs", required: true };

    expect(issuePaths(payload)).toContain("required");
  });

  it("rejects a required follows edge", () => {
    const payload = { ...validEdge(), type: "follows", required: true };

    expect(issuePaths(payload)).toContain("required");
  });

  it("rejects a required relates edge", () => {
    const payload = { ...validEdge(), type: "relates", required: true };

    expect(issuePaths(payload)).toContain("required");
  });
});
