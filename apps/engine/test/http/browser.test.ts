import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  openPageTab,
  registerBrowserRoutes,
} from "../../src/http/routes/browser";
import { installErrorHandler } from "../../src/http/errors";

const openPage = vi.fn(async () => true);

function build(cdpUrl: string | null = "http://127.0.0.1:9222") {
  const app = Fastify();
  installErrorHandler(app);
  registerBrowserRoutes(app, { cdpUrl, openPage });
  return app;
}

afterEach(() => {
  openPage.mockClear();
});

describe("POST /api/browser/open", () => {
  it("opens the sign-in page in the browser the run drives", async () => {
    const app = build();
    const response = await app.inject({
      method: "POST",
      url: "/api/browser/open",
      payload: { url: "https://app.example.com/signin?next=%2Freports" },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      opened: true,
      url: "https://app.example.com/signin?next=%2Freports",
    });
    expect(openPage).toHaveBeenCalledWith(
      "http://127.0.0.1:9222",
      "https://app.example.com/signin?next=%2Freports",
    );
    await app.close();
  });

  it("refuses an address that is not http or https", async () => {
    const app = build();
    const response = await app.inject({
      method: "POST",
      url: "/api/browser/open",
      payload: { url: "file:///Users/someone/.ssh/id_rsa" },
    });

    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe("VALIDATION_ERROR");
    expect(openPage).not.toHaveBeenCalled();
    await app.close();
  });

  it("refuses an address that carries credentials", async () => {
    const app = build();
    const response = await app.inject({
      method: "POST",
      url: "/api/browser/open",
      payload: { url: "https://user:secret@app.example.com/" },
    });

    expect(response.statusCode).toBe(400);
    expect(openPage).not.toHaveBeenCalled();
    await app.close();
  });

  it("says the browser is unavailable when the endpoint does not answer", async () => {
    const app = build("http://127.0.0.1:65535");
    openPage.mockResolvedValueOnce(false);
    const response = await app.inject({
      method: "POST",
      url: "/api/browser/open",
      payload: { url: "https://app.example.com/login" },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({
      code: "BROWSER_UNAVAILABLE",
      details: { cdp_url: "http://127.0.0.1:65535" },
    });
    await app.close();
  });

  it("says no page can be opened when the engine has no endpoint", async () => {
    const app = build(null);
    const response = await app.inject({
      method: "POST",
      url: "/api/browser/open",
      payload: { url: "https://app.example.com/login" },
    });

    expect(response.statusCode).toBe(409);
    expect(response.json().error.code).toBe("BROWSER_UNAVAILABLE");
    expect(openPage).not.toHaveBeenCalled();
    await app.close();
  });
});

describe("openPageTab", () => {
  it("asks a CDP endpoint for a tab and reports its answer", async () => {
    // A stand-in for Chrome's HTTP endpoint: the shape that matters is that the
    // page address arrives as a query parameter of the endpoint itself.
    const server = Fastify();
    const seen: { method: string; url: string }[] = [];
    server.all("/json/new", async (request) => {
      seen.push({ method: request.method, url: request.url });
      return { id: "tab-1" };
    });
    await server.listen({ host: "127.0.0.1", port: 0 });
    const address = server.server.address();
    const port =
      typeof address === "object" && address !== null ? address.port : 0;

    const opened = await openPageTab(
      `http://127.0.0.1:${port}`,
      "https://app.example.com/login?a=1",
    );

    expect(opened).toBe(true);
    expect(seen[0]?.method).toBe("PUT");
    expect(seen[0]?.url).toBe(
      "/json/new?https%3A%2F%2Fapp.example.com%2Flogin%3Fa%3D1",
    );
    await server.close();
  });

  it("reports false when nothing answers at the endpoint", async () => {
    expect(await openPageTab("http://127.0.0.1:65535", "https://x.test/")).toBe(
      false,
    );
  });
});
