# UX acceptance: visibility, review, failure, retry

Phase 8's acceptance question is not "does it look right" but "can a person see what
happened and decide what to do next, at every point the system can stop". Each
criterion below names the case that proves it. A criterion with no case is a gap and
is listed as one; it is not satisfied by prose.

The rule the whole list rests on: **nothing the system knows is invisible**. A run
that failed, a retry that did not happen, a control that would be refused — each has
a surface that says so before the operator asks.

## Visibility

| Criterion                                                                               | Proved by                                                                                                                                                                                                                                                                   |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A replayed event and a live event for the same change render once, not twice            | `apps/web/test/run-console.test.tsx`: "renders replayed events once when the live stream repeats them"                                                                                                                                                                      |
| A tool call and its result appear as one row, paired by provider id                     | same file: "pairs a tool start with its finish in one row"                                                                                                                                                                                                                  |
| A run's usage and retry history are readable from the attempt                           | same file: "shows usage and retry history for the attempt"                                                                                                                                                                                                                  |
| The board's stage cards and lanes agree on what is in a stage                           | `apps/web/test/stage-graph.test.ts`: "counts exactly as the board lane counts"; `apps/web/test/board-view.test.tsx`: "renders stage lanes in order and null-stage work in the Between stages rail"                                                                          |
| The canvas draws every stage and only the stage sequence, with no dependency edge       | `apps/web/e2e/stage-canvas.spec.ts`: "draws one card per board stage, in the board's order", "draws no card and no edge for a work node's dependency"                                                                                                                       |
| A stalled run is distinguishable from a working one, by its silence being stated        | `apps/web/test/run-console.test.tsx`: "states a live run's silence as a stall instead of only showing its status"; `apps/web/test/run-liveness.test.ts`                                                                                                                     |
| A card a person drags moves even after its run has settled, and the move names the person | `apps/engine/test/http/server.test.ts`: "accepts the move after the card's run has settled"; "records the person as the actor of the move" |
| The stage canvas draws the moves the lanes allow, including a return up the sequence | `apps/web/test/stage-graph.test.ts`: "draws the moves the lanes allow, not only the sequence"; "sends a return over the row and a skip under it" |
| A board of eight stages or fewer lays out on one row, so returns arc over it | `apps/web/test/stage-graph.test.ts`: "lays a short board out as one row, where a return has room to arc" |
| A lane whose exit criterion names a recorded decision can be left once the run answered | `apps/engine/test/http/server.test.ts`: "counts the run's answer as the recorded decision a lane asks for" |
| A card the engine moves to another lane moves on the board without a manual refresh | `apps/web/test/board-stream.test.ts`: "asks the board to refresh when a run moves the card to another lane" |
| The thread states how many requests the next run will receive, counting requests only | `apps/web/test/node-thread-panel.test.tsx`: "counts the requests the next run will receive, not the answers" |
| A JSON or Markdown file is shown as a document; a quote opens a box seeded with the passage, Enter adds it to the request, and the whole file is quoted by path | `apps/web/test/artifact-preview.test.tsx`: "renders a markdown file's headings and list items as elements"; "opens a box on the selection and adds it to the request on Enter"; "quotes the file's path instead of pasting the whole file"; "closes the box on Escape without quoting" |
| Quoting a passage leaves the reader in the file, not on the request tab | `apps/web/test/node-workspace.test.tsx`: "keeps the reader in the file while a quote is added to the request" |
| A review run shows on the board as running, and the card returns to its lane after | `apps/engine/test/runtime-supervisor.test.ts`: "starts the review run from the lane it was planned in, so the card shows it running" |
| A file rewritten by several runs is grouped by the run that wrote each copy | `apps/web/test/node-artifacts-panel.test.tsx`: "groups the copies by the run that wrote them, newest run open first" |
| A run that ended without answering is stated in the thread, attributed to the engine | `apps/web/test/node-thread-panel.test.tsx`: "says when the engine ended a run without an answer" |
| A question can be stopped, and a stopped engine does not leave the card unable to ask | `apps/engine/test/http/questions.test.ts`: "stops a question even when no answer is in flight, so the card is usable again"; `apps/engine/test/questions/isolation.test.ts`: "releases the rows a stopped engine left open, so the card can be asked again"; `apps/web/test/node-question-panel.test.tsx`: "ends the row and says so, so the card can be asked again" |
| A question on a Claude card is answered, not refused | `apps/engine/test/providers/claude-provider.test.ts`: "is given no tool flag at all, because it must not reach a file"; live probe against the installed CLI returned a terminal record |
| A run's answer appears in the thread and is never quoted as a request | `apps/engine/test/runtime-supervisor.test.ts`: "writes the run's answer into the card's thread, once"; `apps/engine/test/http/comments.test.ts`: "never quotes a run's own answer back to the next run"; `apps/web/test/node-thread-panel.test.tsx`: "sits beside the request it answered and says which run wrote it" |
| A file rewritten by a later run keeps its earlier copy readable | `apps/engine/test/http/artifacts.test.ts`: "keeps the earlier copy readable when a later run rewrites the same file"; `apps/web/test/node-artifacts-panel.test.tsx`: "opens the copy from the run that wrote it, not the newest bytes" |
| A question is answered beside the card and never reaches the brief | `apps/engine/test/questions/isolation.test.ts`: "keeps a question out of the brief a run is given", "adds no run row and no event when a question is asked"; `apps/web/test/node-question-panel.test.tsx`: "says plainly what a question can see, and points past it" |
| A question the snapshot cannot answer is taken to a run, which can | `apps/web/test/node-question-panel.test.tsx`: "takes a question the snapshot could not answer to a run"; `apps/engine/test/http/questions.test.ts`: "records the question as a request, starts the run, and points at it", "refuses to hand over a question that is still being answered"; `apps/engine/test/questions/prompt.test.ts`: "frames the answer as read by nobody but the asker" |
| A question's answer arrives on the board stream, and the row is what is read | `apps/engine/test/http/questions.test.ts`: "announces the answer on the board stream, and the row is what is read"; `apps/web/test/node-question-panel.test.tsx`: "asks, then reads the answer when the stream says it settled", "ignores a settled frame for another card" |
| A question's answer is stored with the model that gave it, or the reason it failed | `apps/engine/test/http/questions.test.ts`: "accepts the question, answers it, and stores the answer with the row", "returns the row, not a blocking request, so a slow model cannot hold the connection", "refuses a second question while one is open"; `apps/web/test/node-question-panel.test.tsx`: "shows the answer with the model that gave it", "reports a question that could not be answered" |
| A follow-up shows in the running lane while it executes, then back where it started | `apps/engine/test/runtime-supervisor.test.ts`: "shows the card in Running while the provider is executing", "carries a follow-up into Running and puts it back where it started", "leaves the card where it is when the lane does not name Running" |
| A card names the reviewer that resolves, not the flag | `apps/web/test/run-affordance.test.tsx`: "names the reviewer that resolves even when the card's own flag is off", "says nothing about a reviewer when none resolves and none is required" |
| A request read by a run that never concluded reads as waiting, not delivered | `apps/web/test/node-thread-panel.test.tsx`: "says a request was read by a run that never concluded, and keeps it waiting"; `apps/engine/test/http/comments.test.ts`: "hands the request back when the run that read it was cancelled" |
| An interrupt is reported as a sent cancellation, never as a command id          | `apps/web/test/run-console.test.tsx`: "presents a sent interrupt as a cancellation, not as a stored command"; the engine's answer is pinned by `apps/engine/test/http/server.test.ts`: "maps an interrupt to cancellation without recording a command" |
| A card takes a request as an appended comment, with author, time, and the run that read it | `apps/web/test/node-thread-panel.test.tsx`: "says which run read a request and which one is still waiting"; `apps/engine/test/http/comments.test.ts`: "keeps every request in the order it was written" |
| A request starts the run that carries it, or says a live run is in the way       | `apps/web/test/node-thread-panel.test.tsx`: "sends a request and starts the run that will read it", "saves the request when a run is already in the way"                                                  |
| The brief quotes the unread request, and no later run repeats it                | `packages/workflow/test/compile-brief.test.ts`: "puts the newest request where the run reads scope, with who asked and when"; `apps/engine/test/providers/request-brief.test.ts`: "quotes the unread request, then never quotes it again" |
| A hand-started run inherits the last completed run's conclusion                 | `apps/engine/test/providers/request-brief.test.ts`: "hands a hand-started run the conclusion of the last completed one"                                                                                       |
| One tab's content is the only content on screen                                 | `apps/web/test/node-workspace.test.tsx`: "shows one tab's content at a time"                                                                                                                                  |
| A task dialog is announced as one, holds focus inside, and Escape closes it     | `apps/web/test/node-workspace.test.tsx`: "announces itself as a dialog and holds focus inside it"                                                                                                             |
| Older answers stay one line each until they are asked for                       | `apps/web/test/node-output-panel.test.tsx`: "keeps an older answer folded until it is asked for", "states each run's verdict beside the answer it ended on"                                                     |
| A board wider than the window says which side hides lanes                      | `apps/web/test/board-view.test.tsx`: "says which side hides lanes, and stops once they are all in view"                                                                                                       |
| A lane states its cards' latest run, and keeps failed attempts as history      | `apps/web/test/view-model.test.ts`: "counts a card's latest run, not every attempt it ever had"                                                                                                               |
| A task states what each run answered, and opens the file it left in its own tab | `apps/web/test/node-output-panel.test.tsx`: "states each run's verdict beside the answer it ended on"; `apps/web/test/node-artifacts-panel.test.tsx`: "opens a file's text without leaving the task"; `apps/engine/test/http/artifacts.test.ts`: "states each run's verdict with the answer it ended on" |
| A request keeps what was typed while another tab is open | `apps/web/test/node-workspace.test.tsx`: "keeps a request that was typed while another tab was open" |
| A person can still read a board at 200 stages, each stage named                         | `apps/web/test/board-legibility.test.tsx`: "renders every stage reachable by its own name"                                                                                                                                                                                  |
| A dependency is drawn between two tasks on the canvas, posting what the inspector posts | `apps/web/e2e/dependency-canvas.spec.ts`: "draws a dependency between two tasks and keeps it after a reload"; `apps/web/test/graph-view.test.tsx`: "draws the task layer and posts the inspector's payload when an edge is drawn"; `apps/web/test/dependency-graph.test.ts` |

