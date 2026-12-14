import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BrowserSessionAllocator,
  allocateEphemeralPort,
  openPageTab,
  registerBrowserRoutes,
} from "../../src/http/routes/browser";
import { installErrorHandler } from "../../src/http/errors";

const openPage = vi.fn(async () => true);

function build(
  cdpUrl: string | null = "http://127.0.0.1:9222",
  sessions?: BrowserSessionAllocator,
) {
  const app = Fastify();
  installErrorHandler(app);
  registerBrowserRoutes(app, {
    cdpUrl,
    openPage,
    ...(sessions === undefined ? {} : { sessions }),
  });
  return app;
}

/** A browser session whose port is fixed, so a case reads it as written. */
function allocatorAt(root: string, ports: readonly number[]) {
  let index = 0;
  return new BrowserSessionAllocator(root, async () => {
    const port = ports[index] ?? ports[ports.length - 1] ?? 0;
    index += 1;
    return port;
  });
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

describe("a browser-enabled run", () => {
  const roots: string[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) {
      rmSync(root, { recursive: true, force: true });
    }
  });

  function allocated() {
    const root = mkdtempSync(join(tmpdir(), "wg-browser-"));
    roots.push(root);
    return {
      root,
      sessions: allocatorAt(join(root, "profiles"), [51001, 51002]),
    };
  }

  it("opens the page in the run's own browser, not the operator's", async () => {
    const { sessions } = allocated();
    const app = build("http://127.0.0.1:9222", sessions);

    const response = await app.inject({
      method: "POST",
      url: "/api/browser/open",
      payload: { url: "https://app.example.com/reports", run_id: 7 },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      opened: true,
      cdp_url: "http://127.0.0.1:51001",
    });
    expect(openPage).toHaveBeenCalledWith(
      "http://127.0.0.1:51001",
      "https://app.example.com/reports",
    );
    // The operator's shared endpoint was not touched.
    expect(openPage).not.toHaveBeenCalledWith(
      "http://127.0.0.1:9222",
      expect.anything(),
    );
    await app.close();
  });

  it("gives two runs different ports and different profiles", async () => {
    const { sessions } = allocated();
    const first = await sessions.forRun(1);
    const second = await sessions.forRun(2);

    expect(first.cdp_url).not.toBe(second.cdp_url);
    expect(first.profile_dir).not.toBe(second.profile_dir);
    expect(existsSync(first.profile_dir)).toBe(true);
    expect(existsSync(second.profile_dir)).toBe(true);
  });

  it("reuses the session a run already has", async () => {
    const { sessions } = allocated();
    const first = await sessions.forRun(3);
    const again = await sessions.forRun(3);

    expect(again).toEqual(first);
    expect(sessions.list()).toHaveLength(1);
  });

  it("removes the profile when the run's session is released", async () => {
    const { sessions } = allocated();
    const session = await sessions.forRun(4);

    expect(sessions.release(4)).toBe(true);
    expect(existsSync(session.profile_dir)).toBe(false);
    expect(sessions.get(4)).toBeNull();
    // Releasing twice is not an error, it is a fact about a finished run.
    expect(sessions.release(4)).toBe(false);
  });

  it("hands out a port nothing is listening on", async () => {
    const port = await allocateEphemeralPort();
    expect(port).toBeGreaterThan(0);
    expect(port).not.toBe(9222);
  });
});
