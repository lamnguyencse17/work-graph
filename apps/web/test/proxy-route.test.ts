import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  DELETE,
  GET,
  PATCH,
  POST,
} from "../src/app/api/engine/[...path]/route";

const TOKEN = "unit-test-engine-token";
const ENGINE_URL = "http://127.0.0.1:4317";
const ALLOWED_ORIGIN = "http://127.0.0.1:4318";
const ALLOWED_HOST = "127.0.0.1:4318";
const MAX_BODY_BYTES = 1_000_000;

const fetchMock = vi.fn<typeof fetch>();
const context = { params: Promise.resolve({ path: ["boards"] }) };

function makeRequest(
  init: RequestInit = {},
  url = "http://127.0.0.1:4318/api/engine/boards",
): Request {
  const headers = new Headers(init.headers);
  if (!headers.has("host")) headers.set("host", ALLOWED_HOST);
  return new Request(url, { ...init, headers });
}

async function expectError(
  response: Response,
  status: number,
  code: string,
): Promise<void> {
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({
    error: { code, message: expect.any(String), details: {} },
  });
}

function trackedBody(chunks: readonly Uint8Array[], contentLength?: string) {
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[pulls];
      pulls += 1;
      if (chunk === undefined) {
        controller.close();
      } else {
        controller.enqueue(chunk);
      }
    },
    cancel() {
      cancelled = true;
    },
  });
  const headers = new Headers({ host: ALLOWED_HOST });
  if (contentLength !== undefined) {
    headers.set("content-length", contentLength);
  }
  const request = new Request("http://127.0.0.1:4318/api/engine/boards", {
    method: "POST",
    headers,
    body,
    duplex: "half",
  } as RequestInit);
  return {
    request,
    get pulls() {
      return pulls;
    },
    get cancelled() {
      return cancelled;
    },
  };
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(
    new Response(JSON.stringify({ boards: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
  );
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("LOCAL_TOKEN", TOKEN);
  vi.stubEnv("WORK_GRAPH_ENGINE_URL", ENGINE_URL);
  vi.stubEnv("LOCAL_ORIGIN", ALLOWED_ORIGIN);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("engine proxy request boundary", () => {
  it.each([
    "https://evil.example",
    "http://127.0.0.1:4318.evil.example",
    "http://127.0.0.1:9999",
    "null",
  ])("rejects hostile Origin %s without calling the engine", async (origin) => {
    const response = await POST(
      makeRequest({
        method: "POST",
        headers: { origin },
        body: "{}",
      }),
      context,
    );

    await expectError(response, 403, "ORIGIN_REJECTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows requests without an Origin header", async () => {
    const response = await GET(makeRequest(), context);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows the configured loopback Origin", async () => {
    const response = await POST(
      makeRequest({
        method: "POST",
        headers: { origin: ALLOWED_ORIGIN },
        body: "{}",
      }),
      context,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("allows the page's own Origin when the port is not the default", async () => {
    // The desktop shell gives the web app a free port, so the page's Origin is
    // `http://127.0.0.1:<that port>` and matches no fixed default.
    vi.stubEnv("LOCAL_ORIGIN", undefined);
    const URL_ = "http://127.0.0.1:50877/api/engine/boards";
    const host = "127.0.0.1:50877";

    const response = await POST(
      makeRequest(
        {
          method: "POST",
          headers: { host, origin: "http://127.0.0.1:50877" },
          body: "{}",
        },
        URL_,
      ),
      context,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects an Origin that differs from the Host it arrived on", async () => {
    vi.stubEnv("LOCAL_ORIGIN", undefined);

    const response = await POST(
      makeRequest({
        method: "POST",
        headers: { host: "127.0.0.1:50877", origin: "http://127.0.0.1:50878" },
        body: "{}",
      }),
      context,
    );

    await expectError(response, 403, "ORIGIN_REJECTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("does not derive the allowed Origin from a hostile request URL", async () => {
    vi.stubEnv("LOCAL_ORIGIN", undefined);

    const response = await POST(
      makeRequest(
        {
          method: "POST",
          headers: {
            host: ALLOWED_HOST,
            origin: "https://evil.example",
          },
          body: "{}",
        },
        "https://evil.example/api/engine/boards",
      ),
      context,
    );

    await expectError(response, 403, "ORIGIN_REJECTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a non-loopback configured Origin", async () => {
    vi.stubEnv("LOCAL_ORIGIN", "https://evil.example");

    const response = await POST(
      makeRequest({
        method: "POST",
        headers: { origin: "https://evil.example" },
        body: "{}",
      }),
      context,
    );

    await expectError(response, 403, "ORIGIN_REJECTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    "evil.example:4318",
    "127.0.0.1.nip.io:4318",
    "localhost.evil.example:4318",
    "2130706433:4318",
    "127.1:4318",
    "0x7f000001:4318",
    "[::ffff:127.0.0.1]:4318",
    "127.0.0.1:4318@evil.example",
    "127.0.0.1:4318, evil.example",
    "127.0.0.1:99999",
  ])("rejects non-allowlisted Host %s", async (host) => {
    const response = await GET(makeRequest({ headers: { host } }), context);

    await expectError(response, 403, "HOST_REJECTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a missing Host header", async () => {
    const request = makeRequest();
    request.headers.delete("host");

    const response = await GET(request, context);

    await expectError(response, 403, "HOST_REJECTED");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(["127.0.0.1:4318", "localhost:4318", "[::1]:4318"])(
    "allows fixed loopback Host %s",
    async (host) => {
      const response = await GET(
        makeRequest({ headers: { host } }, `http://${host}/api/engine/boards`),
        context,
      );

      expect(response.status).toBe(200);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["GET", GET, undefined],
    ["POST", POST, "{}"],
    ["PATCH", PATCH, "{}"],
    ["DELETE", DELETE, undefined],
  ] as const)("preserves %s proxy behavior", async (method, handler, body) => {
    const pathContext = {
      params: Promise.resolve({ path: ["boards", "board /?", "nodes"] }),
    };
    const response = await handler(
      makeRequest({
        method,
        headers: {
          authorization: "Bearer incoming-credential",
          cookie: "session=incoming-session",
          "x-forwarded-host": "evil.example",
        },
        ...(body === undefined ? {} : { body }),
      }),
      pathContext,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [target, init] = fetchMock.mock.calls[0]!;
    expect((target as URL).href).toBe(
      `${ENGINE_URL}/api/boards/board%20%2F%3F/nodes`,
    );
    expect(init?.method).toBe(method);
    expect(init?.cache).toBe("no-store");
    expect(init?.body).toBe(body);
    const headers = new Headers(init?.headers);
    expect(headers.get("authorization")).toBe(`Bearer ${TOKEN}`);
    expect(headers.get("accept")).toBe("application/json");
    expect(headers.get("content-type")).toBe(
      body === undefined ? null : "application/json",
    );
    expect(headers.has("cookie")).toBe(false);
    expect(headers.has("x-forwarded-host")).toBe(false);
    expect(JSON.stringify(init)).not.toContain("incoming-credential");
    expect(await response.text()).not.toContain(TOKEN);
  });

  it("rejects unsupported methods without calling the engine", async () => {
    const response = await POST(
      makeRequest({ method: "PUT", body: "{}" }),
      context,
    );

    await expectError(response, 405, "METHOD_NOT_ALLOWED");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe("engine proxy configuration and upstream failures", () => {
  it.each([undefined, ""])(
    "forwards without credentials when LOCAL_TOKEN is %s",
    async (token) => {
      // The engine no longer requires a token, so the proxy must not turn a missing
      // one into a 503 that reads as a broken installation.
      vi.stubEnv("LOCAL_TOKEN", token);

      await GET(makeRequest(), context);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const headers = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
      expect(headers.has("authorization")).toBe(false);
    },
  );

  it("still forwards the token when one is configured", async () => {
    vi.stubEnv("LOCAL_TOKEN", "local-secret");

    await GET(makeRequest(), context);

    const headers = fetchMock.mock.calls[0]?.[1]?.headers as Headers;
    expect(headers.get("authorization")).toBe("Bearer local-secret");
  });

  it.each([undefined, ""])(
    "fails closed when WORK_GRAPH_ENGINE_URL is %s",
    async (engineUrl) => {
      vi.stubEnv("WORK_GRAPH_ENGINE_URL", engineUrl);

      const response = await GET(makeRequest(), context);

      await expectError(response, 503, "ENGINE_URL_MISSING");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each(["https://evil.example", "http://127.0.0.1:4317/path", "not a url"])(
    "rejects a non-loopback or malformed engine URL %s",
    async (engineUrl) => {
      vi.stubEnv("WORK_GRAPH_ENGINE_URL", engineUrl);

      const response = await GET(makeRequest(), context);

      await expectError(response, 503, "ENGINE_URL_INVALID");
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("passes through upstream HTTP errors unchanged", async () => {
    const upstream = new Response(
      JSON.stringify({
        error: { code: "BOARD_NOT_FOUND", message: "Board was not found." },
      }),
      {
        status: 404,
        headers: { "content-type": "application/json", "x-engine": "test" },
      },
    );
    fetchMock.mockResolvedValue(upstream);

    const response = await GET(makeRequest(), context);

    expect(response).toBe(upstream);
    expect(response.status).toBe(404);
    expect(response.headers.get("x-engine")).toBe("test");
    expect(await response.json()).toEqual({
      error: { code: "BOARD_NOT_FOUND", message: "Board was not found." },
    });
  });

  it("returns a sanitized 502 when the engine is unavailable", async () => {
    fetchMock.mockRejectedValue(
      new Error(`connection refused while using ${TOKEN}`),
    );

    const response = await GET(makeRequest(), context);
    const text = await response.text();

    expect(response.status).toBe(502);
    expect(JSON.parse(text)).toEqual({
      error: {
        code: "ENGINE_UNAVAILABLE",
        message: "The local engine is unavailable.",
        details: {},
      },
    });
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain("connection refused");
  });
});

describe("engine proxy body limit", () => {
  it("rejects an oversized Content-Length before reading the body", async () => {
    const tracked = trackedBody(
      [new TextEncoder().encode("{}")],
      String(MAX_BODY_BYTES + 1),
    );
    const readSpy = vi.spyOn(tracked.request.body!, "getReader");
    const textSpy = vi.spyOn(tracked.request, "text");

    const response = await POST(tracked.request, context);

    await expectError(response, 413, "PAYLOAD_TOO_LARGE");
    expect(readSpy).not.toHaveBeenCalled();
    expect(textSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([undefined, "10"])(
    "rejects a streaming body over the cap with Content-Length %s",
    async (contentLength) => {
      const tracked = trackedBody(
        [
          new Uint8Array(600_000).fill(97),
          new Uint8Array(MAX_BODY_BYTES - 600_000 + 1).fill(98),
          new Uint8Array(100).fill(99),
          new Uint8Array(100).fill(100),
        ],
        contentLength,
      );

      const response = await POST(tracked.request, context);

      await expectError(response, 413, "PAYLOAD_TOO_LARGE");
      expect(tracked.cancelled).toBe(true);
      expect(tracked.pulls).toBeLessThan(4);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("lets an ask carry a screenshot larger than the small JSON cap", async () => {
    // The ask is the one route whose body is a picture, not a few fields: a two
    // megabyte screenshot is an ordinary phone screenshot, and refusing it here
    // would refuse the ask before the engine could name the four-image bound.
    const image = new Uint8Array(2_000_000).fill(65);
    const tracked = trackedBody([image], String(image.byteLength));

    const response = await POST(tracked.request, {
      params: Promise.resolve({ path: ["nodes", "n_1", "questions"] }),
    });

    expect(response.status).not.toBe(413);
    expect(fetchMock).toHaveBeenCalled();
  });

  it("forwards a body exactly at the byte cap", async () => {
    const overhead = Buffer.byteLength('{"value":""}');
    const body = JSON.stringify({
      value: "é".repeat((MAX_BODY_BYTES - overhead) / 2),
    });
    expect(Buffer.byteLength(body, "utf8")).toBe(MAX_BODY_BYTES);

    const response = await POST(makeRequest({ method: "POST", body }), context);

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]![1]?.body).toBe(body);
  });

  it("rejects a malformed Content-Length before reading the body", async () => {
    const tracked = trackedBody(
      [new TextEncoder().encode("{}")],
      "not-a-number",
    );
    const readSpy = vi.spyOn(tracked.request.body!, "getReader");

    const response = await POST(tracked.request, context);

    await expectError(response, 400, "INVALID_CONTENT_LENGTH");
    expect(readSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards the event stream query string and cursor to the engine", async () => {
    const response = await GET(
      makeRequest(
        { headers: { "last-event-id": "42" } },
        "http://127.0.0.1:4318/api/engine/events?board_id=b_1&after=7",
      ),
      { params: Promise.resolve({ path: ["events"] }) },
    );

    expect(response.status).toBe(200);
    const [target, init] = fetchMock.mock.calls[0]!;
    const forwarded = new URL(
      target instanceof Request ? target.url : String(target),
    );
    expect(forwarded.pathname).toBe("/api/events");
    expect(forwarded.search).toBe("?board_id=b_1&after=7");
    const headers = new Headers(init?.headers);
    expect(headers.get("last-event-id")).toBe("42");
    expect(headers.get("accept")).toBe("text/event-stream");
  });
});
