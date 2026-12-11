import {
  runSchema,
  RUN_STATUS_CLASS,
  type Run,
  type RunStatus,
} from "@work-graph/contracts";

export const LIVE_RUN_STATUSES = (
  Object.keys(RUN_STATUS_CLASS) as RunStatus[]
).filter((status) => {
  const statusClass = RUN_STATUS_CLASS[status];
  return (
    statusClass !== "terminal_success" && statusClass !== "terminal_failure"
  );
});

export const LEASED_RUN_STATUSES = LIVE_RUN_STATUSES.filter(
  (status) => status !== "queued",
);

/**
 * Statuses from which a run's executor may still write and from which it may
 * still settle. A run blocked on a dialog has not given up its run, so waiting
 * statuses belong to the same set as `starting` and `running`; three fences
 * (queue ownership writes, terminal settlement, and the settlement guards in
 * the supervisor) must agree on it, so it lives here once.
 */
export const SETTLEABLE_RUN_STATUSES: readonly RunStatus[] = [
  "starting",
  "running",
  "waiting_input",
  "waiting_approval",
];

/** One canonical lifecycle for repository and queue mutations. */
export const RUN_STATUS_TRANSITIONS: Record<RunStatus, readonly RunStatus[]> = {
  queued: ["queued", "starting", "failed", "cancelled"],
  starting: [
    "starting",
    "queued",
    "running",
    "failed",
    "cancelled",
    "reclaimed",
  ],
  running: [
    "running",
    "paused",
    "waiting_input",
    "waiting_approval",
    "review",
    "completing",
    "completed",
    "failed",
    "cancelled",
    "reclaimed",
  ],
  paused: ["paused", "running", "failed", "cancelled", "reclaimed"],
  // A waiting run completes when its provider finishes on its own; the settle
  // expires whatever dialog was still open, so the two cannot disagree.
  waiting_input: [
    "waiting_input",
    "running",
    "paused",
    "completing",
    "completed",
    "failed",
    "cancelled",
    "reclaimed",
  ],
  waiting_approval: [
    "waiting_approval",
    "running",
    "paused",
    "completing",
    "completed",
    "failed",
    "cancelled",
    "reclaimed",
  ],
  review: [
    "review",
    "running",
    "completing",
    "completed",
    "failed",
    "cancelled",
    "reclaimed",
  ],
  completing: ["completing", "completed", "failed", "cancelled", "reclaimed"],
  completed: ["completed"],
  failed: ["failed"],
  cancelled: ["cancelled"],
  reclaimed: ["reclaimed"],
};

export function assertRunStatusTransition(
  fromStatus: RunStatus,
  toStatus: RunStatus,
): void {
  if (fromStatus === toStatus) return;
  if (!RUN_STATUS_TRANSITIONS[fromStatus].includes(toStatus)) {
    throw new Error(
      `Run status transition from ${fromStatus} to ${toStatus} is not allowed.`,
    );
  }
}

export function validateRunMutation(current: Run, changes: Partial<Run>): Run {
  const candidate = runSchema.parse({ ...current, ...changes });
  assertRunStatusTransition(current.status, candidate.status);
  return candidate;
}