## Review

| Criterion                                                                                       | Proved by                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A completed worker run produces a separate review run on a distinct reviewer profile            | `apps/engine/test/review-plan.test.ts`: "plans a review run on a distinct reviewer profile"                                                                    |
| A reviewer resolving to the executor, or to a profile that would run the same model, is refused | `apps/engine/test/review-plan.test.ts`: "refuses a reviewer that resolves to the executor profile", "refuses a distinct profile that would run the same model" |
| The operator can tell a review is pending without opening the node                              | `apps/web/test/attention-inbox.test.tsx`: "composes the input copy from the item's request"                                                                    |
| A running review's own progress is readable from the node workspace, labelled as the review     | `apps/web/test/run-console.test.tsx`: "shows a review run's own progress, not only that it was created"                                                        |

## Failure

| Criterion                                                                   | Proved by                                                                                                          |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| A failed run states its retry reason in the console, not just a status      | `apps/web/test/run-console.test.tsx`: "states the reason a failed run stopped, beside its status"                  |
| An automatic retry that could not be queued explains itself on the run      | `apps/engine/test/runtime-supervisor.test.ts`: "records on the run why an automatic retry could not be queued"     |
| A steer the provider cannot take is disabled with the provider's own reason | `apps/web/test/run-console.test.tsx`: "explains why steering is unavailable when the provider lacks mid-run input" |
| A failed, retriable run reaches the attention inbox                         | `apps/web/test/attention.test.ts`: "reports a retriable failure with its recorded reason"                          |

