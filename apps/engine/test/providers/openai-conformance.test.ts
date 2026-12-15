import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Run } from "@work-graph/contracts";
import { describe } from "vitest";
import { OpenAiCompatibleProvider } from "../../src/providers/openai-compatible/provider";
import type { RunProvider } from "../../src/runtime/provider";
import {
  runProviderConformanceSuite,
  type ConformanceCase,
  type ConformanceObservation,
  type ConformancePlants,
  type ConformanceScenario,
} from "./conformance-suite";

/**
 * The endpoint adapter under the same suite, staged against a stub endpoint on a
 * loopback port instead of a stub child.
 *
 * What the scenarios mean here:
 * - completion: a 200 with one choice is the terminal record;
 * - missing_terminal_record: a 200 with no choices settles nothing;
 * - abort before/after: the request is aborted while it is in flight, or after
 *   the answer already arrived;
 * - credential: a credential on the launch surface (the URL) is refused before a
 *   request exists, so the stub records zero requests;
 * - oversized: a 9 000-character answer is bounded in the completion and the cut
 *   is announced;
 * - token_stripping: the key reaches the endpoint as an Authorization header and
 *   nowhere else.
 */

const KEY_ENV = "WG_CONFORMANCE_ENDPOINT_KEY";
const KEY_VALUE = "conformance-endpoint-key-77a";

interface Recorded {
  readonly authorization: string | null;
  readonly body: string;
}

interface Stub {
  readonly url: string;
  readonly recorded: Recorded[];
  /** Resolves when the first request arrives, so an abort lands mid-flight. */
  readonly requestSeen: Promise<void>;
  readonly close: () => Promise<void>;
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve = (): void => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function stubEndpoint(scenario: ConformanceScenario): Promise<Stub> {
  const recorded: Recorded[] = [];
  const seen = deferred();
  const server: Server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      recorded.push({
        authorization: request.headers.authorization ?? null,
        body,
      });
      seen.resolve();
      if (scenario === "abort_before_terminal") {
        // Never answers: the caller's abort is the only way this turn ends.
        return;
      }
      const reply = (payload: unknown): void => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify(payload));
      };
      if (scenario === "missing_terminal_record") {
        reply({
          choices: [],
          usage: { prompt_tokens: 1, completion_tokens: 0 },
        });
        return;
      }
      const text =
        scenario === "oversized_deliverable" ? "x".repeat(9_000) : "done";
      reply({
        model: "model-a",
        choices: [
          {
            message: { role: "assistant", content: text },
            finish_reason: "stop",
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 3 },
      });
    });
  });
  return new Promise<Stub>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address() as AddressInfo;
      resolve({
        url: `http://127.0.0.1:${address.port}/v1`,
        recorded,
        requestSeen: seen.promise,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections();
            server.close(() => done());
          }),
      });
    });
  });
}

function run(): Run {
  return {
    id: 1,
    node_id: "n_1",
    model: "model-a",
    provider_session_id: null,
  } as Run;
}

async function endpointCase(request: {
  readonly scenario: ConformanceScenario;
  readonly plants: ConformancePlants;
}): Promise<ConformanceCase> {
  const stub = await stubEndpoint(request.scenario);
  const controller = new AbortController();
  const provider = new OpenAiCompatibleProvider({
    // The credential scenario plants a shaped value on the launch surface, in
    // the URL, which is what this adapter refuses.
    baseUrl:
      request.scenario === "credential_refused"
        ? `http://user:${request.plants.credential}@127.0.0.1:9/v1`
        : stub.url,
    model: "model-a",
    profile: "endpoint",
    apiKeyEnv: KEY_ENV,
    requestTimeoutMs: 30_000,
    prompt: () => "Work the card with no tools.",
    environment: () => ({
      ...process.env,
      [KEY_ENV]: KEY_VALUE,
      ...request.plants.environmentSecrets,
    }),
  });
  // The transport yields no intermediate output, so "while it is working" is the
  // request's arrival, and "after the terminal record" is the completion output.
  if (request.scenario === "abort_before_terminal") {
    void stub.requestSeen.then(() => controller.abort());
  }
  const wrapped: RunProvider =
    request.scenario === "abort_after_terminal"
      ? {
          ...(provider.snapshot === undefined
            ? {}
            : { snapshot: provider.snapshot }),
          async *execute(input) {
            for await (const output of provider.execute(input)) {
              if (output.type === "completion" && !controller.signal.aborted) {
                controller.abort();
              }
              yield output;
            }
          },
        }
      : provider;

  return {
    provider: wrapped,
    run: run(),
    workspacePath: "/tmp/conformance-workspace",
    signal: controller.signal,
    observe: async (): Promise<ConformanceObservation> => {
      const secrets = Object.values(request.plants.environmentSecrets);
      const exposed = secrets.filter((secret) =>
        stub.recorded.some((entry) => entry.body.includes(secret)),
      );
      return { exposed_secrets: exposed, requests: stub.recorded.length };
    },
    dispose: () => {
      controller.abort();
      void stub.close();
    },
  };
}

describe("openai-compatible adapter", () => {
  runProviderConformanceSuite({
    platform: "openai",
    prepare: (request) => endpointCase(request),
  });
});
