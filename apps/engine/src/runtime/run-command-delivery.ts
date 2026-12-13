import {
  RUN_COMMAND_PROVIDER_REFUSED_CODE,
  RUN_COMMAND_UNSUPPORTED_CODE,
  type Event,
  type WorkNode,
  type Run,
  type RunCommand,
  type RunCommandFailureCode,
} from "@work-graph/contracts";
import type { EventBroker } from "../events";
import type { DurableRunCommandService } from "../runs/commands-service";
import { ProviderRunError, type RunProvider } from "./provider";

/**
 * What applying a claimed command produced. `absent` and `invalid` are engine
 * or contract faults, `mismatch` is a race the human must see as a refusal, and
 * `applied` carries every event the transaction wrote so the caller publishes
 * them together.
 */
export type CommandApplyResult =
  | { readonly kind: "applied"; readonly events: readonly Event[] }
  | { readonly kind: "refused"; readonly code: RunCommandFailureCode }
  | { readonly kind: "absent" };

/**
 * The executor side of the durable command plane. It claims one accepted
 * command at a time, hands it to the live provider, and applies it only after
 * the provider accepted it. Nothing here decides what a command means.
 */
export interface RunCommandDeliveryDependencies {
  readonly commands: DurableRunCommandService;
  readonly eventBroker: Pick<EventBroker, "publish">;
  readonly owner: string;
  readonly pollMs: number;
  readonly deliveryTimeoutMs: number;
  readonly sleep: (milliseconds: number) => Promise<void>;
  /**
   * Read-only answerability check, run before the command reaches the live
   * provider so an answer destined to be refused is never delivered. The
   * authoritative check repeats inside `applyClaimed`'s transaction.
   */
  admitAnswer(
    command: Extract<RunCommand, { kind: "answer" }>,
  ): RunCommandFailureCode | null;
  /**
   * Applies a claimed command and writes every event it implies in one
   * transaction, so an applied row can never exist without its audit record and
   * an answer's interaction is resolved with that same commit. A refusal names
   * its own failure code, so the caller never decides what a refusal means.
   */
  applyClaimed(command: RunCommand): CommandApplyResult;
  onError(operation: string, error: unknown, runId: number): void;
}

export interface RunCommandDeliveryTarget {
  readonly run: Run;
  readonly node: WorkNode;
  readonly provider: Promise<RunProvider | null>;
  readonly signal: AbortSignal;
  readonly aborted: Promise<void>;
  readonly stopped: Promise<void>;
  shouldContinue(): boolean;
}

/**
 * What a single delivery attempt settled. `refused` is the executor saying it
 * declined the command and applied nothing — a fact, not a guess — so the reply
 * is a rejection the human sees instead of an expiry that hides it.
 */
type DeliveryOutcome =
  | { readonly kind: "delivered" }
  | { readonly kind: "halt" }
  | { readonly kind: "unknown" }
  | { readonly kind: "refused"; readonly code: RunCommandFailureCode };

