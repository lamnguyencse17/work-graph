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
 */

export interface BrowserRouteDeps {
  /** The CDP endpoint of the agent's browser, or null when it is not configured. */
  readonly cdpUrl: string | null;
  /** Injected by tests; the default asks the CDP endpoint for a tab. */
  readonly openPage?: (cdpUrl: string, pageUrl: string) => Promise<boolean>;
}

/**
 * Where the agent's browser listens on this machine. A person's own browser
 * profile, driven over CDP: what a person does there is what the next
 * run reads, so this default is the whole reason the hand-off works.
 */
export const DEFAULT_BROWSER_CDP_URL = "http://127.0.0.1:9222";

const openDeviceSchema = z
  .object({ url: z.string().min(1).max(2_048) })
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
    if (deps.cdpUrl === null) {
      throw new HttpError(
        409,
        "BROWSER_UNAVAILABLE",
        "This engine was not started with a browser endpoint, so it cannot open a page.",
      );
    }
    const opener = deps.openPage ?? openPageTab;
    const opened = await opener(deps.cdpUrl, url.toString());
    if (!opened) {
      throw new HttpError(
        409,
        "BROWSER_UNAVAILABLE",
        `The browser the agent uses did not answer at ${deps.cdpUrl}. Start it and try again.`,
        { cdp_url: deps.cdpUrl },
      );
    }
    return { opened: true, url: url.toString() };
  });
}
