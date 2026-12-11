# Backlog

Work that the product needs and does not yet do. Each item states what a user sees,
what the code shows today, and what has to be decided before it can be built.
Evidence is a file and line read from this checkout, not a memory of it.

Ordering is by what blocks a usable loop: nothing runs without B-01, and nothing is
usable without B-02 to B-05.

All thirty-eight items are closed. The list stays as the record: each closed item names
the commit or the case that proved it, so a later change can see what it re-opens.

---

## Blocking: the loop cannot start

### B-01 Configure where work runs

**Closed.** Profiles are per install, reachable at `GET/POST /api/provider-profiles` and
`PATCH/DELETE /api/provider-profiles/:id` (`apps/engine/src/http/server.ts`), and the screen
that sets them is the Executors tab (`apps/web/src/components/settings-dialogs.tsx`), which
also spells out `Add profile`. The board default is `default_executor_profile_id` on the board,
with stage and node overrides above it, all editable from This board and the stage panel.

### B-02 New boards must be able to start empty, or from a template

**Closed.** `POST /api/boards` takes `template: z.enum(BOARD_TEMPLATES).default("default")`
(`apps/engine/src/http/schemas.ts:35`) and `stages[]` is only accepted with `template:
"scratch"` (`:42`); the create dialog asks which, and names the definition-of-done stage before
the board exists (`apps/web/test/board-editing.test.tsx:102`).

### B-03 One representation for a stage, not two

**Closed.** The legacy `columns` table is gone — `test/db.test.ts` asserts the schema keeps no
column table and that stages live as nodes; `createDefaultColumns` survives only as the
template's definition (`apps/engine/src/graph/board-templates.ts:17`).

### B-04 Delete a column

**Done.** `DELETE /api/nodes/:id` refuses while the stage holds work nodes and names the count; the screen confirms through `DeleteNodeDialog` (`apps/web/src/components/board-view.tsx:354-368`) and `test/board-editing.test.tsx` covers both the refusal and the empty-stage delete.

### B-05 Delete a task

**Done.** The same route archives a task that has runs instead of deleting it, writing `node.updated {archived: true, reason: "delete_requested"}` (`apps/engine/src/http/server.ts:1128-1152`); `test/board-editing.test.tsx:169` pins the copy that says so.

### B-06 Adding a column may be unreachable in practice

**Done.** `Add stage` sits at the end of the lane strip (`apps/web/src/components/board-view.tsx:233-237`); `test/board-view.test.tsx` asserts the label and `test/ui-accessibility.test.tsx` covers its name.

### B-07 Column text overflows its frame

**Done.** The guide is a measured two-line clamp with `Show more` (`apps/web/src/components/column-guide.tsx`, `test/column-guide.test.tsx`), and expanding no longer strands it. The screenshot's mid-sentence cut was exactly this.

### B-08 The chevron beside the board name does nothing

**Done.** `BoardSwitcher` (`apps/web/src/components/board-switcher.tsx`) owns the menu, with `test/board-switcher.test.tsx` covering open, switch and create.

### B-09 "New node" must mean "new task"

**Done.** `Add task` opens the task dialog from inside the stage it belongs to (`board-view.tsx:182-186`, `create-dialogs.tsx:397`), and stage creation is the separate `Add stage` dialog (`stage-settings.tsx:507`).

### B-10 A stream with no terminal record settles `completed`

**Closed.** The supervisor settles `failed` with `exit_reason: missing_terminal_record` when a
provider's stream ends without the completion update both adapters send, instead of recording
"Run completed." for a provider that died. `test/runtime-supervisor-failures.test.ts` pins the
failure; the fixtures that modelled a successful run now emit the terminal record a real adapter
emits.

### B-11 A stalled SSE subscriber is never released

**Closed.** A frame now waits at most `DEFAULT_DRAIN_TIMEOUT_MS` (30 s in production, injected in tests)
for a peer to accept more; the socket is destroyed when it does not, so its subscription, queue
and heartbeat are released. The previously skipped case in `test/http-sse-backpressure.test.ts`
is enabled and asserts the connection count reaching zero.