## Retry

| Criterion                                                                     | Proved by                                                                                     |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| The replacement control offers a switch only for a settled run, and only once | `apps/web/e2e/replacement-run.spec.ts`: "replaces a settled run on the node's executor, once" |
| An accepted command reads as awaiting the executor until it is applied        | `apps/web/test/run-console.test.tsx`: "presents an accepted steer as awaiting the executor"   |
| Interrupt stops being offered once the run is terminal                        | same file: "stops offering interrupt once the stream reports completion"                      |

## Questions and answers

| Criterion                                                           | Proved by                                                                                                                           |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| A dialog's answer is submitted through the command endpoint, once   | `apps/web/test/interaction-panel.test.tsx`: "submits a chosen option through the command endpoint"                                  |
| A control the provider does not support is disabled with its reason | same file: "disables the answer with the provider's own reason"                                                                     |
| Answering a finished run warns that it continues the run            | same file: "warns that answering a finished run's dialog continues it"                                                              |
| An approval is answered from the panel and reaches the engine       | `apps/web/e2e/dialog-approval.spec.ts`: "approves a permission dialog from the panel, and the engine records the answer"            |
| A live CLI's ask is answered by a click, and its command runs       | `apps/web/e2e/live-approval.spec.ts` (`pnpm live:dialog`): "approving in the panel answers the live CLI's ask and its command runs" |
| A refusal from the panel stops the live command and is recorded     | same file: "refusing in the panel stops the live CLI's command and records the refusal"                                             |

## Accessibility

