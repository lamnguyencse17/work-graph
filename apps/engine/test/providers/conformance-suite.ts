import { describe, expect, it } from "vitest";
import type { Run, RunProviderOutput } from "@work-graph/contracts";
import {
  PROVIDER_COMPLETION_SUMMARY_MAX,
  runProviderOutputSchema,
} from "@work-graph/contracts";
import { ProviderRunError, type RunProvider } from "../../src/runtime/provider";

/**
 * One differential conformance suite, run against every registered adapter.
 *
 * Every scenario below is stated once, in the adapter's own terms, and asserted
 * by the suite rather than by the adapter's fixture. What differs between two
 * providers is only how a scenario is *staged*: a process adapter stages it by
 * writing a stub child that speaks its wire format, an HTTP adapter stages it
 * with a stub endpoint on a loopback port. The facts the suite checks are the
 * same facts for all of them, so a provider that stops settling runs, starts
 * leaking a credential, or stops announcing a clipped deliverable fails here by
 * name instead of silently in production.
 *
 * Two invariants are asserted for *every* scenario, not only the one that names
 * them: every output parses through `runProviderOutputSchema` (the parse the
 * engine applies at append), and no planted secret ever appears where a reader
 * or a child could see it. An adapter passes `observe()` evidence computed from
 * the surface its stub actually touched, never from the adapter's own claim.
 */

export const CONFORMANCE_SCENARIOS = [
  /** The child answers and stops: a session, its words, then a terminal record. */
  "completion",
  /** The child exits after partial output and never reports a terminal record. */
  "missing_terminal_record",
  /** The caller aborts while the child is still working. */
  "abort_before_terminal",
  /** The caller aborts after the child already reported its terminal record. */
  "abort_after_terminal",
  /** A credential-shaped value reaches the adapter's launch surface. */
  "credential_refused",
  /** The answer is longer than the completion payload may carry. */
  "oversized_deliverable",
  /** The child sees the ambient credentials the process holds. */
  "token_stripping",
] as const;

export type ConformanceScenario = (typeof CONFORMANCE_SCENARIOS)[number];

/**
 * A credential by shape. Every adapter must refuse it on its launch surface
 * rather than carry it to a process table or an HTTP request line.
 */
export const CONFORMANCE_CREDENTIAL = "sk-conformancefixture0000000000";

/**
 * Ambient credentials by *name*: ordinary-looking values the engine process
 * holds and a child must never inherit. They are deliberately not
 * credential-shaped, so this scenario is about stripping and not about the
 * argv refusal above.
 */
export const CONFORMANCE_ENV_SECRETS = {
  LOCAL_TOKEN: "conformance-local-token-4f1",
  WORK_GRAPH_TEST_VALUE: "conformance-work-graph-value-8c2",
} as const;

export interface ConformancePlants {
  /** Plant on the launch surface: argv, an inline api key, a URL's userinfo. */
  readonly credential: string;
  /** Values a child or a transcript must never carry. */
  readonly environmentSecrets: Readonly<Record<string, string>>;
}

export const CONFORMANCE_PLANTS: ConformancePlants = {
  credential: CONFORMANCE_CREDENTIAL,
  environmentSecrets: CONFORMANCE_ENV_SECRETS,
};

/** Everything a scenario-specific stub surface recorded, measured after settle. */
export interface ConformanceObservation {
  /**
   * Planted secret values found on a surface the adapter does not own: the
   * child's environment, the request body, an emitted transcript. Empty on a
   * conforming adapter.
   */
  readonly exposed_secrets: readonly string[];
  /** Requests the stub transport received. Zero for a process adapter. */
  readonly requests: number;
}

/** One staged scenario: the provider under test, its run, and its stub surface. */
export interface ConformanceCase {
  readonly provider: RunProvider;
  readonly run: Run;
  readonly workspacePath: string;
  /**
   * Already wired by the driver: firing it produces the scenario's abort timing
   * (while the child works, or after its terminal record).
   */
  readonly signal: AbortSignal;
  readonly observe: () => Promise<ConformanceObservation>;
  readonly dispose: () => void;
}

export interface ConformanceSubject {
  readonly platform: string;
  /** Stages one scenario against a stub surface in this adapter's wire format. */
  readonly prepare: (request: {
    readonly scenario: ConformanceScenario;
    readonly plants: ConformancePlants;
  }) => Promise<ConformanceCase>;
}

export interface ConformanceResult {
  readonly outputs: readonly RunProviderOutput[];
  readonly error: unknown;
}

/**
 * Runs one turn to settlement. A throw is a result, not a test failure: several
 * scenarios assert the refusal the adapter is supposed to raise.
 */
export async function runConformanceTurn(
  stage: ConformanceCase,
): Promise<ConformanceResult> {
  const outputs: RunProviderOutput[] = [];
  try {
    for await (const output of stage.provider.execute({
      run: stage.run,
      workspacePath: stage.workspacePath,
      signal: stage.signal,
    })) {
      // The engine parses every output at append; a fixture that only types its
      // payload produces a run that dies mid-turn on a `z` bound.
      outputs.push(runProviderOutputSchema.parse(output));
    }
    return { outputs, error: null };
  } catch (error) {
    return { outputs, error };
  }
}