### B-12 Replay limit and queue capacity are coupled and untied

**Closed.** The queue capacity is derived from `SSE_REPLAY_LIMIT` plus headroom rather than
chosen beside it, because a connection queues a whole replay page before its consumer starts.
`test/http-sse.test.ts` delivers a full page plus the live event behind it; with the capacity
set back to the page size, that test fails.

---

## Packaging and gates

### B-13 The desktop bundle is unsigned

**Closed by operator ruling: the bundle stays unsigned, and it is not distributed.** The app
is built and run on this machine only, so the Developer ID and notarization step is out of
scope. The evidence stands as measured: `codesign -dv` reports "code object is not signed at
all", notification delivery is silent while the bundle is unsigned (`PROGRESS.md`, Phase 9),
and Gatekeeper warns on first open for anyone who copies the bundle elsewhere. Reopening this
means deciding to distribute, which is a different product decision.

### B-14 `apps/desktop` is outside every gate

`pnpm check` runs lint, format, typecheck and the JS tests. Nothing builds or launches the
`.app`, and `cargo check` is manual. A packaging regression lands silently — the shell has
already broken twice this way (relative engine path, missing `@swc/helpers`).

**Closed in `c0d46ed`.** `scripts/verify-desktop.sh` is both halves: `pnpm check:desktop` runs
`cargo check` and `cargo fmt --check`; `pnpm verify:app` rebuilds the bundle, launches it, reads
the ports the children actually took — they are ephemeral, so `4317`/`4318` were never the right
probe — and fails unless one answers `/health` with `status: ok` and one serves a page titled
`Work Graph`. Proven both ways: pass on the built bundle (engine 56602, web 56603), fail with
`no child answered /health with status ok` when the engine resources are moved aside. A CI job can
call the same two scripts; nothing in them is machine-specific beyond macOS and the Rust toolchain.

### B-15 The bundled web app needs hand-copied modules

**Closed in `c0d46ed`.** The copy is a build step now: `pnpm verify:app` rebuilds the bundle and
runs `stage-web-app.py`, which exits non-zero if the staged tree cannot answer from a directory
with no `node_modules` above it — proven in the gate ("attempt 1: HTTP 200 — self-contained").
The script also derived its paths from its own location instead of naming one machine's checkout,
so the step runs from any clone.

---

## Product shape

### B-25 The packaged app stores its database inside its own bundle

**Closed.** The shell passes `WORK_GRAPH_DATA_ROOT` = Tauri's `app_data_dir()` to the engine and
creates it before the child starts, so the database is
`~/Library/Application Support/dev.workgraph.desktop/engine/work-graph.sqlite` — outside the
bundle, surviving signature and update. Verified by `lsof` on the running child and by a run
that completed on a fresh root.

### B-30 The run-budget test fails under full-suite load

**Closed.** The test asserted that the hung process was gone the instant the timeout rejected,
which a loaded machine can delay past any fixed window. It now waits up to five seconds for the
pid to stop existing and fails naming it, so the assertion is on the fact rather than on elapsed
time.

### B-29 A board default is accepted for a platform this process cannot run

**Closed.** The board default is now checked against the adapters this process has, and the
same gate applies to the reviewer (existence, adapter, reviewer model). `test/http/executor-configuration.test.ts`
builds a hermes-only server and asserts the claude attempt is a 400 naming both.

### B-28 The app proxies to whatever already owns the engine port

**Closed in `a3f5cb2`, hardened in `fef0141`.** The shell no longer pins 4317/4318: both
children get a port the OS confirms is free, taken with both listeners held at once so the two
answers cannot collide. The window is navigated only when `/` answers with this app's own
document title, so a stranger on the port is refused instead of shown, and ⌘Q shuts down both
children rather than orphaning the web one.

Verified in the bundle: engine and web on ephemeral ports, `GET /api/platforms` answering
through the proxy, a task run reaching `completed` while an unrelated server still held 4318.

### B-35 The SSE route owns transport policy

