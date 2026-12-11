import {
  runProviderOutputSchema,
  type Event,
  type JsonRecord,
  type WorkNode,
  type ProviderInteractionPayload,
  type Run,
} from "@work-graph/contracts";
import type { ProviderIdentityWriteResult } from "./queue";
import {
  assertInteractionCapability,
  parseSnapshotCapabilities,
  ProviderRunError,
  type RunProvider,
  type RunProviderOutput,
} from "./provider";

export type ProviderExecutionUpdate =
  | { readonly kind: "event"; readonly event: Event }
  | { readonly kind: "completion"; readonly summary: string }
  | {
      readonly kind: "interaction_request";
      readonly request: ProviderInteractionPayload;
    }
  | { readonly kind: "lease_lost" };

export interface ProviderExecutionInput {
  readonly run: Run;
  readonly node: WorkNode;
  readonly workspacePath: string;
  readonly signal: AbortSignal;
  shouldContinue(): boolean;
  readonly fallback: RunProvider;
  readonly providerFactory?:
    | ((input: {
        run: Run;
        node: WorkNode;
      }) => RunProvider | null | Promise<RunProvider | null>)
    | undefined;
  persistSnapshot(
    snapshot: NonNullable<RunProvider["snapshot"]>,
  ): ProviderIdentityWriteResult;
  persistSession(sessionId: string): ProviderIdentityWriteResult;
  clearIdentity(): boolean;
  appendEvent(type: Event["type"], payload: JsonRecord): Event | null;
  /**
   * Announces the provider instance that will execute this run, so the caller
   * can target it with mid-run commands while `execute` is in flight.
   */
  onProviderResolved?(provider: RunProvider): void;
}

export async function* executeProvider(
  input: ProviderExecutionInput,
): AsyncGenerator<ProviderExecutionUpdate> {
  const provider =
    input.providerFactory === undefined
      ? input.fallback
      : await input.providerFactory({
          run: input.run,
          node: input.node,
        });
  if (provider === null) {
    throw new ProviderRunError("executor_unavailable", "non_retriable");
  }

  input.onProviderResolved?.(provider);

  if (input.signal.aborted || !input.shouldContinue()) return;

  const quarantine = (reason: string): ProviderExecutionUpdate => {
    if (input.clearIdentity()) {
      throw new ProviderRunError(reason, "non_retriable");
    }
    return { kind: "lease_lost" };
  };
  const resolveWrite = (
    result: ProviderIdentityWriteResult,
    mismatchReason: string,
  ): ProviderExecutionUpdate | null => {
    if (result === "written") return null;
    if (result === "lease_lost") return { kind: "lease_lost" };
    return quarantine(mismatchReason);
  };

  try {
    provider.validateResume?.(input.run);
  } catch (error) {
    if (
      error instanceof ProviderRunError &&
      error.reason === "provider_session_mismatch"
    ) {
      yield quarantine("provider_session_mismatch");
      return;
    }
    throw error;
  }

  // The validated manifest is what both the persistence boundary and the dialog
  // gate read, so no later branch has to cast the raw snapshot record.
  const capabilities =
    provider.snapshot === undefined
      ? undefined
      : parseSnapshotCapabilities(provider.snapshot.capabilities);

  if (provider.snapshot !== undefined && capabilities !== undefined) {
    // Every adapter's manifest is validated here, at the boundary where it
    // becomes durable, and the persisted value is the validated rebuild rather
    // than the object the adapter handed over.
    const update = resolveWrite(
      input.persistSnapshot({ ...provider.snapshot, capabilities }),
      "provider_identity_mismatch",
    );
    if (update !== null) {
      yield update;
      return;
    }
  }

  for await (const output of provider.execute({
    run: input.run,
    workspacePath: input.workspacePath,
    signal: input.signal,
  })) {
    if (!input.shouldContinue()) return;
    let normalized: RunProviderOutput;
    try {
      normalized = runProviderOutputSchema.parse(output);
    } catch {
      throw new ProviderRunError("invalid_provider_output", "non_retriable");
    }

    if (normalized.type === "session") {
      const update = resolveWrite(
        input.persistSession(normalized.payload.session_id),
        "provider_session_mismatch",
      );
      if (update !== null) {
        yield update;
        return;
      }
      continue;
    }

    if (normalized.type === "completion") {
      yield { kind: "completion", summary: normalized.payload.summary };
      continue;
    }

    if (normalized.type === "interaction") {
      // The manifest is the authority: an adapter that reports a dialog it does
      // not advertise is a contract violation, not a question to surface.
      assertInteractionCapability(capabilities, normalized.payload.type);
      yield { kind: "interaction_request", request: normalized.payload };
      continue;
    }

    const eventType =
      normalized.type === "progress" ? "run.progress" : normalized.type;
    const payload = Object.fromEntries(
      Object.entries(normalized.payload).filter(
        ([, value]) => value !== undefined,
      ),
    ) as JsonRecord;
    const event = input.appendEvent(eventType, payload);
    if (event === null) {
      yield { kind: "lease_lost" };
      return;
    }
    yield { kind: "event", event };
  }
}