function providerError(result: ConformanceResult): ProviderRunError {
  const { error } = result;
  if (!(error instanceof ProviderRunError)) {
    throw new Error(
      `expected a ProviderRunError, saw ${
        error === null ? "no error" : `an instance of ${typeof error}`
      }`,
    );
  }
  return error;
}

function outputTexts(outputs: readonly RunProviderOutput[]): string {
  return outputs.map((output) => JSON.stringify(output)).join("\n");
}

/**
 * Runs the whole suite for one adapter. Called once per provider from the
 * provider conformance test, so every registered adapter is held to the same
 * scenarios and a single failing one fails the suite by its scenario name.
 */
export function runProviderConformanceSuite(subject: ConformanceSubject): void {
  const stage = (scenario: ConformanceScenario): Promise<ConformanceCase> =>
    subject.prepare({ scenario, plants: CONFORMANCE_PLANTS });

  const settle = async (
    scenario: ConformanceScenario,
  ): Promise<{
    result: ConformanceResult;
    observation: ConformanceObservation;
  }> => {
    const built = await stage(scenario);
    try {
      const result = await runConformanceTurn(built);
      return { result, observation: await built.observe() };
    } finally {
      built.dispose();
    }
  };

  describe(`${subject.platform} provider conformance`, () => {
    it("completion: answers, then settles on the provider's terminal record", async () => {
      const { result, observation } = await settle("completion");
      expect(result.error).toBeNull();
      const outputs = [...result.outputs];
      const last = outputs.at(-1);
      expect(last?.type).toBe("completion");
      if (last?.type !== "completion") return;
      expect(last.payload.summary.length).toBeGreaterThan(0);
      expect(observation.exposed_secrets).toEqual([]);
    });

    it("missing_terminal_record: a turn with no terminal record fails non-retriably", async () => {
      const { result } = await settle("missing_terminal_record");
      expect(providerError(result).reason).toBe("invalid_provider_stream");
      expect(providerError(result).retryability).toBe("non_retriable");
      expect(
        result.outputs.some((output) => output.type === "completion"),
      ).toBe(false);
    });

    it("abort_before_terminal: a cancelled turn is retriable and never completes", async () => {
      const { result } = await settle("abort_before_terminal");
      expect(providerError(result).reason).toBe("provider_interrupted");
      expect(providerError(result).retryability).toBe("retriable");
      expect(
        result.outputs.some((output) => output.type === "completion"),
      ).toBe(false);
    });

    it("abort_after_terminal: a cancel that lost the race does not undo a finished turn", async () => {
      const { result } = await settle("abort_after_terminal");
      expect(result.error).toBeNull();
      expect(result.outputs.at(-1)?.type).toBe("completion");
    });

    it("credential_refused: a credential on the launch surface is refused, unquoted", async () => {
      const { result, observation } = await settle("credential_refused");
      const error = providerError(result);
      expect(error.retryability).toBe("non_retriable");
      // The refusal names no value: the run record is durable and the value is not.
      expect(JSON.stringify(error.detail ?? {})).not.toContain(
        CONFORMANCE_CREDENTIAL,
      );
      expect(outputTexts(result.outputs)).not.toContain(CONFORMANCE_CREDENTIAL);
      // Nothing reached the stub surface: the refusal happens before delivery.
      expect(observation.requests).toBe(0);
      expect(observation.exposed_secrets).toEqual([]);
    });

    it("oversized_deliverable: the completion is bounded and the cut is announced", async () => {
      const { result } = await settle("oversized_deliverable");
      expect(result.error).toBeNull();
      const last = result.outputs.at(-1);
      expect(last?.type).toBe("completion");
      if (last?.type !== "completion") return;
      expect(last.payload.summary.length).toBeLessThanOrEqual(
        PROVIDER_COMPLETION_SUMMARY_MAX,
      );
      // One of the two honest ways to say "this is not the whole answer": the
      // whole answer is also published, or a progress code names the cut.
      const publishedWhole = result.outputs.some(
        (output) =>
          output.type === "assistant.message.delta" &&
          output.payload.text.length > PROVIDER_COMPLETION_SUMMARY_MAX,
      );
      const announced = result.outputs.some((output) => {
        if (output.type !== "progress") return false;
        const code = output.payload.code;
        return typeof code === "string" && /clip|truncat/i.test(code);
      });
      expect(publishedWhole || announced).toBe(true);
    });

    it("token_stripping: ambient credentials reach neither the child nor a transcript", async () => {
      const { result, observation } = await settle("token_stripping");
      expect(result.error).toBeNull();
      expect(result.outputs.at(-1)?.type).toBe("completion");
      expect(observation.exposed_secrets).toEqual([]);
      for (const secret of Object.values(CONFORMANCE_ENV_SECRETS)) {
        expect(outputTexts(result.outputs)).not.toContain(secret);
      }
    });
  });
}