**Closed.** `writeFrame(socket, frame, deadlineMs)` and `DEFAULT_DRAIN_TIMEOUT_MS` live in
`sse-transport.ts` beside the frame format and the queue, so the transport owns every way a
frame reaches the wire and the route's loop is one line. The replay page size moved back to the
route, where the SQL pages the log, and the queue capacity is its function —
`queueCapacityFor(pageSize)` — instead of a constant in the other module plus a re-export shim.

### B-36 Terminal settlement has no single home

**Closed in `ef369be`.** `runtime/settlement.ts` holds the decision:
`classifySettlement({cancelReason, aborted, leaseLost, failed, failure, terminal, status})`
returns one of six outcomes, `settle(item, outcome)` carries it out, and the two constructed
errors live beside the classifier instead of at their throw sites.
`test/settlement.test.ts` pins the order directly — cancel beats a throw, a cancel that raced a
lost lease is not settled here, a throw beats a terminal record, a question left open is not a
stream that stopped — without a supervisor or a fake provider.

A second terminal concept still touches the output union and the adapter mapping, which is
correct: those are the adapter's vocabulary. What it no longer touches is the order.

### B-31 `settings-dialogs.tsx` holds three screens

**Closed.** `components/settings/` now holds one file per screen: `index.tsx` (the shell and its
tabs), `executor-list.tsx` (the list, the delete panel and the in-use sentence),
`board-tab.tsx` (the board form, its bulk stage write and `stageInput`), `provider-form.tsx` (the
form and its detection client), plus `format.ts` and `use-body-focus.ts` for what more than one
screen uses. The markup moved verbatim: `settings-dialog`, `provider-settings` and
`settings-detection` pass unchanged.

### B-38 `server.ts` still owns the engine's shared read and the node routes

**Closed in `d585f8a`.** The cut landed as one refactor, "server.ts is a composition root, not a
router":

1. `http/routes/nodes.ts` — `registerNodeRoutes`, 329 lines, owning `POST /api/nodes`,
   `PATCH /api/nodes/:id` and `DELETE /api/nodes/:id`;
2. `graph/engine-state.ts` — 168 lines, exporting `appendEngineEvent` (`:35`),
   `assertStageOrderFree` (`:60`) and `loadGraphSnapshot` (`:83`): the graph and engine
   concerns every route shares;
3. `http/routes/transitions.ts` — `registerTransitionRoutes`, 253 lines, with the check matcher.

`apps/engine/src/http/server.ts` is 691 lines and composes those registrations;
`apps/engine/src/server.ts` is the 371-line boot entry that calls `buildServer`. The split
landed as one commit because those functions are the invariants every route shares, so moving
one at a time is the change that can break every handler at once.

### B-32 `server.ts` is past one review pass

**Closed in `e68f979`.** `http/routes/profiles.ts` owns the five profile routes, the response
projection, the duplicate-name rule and the four default checks, which now take the repository and
the platform options as parameters rather than closing over them. `server.ts` went from 1,506 to
1,246 lines; it keeps the auth hook, the broker and the snapshot loading, because those are the
invariants every route shares and a second home for them would be the split that breaks the seam.

### B-33 The effort table exists in four places

**Closed.** `PROVIDER_EFFORT_LEVELS` in `packages/contracts/src/provider.ts` is the one table:
the engine's `EFFORT_LEVELS` is that constant, the detection endpoint answers from it through
`effortLevelsFor`, and the form's pre-detection fallback reads it instead of repeating the
lists. `test/provider.test.ts` fails if a listed level leaves the enum.

### B-34 There is no board contract

**Closed.** `packages/contracts/src/board.ts` defines `boardSchema` — id, name, goal, both
defaults, timestamps, strict. The engine's `BoardRecord` is that type and the screen's
`BoardSummary` extends it with the event cursor the list route adds, so the field that reached
the screen before the model (`default_reviewer_profile_id`) can no longer do that:
`test/board.test.ts` fails on a field the contract does not name.

### B-26 Two stages can share an order, and the board draws them in random order

