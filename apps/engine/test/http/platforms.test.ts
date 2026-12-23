import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { FastifyInstance } from "fastify";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  closeDatabase,
  openDatabase,
  type DatabaseHandle,
} from "../../src/db/client";
import { buildServer } from "../../src/http/server";
import type { PlatformDetectionOptions } from "../../src/providers/detection";
import { writeFakeBinary } from "../support/fake-binary";

const PROFILE_LIST = ` Profile          Model                        Gateway
 ───────────────    ───────────────────────────    ───────────
 ◆default         deepseek-v4.1-flash:1017     running
`;

let home: string;
/** Where the fixture CLI landed: a script on POSIX, a batch shim on Windows. */
let hermesBinary: string;
let database: DatabaseHandle;
let app: FastifyInstance;

function write(path: string, content: string): void {
  const target = join(home, path);
  mkdirSync(join(target, ".."), { recursive: true });
  writeFileSync(target, content);
}

/** Writes a stand-in CLI into the fixture home and returns the path to spawn. */
function writeCli(path: string, source: string): string {
  const target = join(home, path);
  mkdirSync(dirname(target), { recursive: true });
  return writeFakeBinary({
    directory: dirname(target),
    name: basename(target),
    source,
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wg-platforms-"));
  // A fake CLI under the directory the lookup already knows, so the configured
  // source is exercised without this machine's install.
  hermesBinary = writeCli(
    ".local/bin/hermes",
    `#!/usr/bin/env node
process.stdout.write(${JSON.stringify(PROFILE_LIST)});
`,
  );
  write(".hermes/config.yaml", "model:\n  default: configured-default\n");
  write(
    ".hermes/cache/endpoint_model_metadata.json",
    JSON.stringify({
      "https://example.invalid/v1 [sha256:abcd]": {
        at: 1796184729,
        models: {
          "endpoint-model": { name: "endpoint-model" },
        },
      },
    }),
  );
  write(
    ".hermes/cache/model_catalog.json",
    JSON.stringify({
      providers: { example: { models: [{ id: "catalog-model" }] } },
    }),
  );

  database = openDatabase(join(home, "work-graph.sqlite"));
});

afterEach(async () => {
  await app?.close();
  closeDatabase(database);
  rmSync(home, { recursive: true, force: true });
});

function detection(
  overrides: PlatformDetectionOptions = {},
): PlatformDetectionOptions {
  return {
    enabled: ["hermes"],
    homeDirectory: home,
    // No PATH and no login shell: only the fixture directory answers, so this
    // machine's own installs never take part.
    pathVariable: "",
    loginShellLookup: () => null,
    // A probe is a real spawn. This host runs many suites at once, so the test
    // gives it a window wide enough that load is not read as "binary absent".
    commandTimeoutMs: 60_000,
    ...overrides,
  };
}

async function start(
  options: PlatformDetectionOptions & { localToken?: string } = {},
): Promise<FastifyInstance> {
  const { localToken, ...platforms } = options;
  const instance = buildServer({
    database,
    localToken,
    allowedOrigin: "http://127.0.0.1:4318",
    logger: false,
    platforms,
  });
  await instance.ready();
  return instance;
}

describe("GET /api/platforms", () => {
  it("reports configured and endpoint models in the contract's source order", async () => {
    app = await start(detection());

    const response = await app.inject({ method: "GET", url: "/api/platforms" });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      platforms: [
        {
          platform: "hermes",
          binary: {
            path: hermesBinary,
            source: "known_directory",
          },
          models: [
            {
              id: "deepseek-v4.1-flash:1017",
              source: "configured",
              provider: null,
            },
            { id: "configured-default", source: "configured", provider: null },
            {
              id: "endpoint-model",
              source: "endpoint",
              provider: "example.invalid",
            },
            { id: "catalog-model", source: "catalog", provider: "example" },
          ],
          effort_levels: [
            "none",
            "minimal",
            "low",
            "medium",
            "high",
            "xhigh",
            "max",
            "ultra",
          ],
        },
      ],
    });
  });

  it("omits a platform whose adapter is disabled", async () => {
    app = await start(detection({ enabled: ["claude"] }));

    const response = await app.inject({ method: "GET", url: "/api/platforms" });

    expect(response.statusCode).toBe(200);
    const platforms = response.json().platforms as { platform: string }[];
    expect(platforms.map((entry) => entry.platform)).toEqual(["claude"]);
    expect(platforms.some((entry) => entry.platform === "hermes")).toBe(false);
  });

  it("reports Claude's documented aliases and its narrower level set", async () => {
    app = await start(detection({ enabled: ["claude"] }));

    const response = await app.inject({ method: "GET", url: "/api/platforms" });

    const [claude] = response.json().platforms as {
      models: { id: string; source: string; provider: string | null }[];
      effort_levels: string[];
      binary: { source: string };
    }[];
    expect(claude?.models).toEqual([
      { id: "sonnet", source: "documented", provider: null },
      { id: "opus", source: "documented", provider: null },
      { id: "haiku", source: "documented", provider: null },
    ]);
    expect(claude?.effort_levels).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    // No `claude` in the fixture home or PATH, so the entry says so.
    expect(claude?.binary.source).toBe("not_found");
  });

  it("keeps the aliases Claude's help names and drops the rest", async () => {
    writeCli(
      ".local/bin/claude",
      `#!/usr/bin/env node
process.stdout.write("Usage: claude [options]\\n  --model <alias>  sonnet, opus\\n");
`,
    );
    app = await start(
      detection({ enabled: ["claude"], claudeBinary: "claude" }),
    );

    const response = await app.inject({ method: "GET", url: "/api/platforms" });

    const [claude] = response.json().platforms as {
      models: { id: string; source: string; provider: string | null }[];
      binary: { source: string };
    }[];
    expect(claude?.models).toEqual([
      { id: "sonnet", source: "documented", provider: null },
      { id: "opus", source: "documented", provider: null },
    ]);
    expect(claude?.binary.source).toBe("known_directory");
  });

  it("sits behind the same bearer boundary as the other API routes", async () => {
    app = await start({ ...detection(), localToken: "test-token" });

    const anonymous = await app.inject({
      method: "GET",
      url: "/api/platforms",
    });
    expect(anonymous.statusCode).toBe(401);

    const authorized = await app.inject({
      method: "GET",
      url: "/api/platforms",
      headers: { authorization: "Bearer test-token" },
    });
    expect(authorized.statusCode).toBe(200);
  });

  it("answers a second call from the same five-second probe", async () => {
    // Detection spawns a login shell per platform; repeating it on every call blocks
    // the event loop that SSE and run orchestration share.
    const runs: string[][] = [];
    const token = "detection-token";
    const instance = await start({
      localToken: token,
      enabled: ["hermes"],
      homeDirectory: "/tmp/work-graph-detection",
      pathVariable: "",
      loginShellLookup: () => null,
      hermesBinary: process.execPath,
      runHermesCommand: async (args) => {
        runs.push(args);
        return { stdout: "", stderr: "", exitCode: 0 };
      },
    });

    try {
      const first = await instance.inject({
        method: "GET",
        url: "/api/platforms",
        headers: {
          origin: "http://127.0.0.1:4318",
          authorization: `Bearer ${token}`,
        },
      });
      const second = await instance.inject({
        method: "GET",
        url: "/api/platforms",
        headers: {
          origin: "http://127.0.0.1:4318",
          authorization: `Bearer ${token}`,
        },
      });

      expect(first.statusCode).toBe(200);
      expect(second.body).toEqual(first.body);
      expect(runs).toHaveLength(1);
    } finally {
      await instance.close();
    }
  });
});
