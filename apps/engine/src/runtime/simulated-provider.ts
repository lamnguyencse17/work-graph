import type { JsonRecord, Run } from "@work-graph/contracts";
import type { RunProvider, RunProviderOutput } from "./provider";

/** A deterministic, bounded provider used until a real adapter is attached. */
export class SimulatedProvider implements RunProvider {
  async *execute(input: {
    run: Run;
    workspacePath: string;
    signal: AbortSignal;
  }): AsyncIterable<RunProviderOutput> {
    const steps: Array<{ message: string; delta: string | null }> = [
      { message: "Prepared workspace.", delta: null },
      { message: "Inspected task.", delta: null },
      { message: "Prepared result.", delta: null },
      { message: "Prepared result.", delta: "Simulated " },
      { message: "Prepared result.", delta: "run completed." },
    ];

    const progressTotal = steps.filter((step) => step.delta === null).length;
    for (const [index, step] of steps.entries()) {
      if (input.signal.aborted) {
        throw new Error("Simulated provider was aborted.");
      }
      if (step.delta === null) {
        const payload: JsonRecord = {
          step: index + 1,
          total: progressTotal,
          message: step.message,
        };
        yield { type: "progress" as const, payload };
      } else {
        yield {
          type: "assistant.message.delta" as const,
          payload: { text: step.delta },
        };
      }
    }
    // The terminal record a real adapter always sends: the supervisor settles a run
    // without one as failed, because a stream that just stops produced no answer.
    yield {
      type: "completion" as const,
      payload: { summary: "Simulated run completed." },
    };
  }
}