**Closed.** Migration `0008` renumbers each board's stages in the order they already describe
and adds a partial unique index on `(board_id, order) where kind = 'stage'`; both stage routes
refuse a taken position naming the stage that holds it. `test/db.test.ts` reproduces duplicate
rows, runs the migration's own statements, and asserts the renumbering, the refusal and that
work nodes stay unconstrained.

### B-27 The node contract still advertises a column that no longer exists

**Closed in `84908b6`**, together with B-37 which it depended on. `column_id` is gone from
`nodeSchema` and `workNodeSchema`; every consumer reads `stage_node_id`, and the mappers no
longer synthesise the field. There was no `nodes.column_id` left to retire: migration 0005 had
already dropped it, and the one write that still named it (`stageValues`) is gone with this
change.

### B-37 The engine still projects a work node without its stage

**Closed in `84908b6`.** `legacyNodeToWorkNode`, the `strip` dance in `updateNode`, and the
placed-work `Node` projection are deleted. `getNode`, `listPlacedNodes`, `createWorkNode` and
`updateWorkNode` are the whole verb set; a transition writes `stage_node_id`; `GraphNode` is
`WorkNode`. Work with no
stage now reads as an interstitial node instead of `null` — `test/graph-repository.test.ts`
covers that shape where it previously asserted the null.

### B-16 Stage policy is editable but invisible

**Closed.** The panel edits `required_artifacts`, `required_checks` and `approval_policy`, and
states a conditional approval's condition in words; moving the policy away from `conditional`
clears the condition, because the contract allows one only beside it.
`test/stage-settings.test.tsx` covers both.

### B-17 The graph view has no editing affordances

**Closed.** Dependencies are stated, deleted and split from the node inspector:
`Dependencies` posts `POST /api/edges` with a target select and edge type, deletes with
`DELETE /api/edges/:id`, and offers insert-on-edge (`apps/web/src/components/node-dependencies.tsx:102`,
`:169`, `:186`). Drawing one on the canvas landed with the dependency layer: the canvas switches
between `Stages` and `Dependencies`, the latter drawing work nodes as columns of their stage
(`apps/web/src/lib/dependency-graph.ts`), and a connection drawn between two tasks posts the same
payload the inspector's form posts — `dependencyInput` builds it, and `board.createEdge` refreshes
the board once. A stage transition never appears there: only edges whose two ends are work nodes are
drawn. Pinned by "draws the task layer and posts the inspector's payload when an edge is drawn" and
the `dependency-graph` cases.

### B-18 No way to reach a run's detail from the board

**Done.** Selecting a node opens `NodeWorkspace` with `RunConsole` (`node-workspace.tsx:25`, `run-console.tsx:116`), covered by `test/node-workspace.test.tsx` and `test/run-console.test.tsx`.

### B-19 A restarted engine strands the runs its predecessor was holding

**Closed.** Reclaim-by-owner landed in `c6a616a`: `RunQueue.reclaimForeign` reclaims any lease
held by another process whatever its expiry says, `recover()` runs it before the expiry sweep,
and `run.reclaimed` distinguishes "Engine restarted." from "Lease expired.". Pinned by
"reclaims every lease held by another process, whatever its expiry says" and "leaves a live
lease held by this same process alone until it expires".

### B-20 The Playwright suite has never run

**Closed.** `pnpm e2e` runs 9 specs on 4417/4418 in 18.6 s, exit 0. The first run in this
repository's history also found two things the suite existed to find:

1. `insert-between.spec.ts` failed because `seed-e2e-run.ts` still wrote `column_id` — the whole
   suite was dead at the seed, not merely unrun — and, once the seed was fixed, because
   `POST /api/nodes` refused the stage-less work the canvas inserts on a dependency. Both are
   fixed; the interstitial path is now pinned by two HTTP tests.
2. A crashed run leaves its engine on 4417 and the next run failed with Playwright's
   "already used" before it started. `e2e/release-ports.mjs` runs from `test:e2e`, before
   Playwright inspects its URLs, and frees the harness's two ports when the listener's working
   directory is inside this repository — refusing to touch anything else. Proven both ways: a
   listener started from the repository root was released, one started from `/private/tmp` was
   reported and left running.

