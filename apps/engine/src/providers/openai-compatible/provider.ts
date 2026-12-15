import {
  PROVIDER_COMPLETION_SUMMARY_MAX,
  containsCredentialValue,
  isEnvironmentVariableName,
  type ProviderRuntimeSnapshot,
  type Run,
  type RunProviderOutput,
} from "@work-graph/contracts";
import {
  parseProviderCapabilityManifest,
  ProviderRunError,
  type RunProvider,
} from "../../runtime/provider";
import type { DeclaredCapabilities } from "../registry";

/**
 * An OpenAI-compatible HTTP adapter: Ollama, LM Studio, vLLM, or any endpoint
 * that speaks `POST /chat/completions`.
 *
 * Everything it claims is what this file actually does, and nothing more. It is
 * a single request and a single answer: no tools, no session, no streaming, no
 * dialogs. The capability manifest says so, so a surface that gates on a
 * capability disables it with the provider's own reason instead of offering a
 * control that cannot work.
 *
 * Two rules the process adapters also hold, held here without a process:
 * - a credential belongs in the environment, addressed by name; a value on the
 *   launch surface (here, the endpoint URL or the key field) is refused before
 *   a request is made, and the refusal never echoes it;
 * - the completion payload is bounded by the contract, and a clipped answer is
 *   announced rather than silently shortened.
 */

export const OPENAI_COMPATIBLE_PROVIDER_NAME = "openai-compatible";
export const OPENAI_COMPATIBLE_PROTOCOL_VERSION = "openai-chat-completions-v1";
/** What the adapter can prove without a live endpoint: its own transport shape. */
export const OPENAI_COMPATIBLE_CAPABILITIES: DeclaredCapabilities = {
  transport: "http_completions",
  protocol_version: OPENAI_COMPATIBLE_PROTOCOL_VERSION,
  // Nothing here has been measured against a running endpoint.
  source_liveness: "unverified",
  // The transport carries one request and one answer; there is no session id to
  // record and no checkpoint to resume from.
  session_identity: false,
  exact_resume: false,
  resume_fallback: "none",
  steering: false,
  // A cancel aborts the request, which ends the turn at once.
  interrupt: true,
  permission_prompts: false,
  question_prompts: false,
  plan_dialogs: false,
  elicitation: false,
  usage: true,
  cost: false,
  context_window: null,
  // No tool calls are parsed, so no structured activity is reported.
  structured_activity: false,
  access_modes: ["read_only"],
  // The legacy snapshot members: no partial output, no mid-run input.
  streaming: false,
  mid_run_input: false,
};

const CLIP_NOTE =
  "\n\n… clipped here: the run's complete answer is the text above in this run's console.";

/** Clips at a line boundary and says so; the console holds the whole answer. */
function clipSummary(summary: string): string {
  const budget = PROVIDER_COMPLETION_SUMMARY_MAX - CLIP_NOTE.length;
  if (summary.length <= PROVIDER_COMPLETION_SUMMARY_MAX) return summary;
  const head = summary.slice(0, budget);
  const boundary = head.lastIndexOf("\n");
  const cut = boundary > budget / 2 ? head.slice(0, boundary) : head;
  return `${cut}${CLIP_NOTE}`;
}

export interface OpenAiCompatibleOptions {
  /** The endpoint's base URL, for example `http://127.0.0.1:11434/v1`. */
  readonly baseUrl: string;
  readonly model: string;
  readonly profile: string;
  /** The adapter's own identity in a run snapshot. */
  readonly version?: string;
  /**
   * The environment variable the key is read from, never the key itself. An
   * endpoint on this machine usually needs no key, and then this is null.
   */
  readonly apiKeyEnv?: string | null;
  readonly requestTimeoutMs: number;
  readonly prompt: (input: {
    readonly run: Run;
    readonly workspacePath: string;
  }) => string;
  readonly capabilities?: DeclaredCapabilities;
  readonly environment?: () => NodeJS.ProcessEnv;
  /** Injected by tests; the default is the platform's own `fetch`. */
  readonly fetchImpl?: typeof fetch;
}

