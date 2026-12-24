import { execFile } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
} from "@playwright/test";
import {
  dataRoot,
  engineUrl,
  localToken,
  standingBoardName,
  standingCommand,
  standingNodeTitle,
  standingReplayNodeTitle,
  standingResumeNodeTitle,
} from "./env";
import { openBoard, openInspector } from "./fixtures";

/**
 * The two halves of a standing permission, and the one press that ends a
 * hand-off, driven from the browser against the engine the suite starts.
 *
 * Neither behaviour is a property of the panel alone: a rule the checkbox grants
 * has to reach the engine's store and then answer the *next* ask on its own, and
 * a resumed card has to carry the person's note into the run that continues it.
 * So every assertion about state is made over HTTP, against the engine, and only
 * the press itself is made in the browser.
 *
 * The "next ask" is the one thing this stack cannot raise on its own: an ask
 * exists only because an adapter reported one, and the deterministic engine runs
 * with no adapter attached. `apps/engine/scripts/standing-approval-probe.ts` is
 * the engine's own answer to that — it starts a run on the standing board's free
 * node through the engine's command service and drives the real `RunSupervisor`
 * with a scripted provider, exactly as the engine's unit suite does, against the
 * same database this engine is serving. The rule, the match, the durable command
 * and the audit event are all the engine's; the spec reads every one of them back
 * over HTTP.
 */

/**
 * The seeded board's id, which the URLs need. The seed writes it as a literal of
 * its own — a board's id is part of the fixture like its stage ids — and the
 * names travel through `env.ts` because the assertions compare against them.
 */
const standingBoardId = "b_e2e_standing";

const engineDir = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "engine",
);
const execFileAsync = promisify(execFile);

const headers = { authorization: `Bearer ${localToken}` };

interface RulesResponse {
  live: string[];
  rules: {
    pattern: string;
    createdBy: string;
    createdAt: string;
    revokedAt: string | null;
  }[];
}

interface GraphResponse {
  work_nodes: { id: string; title: string }[];
  runs: { id: number; node_id: string; created_at: string }[];
  interactions: {
    id: string;
    node_id: string;
    run_id: number;
    status: string;
    response: { responded_by?: string; note?: string | null } | null;
  }[];
}

interface CommandsResponse {
  commands: {
    kind: string;
    state: string;
    created_at: string;
    payload: {
      interaction_id?: string;
      response?: { responded_by?: string; approved?: boolean };
    };
  }[];
}

interface CommentsResponse {
  comments: {
    id: string;
    author: string;
    body: string;
    created_at: string;
  }[];
}

/** What the probe prints once the rule has answered the ask it raised. */
interface ProbeResult {
  run_id: number;
  interaction_id: string;
  status: string;
  responded_by: string | null;
  answer_commands: number;
}