Phases 2 and 6 can now call the board, graph, inspector and interaction flows verified by a green
browser run rather than by unit tests alone.

### B-21 Performance is a release gate with no measurement

**Closed in `69fb4d1`.** `pnpm perf` renders the real board in jsdom at 50/100/200 stages and times
a 200-stage/400-node snapshot read, printing each number and failing past its ceiling; the
`docs/performance-budgets.md` table now carries the measurements (173/212/251 ms and 22 ms) beside
their enforced ceilings (2,000 ms and 400 ms). `pnpm check` excludes the perf files, so a busy machine cannot turn an ordinary
change red

When this item was opened, `docs/performance-budgets.md:35` read "| Board render with 200 stages |
not set — no harness, no measurement | —", `:39` named the harness that would fill it as "a jsdom
render of the board", and PROGRESS carried "[ ] Run UI and backend performance checks". All three
say the closed state now.

**Decision.** Budgets come from measurements, so the harness lands before the numbers: a
jsdom render at 50/100/200 stages plus an engine-side board query budget, both failing the
gate when they regress.

### B-22 The live provider gates

**Closed.** The turn gates closed by `pnpm live:providers` (`scripts/live-provider-gate.ts`), which spends one
real turn per installed CLI and prints what arrived:

- hermes: `LIVE GATE OK` as 5 streamed deltas, a session id, 12,414 tokens of usage, and a
  `completion` summary — the installed CLI streams text and never emits
  `assistant.message.completed`, so the gate judges answer text rather than that event;
- claude: `LIVE GATE OK`, a session id, 42,089 tokens of usage, and a `completion` summary.

The gate found a real defect on the Claude side: 2.1.334 refuses
`--print --output-format stream-json` without `--verbose`, exits with that on stderr and emits no
records, which the engine reports as `invalid_provider_stream`. The adapter passes `--verbose`
now and its argv test pins it.

**The dialog half is now a task, by operator ruling.** The adapter gains the dialog-capable
transport rather than recording Claude as run-without-dialogs. It already runs the bidirectional
stream-json channel (`--input-format stream-json`, and `--permission-prompts` defaults to `host`),
so the work is to turn the `can_use_tool` control request the normalizer already sees
(`providers/claude/normalize.ts:516`) into an interaction, and to answer it on the same channel.
The two capability booleans flip only when the live gate answers a real ask once. Plan:
`docs/plans/dialog-transport-and-phase-8-closure.md`, Tasks 2-5.

**The dialog half is closed in its own terms.** `permission_prompts` is true on the per-run MCP prompt
tool, proven at three layers: the provider gate in all three modes
(`apps/engine/scripts/live-dialog-gate.ts`), the engine path over HTTP and SSE
(`live-engine-dialog.ts`), and the browser (`apps/web/e2e/live-approval.spec.ts`, approve and refuse).
The question dialog is not "still open": `docs/research/spike-question-shape.md` measured that the host
prompt tool raises an `AskUserQuestion` and cannot answer one — five candidate response shapes, each
proved with a token the prompt never contains, all returned unanswered. `question_prompts` therefore
stays false until a different transport exists (the SDK host channel, which print mode never raises),
and `plan_dialogs` / `elicitation` have never been observed on either adapter.

### B-23 Decision B is unresolved

**Closed as: derive, inside the operator's ceiling.** `providers/hermes/toolsets.ts` reads the
grant the profile produces and returns the narrowest `--toolsets` that carries it — `file` for file
tools, `web` for network, `terminal` for commands, `delegation` for spawning, `todo` for planning —
inside `WORK_GRAPH_HERMES_TOOLSETS`, which is now a ceiling rather than the answer. `toolClass` in
`providers/shared/tools.ts` names each row of the existing one table, so the translation cannot
drift from the guards.

Two cases are stated instead of hidden, because Hermes exposes groups:

- **Wider is disclosed, not refused.** A profile allowing only `Read` gets `file`, which also
  carries writes. Refusing would make every restricted profile unrunnable on Hermes; the brief
  still withholds `Write`. `expressToolsets(...).widened` names the difference.
