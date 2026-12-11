import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 1_000_000;
/**
 * An ask carries screenshots, up to four of them at six megabytes, base64 — the
 * same bound the engine's ask route uses. Every other route keeps the small limit.
 */
const ASK_PATH = /^\/api\/nodes\/[^/]+\/questions$/;
const ASK_BODY_BYTES = Math.ceil((4 * 6 * 1024 * 1024 * 4) / 3) + 65_536;

function bodyLimitFor(path: readonly string[], method: string): number {
  return method === "POST" && ASK_PATH.test(`/api/${path.join("/")}`)
    ? ASK_BODY_BYTES
    : MAX_BODY_BYTES;
}
const LOOPBACK_HOSTNAMES = new Set(["127.0.0.1", "localhost", "::1"]);
const LOOPBACK_HOST_PATTERN =
  /^(127\.0\.0\.1|localhost|\[::1\])(?::([0-9]{1,5}))?$/i;
const DEFAULT_ALLOWED_ORIGINS = new Set([
  "http://127.0.0.1:4318",
  "http://localhost:4318",
  "http://[::1]:4318",
]);

function errorResponse(
  status: number,
  code: string,
  message: string,
): NextResponse {
  return NextResponse.json(
    { error: { code, message, details: {} } },
    { status },
  );
}

function isAllowedHost(request: Request): boolean {
  const host = request.headers.get("host");
  if (host === null) return false;

  const match = LOOPBACK_HOST_PATTERN.exec(host);
  if (match === null) return false;

  const port = match[2];
  return port === undefined || (Number(port) >= 1 && Number(port) <= 65_535);
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    const hostname = parsed.hostname.startsWith("[")
      ? parsed.hostname.slice(1, -1)
      : parsed.hostname;
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") &&
      LOOPBACK_HOSTNAMES.has(hostname) &&
      parsed.origin === origin
    );
  } catch {
    return false;
  }
}

function isAllowedOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;

  const configured = process.env.LOCAL_ORIGIN;
  // The desktop shell serves this app on a free port, so the page's own Origin is
  // `http://127.0.0.1:<that port>`. Matching it against the Host this request
  // arrived on keeps the check exact without naming a port at build time; the Host
  // guard above has already refused anything that is not loopback.
  const host = request.headers.get("host");
  const allowed =
    configured !== undefined && configured.length > 0
      ? origin === configured
      : DEFAULT_ALLOWED_ORIGINS.has(origin) ||
        (host !== null && origin === `http://${host}`);
  return allowed && isLoopbackOrigin(origin);
}

type BodyReadResult =
  { ok: true; body: string } | { ok: false; response: NextResponse };

async function readBoundedBody(
  request: Request,
  limit: number,
): Promise<BodyReadResult> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    if (!/^[0-9]+$/.test(contentLength)) {
      return {
        ok: false,
        response: errorResponse(
          400,
          "INVALID_CONTENT_LENGTH",
          "Content-Length is invalid.",
        ),
      };
    }

    const declaredBytes = Number(contentLength);
    if (!Number.isSafeInteger(declaredBytes) || declaredBytes > limit) {
      return {
        ok: false,
        response: errorResponse(
          413,
          "PAYLOAD_TOO_LARGE",
          "Request body is too large.",
        ),
      };
    }
  }

  if (request.body === null) return { ok: true, body: "" };

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      bytes += value.byteLength;
      if (bytes > limit) {
        await reader.cancel().catch(() => undefined);
        return {
          ok: false,
          response: errorResponse(
            413,
            "PAYLOAD_TOO_LARGE",
            "Request body is too large.",
          ),
        };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  return { ok: true, body: Buffer.concat(chunks, bytes).toString("utf8") };
}

async function proxy(
  request: Request,
  path: readonly string[],
): Promise<Response> {
  if (!isAllowedHost(request)) {
    return errorResponse(403, "HOST_REJECTED", "Host is not allowed.");
  }

  if (!isAllowedOrigin(request)) {
    return errorResponse(403, "ORIGIN_REJECTED", "Origin is not allowed.");
  }

  // A token is optional now: the engine runs ungated for a single local user, and
  // requiring one here made the app unusable with a message about a variable nobody
  // set. When one is configured it is still forwarded, so the boundary stays intact.
  const configuredToken = process.env.LOCAL_TOKEN;
  const token =
    configuredToken === undefined || configuredToken.length === 0
      ? null
      : configuredToken;

  const engineOrigin = process.env.WORK_GRAPH_ENGINE_URL;
  if (engineOrigin === undefined || engineOrigin.length === 0) {
    return errorResponse(
      503,
      "ENGINE_URL_MISSING",
      "WORK_GRAPH_ENGINE_URL is not configured.",
    );
  }

  let engineUrl: URL;
  try {
    engineUrl = new URL(engineOrigin);
  } catch {
    return errorResponse(
      503,
      "ENGINE_URL_INVALID",
      "WORK_GRAPH_ENGINE_URL is invalid.",
    );
  }
  if (
    engineUrl.origin !== engineOrigin ||
    !isLoopbackOrigin(engineUrl.origin)
  ) {
    return errorResponse(
      503,
      "ENGINE_URL_INVALID",
      "WORK_GRAPH_ENGINE_URL must be a loopback origin.",
    );
  }

  const method = request.method.toUpperCase();
  if (!["GET", "POST", "PATCH", "DELETE"].includes(method)) {
    return errorResponse(405, "METHOD_NOT_ALLOWED", "Method is not allowed.");
  }

  let body: string | undefined;
  if (method !== "GET" && method !== "DELETE") {
    const result = await readBoundedBody(request, bodyLimitFor(path, method));
    if (!result.ok) return result.response;
    body = result.body;
  }

  const isStream = method === "GET" && path.join("/") === "events";
  const target = new URL(
    `/api/${path.map(encodeURIComponent).join("/")}`,
    engineUrl,
  );
  // The engine needs board_id and after from the query string; rebuilding the
  // URL from path segments alone would strip them and fail validation.
  target.search = new URL(request.url).search;
  const headers = new Headers({
    accept: isStream ? "text/event-stream" : "application/json",
  });
  if (token !== null) headers.set("authorization", `Bearer ${token}`);
  if (body !== undefined) headers.set("content-type", "application/json");
  const cursor = request.headers.get("last-event-id");
  if (cursor !== null) headers.set("last-event-id", cursor);

  try {
    return await fetch(target, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      cache: "no-store",
      // A stream outlives any request timeout; it ends when the client goes.
      signal: isStream ? request.signal : AbortSignal.timeout(15_000),
    });
  } catch {
    return errorResponse(
      502,
      "ENGINE_UNAVAILABLE",
      "The local engine is unavailable.",
    );
  }
}

export async function GET(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  return proxy(request, path);
}

export async function POST(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  return proxy(request, path);
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  return proxy(request, path);
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const { path } = await context.params;
  return proxy(request, path);
}