test("remembers a command for the board, then does not ask again", async ({
  page,
  request,
}) => {
  await openBoard(page, standingBoardName);
  await openInspector(page, standingNodeTitle);

  // The ask the seed left waiting is about a command, which is the only shape a
  // standing rule can stand in for: a rule names one command and nothing wider.
  const panel = page.getByRole("region", { name: "Waiting dialog" });
  await expect(panel).toBeVisible();
  await expect(panel.locator(".interaction-type")).toHaveText("Approval");
  await expect(panel.locator(".interaction-details-body")).toContainText(
    standingCommand,
  );

  // Remembering is a separate, unchecked choice: pressing Approve must not grant
  // a standing permission by itself, so the checkbox starts off and the person
  // has to say so.
  const remember = panel.getByRole("checkbox", {
    name: `Remember ${standingCommand} for this board`,
    exact: true,
  });
  await expect(remember).toBeVisible();
  await expect(remember).not.toBeChecked();
  await remember.check();
  await expect(remember).toBeChecked();

  const approve = panel.getByRole("button", { name: "Approve" });
  await expect(approve).toBeEnabled();
  await approve.click();

  // The press does both things or neither: a rule the engine refused would show
  // here instead of an answer being sent.
  await expect(panel.locator(".interaction-error")).toHaveCount(0);
  await expect(panel.getByRole("status")).toHaveText("Answer sent.");

  // The grant the checkbox made is the board's, listed as live by the engine.
  const rules = await readRules(request);
  expect(rules.live).toEqual([standingCommand]);
  expect(rules.rules).toHaveLength(1);
  expect(rules.rules[0]).toMatchObject({
    pattern: standingCommand,
    // The one human this local engine has: the route records who granted it.
    createdBy: "human_local",
    revokedAt: null,
  });

  // The panel keeps its promise before it spends it: the rule was stored before
  // the approval was sent, so a run answered with a permission that does not
  // exist cannot happen.
  const beforeProbe = await readGraph(request);
  const blocked = beforeProbe.work_nodes.find(
    (node) => node.title === standingNodeTitle,
  );
  expect(
    blocked,
    "the seeded standing node is in the board graph",
  ).toBeDefined();
  const blockedRun = beforeProbe.runs
    .filter((run) => run.node_id === blocked!.id)
    .sort((left, right) => right.id - left.id)[0];
  expect(blockedRun, "the standing node has a run to answer").toBeDefined();
  const answer = (await readCommands(request, blockedRun!.id)).commands.find(
    (command) => command.kind === "answer",
  );
  expect(answer, "the approved panel sent an answer").toBeDefined();
  expect(answer!.payload.response?.responded_by).toBe("human");
  expect(
    Date.parse(rules.rules[0]!.createdAt) <= Date.parse(answer!.created_at),
    "the rule was granted before the answer it accompanied was sent",
  ).toBe(true);

  // The second run on the board: the same command, asked again. No click.
  const probe = await replayAsk();
  expect(probe.status).toBe("approved");
  expect(probe.responded_by).toBe("board_standing_rule");
  // The engine handed the answer to the executor the ask came from, which is
  // how the run stops waiting at all.
  expect(probe.answer_commands).toBe(1);

  // Read back from the engine under test: the ask it recorded is resolved, by
  // the board's rule rather than a person, and the note names the pattern.
  const graph = await readGraph(request);
  const replay = graph.work_nodes.find(
    (node) => node.title === standingReplayNodeTitle,
  );
  expect(replay, "the replay node is in the board graph").toBeDefined();
  expect(
    graph.runs.some(
      (run) => run.node_id === replay!.id && run.id === probe.run_id,
    ),
    "the probe's run belongs to the replay node",
  ).toBe(true);
  const resolved = graph.interactions.find(
    (interaction) => interaction.id === probe.interaction_id,
  );
  expect(resolved, "the second ask is recorded on the board").toBeDefined();
  expect(resolved!.run_id).toBe(probe.run_id);
  expect(resolved!.status).toBe("approved");
  expect(resolved!.response?.responded_by).toBe("board_standing_rule");
  expect(String(resolved!.response?.note)).toContain(standingCommand);

  const standingAnswer = (
    await readCommands(request, probe.run_id)
  ).commands.find((command) => command.kind === "answer");
  expect(
    standingAnswer,
    "the rule's answer is a durable command",
  ).toBeDefined();
  expect(standingAnswer!.payload.interaction_id).toBe(probe.interaction_id);
  expect(standingAnswer!.payload.response?.responded_by).toBe(
    "board_standing_rule",
  );

  // The run's history says what happened. An automatic approval is its own
  // event, so a reader can tell it from a person pressing Approve.
  const events = await readBoardEventTypes(
    standingBoardId,
    "interaction.auto_approved",
  );
  expect(
    events,
    "the automatic approval is announced as its own event",
  ).toContain("interaction.auto_approved");
  expect(
    events,
    "nothing was recorded as a human approval on the replayed ask",
  ).not.toContain("interaction.approved");
});

test("resumes a HUMAN_REQUIRED task in one click", async ({
  page,
  request,
}) => {
  await openBoard(page, standingBoardName);
  await openInspector(page, standingResumeNodeTitle);

  // The card says which wall the run hit, and what the person has to do: the
  // engine wrote this note, the seed carries it, and nothing typeable is stored
  // by it.
  const notice = page.getByRole("region", { name: "A person is needed" });
  await expect(notice).toBeVisible();
  await expect(notice.locator(".handoff-headline")).toHaveText(
    "Sign-in needed",
  );
  await expect(notice).toContainText("Sign in to the seeded provider site.");

  // The confirmation is the panel's last word before the note it is about goes
  // stale: the next run exists, so the whole notice leaves the document. That
  // window is short and has no floor — the board refetches as soon as the run's
  // event arrives, which can happen before the press's own state update commits
  // — and a longer timeout cannot recover an element that was removed rather
  // than delayed. So the panel is watched from inside the page, before the
  // press, and the texts it showed are read back afterwards: the same assertion,
  // made against a record that cannot miss the window.
  await watchHandoff(page, "A person is needed");

  const resume = notice.getByRole("button", { name: "Done, resume task" });
  await expect(resume).toBeEnabled();
  await resume.click();

  // From here on the record is the engine's, not the panel's: the press writes a
  // note and then starts a run, and both land asynchronously, so each is polled
  // until it exists instead of being read at a moment the code does not promise.
  const node = await readNode(request, standingResumeNodeTitle);
  // One press, one run: the seeded completed attempt plus the one it continued.
  const runs = await readNodeRuns(request, node.id, 2);
  const continued = runs[1]!;
  expect(continued.id).toBeGreaterThan(runs[0]!.id);

  // The note the person's press wrote is a comment on the card, written before
  // the run was started — a run that began first would compile a brief that
  // never mentions the step that was just taken.
  const note = await readResumeNote(request, node.id);
  expect(note.author).toBe("human");
  expect(
    Date.parse(note.created_at) <= Date.parse(continued.created_at),
    "the note was written before the run that continues the work",
  ).toBe(true);

  // What the press said while it was doing it, and what the card says after: it
  // confirmed the step was taken, and it stopped asking, because the note the
  // next run reads is no longer the card's latest word.
  const said = await readHandoff(page, "A person is needed");
  expect(said.alerts).toEqual([]);
  expect(said.statuses).toContain(
    "Resumed. The next run reads the note that the step is done.",
  );
  await expect(notice).toHaveCount(0, { timeout: 30_000 });
});

