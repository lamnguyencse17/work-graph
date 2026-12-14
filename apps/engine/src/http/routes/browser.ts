import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { HttpError, validationError } from "../errors";

/**
 * Opening a page in the browser the agent itself drives.
 *
 * A step only a person can take cannot be done by a run, so the card hands it to
 * the person. The page has to open in the profile the next run will use, or what
 * they do there is invisible to the agent — which is why this is a route rather
 * than a plain link in the UI: it asks the agent's own browser, over its CDP
 * endpoint, for a new tab.
 *
 * A browser-enabled *run* is a different case, and the reason this file also
 * owns allocation: two runs driving one browser at one port share a profile,
 * steal each other's tabs and answer each other's confirmations. A run that
 * enables a browser therefore gets its own port and its own profile directory,
 * allocated for the run's lifetime and released with it, instead of the fixed
 * `127.0.0.1:9222` an operator hand-off uses.
 */

export interface BrowserRouteDeps {
  /** The CDP endpoint of the agent's browser, or null when it is not configured. */
  readonly cdpUrl: string | null;
  /** Injected by tests; the default asks the CDP endpoint for a tab. */
  readonly openPage?: (cdpUrl: string, pageUrl: string) => Promise<boolean>;
  /** Per-run browser endpoints, when this process allocates them. */
  readonly sessions?: BrowserSessionAllocator;
}

/**
 * Where the agent's browser listens on this machine. A person's own browser
 * profile, driven over CDP: what a person does there is what the next run
 * reads, so this default is the whole reason the hand-off works.
 */
export const DEFAULT_BROWSER_CDP_URL = "http://127.0.0.1:9222";

const openDeviceSchema = z
  .object({
    url: z.string().min(1).max(2_048),
    /** The run this page belongs to; omitted for an operator hand-off. */
    run_id: z.number().int().positive().optional(),
  })
  .strict();

const WITHOUT_CREDENTIALS = /^https?:\/\//i;

/**
 * Ask Chrome for a new tab. A current Chrome answers `PUT /json/new?<url>` and a
 * Chromium older than 111 answers `GET`; both are tried before reporting the
 * browser unreachable. Only the CDP base is fetched — the page URL travels as a
 * query parameter and is never requested by the engine.
 */
export async function openPageTab(
  cdpUrl: string,
  pageUrl: string,
): Promise<boolean> {
  const endpoint = `${cdpUrl.replace(/\/+$/, "")}/json/new?${encodeURIComponent(pageUrl)}`;
  for (const method of ["PUT", "GET"] as const) {
    try {
      const response = await fetch(endpoint, {
        method,
        signal: AbortSignal.timeout(5_000),
      });
      if (response.ok) return true;
      if (response.status !== 405 && response.status !== 501) return false;
    } catch {
      return false;
    }
  }
  return false;
}

/** One run's browser: a port nothing else on this machine is using, and its own profile. */
export interface RunBrowserSession {
  readonly run_id: number;
  readonly cdp_url: string;
  readonly profile_dir: string;
}

/** An ephemeral port, released as soon as it is chosen. */
export function allocateEphemeralPort(): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const server = createServer();
    server.once("error", rejectPort);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        server.close();
        rejectPort(new Error("no port was assigned"));
        return;
      }
      const { port } = address;
      // The socket is closed before the caller launches a browser on it: a port
      // held open by this process could not be bound by the browser. The window
      // is small and the alternative — a fixed port — collides by construction.
      server.close(() => resolvePort(port));
    });
  });
}

/**
 * The browser each browser-enabled run drives.
 *
 * A session is allocated once per run and reused for that run, so a second page
 * opened for the same card lands in the same profile. The profile directory is
 * created private (`0o700`) under a root this process owns, and `release`
 * removes it: a run's cookies and local storage are that run's, not the next
 * one's.
 */
export class BrowserSessionAllocator {
  private readonly sessions = new Map<number, RunBrowserSession>();

  constructor(
    /** Where a run's profile directory is created. */
    private readonly root: string = join(tmpdir(), "work-graph-browser"),
    private readonly allocatePort: () => Promise<number> = allocateEphemeralPort,
  ) {}

  list(): readonly RunBrowserSession[] {
    return [...this.sessions.values()];
  }

  get(runId: number): RunBrowserSession | null {
    return this.sessions.get(runId) ?? null;
  }

  async forRun(runId: number): Promise<RunBrowserSession> {
    const existing = this.sessions.get(runId);
    if (existing !== undefined) return existing;
    const port = await this.allocatePort();
    // Scoped by run id so a person reading the directory knows whose browser it
    // was, and created fresh so no earlier run's state is inherited.
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const profileDir = mkdtempSync(join(this.root, `run-${runId}-`));
    const session: RunBrowserSession = {
      run_id: runId,
      cdp_url: `http://127.0.0.1:${port}`,
      profile_dir: profileDir,
    };
    this.sessions.set(runId, session);
    return session;
  }

  /** Ends a run's browser session and removes what it left on disk. */
  release(runId: number): boolean {
    const session = this.sessions.get(runId);
    if (session === undefined) return false;
    this.sessions.delete(runId);
    rmSync(session.profile_dir, { recursive: true, force: true });
    return true;
  }
}

export function registerBrowserRoutes(
  app: FastifyInstance,
  deps: BrowserRouteDeps,
): void {
  app.post("/api/browser/open", async (request) => {
    const parsed = openDeviceSchema.safeParse(request.body);
    if (!parsed.success) {
      throw validationError(
        "Request validation failed.",
        parsed.error.issues.map((issue) => ({
          path: issue.path.map((segment) =>
            typeof segment === "number" ? segment : String(segment),
          ),
          message: issue.message,
        })),
      );
    }
    const raw = parsed.data.url.trim();
    // The value came from a model's answer, so it is treated as untrusted: a
    // scheme that is not http(s), or an address carrying a username and
    // password, is refused rather than opened with someone's session behind it.
    if (!WITHOUT_CREDENTIALS.test(raw)) {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "The page must be an http or https address.",
      );
    }
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "The page must be an http or https address.",
      );
    }
    if (url.username !== "" || url.password !== "") {
      throw new HttpError(
        400,
        "VALIDATION_ERROR",
        "The page must not carry a username or password.",
      );
    }
    // A run's page opens in that run's own browser; a hand-off opens the shared
    // one the operator is signed into.
    const session: RunBrowserSession | null =
      parsed.data.run_id === undefined || deps.sessions === undefined
        ? null
        : await deps.sessions.forRun(parsed.data.run_id);
    const cdpUrl = session?.cdp_url ?? deps.cdpUrl;
    if (cdpUrl === null) {
      throw new HttpError(
        409,
        "BROWSER_UNAVAILABLE",
        parsed.data.run_id === undefined
          ? "This engine was not started with a browser endpoint, so it cannot open a page."
          : "This engine does not allocate a browser for a run, so it cannot open this page.",
      );
    }
    const opener = deps.openPage ?? openPageTab;
    const opened = await opener(cdpUrl, url.toString());
    if (!opened) {
      throw new HttpError(
        409,
        "BROWSER_UNAVAILABLE",
        `The browser the agent uses did not answer at ${cdpUrl}. Start it and try again.`,
        { cdp_url: cdpUrl },
      );
    }
    // A hand-off answers exactly what it always has; a run's page also names
    // the endpoint and profile it opened in, because that is which browser the
    // next run of that card will read.
    return {
      opened: true,
      url: url.toString(),
      ...(session === null
        ? {}
        : { cdp_url: cdpUrl, profile_dir: session.profile_dir }),
    };
  });
}