export async function deliverRunCommands(
  dependencies: RunCommandDeliveryDependencies,
  target: RunCommandDeliveryTarget,
): Promise<void> {
  const provider = await Promise.race([
    target.provider,
    target.stopped.then(() => null),
  ]);
  if (provider === null) return;

  for (;;) {
    if (!target.shouldContinue()) return;

    let pending: readonly RunCommand[];
    try {
      pending = dependencies.commands.listPending(target.run.id);
    } catch (error) {
      dependencies.onError("command_poll", error, target.run.id);
      pending = [];
    }

    for (const candidate of pending) {
      if (!target.shouldContinue()) return;
      // Interrupt is the cancellation path; it never becomes a durable row.
      if (candidate.kind === "interrupt") continue;

      let claimed: RunCommand | null;
      try {
        claimed = dependencies.commands.claim(candidate.id, dependencies.owner);
      } catch (error) {
        dependencies.onError("command_claim", error, target.run.id);
        continue;
      }
      // Another executor, or a read-path repair, settled the row first.
      if (claimed === null) continue;

      // The provider is the authority on what it accepts. The HTTP gate reads
      // the run row because it cannot see the provider; the executor gates on
      // the running provider instance itself.
      if (provider.sendCommand === undefined) {
        try {
          dependencies.commands.reject(
            claimed.id,
            dependencies.owner,
            RUN_COMMAND_UNSUPPORTED_CODE,
          );
        } catch (error) {
          dependencies.onError("command_reject", error, target.run.id);
        }
        continue;
      }

      // An answer that cannot be admitted is refused before the provider sees
      // it, so a refused command never has provider-side effects.
      if (claimed.kind === "answer") {
        let refusal: RunCommandFailureCode | null;
        try {
          refusal = dependencies.admitAnswer(claimed);
        } catch (error) {
          dependencies.onError("command_admission", error, target.run.id);
          continue;
        }
        if (refusal !== null) {
          try {
            dependencies.commands.reject(
              claimed.id,
              dependencies.owner,
              refusal,
            );
          } catch (error) {
            dependencies.onError("command_reject", error, target.run.id);
          }
          continue;
        }
      }

      const outcome = await deliverOnce(
        dependencies,
        target,
        provider,
        claimed,
      );
      if (outcome.kind === "halt") return;
      // An unknown outcome is terminal for the attempt: the executor stopped
      // waiting, and a provider that may still act is exactly what `expired`
      // records. It is never a rejection.
      if (outcome.kind === "refused") {
        // The executor declined it and applied nothing, so the row says which
        // refusal it was; the dialog it named is still answerable.
        try {
          dependencies.commands.reject(
            claimed.id,
            dependencies.owner,
            outcome.code,
          );
        } catch (error) {
          dependencies.onError("command_reject", error, target.run.id);
        }
        continue;
      }
      if (outcome.kind === "unknown") {
        try {
          dependencies.commands.expireClaim(claimed.id, dependencies.owner);
        } catch (error) {
          dependencies.onError("command_expiry", error, target.run.id);
        }
        continue;
      }

      let applied: CommandApplyResult;
      try {
        applied = dependencies.applyClaimed(claimed);
      } catch (error) {
        // An engine fault, not a verdict on the command: the claim is settled
        // as an unknown outcome by the owner sweep, exactly like a delivery
        // that never settled.
        dependencies.onError("command_apply", error, target.run.id);
        continue;
      }
      if (applied.kind === "refused") {
        try {
          dependencies.commands.reject(
            claimed.id,
            dependencies.owner,
            applied.code,
          );
        } catch (error) {
          dependencies.onError("command_reject", error, target.run.id);
        }
        continue;
      }
      if (applied.kind === "absent") {
        dependencies.onError(
          "command_apply_anomaly",
          new Error("A claimed command could not be applied."),
          target.run.id,
        );
        continue;
      }

      for (const event of applied.events) {
        try {
          dependencies.eventBroker.publish(event);
        } catch (error) {
          dependencies.onError("command_applied_event", error, target.run.id);
        }
      }
    }

    const tick = await Promise.race([
      dependencies.sleep(dependencies.pollMs).then(() => "tick" as const),
      target.aborted.then(() => "aborted" as const),
      target.stopped.then(() => "stopped" as const),
    ]);
    if (tick !== "tick") return;
  }
}

/**
 * Delivery is bounded by the abort signal, supervisor stop, and an explicit
 * timeout. A provider that never settles must not hold the run's settlement
 * or its lease heartbeat open.
 */
async function deliverOnce(
  dependencies: RunCommandDeliveryDependencies,
  target: RunCommandDeliveryTarget,
  provider: RunProvider,
  command: RunCommand,
): Promise<DeliveryOutcome> {
  const sendCommand = provider.sendCommand?.bind(provider);
  if (sendCommand === undefined) return { kind: "unknown" };

  // The call itself can throw synchronously (the seam permits `void`), so the
  // synchronous throw is converted to a promise before the race is built.
  let delivery: Promise<void>;
  try {
    delivery = Promise.resolve(
      sendCommand.call(provider, {
        run: target.run,
        command,
        signal: target.signal,
      }),
    );
  } catch (error) {
    return classifyDeliveryError(dependencies, error, target.run.id);
  }

  // The timeout is a branch of the race, so it may only report when it is the
  // branch that won: a `sleep` cannot be cancelled, and a `then` that logged
  // unconditionally reported a timeout several seconds after every successful
  // delivery.
  const outcome = await Promise.race([
    delivery.then(
      () => ({ kind: "delivered" }) as const,
      (error: unknown) =>
        classifyDeliveryError(dependencies, error, target.run.id),
    ),
    target.aborted.then(() => ({ kind: "halt" }) as const),
    target.stopped.then(() => ({ kind: "halt" }) as const),
    dependencies
      .sleep(dependencies.deliveryTimeoutMs)
      .then(() => ({ kind: "timeout" }) as const),
  ]);
  if (outcome.kind === "timeout") {
    dependencies.onError(
      "command_delivery_timeout",
      new Error("Provider did not acknowledge a command in time."),
      target.run.id,
    );
    return { kind: "unknown" };
  }
  return outcome;
}

/**
 * A provider that declined a command says so in the error it raises; anything
 * else is a delivery nobody can vouch for. The distinction is durable: a refusal
 * rejects the row, an unknown expires it.
 */
function classifyDeliveryError(
  dependencies: RunCommandDeliveryDependencies,
  error: unknown,
  runId: number,
): DeliveryOutcome {
  dependencies.onError("command_delivery", error, runId);
  if (error instanceof ProviderRunError && error.delivery === "refused") {
    return { kind: "refused", code: RUN_COMMAND_PROVIDER_REFUSED_CODE };
  }
  return { kind: "unknown" };
}