async function readRules(request: APIRequestContext): Promise<RulesResponse> {
  const response = await request.get(
    `${engineUrl}/api/boards/${standingBoardId}/approval-rules`,
    { headers },
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as RulesResponse;
}

async function readGraph(request: APIRequestContext): Promise<GraphResponse> {
  const response = await request.get(
    `${engineUrl}/api/boards/${standingBoardId}/graph`,
    { headers },
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as GraphResponse;
}

async function readCommands(
  request: APIRequestContext,
  runId: number,
): Promise<CommandsResponse> {
  const response = await request.get(
    `${engineUrl}/api/runs/${runId}/commands`,
    { headers },
  );
  expect(response.status()).toBe(200);
  return (await response.json()) as CommandsResponse;
}

async function readComments(
  request: APIRequestContext,
  nodeId: string,
): Promise<CommentsResponse["comments"]> {
  const response = await request.get(
    `${engineUrl}/api/nodes/${nodeId}/comments`,
    { headers },
  );
  expect(response.status()).toBe(200);
  return ((await response.json()) as CommentsResponse).comments;
}

/** The body the press writes, which is what makes the next run's brief say the step is done. */
const resumeNoteBody =
  "The person completed the external step: sign-in needed.";

/** The seeded resume node, read from the board's graph. */
async function readNode(
  request: APIRequestContext,
  title: string,
): Promise<GraphResponse["work_nodes"][number]> {
  const graph = await readGraph(request);
  const node = graph.work_nodes.find((item) => item.title === title);
  expect(node, `"${title}" is in the board graph`).toBeDefined();
  return node!;
}

/**
 * The node's runs, oldest first, once it has `count` of them. The press starts a
 * run over HTTP, so the run exists only once the engine's answer has arrived;
 * polling is what makes the read wait for that rather than for a guess.
 */
async function readNodeRuns(
  request: APIRequestContext,
  nodeId: string,
  count: number,
): Promise<GraphResponse["runs"]> {
  let runs: GraphResponse["runs"] = [];
  await expect
    .poll(
      async () => {
        const graph = await readGraph(request);
        runs = graph.runs
          .filter((run) => run.node_id === nodeId)
          .sort((left, right) => left.id - right.id);
        return runs.length;
      },
      {
        timeout: 30_000,
        message: `the press started run ${count} on the card`,
      },
    )
    .toBe(count);
  return runs;
}

/** The note the press wrote, once the card's thread holds it exactly once. */
async function readResumeNote(
  request: APIRequestContext,
  nodeId: string,
): Promise<CommentsResponse["comments"][number]> {
  let found: CommentsResponse["comments"] = [];
  await expect
    .poll(
      async () => {
        const comments = await readComments(request, nodeId);
        found = comments.filter((comment) =>
          comment.body.includes(resumeNoteBody),
        );
        return found.length;
      },
      { timeout: 30_000, message: "the press wrote the step into the thread" },
    )
    .toBe(1);
  return found[0]!;
}

/** The texts the hand-off panel showed while the press was in flight. */
interface HandoffRecord {
  readonly statuses: string[];
  readonly alerts: string[];
}

const handoffStore = "__workGraphHandoff";

/**
 * Starts recording the named panel, from inside the page, before the press that
 * makes it speak. A mutation observer rather than a poll: the panel's
 * confirmation is removed again as soon as the run the press started exists, and
 * a sample taken every few milliseconds can fall on either side of that. The
 * observer sees the insertion itself, and reads the text off the node it was
 * given, so a node removed a moment later is still recorded.
 */
async function watchHandoff(page: Page, regionName: string): Promise<void> {
  await page.evaluate(
    ({ name, key }) => {
      const record: { statuses: string[]; alerts: string[] } = {
        statuses: [],
        alerts: [],
      };
      const inRegion = (element: Element): boolean =>
        element.closest(`[aria-label="${name}"]`) !== null;
      const note = (element: Element): void => {
        if (!inRegion(element)) return;
        const text = (element.textContent ?? "").trim();
        if (text.length === 0) return;
        const into =
          element.getAttribute("role") === "alert"
            ? record.alerts
            : record.statuses;
        if (!into.includes(text)) into.push(text);
      };
      const selector = '[role="status"], [role="alert"]';
      for (const element of document.querySelectorAll(selector)) note(element);
      const observer = new MutationObserver((entries) => {
        for (const entry of entries) {
          for (const added of Array.from(entry.addedNodes)) {
            if (!(added instanceof Element)) continue;
            if (added.matches(selector)) note(added);
            for (const nested of added.querySelectorAll(selector)) {
              note(nested);
            }
          }
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      (window as unknown as Record<string, unknown>)[key] = {
        record,
        observer,
      };
    },
    { name: regionName, key: handoffStore },
  );
}

/** Stops the recorder and returns what the panel showed. */
async function readHandoff(
  page: Page,
  regionName: string,
): Promise<HandoffRecord> {
  return page.evaluate(
    ({ name, key }) => {
      const held = (window as unknown as Record<string, unknown>)[key] as
        { record: HandoffRecord; observer: MutationObserver } | undefined;
      if (held === undefined) {
        throw new Error(`the panel labelled "${name}" was never recorded`);
      }
      held.observer.disconnect();
      return {
        statuses: held.record.statuses,
        alerts: held.record.alerts,
      };
    },
    { name: regionName, key: handoffStore },
  );
}

/**
 * Starts the second run on the standing board and reads the ask the supervisor
 * recorded. The probe owns the provider half; it exits non-zero and says why
 * when no rule answered, so a broken auto-approval fails here with the engine's
 * own finding rather than as a missing interaction a few lines down.
 */
async function replayAsk(): Promise<ProbeResult> {
  // pnpm is a shell script on POSIX and a batch shim on Windows, and only the
  // command processor can run the shim.
  const [probeCommand, probeArgs] =
    process.platform === "win32"
      ? [
          process.env.ComSpec ?? "cmd.exe",
          [
            "/d",
            "/s",
            "/c",
            "pnpm exec tsx scripts/standing-approval-probe.ts",
          ],
        ]
      : ["pnpm", ["exec", "tsx", "scripts/standing-approval-probe.ts"]];
  const { stdout } = await execFileAsync(probeCommand, probeArgs, {
    cwd: engineDir,
    env: {
      ...process.env,
      WORK_GRAPH_DATA_ROOT: dataRoot,
      E2E_STANDING_COMMAND: standingCommand,
    },
    timeout: 60_000,
  });
  const printed = stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("{"))
    .at(-1);
  if (printed === undefined) {
    throw new Error(`the probe printed no result:\n${stdout}`);
  }
  return JSON.parse(printed) as ProbeResult;
}

/**
 * The event types the engine has recorded for the board, read from the stream
 * the board itself reads. The route replays from the log, so this is the engine's
 * own durable history rather than a subscription that had to be listening. The
 * read stops once it has seen `until`: everything after it is a heartbeat.
 */
async function readBoardEventTypes(
  boardId: string,
  until: string,
): Promise<string[]> {
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 3_000);
  let text = "";
  try {
    const response = await fetch(
      `${engineUrl}/api/events?board_id=${encodeURIComponent(boardId)}&after=0`,
      { headers, signal: controller.signal },
    );
    expect(response.status).toBe(200);
    const body = response.body;
    if (body === null) throw new Error("the event stream had no body");
    const reader = body.getReader();
    const decoder = new TextDecoder();
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      text += decoder.decode(chunk.value, { stream: true });
      if (text.includes(`event: ${until}`)) break;
    }
  } catch (error) {
    // Aborting our own read is how a test ends an endless stream.
    if (!(error instanceof Error && error.name === "AbortError")) throw error;
  } finally {
    clearTimeout(deadline);
    controller.abort();
  }
  return text
    .split("\n")
    .filter((line) => line.startsWith("event: "))
    .map((line) => line.slice("event: ".length).trim());
}
