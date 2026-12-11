/**
 * One way to turn provider usage records into the figure a run stands behind.
 *
 * A turn reports the same tokens more than once — Anthropic's stream carries
 * `message_start`, `message_delta`, an `assistant` message and a terminal
 * `result`, and those overlap rather than add — so records are grouped by turn and
 * each key within a turn takes its largest value. Records without a turn are one
 * attempt, which covers Hermes's single terminal record.
 *
 * Both callers use this: a run folds the payloads it stored as events, and a
 * question folds the stream it held in memory. Two definitions of the same number
 * would drift the first time a provider reported a second turn.
 */
export interface UsageRecord {
  readonly usage: Record<string, unknown> | null;
  readonly turn?: number;
}

export function foldUsage(
  records: Iterable<UsageRecord>,
): Record<string, number> | null {
  const perTurn = new Map<number, Map<string, number>>();
  for (const record of records) {
    const usage = record.usage;
    if (usage === null || typeof usage !== "object" || Array.isArray(usage)) {
      continue;
    }
    const turn = typeof record.turn === "number" ? record.turn : 1;
    const totals = perTurn.get(turn) ?? new Map<string, number>();
    for (const [key, value] of Object.entries(usage)) {
      if (typeof value !== "number" || !Number.isFinite(value)) continue;
      totals.set(key, Math.max(totals.get(key) ?? 0, value));
    }
    perTurn.set(turn, totals);
  }
  if (perTurn.size === 0) return null;
  const summed = new Map<string, number>();
  for (const totals of perTurn.values()) {
    for (const [key, value] of totals) {
      summed.set(key, (summed.get(key) ?? 0) + value);
    }
  }
  return summed.size === 0 ? null : Object.fromEntries(summed);
}