function invalidConfiguration(reason: string): never {
  throw new ProviderRunError(
    "invalid_provider_configuration",
    "non_retriable",
    {
      platform: "openai",
      reason,
    },
  );
}

interface ChatCompletionBody {
  model: string;
  messages: Array<{ role: "system" | "user"; content: string }>;
  stream: false;
}

interface ChatCompletionReply {
  readonly choices?: readonly {
    readonly message?: { readonly content?: unknown };
    readonly finish_reason?: unknown;
  }[];
  readonly usage?: {
    readonly prompt_tokens?: unknown;
    readonly completion_tokens?: unknown;
  };
  readonly model?: unknown;
}

function nonNegativeInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : null;
}

export class OpenAiCompatibleProvider implements RunProvider {
  readonly snapshot: ProviderRuntimeSnapshot;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKeyEnv: string | null;
  private readonly requestTimeoutMs: number;
  private readonly prompt: OpenAiCompatibleOptions["prompt"];
  private readonly environment: () => NodeJS.ProcessEnv;
  private readonly fetchImpl: typeof fetch;

  constructor(options: OpenAiCompatibleOptions) {
    if (
      typeof options.baseUrl !== "string" ||
      options.baseUrl.trim() === "" ||
      typeof options.model !== "string" ||
      options.model.trim() === "" ||
      typeof options.profile !== "string" ||
      options.profile.trim() === "" ||
      typeof options.prompt !== "function" ||
      !Number.isSafeInteger(options.requestTimeoutMs) ||
      options.requestTimeoutMs < 1
    ) {
      invalidConfiguration("the endpoint adapter needs a base URL and a model");
    }
    if (
      options.apiKeyEnv !== undefined &&
      options.apiKeyEnv !== null &&
      !isEnvironmentVariableName(options.apiKeyEnv)
    ) {
      // The field names a variable, never a value: a key pasted here would be
      // stored in a profile row, which is exactly what the secret rule forbids.
      invalidConfiguration(
        "api_key_env must name an environment variable, not hold a value",
      );
    }
    const { streaming, mid_run_input, ...manifest } =
      options.capabilities ?? OPENAI_COMPATIBLE_CAPABILITIES;
    const capabilities = parseProviderCapabilityManifest(manifest);
    this.snapshot = {
      version: options.version ?? OPENAI_COMPATIBLE_PROTOCOL_VERSION,
      profile: options.profile,
      provider: OPENAI_COMPATIBLE_PROVIDER_NAME,
      capabilities: { ...capabilities, streaming, mid_run_input },
    };
    this.baseUrl = options.baseUrl;
    this.model = options.model;
    this.apiKeyEnv = options.apiKeyEnv ?? null;
    this.requestTimeoutMs = options.requestTimeoutMs;
    this.prompt = options.prompt;
    this.environment = options.environment ?? (() => process.env);
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** There is no session to resume: a recorded one cannot have come from here. */
  validateResume(run: Run): void {
    if (run.provider_session_id !== null) {
      throw new ProviderRunError("provider_session_mismatch", "non_retriable");
    }
  }

  /**
   * The endpoint this run would call, or a refusal. A URL is this adapter's
   * whole launch surface: userinfo in it, or a credential pasted into it, is a
   * key on a command line by another name.
   */
  private endpoint(): URL {
    if (containsCredentialValue(this.baseUrl)) {
      throw new ProviderRunError("provider_argv_rejected", "non_retriable", {
        message:
          "The endpoint URL carried a credential-shaped value, so the turn was refused before any request was made.",
      });
    }
    let url: URL;
    try {
      url = new URL(this.baseUrl);
    } catch {
      return invalidConfiguration("the endpoint base URL is not a URL");
    }
    if (url.username !== "" || url.password !== "") {
      throw new ProviderRunError("provider_argv_rejected", "non_retriable", {
        message:
          "The endpoint URL carried a username or password, so the turn was refused before any request was made.",
      });
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return invalidConfiguration(
        "the endpoint base URL must be http or https",
      );
    }
    return url;
  }

  private key(): string | null {
    if (this.apiKeyEnv === null) return null;
    const value = this.environment()[this.apiKeyEnv];
    if (value === undefined || value.trim() === "") {
      // A run against an endpoint that needs a key, without one, is a
      // configuration fact the person can fix; retrying it changes nothing.
      throw new ProviderRunError("executor_unavailable", "non_retriable", {
        platform: "openai",
        reason: `the environment variable ${this.apiKeyEnv} is not set`,
      });
    }
    return value;
  }

  async *execute(input: {
    run: Run;
    workspacePath: string;
    signal: AbortSignal;
  }): AsyncIterableIterator<RunProviderOutput> {
    this.validateResume(input.run);
    const endpoint = this.endpoint();
    const key = this.key();
    const prompt = this.prompt({
      run: input.run,
      workspacePath: input.workspacePath,
    });
    const body: ChatCompletionBody = {
      model: this.model,
      messages: [
        {
          role: "system",
          content:
            "You are the executor for one work item. Answer with the deliverable itself; this transport has no tools.",
        },
        { role: "user", content: prompt },
      ],
      stream: false,
    };

    const timeout = AbortSignal.timeout(this.requestTimeoutMs);
    const combined = AbortSignal.any([input.signal, timeout]);
    let reply: Response;
    try {
      reply = await this.fetchImpl(
        `${endpoint.toString().replace(/\/+$/, "")}/chat/completions`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(key === null ? {} : { authorization: `Bearer ${key}` }),
          },
          body: JSON.stringify(body),
          signal: combined,
        },
      );
    } catch (error) {
      if (input.signal.aborted) {
        throw new ProviderRunError("provider_interrupted", "retriable");
      }
      if (timeout.aborted) {
        throw new ProviderRunError("provider_timeout", "retriable");
      }
      throw new ProviderRunError("provider_start_failed", "retriable", {
        platform: "openai",
        reason:
          error instanceof Error
            ? error.message
            : "the endpoint did not answer",
      });
    }

