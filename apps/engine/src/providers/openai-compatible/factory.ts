import type { ProviderProfile, Run, WorkNode } from "@work-graph/contracts";
import { ProviderRunError } from "../../runtime/provider";
import type { CommentRepository } from "../../comments/repository";
import type { GraphRepository } from "../../graph/repository";
import type { RunRepository } from "../../runs/repository";
import { resolveBriefProfile } from "../shared/brief";
import {
  OpenAiCompatibleProvider,
  type OpenAiCompatibleOptions,
} from "./provider";
import { composeEndpointBrief } from "./brief";

/**
 * Bind the endpoint adapter to one engine's configuration.
 *
 * The brief states what this transport can and cannot do. It has no tools at
 * all, so the brief is the run's only context: the card, its acceptance
 * criteria, the workspace path it may read in prose but not in fact, and the
 * previous attempt's conclusion when there is one. Saying "no tools" out loud is
 * the honest version of a grant nobody can enforce.
 */

const BRIEF_LIMIT_BYTES = 1024 * 1024;

export interface OpenAiCompatibleRuntimeConfig {
  /** The endpoint's base URL; the profile's `config.base_url` wins when set. */
  readonly baseUrl: string;
  readonly apiKeyEnv: string | null;
  readonly requestTimeoutMs: number;
  readonly version: string;
}

export type OpenAiCompatibleFactory = (input: {
  readonly run: Run;
  readonly node: WorkNode;
}) => Promise<OpenAiCompatibleProvider | null>;

interface FactoryDependencies {
  readonly graph: GraphRepository;
  readonly runs: RunRepository;
  readonly comments?: CommentRepository;
}

/** The base URL a profile overrides, when its own config names one. */
function endpointFor(profile: ProviderProfile, configured: string): string {
  const candidate = profile.config.base_url;
  return typeof candidate === "string" && candidate.trim() !== ""
    ? candidate.trim()
    : configured;
}

export function createOpenAiCompatibleFactory(
  dependencies: FactoryDependencies,
  config: OpenAiCompatibleRuntimeConfig,
): OpenAiCompatibleFactory {
  return async ({ run, node }) => {
    if (run.platform !== "openai") return null;
    // Resolved when the run executes, like every other adapter's profile: a
    // profile that has gone must fail here with that reason.
    let executorProfile: ProviderProfile;
    try {
      executorProfile = resolveBriefProfile(dependencies.graph, run);
    } catch (error) {
      if (error instanceof ProviderRunError) throw error;
      throw new ProviderRunError("executor_unavailable", "non_retriable", {
        platform: "openai",
        reason: "the executor profile for this run could not be read",
      });
    }
    const options: OpenAiCompatibleOptions = {
      baseUrl: endpointFor(executorProfile, config.baseUrl),
      model: run.model,
      profile: executorProfile.name,
      version: config.version,
      apiKeyEnv: config.apiKeyEnv,
      requestTimeoutMs: config.requestTimeoutMs,
      prompt: ({ workspacePath }) => {
        const brief = composeEndpointBrief({
          graph: dependencies.graph,
          runs: dependencies.runs,
          run,
          node,
          workspacePath,
          executorProfile,
        });
        if (Buffer.byteLength(brief, "utf8") > BRIEF_LIMIT_BYTES) {
          throw new ProviderRunError(
            "provider_brief_too_large",
            "non_retriable",
          );
        }
        return brief;
      },
    };
    return new OpenAiCompatibleProvider(options);
  };
}
