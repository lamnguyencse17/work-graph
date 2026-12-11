import { describe, expect, it } from "vitest";
import { commentCreateSchema, commentSchema } from "../src/comment";

describe("a request written against a card", () => {
  it("takes a sentence", () => {
    const parsed = commentCreateSchema.parse({
      body: "File the draft comment beside the review.",
    });
    expect(parsed.body).toBe("File the draft comment beside the review.");
  });

  it("refuses whitespace dressed as a request", () => {
    const result = commentCreateSchema.safeParse({ body: "   \n " });
    expect(result.success).toBe(false);
  });

  it("refuses a credential typed into a request", () => {
    // The thread is quoted into the brief, so a credential here would be handed
    // to a model on the next run.
    const result = commentCreateSchema.safeParse({
      body: "use sk-abcdefghijklmnopqrstuvwx for the import",
    });
    expect(result.success).toBe(false);
  });
});

describe("a stored request", () => {
  it("carries who wrote it, when, and which run read it", () => {
    const parsed = commentSchema.parse({
      id: "cm_01",
      node_id: "n_01",
      author: "human",
      body: "Do not leave .err files behind.",
      kind: "request",
      run_id: null,
      created_at: "2026-12-09T09:00:00.000Z",
      read_by_run_id: 13,
      read_by_run_status: "completed",
      read_at: "2026-12-09T09:01:00.000Z",
    });
    expect(parsed.read_by_run_id).toBe(13);
  });

  it("is unread until a run carries it", () => {
    const parsed = commentSchema.parse({
      id: "cm_02",
      node_id: "n_01",
      author: "human",
      body: "Add the Jira key to the title.",
      kind: "request",
      run_id: null,
      created_at: "2026-12-09T09:00:00.000Z",
      read_by_run_id: null,
      read_by_run_status: null,
      read_at: null,
    });
    expect(parsed.read_by_run_id).toBeNull();
  });

  it("takes only the two authors the thread has", () => {
    const result = commentSchema.safeParse({
      id: "cm_03",
      node_id: "n_01",
      author: "system",
      body: "hello",
      kind: "request",
      run_id: null,
      created_at: "2026-12-09T09:00:00.000Z",
      read_by_run_id: null,
      read_by_run_status: null,
      read_at: null,
    });
    expect(result.success).toBe(false);
  });
});

describe("a run's answer in the same thread", () => {
  it("names the run that wrote it and is not a request", () => {
    const parsed = commentSchema.parse({
      id: "cm_04",
      node_id: "n_01",
      author: "agent",
      body: "Done: DRAFT-COMMENT-R3.txt is filed beside the review.",
      kind: "answer",
      run_id: 19,
      created_at: "2026-12-09T09:00:00.000Z",
      read_by_run_id: null,
      read_by_run_status: null,
      read_at: null,
    });
    expect(parsed.run_id).toBe(19);
    expect(parsed.author).toBe("agent");
  });
});