    if (!reply.ok) {
      throw new ProviderRunError(
        reply.status >= 500 || reply.status === 429
          ? "provider_failed"
          : "invalid_provider_configuration",
        reply.status >= 500 || reply.status === 429
          ? "retriable"
          : "non_retriable",
        { status: reply.status, endpoint: endpoint.host },
      );
    }

    let parsed: ChatCompletionReply;
    try {
      parsed = (await reply.json()) as ChatCompletionReply;
    } catch {
      throw new ProviderRunError("invalid_provider_stream", "non_retriable");
    }

    const choice = parsed.choices?.[0];
    const text =
      typeof choice?.message?.content === "string"
        ? choice.message.content
        : "";
    if (choice === undefined || text.trim() === "") {
      // A 200 with no answer is the HTTP form of a turn that never reported a
      // terminal record: there is nothing to settle on.
      throw new ProviderRunError("invalid_provider_stream", "non_retriable");
    }

    const input_tokens = nonNegativeInteger(parsed.usage?.prompt_tokens);
    const output_tokens = nonNegativeInteger(parsed.usage?.completion_tokens);
    if (input_tokens !== null && output_tokens !== null) {
      yield {
        type: "usage.recorded",
        payload: { usage: { input_tokens, output_tokens } },
      };
    }

    yield { type: "assistant.message.completed", payload: { text } };

    if (text.length > PROVIDER_COMPLETION_SUMMARY_MAX) {
      yield {
        type: "progress",
        payload: {
          code: "openai_compatible.completion_clipped",
          limit_chars: PROVIDER_COMPLETION_SUMMARY_MAX,
        },
      };
    }
    const finish_reason = choice.finish_reason;
    if (finish_reason === "length") {
      // The endpoint stopped generating, so even the transcript is partial.
      yield {
        type: "progress",
        payload: {
          code: "openai_compatible.output_truncated",
          finish_reason: "length",
        },
      };
    }
    yield { type: "completion", payload: { summary: clipSummary(text) } };
  }
}
