"use client";

import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type SyntheticEvent,
} from "react";
import type { Edge, Run, WorkNode } from "@work-graph/contracts";
import { Play, Save, X } from "lucide-react";
import { useBoard } from "./board-context";
import { Dependencies } from "./node-dependencies";
import { NodeArtifactsPanel } from "./node-artifacts-panel";
import { NodeOutputPanel } from "./node-output-panel";
import { NodeThreadPanel } from "./node-thread-panel";
import { ErrorList } from "./error-list";
import { HumanActionNotice } from "./human-action-notice";
import { StageOverrideFields } from "./stage-override-fields";
import type { UpdateNodeInput } from "@/lib/types";
import { RunConsole } from "./run-console";
import { api, type ExecutorResolution } from "@/lib/api";
import {
  isTerminalRunStatus,
  latestRunByNode,
  platformLabel,
} from "@/lib/view-model";
import { dependencyCountLine, partitionEdges } from "@/lib/edge-summary";
import { describeError, type ErrorReport } from "@/lib/errors";
import { deriveNodePolicyView, type RetryOffer } from "@/lib/node-run-view";
import { boardDefaultsOf } from "@/lib/board-defaults";
import { describeRunReadiness } from "@/lib/run-readiness";

export function NodeWorkPanel({ node }: { node: WorkNode }) {
  const board = useBoard();
  const [tab, setTab] = useState<
    "overview" | "thread" | "artifacts" | "output" | "run" | "dependencies"
  >("overview");
  // The request being written, and the copies quoted into it, live here rather
  // than in the thread panel: a tab switch unmounts its panel, and text a person
  // typed must survive looking at another tab.
  const [request, setRequest] = useState("");
  const [retrying, setRetrying] = useState(false);
  const [acceptanceCriteriaText, setAcceptanceCriteriaText] = useState(
    node.acceptance_criteria.join("\n"),
  );
  const stage = board.graph?.stage_nodes.find(
    (item) => item.id === node.stage_node_id,
  );
  // Everything about the node's policy and its runs comes from one derivation,
  // including the inherited fallbacks the override form prefills with. The
  // interstitial branch below is not a work node and has no policy at all.
  const policy =
    node.stage_node_id === null
      ? null
      : deriveNodePolicyView({
          node,
          stage,
          runs: board.graph?.runs ?? [],
          profiles: board.profiles,
          boardDefaults: boardDefaultsOf(board.graph),
        });
  const [overridePolicy, setOverridePolicy] = useState(
    policy?.overridden ?? false,
  );
  const runHeadingId = useId();
  const runReasonId = useId();
  const [starting, setStarting] = useState(false);
  const [startedRun, setStartedRun] = useState<Run | null>(null);
  const [startReport, setStartReport] = useState<ErrorReport | null>(null);
  // The engine decides whether this node can run, and this panel renders that
  // verdict instead of re-deriving the resolution walk. A failed check leaves
  // Run disabled rather than enabling it on an assumption.
  const [resolution, setResolution] = useState<ExecutorResolution | null>(null);
  const [checkingResolution, setCheckingResolution] = useState(
    node.stage_node_id !== null,
  );
  const [checkReport, setCheckReport] = useState<ErrorReport | null>(null);
  const checkGeneration = useRef(0);
  const canRun = policy !== null;

  const checkResolution = useCallback(async () => {
    if (!canRun) return;
    const generation = ++checkGeneration.current;
    setCheckingResolution(true);
    setCheckReport(null);
    try {
      const result = await api.executorResolution(node.id);
      if (generation !== checkGeneration.current) return;
      setResolution(result.resolution);
    } catch (error) {
      if (generation !== checkGeneration.current) return;
      setResolution(null);
      setCheckReport(describeError(error));
    } finally {
      if (generation === checkGeneration.current) setCheckingResolution(false);
    }
  }, [canRun, node.id]);

  useEffect(() => {
    if (!canRun) {
      setCheckingResolution(false);
      return;
    }
    setResolution(null);
    void checkResolution();
    return () => {
      checkGeneration.current += 1;
    };
  }, [canRun, checkResolution]);

  const readiness = describeRunReadiness(resolution, board.profiles);
  const latestRun =
    latestRunByNode(board.graph?.runs ?? []).get(node.id) ?? null;
  const shownRun =
    startedRun !== null && (latestRun === null || startedRun.id >= latestRun.id)
      ? startedRun
      : latestRun;
  // A settled run is the moment its executor snapshot may differ from what the
  // node now names; ask the engine again once the run reaches a terminal state.
  // A live run owns the executor it started with, so the button says so instead
  // of inviting a second start the engine would refuse.
  const liveRun =
    latestRun !== null && !isTerminalRunStatus(latestRun.status)
      ? latestRun
      : null;
  const settledStatus = latestRun?.status ?? null;
  const previousStatus = useRef<string | null>(settledStatus);
  useEffect(() => {
    const previous = previousStatus.current;
    previousStatus.current = settledStatus;
    if (
      previous === settledStatus ||
      latestRun === null ||
      !isTerminalRunStatus(latestRun.status)
    ) {
      return;
    }
    void checkResolution();
  }, [checkResolution, latestRun, settledStatus]);
  const [draft, setDraft] = useState<UpdateNodeInput>({
    title: node.title,
    body: node.body,
    executor_platform: node.executor_platform,
    executor_profile_id: node.executor_profile_id,
    model_override: node.model_override,
    reviewer_profile_id: node.reviewer_profile_id,
    review_required: node.review_required,
    allow_decompose_override: node.allow_decompose_override,
    retry_policy: node.retry_policy,
  });
  const [pending, setPending] = useState(false);
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([]);
  // What the person asked for while the form held an edit they had not saved. The
  // action waits here until they say which they meant, so a stray click on a tab
  // cannot throw away typing.
  const [pendingLeave, setPendingLeave] = useState<null | (() => void)>(null);
  // What the form was filled with, kept so the save button can say whether there is
  // anything to save. A form whose button is live when nothing changed asks the
  // reader to re-send data the engine already has, and hides which edits landed.
  const firstDraft = useRef(draft).current;
  const criteriaAtOpen = node.acceptance_criteria.join("\n");
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(firstDraft) ||
    acceptanceCriteriaText !== criteriaAtOpen;
  /**
   * Runs a navigation the person asked for, or holds it until they have said what
   * to do with the edit the form is holding. The held action is the one they asked
   * for, not a guess at it.
   */
  function leave(action: () => void): void {
    if (!dirty) {
      action();
      return;
    }
    setPendingLeave(() => action);
  }
  const profiles = board.profiles.filter(
    (profile) => profile.platform === draft.executor_platform,
  );
  const reviewerProfiles = board.profiles.filter(
    (profile) => profile.id !== draft.executor_profile_id,
  );
  const models =
    profiles.find((profile) => profile.id === draft.executor_profile_id)
      ?.models ?? [];
  /**
   * A quote lands in the request, and the reader stays in the file they were
   * reading: quoting is a note taken while reading, and a tab switch would trade
   * the page for the sentence about it.
   */
  function quoteIntoRequest(quote: string): void {
    setRequest((current) =>
      current.trim().length === 0 ? `${quote}\n` : `${current}\n${quote}\n`,
    );
  }

  const connections =
    board.graph?.edges.filter(
      (edge) =>
        edge.source_node_id === node.id || edge.target_node_id === node.id,
    ) ?? [];
  // Whether the card has a run in flight. The Run tab says so with a dot, because a
  // run that is working is the one fact a person opens this surface to check.
  const latestRunIsLive =
    shownRun !== null &&
    (shownRun.status === "running" ||
      shownRun.status === "queued" ||
      shownRun.status === "completing");

  // The strip's views, in order. Only a view whose number is already in hand carries
  // a count: the thread and artifact panels fetch their own contents, and a badge
  // that guessed at them would be worse than no badge.
  const TABS: Array<{
    id: typeof tab;
    label: string;
    count?: () => number;
    live?: boolean;
  }> = [
    { id: "overview", label: "Overview" },
    { id: "thread", label: "Thread" },
    { id: "artifacts", label: "Artifacts" },
    { id: "output", label: "Output" },
    { id: "run", label: "Run", live: latestRunIsLive },
    {
      id: "dependencies",
      label: "Dependencies",
      count: () => connections.length,
    },
  ];
  if (policy === null) {
    return (
      <aside
        className="node-inspector"
        aria-label={`Workspace for ${node.title}`}
      >
        <WorkspaceHeader
          node={node}
          connections={connections}
          onClose={() => board.selectNode(null)}
        />
        <div className="inspector-body">
          <div className="inspector-section-title">Placement</div>
          <p>Between stages</p>
          <div className="inspector-section-title">Goal</div>
          <p>{node.body || "No goal set."}</p>
          <p>
            Interstitial work can be inspected here. Editing and execution
            controls are not yet available.
          </p>
        </div>
      </aside>
    );
  }

  const { executorSplit, inherited, retryOffer } = policy;
  // The sentence belongs here: the derivation decides that the run and the node
  // disagree, and the panel is what knows how to say it.
  const executorChangeNote =
    executorSplit === null
      ? null
      : `Run #${executorSplit.runId} keeps the executor it recorded when it ` +
        `started (${
          executorSplit.profileName === null
            ? platformLabel(executorSplit.platform)
            : `${platformLabel(executorSplit.platform)} · ${executorSplit.profileName}`
        }). The change takes effect on the next run.`;

  function enableOverride() {
    setOverridePolicy(true);
    setDraft((current) => ({
      ...current,
      executor_platform:
        current.executor_platform ?? inherited.profile?.platform ?? null,
      executor_profile_id:
        current.executor_profile_id ?? inherited.profile?.id ?? null,
      reviewer_profile_id:
        current.reviewer_profile_id ?? inherited.reviewer?.id ?? null,
      retry_policy: current.retry_policy ?? inherited.retryPolicy,
    }));
  }

  function useInheritedPolicy() {
    setOverridePolicy(false);
    setDraft((current) => ({
      ...current,
      executor_platform: null,
      executor_profile_id: null,
      model_override: null,
      reviewer_profile_id: null,
      review_required: false,
      retry_policy: inherited.retryPolicy,
    }));
  }

  async function startRun() {
    setStarting(true);
    setStartReport(null);
    try {
      const run = await board.startRun(node.id);
      setStartedRun(run);
    } catch (failure) {
      // The engine's own message and issue list; a race that closed the
      // executor after this panel rendered says which level went empty.
      setStartReport(describeError(failure));
    } finally {
      setStarting(false);
      // A queued run may have changed the node's effective executor between
      // the check and the click; ask again rather than trust the old answer.
      void checkResolution();
    }
  }

  async function retryOnCurrentExecutor(offer: RetryOffer) {
    setRetrying(true);
    try {
      await board.retryRun(offer.run.id, {
        platform: offer.platform,
        executor_profile_id: offer.profileId,
      });
    } catch {
      // The shared error banner carries the actionable message.
    } finally {
      setRetrying(false);
    }
  }

  async function save(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    try {
      await board.updateNode(node.id, {
        ...draft,
        acceptance_criteria: acceptanceCriteriaText
          .split(/\r?\n/)
          .map((item) => item.trim())
          .filter(Boolean),
        ...(overridePolicy
          ? {}
          : {
              executor_platform: null,
              executor_profile_id: null,
              model_override: null,
              reviewer_profile_id: null,
              review_required: false,
              retry_policy: inherited.retryPolicy,
            }),
      });
    } catch {
      // The shared error banner carries the actionable message.
    } finally {
      setPending(false);
    }
  }

  return (
    <aside
      className="node-inspector"
      aria-label={`Workspace for ${node.title}`}
    >
      <WorkspaceHeader
        node={node}
        connections={connections}
        onClose={() => leave(() => board.selectNode(null))}
      />
      {/* A tab bar, as a screen reader has always meant one: one stop in the tab
          order, arrow keys between the tabs, and each panel labelled by the tab that
          owns it. `aria-pressed` on five plain buttons announced five toggles and
          gave the reader no way to know which view was showing. */}
      <div
        className="inspector-tabs"
        role="tablist"
        aria-label="Node workspace views"
      >
        {TABS.map((entry, index) => {
          const selected = tab === entry.id;
          const count = entry.count?.() ?? null;
          return (
            <button
              key={entry.id}
              type="button"
              role="tab"
              id={`node-tab-${entry.id}`}
              aria-selected={selected}
              aria-controls={`node-tabpanel-${entry.id}`}
              tabIndex={selected ? 0 : -1}
              ref={(element) => {
                tabRefs.current[index] = element;
              }}
              onClick={() => leave(() => setTab(entry.id))}
              onKeyDown={(event) => {
                const last = TABS.length - 1;
                const next =
                  event.key === "ArrowRight"
                    ? index === last
                      ? 0
                      : index + 1
                    : event.key === "ArrowLeft"
                      ? index === 0
                        ? last
                        : index - 1
                      : event.key === "Home"
                        ? 0
                        : event.key === "End"
                          ? last
                          : null;
                if (next === null) return;
                const target = TABS[next];
                if (target === undefined) return;
                event.preventDefault();
                setTab(target.id);
                tabRefs.current[next]?.focus();
              }}
            >
              {entry.label}
              {entry.live === true ? (
                <span
                  className="tab-live-dot"
                  title="A run is working"
                  aria-hidden="true"
                />
              ) : null}
              {count === null || count === 0 ? null : (
                <span className="tab-count" aria-hidden="true">
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {pendingLeave === null ? null : (
        <div className="unsaved-warning" role="alert">
          <span>This task has changes you have not saved.</span>
          <button type="button" onClick={() => setPendingLeave(null)}>
            Keep editing
          </button>
          <button
            type="button"
            className="danger-quiet"
            onClick={() => {
              const go = pendingLeave;
              setPendingLeave(null);
              go();
            }}
          >
            Discard changes
          </button>
        </div>
      )}

      <div
        role="tabpanel"
        id={`node-tabpanel-${tab}`}
        aria-labelledby={`node-tab-${tab}`}
        className="inspector-panel"
      >
        {tab === "thread" ? (
          <NodeThreadPanel
            node={node}
            draft={request}
            onDraftChange={setRequest}
          />
        ) : null}

        {tab === "artifacts" ? (
          <NodeArtifactsPanel node={node} onQuote={quoteIntoRequest} />
        ) : null}

        {tab === "output" ? <NodeOutputPanel node={node} /> : null}

        {tab === "run" ? <RunConsole node={node} /> : null}

        {tab === "overview" ? (
          <form
            className="inspector-body"
            onSubmit={(event) => {
              void save(event);
            }}
          >
            <label>
              Title
              <input
                value={draft.title ?? ""}
                onChange={(event) =>
                  setDraft({ ...draft, title: event.currentTarget.value })
                }
                required
              />
            </label>
            <label>
              Goal
              <textarea
                rows={4}
                value={draft.body ?? ""}
                onChange={(event) =>
                  setDraft({ ...draft, body: event.currentTarget.value })
                }
              />
            </label>
            <div className="inspector-section-title">Stage policy</div>
            {stage ? (
              <div className="policy-summary">
                <strong>Inherited from {stage.title}</strong>
                <span>
                  WIP limit: {stage.stage.policy.wip_limit ?? "unlimited"}
                </span>
                <span>
                  Maximum attempts: {inherited.retryPolicy.max_attempts}
                </span>
                <span>Executor: {inherited.profile?.name ?? "unassigned"}</span>
                <span>
                  Reviewer: {inherited.reviewer?.name ?? "unassigned"}
                </span>
              </div>
            ) : (
              <p>Stage policy is unavailable for this node.</p>
            )}
            {executorChangeNote === null ? null : (
              <p className="muted" role="note">
                {executorChangeNote}
              </p>
            )}
            <HumanActionNotice node={node} run={shownRun} />
            <section className="run-launch" aria-labelledby={runHeadingId}>
              <div className="inspector-section-title" id={runHeadingId}>
                Run
              </div>
              {checkingResolution ? (
                <p className="run-state-line" role="status">
                  Checking whether this task can run…
                </p>
              ) : readiness.ready && readiness.executorLabel !== null ? (
                <p className="run-executor">
                  Executor: {readiness.executorLabel}
                </p>
              ) : null}
              <div className="run-launch-row">
                <button
                  type="button"
                  className="button primary"
                  disabled={
                    checkingResolution ||
                    !readiness.ready ||
                    starting ||
                    liveRun !== null
                  }
                  title={
                    liveRun !== null
                      ? `Run #${liveRun.id} is still going`
                      : checkingResolution
                        ? "Checking whether this task can run"
                        : (readiness.reason ?? undefined)
                  }
                  aria-busy={checkingResolution || undefined}
                  aria-describedby={
                    checkingResolution || readiness.reason === null
                      ? undefined
                      : runReasonId
                  }
                  onClick={() => void startRun()}
                >
                  <Play size={15} aria-hidden="true" />
                  {liveRun !== null
                    ? "Running…"
                    : starting
                      ? "Starting…"
                      : "Run"}
                </button>
                {shownRun === null ? null : (
                  <span className="run-state-line" role="status">
                    Run #{shownRun.id} · {shownRun.status}
                  </span>
                )}
              </div>
              {checkingResolution || readiness.reason === null ? null : (
                <p className="run-reason" id={runReasonId}>
                  {readiness.reason}
                  {readiness.nextAction === null
                    ? null
                    : ` ${readiness.nextAction}`}
                </p>
              )}
              {checkReport === null ? null : (
                <>
                  <ErrorList report={checkReport} />
                  <button
                    type="button"
                    className="button secondary"
                    onClick={() => void checkResolution()}
                  >
                    Check again
                  </button>
                </>
              )}
              {startReport === null ? null : <ErrorList report={startReport} />}
            </section>
            {retryOffer === null ? null : (
              <button
                type="button"
                className="button secondary"
                disabled={retrying}
                onClick={() => void retryOnCurrentExecutor(retryOffer)}
              >
                {retrying
                  ? "Starting a new run…"
                  : `Retry run #${retryOffer.run.id} on ${platformLabel(
                      retryOffer.platform,
                    )}`}
              </button>
            )}
            {stage && !overridePolicy ? (
              <button
                type="button"
                className="button secondary"
                onClick={enableOverride}
              >
                Override stage policy
              </button>
            ) : null}
            {stage && overridePolicy ? (
              <StageOverrideFields
                draft={draft}
                onChange={(patch) =>
                  setDraft((current) => ({ ...current, ...patch }))
                }
                profiles={profiles}
                reviewerProfiles={reviewerProfiles}
                models={models}
                inheritedRetryPolicy={inherited.retryPolicy}
                onUseInherited={useInheritedPolicy}
              />
            ) : null}
            {stage ? (
              <>
                <div className="inspector-section-title">Triage pickup</div>
                <label>
                  Decomposition
                  <select
                    value={
                      draft.allow_decompose_override === null ||
                      draft.allow_decompose_override === undefined
                        ? "inherit"
                        : draft.allow_decompose_override
                          ? "allow"
                          : "refuse"
                    }
                    onChange={(event) => {
                      const next = event.currentTarget.value;
                      setDraft((current) => ({
                        ...current,
                        allow_decompose_override:
                          next === "inherit" ? null : next === "allow",
                      }));
                    }}
                  >
                    <option value="inherit">
                      Inherit from {stage.title} (
                      {(stage.stage.policy.allow_decompose ??
                      board.graph?.board?.allow_decompose ??
                      false)
                        ? "allowed"
                        : "forbidden"}
                      )
                    </option>
                    <option value="allow">
                      Allowed — the pickup may split this card
                    </option>
                    <option value="refuse">Refused — keep it one card</option>
                  </select>
                </label>
                <p className="field-hint">
                  A card the pickup may split becomes the fan-in: every child
                  blocks it, and it closes after they do.
                </p>
              </>
            ) : null}
            <div className="inspector-section-title">Acceptance criteria</div>
            <label>
              One criterion per line
              <textarea
                rows={4}
                value={acceptanceCriteriaText}
                onChange={(event) =>
                  setAcceptanceCriteriaText(event.currentTarget.value)
                }
              />
            </label>
            <button
              type="submit"
              className="button primary inspector-save"
              disabled={pending || !dirty}
            >
              <Save size={15} /> {pending ? "Saving" : "Save changes"}
            </button>
          </form>
        ) : null}

        {tab === "dependencies" ? (
          <Dependencies node={node} connections={connections} />
        ) : null}
      </div>
    </aside>
  );
}

function WorkspaceHeader({
  node,
  connections,
  onClose,
}: {
  node: WorkNode;
  connections: Edge[];
  onClose: () => void;
}) {
  const { outgoing, incoming } = partitionEdges(node.id, connections);
  const countLine = dependencyCountLine(outgoing.length, incoming.length);
  return (
    <header className="inspector-header">
      <div>
        <h2>{node.title}</h2>
        {countLine === null ? null : (
          <span className="muted dependency-count">{countLine}</span>
        )}
      </div>
      <button
        type="button"
        className="icon-button"
        onClick={onClose}
        aria-label="Close workspace"
      >
        <X size={18} />
      </button>
    </header>
  );
}
