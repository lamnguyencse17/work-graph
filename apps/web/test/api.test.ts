import { afterEach, describe, expect, it, vi } from "vitest";
import { ApiError, api } from "../src/lib/api";

/**
 * `api.ts` is the one place the screen talks to the engine, and every call in it
 * goes through `request`. These cases drive the real functions against a stubbed
 * `fetch` rather than a mocked module: what is worth pinning down is the wire —
 * the path prefix, which headers appear for which call, and what a caller can
 * catch — and a mocked module would assert the mock.
 */

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

function stubFetch(response: Response | Promise<Response>) {
  // Typed parameters, so `mock.calls` is already `[url, init]` and no assertion
  // has to describe the shape of a tuple the test itself built.
  const stub = vi.fn(async (_url: string, _init: RequestInit = {}) => response);
  globalThis.fetch = stub as unknown as typeof globalThis.fetch;
  return stub;
}

/** The one call the stub saw, or a failure that names why there was none. */
function firstCall(fetch: ReturnType<typeof stubFetch>) {
  const call = fetch.mock.calls[0];
  expect(call).toBeDefined();
  if (call === undefined) throw new Error("the engine was never called");
  return { url: call[0], init: call[1] ?? {} };
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("the engine call", () => {
  it("prefixes the path and asks for JSON without caching", async () => {
    const fetch = stubFetch(jsonResponse({ boards: [] }));

    await api.listBoards();

    expect(fetch).toHaveBeenCalledTimes(1);
    const { url, init } = firstCall(fetch);
    expect(url).toBe("/api/engine/boards");
    expect(init).toMatchObject({
      headers: { accept: "application/json" },
      cache: "no-store",
    });
    // A GET carries no content type: sending one would describe a body that is
    // not there, and some proxies reject it.
    expect(init.headers).not.toHaveProperty("content-type");
  });

  it("sends a JSON body with its content type only when there is one", async () => {
    const fetch = stubFetch(
      jsonResponse({
        comment: {
          id: "cm_1",
          node_id: "n_local",
          author: "human",
          body: "A request",
          created_at: "2026-01-01T00:00:00.000Z",
        },
      }),
    );

    // The answer is another case's subject; this one is the request it sent, so a
    // response the schema would reject is allowed to reject here.
    await api.postComment("n_local", "A request").catch(() => undefined);

    const { url, init } = firstCall(fetch);
    expect(url).toBe("/api/engine/nodes/n_local/comments");
    expect(init).toMatchObject({ method: "POST" });
    expect(init.headers).toMatchObject({ "content-type": "application/json" });
    const sent = init.body;
    expect(sent).toBeTypeOf("string");
    if (typeof sent !== "string")
      throw new Error("the body was not sent as text");
    expect(JSON.parse(sent)).toEqual({ body: "A request" });
  });

  it("escapes an identifier instead of letting it change the path", async () => {
    const fetch = stubFetch(
      jsonResponse({ deleted: true, readiness_changed: [] }),
    );

    await api.deleteEdge("e_1/../../admin").catch(() => undefined);

    const { url } = firstCall(fetch);
    expect(url).toBe("/api/engine/edges/e_1%2F..%2F..%2Fadmin");
  });
});

describe("what the caller can catch", () => {
  it("carries the engine's code, message and details through unchanged", async () => {
    stubFetch(
      jsonResponse(
        {
          error: {
            code: "PROFILE_IN_USE",
            message: "Two lanes run as this profile.",
            details: { lanes: ["review", "running"] },
          },
        },
        409,
      ),
    );

    const failure = api.listProviderProfiles();
    await expect(failure).rejects.toBeInstanceOf(ApiError);
    await failure.catch((error: unknown) => {
      expect(error).toBeInstanceOf(ApiError);
      const apiError = error as ApiError;
      expect(apiError.status).toBe(409);
      expect(apiError.code).toBe("PROFILE_IN_USE");
      expect(apiError.message).toBe("Two lanes run as this profile.");
      expect(apiError.details).toEqual({ lanes: ["review", "running"] });
    });
  });

  it("falls back when the failure carries no structured error", async () => {
    stubFetch(new Response("not json", { status: 500 }));

    await expect(api.listBoards()).rejects.toMatchObject({
      status: 500,
      code: "REQUEST_FAILED",
      message: "The request failed.",
      details: null,
    });
  });

  it("refuses an answer that is not the shape the screen reads", async () => {
    // A 200 whose body does not match the schema is the failure mode that renders
    // `undefined` while every check stays green, so it becomes an error instead.
    stubFetch(jsonResponse({ boards_value: [] }));

    await expect(api.listBoards()).rejects.toMatchObject({
      status: 502,
      code: "MALFORMED_RESPONSE",
    });
    await api.listBoards().catch((error: unknown) => {
      const details = (error as ApiError).details as {
        issues: { path: string; message: string }[];
      };
      expect(details.issues.length).toBeGreaterThan(0);
      expect(details.issues[0]).toHaveProperty("path");
    });
  });
});
