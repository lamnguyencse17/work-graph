import type { GraphRepository } from "../graph/repository";
import type { CommentRepository } from "../comments/repository";
import type { RunRepository } from "../runs/repository";
import { CLAUDE_DESCRIPTOR } from "./claude/descriptor";
import {
  createClaudeProviderFactory,
  type ClaudeRuntimeConfig,
} from "./claude/factory";
import { HERMES_DESCRIPTOR } from "./hermes/descriptor";
import {
  createHermesProviderFactory,
  type HermesRuntimeConfig,
} from "./hermes/factory";
import { OPENAI_COMPATIBLE_DESCRIPTOR } from "./openai-compatible/descriptor";
import {
  createOpenAiCompatibleFactory,
  type OpenAiCompatibleRuntimeConfig,
} from "./openai-compatible/factory";
import type { RegisteredProvider } from "./registry";

/**
 * One registration function per adapter.
 *
 * A provider is a declaration module plus a factory Creator, and this file is
 * the only place that pairs them. The composition root calls the function for
 * each platform its configuration enables, so adding a provider is one module
 * and one line there — never an edit to the contract's platform enum, the
 * effort table, the detection branches, and the provider factory separately.
 */

interface SharedDependencies {
  readonly graph: GraphRepository;
  readonly runs: RunRepository;
  readonly comments?: CommentRepository;
}

/** The skills catalog the Hermes adapter filters a lane's preload against. */
type HermesDependencies = Parameters<typeof createHermesProviderFactory>[0];

export function hermesRegistration(
  dependencies: HermesDependencies,
  config: HermesRuntimeConfig,
): RegisteredProvider {
  return {
    descriptor: HERMES_DESCRIPTOR,
    factory: createHermesProviderFactory(dependencies, config),
  };
}

export function claudeRegistration(
  dependencies: SharedDependencies,
  config: ClaudeRuntimeConfig,
): RegisteredProvider {
  return {
    descriptor: CLAUDE_DESCRIPTOR,
    factory: createClaudeProviderFactory(dependencies, config),
  };
}

export function openAiCompatibleRegistration(
  dependencies: SharedDependencies,
  config: OpenAiCompatibleRuntimeConfig,
): RegisteredProvider {
  return {
    descriptor: OPENAI_COMPATIBLE_DESCRIPTOR,
    factory: createOpenAiCompatibleFactory(dependencies, config),
  };
}