- **A ceiling gap refuses.** A profile needing `web` on an engine started with `file` stops with
  `invalid_provider_configuration` naming `web`, because running with the ceiling alone would leave
  a granted capability unreachable. A missing `todo` is not a refusal: planning tools reach
  nothing.

Evidence: `test/providers/hermes-toolsets.test.ts` (7 cases: ordinary profile → `file,todo`;
`Read`-only → `file` with `widened: ["write"]`; `Bash`-only → `terminal`; ceiling gap → refusal
naming `web`; planning-only gap → no refusal; MCP grant → `uncovered`; MCP-only → refusal), a
provider test proving the resolver is read when the command is built (`--toolsets terminal` in the
captured argv), and a live turn whose profile-derived `file` reached the CLI (`pnpm live:providers`,
`LIVE GATE OK`, 12,398 tokens). Engine suite 661 passed; root `pnpm check` 1,996 passed.

### B-24 The UX acceptance map has never been walked

**Closed, and the walk is reproducible.** `pnpm walk:ux` (`scripts/walk-ux-acceptance.mjs`) parses
every row of the map, runs exactly the cases it cites — vitest by file and title, Playwright specs
through `test:e2e` so the harness's ports are freed first — and writes `docs/ux-acceptance-walk.md`
with the revision and one verdict per criterion. It exits non-zero when a criterion is unproved, so
a citation that rots fails the walk instead of passing silently.

First walk at `7c60c37`: **15 pass, 4 file-level, 1 missing.** The missing one was real:

- **"A failed run states its retry reason in the console"** cited `run-console.test.tsx`, but that
  case lived in `attention-inbox.test.tsx`. The console rendered `retry_reason` only inside its
  "Retry of run #N" line, so a failed run showed a status and its retryability badge with no cause;
  the reason was visible only in the inbox. Fixed in the console ("Stopped: …"), with the case the
  map now cites ("states the reason a failed run stopped, beside its status").

The walker also had to be fixed twice while being trusted: it matched cases by title alone, which
passed the retry-reason row through a same-named case in a different file, and it read Playwright's
report from a file the `list` reporter never writes. Both are now wrong-result-wrong-way bugs that
are gone; the verdict keys on `file::title` and the report is read from stdout.

Four criteria remain **file-level** — they cite a suite rather than a case ("the board's stage cards
and lanes agree", "a failed, retriable run reaches the attention inbox", accessibility by both a
unit and a browser file). They ran; they are not pinned by name. `docs/ux-acceptance.md` states that
and keeps its three gaps: no case proves a stalled run looks different from a working one, no case
shows a review run's own progress, and `B-21`'s budgets measure cost rather than legibility at 200
stages.

## Order

1. ~~**B-19**~~ done first: a run that outlives its process was the only defect here that
   leaves state the user cannot repair from the UI.
2. **B-03**: one representation, because B-02, B-04 and B-05 all write through it.
3. **B-02**, **B-04**, **B-05**, **B-09**: a board that can be built and emptied.
4. **B-07**, **B-08**, **B-06**: the screen stops lying.
5. **B-01**: the first run.
6. ~~**B-25** before **B-13**~~: the database left the bundle (`WORK_GRAPH_DATA_ROOT`), and
   **B-13** is closed by ruling — the bundle stays unsigned and is not distributed.
7. **B-10**, **B-11**, **B-12**: correctness debt, before people trust the output.
8. **B-14**, **B-15**: packaging stops being a manual ritual.
9. **B-16** to **B-18**: the product shape it was designed to have.
10. ~~**B-20** to **B-24**~~: the exit criteria the plan has always demanded — a green E2E run
    (`pnpm e2e`, 9 specs), measured budgets (`pnpm perf`), both live turn gates
    (`pnpm live:providers`), Decision B (derived toolsets), and the walked UX map
    (`pnpm walk:ux`). All five are closed with recorded evidence; the remaining open items are
    the feature debt above them. **Closed:** B-28 in `a3f5cb2` (the shell takes ephemeral ports); B-30 in the same pass.
