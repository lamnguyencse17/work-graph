import { PROVIDER_EFFORT_LEVELS } from "@work-graph/contracts";
import type { Column, Run, StageNode, WorkNode } from "@work-graph/contracts";

export interface ColumnGroup {
  column: Column | null;
  nodes: WorkNode[];
}

export interface StageGroup {
  stage: StageNode | null;
  nodes: WorkNode[];
}

export interface ColumnSummary {
  total: number;
  active: number;
  waiting: number;
  failed: number;
  retries: number;
}

/** Terminal run statuses, stated once for every projection that needs them. */
const TERMINAL_RUN_STATUSES: ReadonlySet<Run["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
  "reclaimed",
]);

export function isTerminalRunStatus(status: Run["status"]): boolean {
  return TERMINAL_RUN_STATUSES.has(status);
}

export function isActiveRun(run: Pick<Run, "status">): boolean {
  return !isTerminalRunStatus(run.status);
}

/**
 * A platform as a reader sees it. The wire value is a slug, and two surfaces
 * already needed the same words: a card that falls back to the platform when no
 * profile is set, and the note that names the executor a live run recorded.
 */
export function platformLabel(platform: Run["platform"]): string {
  return platform === "hermes" ? "Hermes" : "Claude Code";
}

/**
 * The platforms an executor can be chosen from. The override form renders this
 * list, so a platform the engine learns about is offered once it is named in
 * `platformLabel` — not in a second hardcoded block of `<option>`s.
 */
export const PLATFORM_OPTIONS: ReadonlyArray<{
  value: Run["platform"];
  label: string;
}> = [
  { value: "hermes", label: platformLabel("hermes") },
  { value: "claude", label: platformLabel("claude") },
];

/**
 * The effort levels each CLI documents in `--help` today. The form offers these
 * until `GET /api/platforms` answers, because that call re-reads the levels and
 * a CLI that grows one must show it without a code change.
 */
export const DOCUMENTED_EFFORT_LEVELS: Record<Run["platform"], string[]> = {
  hermes: [...PROVIDER_EFFORT_LEVELS.hermes],
  claude: [...PROVIDER_EFFORT_LEVELS.claude],
};

export function groupNodesByColumn(
  columns: readonly Column[],
  nodes: readonly WorkNode[],
): ColumnGroup[] {
  const ordered = [...columns].sort((left, right) => left.order - right.order);
  const columnIds = new Set(ordered.map((column) => column.id));
  const byColumn = new Map<string, WorkNode[]>();
  const unmatched: WorkNode[] = [];

  for (const node of nodes) {
    if (node.stage_node_id === null || !columnIds.has(node.stage_node_id)) {
      unmatched.push(node);
      continue;
    }
    const group = byColumn.get(node.stage_node_id);
    if (group === undefined) byColumn.set(node.stage_node_id, [node]);
    else group.push(node);
  }

  const groups: ColumnGroup[] = ordered.map((column) => ({
    column,
    nodes: (byColumn.get(column.id) ?? []).sort((left, right) =>
      left.title.localeCompare(right.title),
    ),
  }));

  if (unmatched.length > 0) {
    groups.push({
      column: null,
      nodes: unmatched.sort((left, right) =>
        left.title.localeCompare(right.title),
      ),
    });
  }

  return groups;
}

export function groupWorkNodesByStage(
  stages: readonly StageNode[],
  nodes: readonly WorkNode[],
): StageGroup[] {
  const ordered = [...stages].sort((left, right) => left.order - right.order);
  const stageIds = new Set(ordered.map((stage) => stage.id));
  const byStage = new Map<string, WorkNode[]>();
  const interstitial: WorkNode[] = [];

  for (const node of nodes) {
    if (node.stage_node_id === null || !stageIds.has(node.stage_node_id)) {
      interstitial.push(node);
      continue;
    }
    const group = byStage.get(node.stage_node_id);
    if (group === undefined) byStage.set(node.stage_node_id, [node]);
    else group.push(node);
  }

  const groups: StageGroup[] = ordered.map((stage) => ({
    stage,
    nodes: (byStage.get(stage.id) ?? []).sort((left, right) =>
      left.title.localeCompare(right.title),
    ),
  }));

  if (interstitial.length > 0) {
    groups.push({
      stage: null,
      nodes: interstitial.sort((left, right) =>
        left.title.localeCompare(right.title),
      ),
    });
  }

  return groups;
}

/**
 * The newest run for each node. Attempt decides first — a retry is later than
 * the run it replaces even when its row was written earlier — and id breaks a
 * tie, so the canvas and the inspector pick the same run.
 */
export function latestRunByNode(runs: readonly Run[]): Map<string, Run> {
  const latest = new Map<string, Run>();
  for (const run of runs) {
    const current = latest.get(run.node_id);
    if (
      current === undefined ||
      run.attempt > current.attempt ||
      (run.attempt === current.attempt && run.id > current.id)
    ) {
      latest.set(run.node_id, run);
    }
  }
  return latest;
}

/**
 * Whether deleting this task would discard run history. Runs are the audit
 * trail, so a task that has any run is archived rather than deleted — and the
 * confirmation has to say which one is about to happen.
 */
export function hasRunHistory(
  node: Pick<WorkNode, "id" | "last_run_id">,
  runs: readonly Run[],
): boolean {
  return (
    node.last_run_id !== null || runs.some((run) => run.node_id === node.id)
  );
}

/**
 * What the lane is doing now, plus how much trouble it has had. Active, waiting
 * and failed describe each card's latest run — a card that completed after seven
 * failures is not a failed card — while retries counts the failed attempts in the
 * lane's history, which is the number you want when deciding whether to keep going.
 */
export function summarizeColumn(
  nodes: readonly WorkNode[],
  runs: readonly Run[],
): ColumnSummary {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const latest = new Map<string, Run>();
  for (const run of runs) {
    if (!nodeIds.has(run.node_id)) continue;
    const current = latest.get(run.node_id);
    if (current === undefined || run.id > current.id)
      latest.set(run.node_id, run);
  }

  let active = 0;
  let waiting = 0;
  let failed = 0;
  for (const run of latest.values()) {
    if (
      [
        "queued",
        "starting",
        "running",
        "paused",
        "review",
        "completing",
      ].includes(run.status)
    ) {
      active += 1;
    }
    if (["waiting_input", "waiting_approval"].includes(run.status))
      waiting += 1;
    if (["failed", "cancelled", "reclaimed"].includes(run.status)) failed += 1;
  }

  const retries = runs.reduce((count, run) => {
    if (!nodeIds.has(run.node_id)) return count;
    if (!["failed", "cancelled", "reclaimed"].includes(run.status))
      return count;
    if (
      run.retryability === undefined ||
      run.retryability === "not_applicable"
    ) {
      return count;
    }
    return count + 1;
  }, 0);

  return { total: nodes.length, active, waiting, failed, retries };
}
