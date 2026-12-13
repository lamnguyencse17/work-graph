"use client";

import { useEffect, useState } from "react";

/**
 * The current time, refreshed while `active`.
 *
 * A running console has to keep counting the silence it reports, and it has no
 * event to hang that on: nothing arrives while nothing happens. This is the one
 * clock in the app, and it lives here rather than in a component so the ban on
 * `setInterval` inside `components/` keeps its meaning — a ticker that reads the
 * wall clock is not a poll for provider state.
 */
export function useNow(active: boolean, intervalMs = 5_000): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => {
      clearInterval(timer);
    };
  }, [active, intervalMs]);
  return nowMs;
}
