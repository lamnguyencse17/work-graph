import type { Event, Run } from "@work-graph/contracts";

/**
 * Run-console projections. Replay and live frames are the same events with the
 * same ids, so merging by id is what keeps a reconnect from duplicating rows.
 */
export function mergeRunEvents(
  current: readonly Event[],
  incoming: readonly Event[],
): Event[] {
  const byId = new Map<number, Event>();
  for (const event of current) byId.set(event.id, event);
  for (const event of incoming) byId.set(event.id, event);
  return [...byId.values()].sort((left, right) => left.id - right.id);
}

export interface ToolPair {
  readonly tool_call_id: string;
  readonly name: string;
  /** What the call is doing in one line, when the provider said so. */
  readonly detail: string | null;
  readonly started: Event;
  readonly finished: Event | null;
}

export type TimelineEntry =
  | { readonly kind: "tool"; readonly pair: ToolPair }
  | { readonly kind: "event"; readonly event: Event };

function textField(
  payload: Record<string, unknown>,
  key: string,
): string | null {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * A tool call and its result arrive as two events. They are one row, keyed by
 * `tool_call_id`; an orphaned result still renders as a finished call.
 */
export function pairToolCalls(events: readonly Event[]): ToolPair[] {
  const pairs = new Map<string, ToolPair>();
  for (const event of events) {
    if (event.type !== "tool.started" && event.type !== "tool.finished") {
      continue;
    }
    const name = textField(event.payload, "tool_name") ?? "tool";
    const callId =
      textField(event.payload, "tool_call_id") ?? `event_${event.id}`;
    const detail = textField(event.payload, "detail");
    const existing: ToolPair = pairs.get(callId) ?? {
      tool_call_id: callId,
      name,
      detail,
      started: event,
      finished: null,
    };
    pairs.set(callId, {
      tool_call_id: callId,
      name: existing.name === "tool" ? name : existing.name,
      detail: existing.detail ?? detail,
      started: event.type === "tool.started" ? event : existing.started,
      finished: event.type === "tool.finished" ? event : existing.finished,
    });
  }
  return [...pairs.values()];
}

export function buildTimeline(events: readonly Event[]): TimelineEntry[] {
  const pairs = new Map(
    pairToolCalls(events).map((pair) => [pair.tool_call_id, pair] as const),
  );
  const renderedTools = new Set<string>();
  const entries: TimelineEntry[] = [];
  for (const event of events) {
    if (event.type === "tool.started" || event.type === "tool.finished") {
      const callId =
        textField(event.payload, "tool_call_id") ?? `event_${event.id}`;
      const pair = pairs.get(callId);
      if (pair === undefined || renderedTools.has(callId)) continue;
      renderedTools.add(callId);
      entries.push({ kind: "tool", pair });
      continue;
    }
    entries.push({ kind: "event", event });
  }
  return entries;
}

/**
 * Steering is a provider capability, not a UI preference: the reason is shown
 * instead of a disabled control with no explanation.
 */
export function steerCapabilityReason(run: Run | null): string | null {
  if (run === null) return "Start a run to send input.";
  if (run.status === "completed" || run.status === "failed") {
    return "The run has finished.";
  }
  if (run.status === "cancelled" || run.status === "reclaimed") {
    return "The run is no longer active.";
  }
  if (run.provider_capabilities?.mid_run_input === true) return null;
  // Hermes's Tier 2 transport answers one query and exits: its steering lives in
  // the interactive gateway, not in the one-shot run this engine starts. Saying
  // so beats a dead input box, and interrupt is the lever that does work.
  return run.platform === "hermes"
    ? "Hermes answers one query per run and cannot take input mid-run. Interrupt stops this attempt and keeps its transcript."
    : "This provider does not accept mid-run input.";
}

export function usageEntries(
  usage: Record<string, unknown>,
): Array<{ label: string; value: string }> {
  return Object.entries(usage)
    .filter(([, value]) => typeof value === "number" && Number.isFinite(value))
    .map(([key, value]) => ({ label: key, value: String(value) }));
}

export function eventSummary(event: Event): string {
  return (
    textField(event.payload, "message") ??
    textField(event.payload, "summary") ??
    event.type
      .replace(/^run\./, "")
      .replaceAll(".", " ")
      .replaceAll("_", " ")
  );
}

/**
 * The snapshot arrives when the board loads; the stream is what makes the
 * console live. Lifecycle events are folded over the snapshot so a terminal
 * run stops showing as running and its controls switch off.
 */
export function derivedRunStatus(
  events: readonly Event[],
  snapshot: Run["status"] | null,
): Run["status"] | null {
  let status = snapshot;
  for (const event of events) {
    switch (event.type) {
      case "run.queued":
        status = "queued";
        break;
      case "run.started":
      case "run.resumed":
        status = "running";
        break;
      case "run.paused":
        status = "paused";
        break;
      case "run.completed":
        status = "completed";
        break;
      case "run.failed":
        status = "failed";
        break;
      case "run.cancelled":
        status = "cancelled";
        break;
      case "run.reclaimed":
        status = "reclaimed";
        break;
      default:
        break;
    }
  }
  return status;
}

/** The command id an executor applied, if the stream reported one. */
export function appliedCommandId(events: readonly Event[]): number | null {
  let applied: number | null = null;
  for (const event of events) {
    if (event.type !== "run.command.applied") continue;
    const id = event.payload.command_id;
    if (typeof id === "number") applied = id;
  }
  return applied;
}

/**
 * How long a live run may go without an event before the console says it has
 * gone quiet. A provider at work emits usage and deltas; a minute of silence is
 * where "still running" stops being something the console can claim.
 */
export const STALL_THRESHOLD_MS = 60_000;

export interface RunLiveness {
  /** Age of the newest event or start, in ms; null when neither is known. */
  readonly silentForMs: number | null;
  /** True when the run is live and nothing has arrived for the threshold. */
  readonly stalled: boolean;
}

/**
 * A stalled run and a working one otherwise look identical: both say "running".
 * This states the silence as its own fact. Time is passed in, so the derivation
 * is testable without a clock, and a finished run is never called stalled — its
 * silence is what finishing looks like.
 */
export function runLiveness(
  events: readonly Event[],
  status: Run["status"] | null,
  nowMs: number,
  startedAt: string | null = null,
): RunLiveness {
  if (status !== "running" && status !== "queued") {
    return { silentForMs: null, stalled: false };
  }
  // A reported event is the run's own clock. The start is the fallback for a run
  // that has not reported anything yet, not a floor: a start stamped later than
  // the last event would otherwise hide the silence this exists to show.
  let newest = Number.NEGATIVE_INFINITY;
  for (const event of events) {
    const at = Date.parse(event.created_at);
    if (Number.isFinite(at) && at > newest) newest = at;
  }
  if (newest === Number.NEGATIVE_INFINITY && startedAt !== null) {
    const started = Date.parse(startedAt);
    if (Number.isFinite(started)) newest = started;
  }
  if (newest === Number.NEGATIVE_INFINITY) {
    return { silentForMs: null, stalled: false };
  }
  const silentForMs = Math.max(0, nowMs - newest);
  return { silentForMs, stalled: silentForMs >= STALL_THRESHOLD_MS };
}

/** "45s", "2m 05s": the console's wording for a silence it is reporting. */
export function formatSilence(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

export type ConsoleEntry =
  | {
      readonly kind: "tool";
      readonly key: string;
      readonly pair: ToolPair;
      /** When the call was launched. */
      readonly at: string;
    }
  | {
      readonly kind: "text";
      readonly key: string;
      readonly text: string;
      /** When the paragraph began; a sentence has no single moment of its own. */
      readonly at: string;
    }
  | {
      readonly kind: "event";
      readonly key: string;
      readonly event: Event;
      readonly at: string;
    };

/**
 * What the console reads. A provider streams its prose one token at a time, and
 * a console that shows a row per delta is a column of fragments rather than a
 * sentence, so consecutive deltas become one paragraph. Tool calls keep the line
 * they were launched with, which is the only part a person can act on.
 */
export function buildConsoleEntries(events: readonly Event[]): ConsoleEntry[] {
  const entries: ConsoleEntry[] = [];
  for (const entry of buildTimeline(events)) {
    if (entry.kind === "tool") {
      entries.push({
        kind: "tool",
        key: `tool_${entry.pair.tool_call_id}`,
        pair: entry.pair,
        at: entry.pair.started.created_at,
      });
      continue;
    }
    const text = textField(entry.event.payload, "text");
    const isDelta = entry.event.type === "assistant.message.delta";
    if (!isDelta || text === null) {
      entries.push({
        kind: "event",
        key: `event_${entry.event.id}`,
        event: entry.event,
        at: entry.event.created_at,
      });
      continue;
    }
    const last = entries.at(-1);
    if (last !== undefined && last.kind === "text") {
      entries[entries.length - 1] = {
        kind: "text",
        key: last.key,
        text: `${last.text}${text}`,
        at: last.at,
      };
      continue;
    }
    entries.push({
      kind: "text",
      key: `event_${entry.event.id}`,
      text,
      at: entry.event.created_at,
    });
  }
  return entries;
}

/** How much the run has done, said in the header rather than counted by eye. */
export function consoleSummary(events: readonly Event[]): {
  readonly toolCalls: number;
  readonly running: boolean;
} {
  const pairs = pairToolCalls(events);
  return {
    toolCalls: pairs.length,
    running: pairs.some((pair) => pair.finished === null),
  };
}