| Criterion                                        | Proved by                                                                                                                                                                                                            |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Every interactive surface is reachable and named | `apps/web/test/ui-accessibility.test.tsx`: "puts drag semantics and listeners on a labeled sibling handle"; `apps/web/e2e/ui-accessibility.spec.ts`: "new board stays available on mobile and Escape restores focus" |
| Splitting is decided at three levels — board, stage, card, in that order | `apps/engine/test/http/executor-configuration.test.ts`: "creates a child when only the board allows splitting", "refuses a child when the card overrides the board off"; `packages/workflow/test/compile-brief.test.ts`: "reads the card before its stage and the stage before the board" |
| The board can turn splitting on for every lane that inherits | `apps/web/test/settings-dialog.test.tsx`: "turns splitting on for the whole board" |
| A lane can grant splitting or hand it back to the board | `apps/web/test/stage-settings.test.tsx`: "lets the lane decide splitting, or leave it to the board", "hands a lane back to the board's answer" |
| Archiving a card moves it to the archived lane, so the lane and the state agree | `apps/engine/test/http/board-editing.test.ts`: "moves an archived card into the board's archived lane" |
| Running an archived card is refused with a reason, not an internal error | `apps/engine/test/http/executor-configuration.test.ts`: "refuses to run an archived card and names the way back" |
| A queued run may record the lane it parks in | `apps/engine/test/runs-repository.test.ts`: "records where a queued run will park", "records where a starting run will park"; `apps/engine/test/http/executor-configuration.test.ts`: "parks a manually started run in Ready instead of failing it" |
| A person can move a card out of Intake into a lane that runs | `apps/engine/test/http/executor-configuration.test.ts`: "lets a person move a card out of Intake into a lane that runs"; `apps/engine/test/http/server.test.ts`: "returns board, columns, nodes, edges, readiness, and event cursor" reads the unblocked card as ready |
| The engine never advances a card into a lane that asks a person | `apps/engine/test/runtime-supervisor.test.ts`: "stops a finished card at a lane that asks a person" |
| A question is answered from the files a run left, not their names | `apps/engine/test/questions/prompt.test.ts`: "carries the card as it stands and what the latest run concluded", "clips a file to the question's share and says where it stopped", "names a file it could not read instead of showing nothing" |
| A person can delete a card for good, and no view shows it afterwards | `apps/engine/test/http/board-editing.test.ts`: "deletes a card for good, and no view ever shows it again", "keeps the run record of a deleted card, and refuses to delete one mid-run", "refuses to treat a lane as a card" |
| A person can take a run's files off the card, whole, to do the work elsewhere | `apps/engine/test/http/artifacts.test.ts`: "hands over a whole run as one archive, named for the run", "answers 404 for a run the board does not know"; `apps/engine/test/zip.test.ts`: "carries every file, under its own name and its own bytes", "keeps a name outside ASCII intact, because the header says it is UTF-8" |
| A screenshot pasted or dropped into the ask is attached to the question, and an answerer that takes images sees it | `apps/web/test/node-question-panel.test.tsx`: "attaches a dropped screenshot to the question it is asked with"; `apps/engine/test/http/questions.test.ts`: "writes the file down and keeps what it was on the row", "refuses a file that is not an image the answerer can be shown"; `apps/engine/test/questions/prompt.test.ts`: "names the file, and says a text-only answerer never saw it", "says the image is in front of the answerer when it is"; `apps/engine/test/providers/claude-provider.test.ts`: "sends the image beside the text, in the one message the CLI reads" |
| A card whose run finished at a lane that asks a person says so, instead of reading as stuck | `apps/engine/test/runtime-supervisor.test.ts`: "stops a finished card at a lane that asks a person"; `apps/web/test/run-affordance.test.tsx`: "says which lane a finished run could not enter without a person", "drops that note once the card is no longer in the lane it was written for" |

## Gaps this map exposes

- ~~Performance and large-board behaviour are not covered by any acceptance case: a
  board with a few hundred stages has no measurable budget yet.~~ `B-21` now measures both
  (snapshot 22.7 ms of a 250 ms budget, render 173-251 ms of 800 ms at 50-200 stages, via
  `pnpm perf`), and `apps/web/test/board-legibility.test.tsx` asks the readability question
  at 200 stages: every stage reachable by its own name, no two labels collapsed.

## Current status

The walk is recorded in `docs/ux-acceptance-walk.md` and is reproducible: `pnpm walk:ux` runs
every case this file cites, matches each verdict against the file the row names, and exits
non-zero when a criterion is unproved. The first walk found one criterion whose citation no
longer held — the console showed a run's retry reason only on a run that was itself a retry —
and that surface was fixed rather than the map edited to match it.

That criterion now cites `apps/web/test/run-console.test.tsx`: "states the reason a failed run
stopped, beside its status".
