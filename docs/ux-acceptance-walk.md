# UX acceptance walk

Recorded by `pnpm walk:ux` at `7bf8541` on 2026-12-14T14:29:05.705Z.

Each row below is a criterion from `docs/ux-acceptance.md` and the verdict the cited
case produced in this run. `pass` means the named case ran and passed; `missing` means
the citation no longer names a case that exists, which is a gap in the map rather than
in the product; `file-level` means the row cites a file rather than a case; `live`
means the row's case runs only under `pnpm live:dialog`, which starts a real CLI
turn, so this walk did not execute it.

Verdicts: 80 pass, 2 live.

| Section | Criterion | Verdict | Evidence |
| ------- | --------- | ------- | -------- |
| Visibility | A replayed event and a live event for the same change render once, not twice | pass | renders replayed events once when the live stream repeats them |
| Visibility | A tool call and its result appear as one row, paired by provider id | pass | pairs a tool start with its finish in one row |
| Visibility | A run's usage and retry history are readable from the attempt | pass | shows usage and retry history for the attempt |
| Visibility | The board's stage cards and lanes agree on what is in a stage | pass | counts exactly as the board lane counts, renders stage lanes in order and null-stage work in the Between stages rail |
| Visibility | The canvas draws every stage and only the stage sequence, with no dependency edge | pass | draws one card per board stage, in the board's order, draws no card and no edge for a work node's dependency |
| Visibility | A stalled run is distinguishable from a working one, by its silence being stated | pass | states a live run's silence as a stall instead of only showing its status |
| Visibility | A card a person drags moves even after its run has settled, and the move names the person | pass | accepts the move after the card's run has settled, records the person as the actor of the move |
| Visibility | The stage canvas draws the moves the lanes allow, including a return up the sequence | pass | draws the moves the lanes allow, not only the sequence, sends a return over the row and a skip under it |
| Visibility | A board of eight stages or fewer lays out on one row, so returns arc over it | pass | lays a short board out as one row, where a return has room to arc |
| Visibility | A lane whose exit criterion names a recorded decision can be left once the run answered | pass | counts the run's answer as the recorded decision a lane asks for |
| Visibility | A card the engine moves to another lane moves on the board without a manual refresh | pass | asks the board to refresh when a run moves the card to another lane |
| Visibility | The thread states how many requests the next run will receive, counting requests only | pass | counts the requests the next run will receive, not the answers |
| Visibility | A JSON or Markdown file is shown as a document; a quote opens a box seeded with the passage, Enter adds it to the request, and the whole file is quoted by path | pass | renders a markdown file's headings and list items as elements, opens a box on the selection and adds it to the request on Enter, quotes the file's path instead of pasting the whole file, closes the box on Escape without quoting |
| Visibility | Quoting a passage leaves the reader in the file, not on the request tab | pass | keeps the reader in the file while a quote is added to the request |
| Visibility | A review run shows on the board as running, and the card returns to its lane after | pass | starts the review run from the lane it was planned in, so the card shows it running |
| Visibility | A file rewritten by several runs is grouped by the run that wrote each copy | pass | groups the copies by the run that wrote them, newest run open first |
| Visibility | A run that ended without answering is stated in the thread, attributed to the engine | pass | says when the engine ended a run without an answer |
| Visibility | A question can be stopped, and a stopped engine does not leave the card unable to ask | pass | stops a question even when no answer is in flight, so the card is usable again, releases the rows a stopped engine left open, so the card can be asked again, ends the row and says so, so the card can be asked again |
| Visibility | A question on a Claude card is answered, not refused | pass | is given no tool flag at all, because it must not reach a file |
| Visibility | A run's answer appears in the thread and is never quoted as a request | pass | writes the run's answer into the card's thread, once, never quotes a run's own answer back to the next run, sits beside the request it answered and says which run wrote it |
| Visibility | A file rewritten by a later run keeps its earlier copy readable | pass | keeps the earlier copy readable when a later run rewrites the same file, opens the copy from the run that wrote it, not the newest bytes |
| Visibility | A question is answered beside the card and never reaches the brief | pass | keeps a question out of the brief a run is given, adds no run row and no event when a question is asked, says plainly what a question can see, and points past it |
| Visibility | A question the snapshot cannot answer is taken to a run, which can | pass | takes a question the snapshot could not answer to a run, records the question as a request, starts the run, and points at it, refuses to hand over a question that is still being answered, frames the answer as read by nobody but the asker |
| Visibility | A question's answer arrives on the board stream, and the row is what is read | pass | announces the answer on the board stream, and the row is what is read, asks, then reads the answer when the stream says it settled, ignores a settled frame for another card |
| Visibility | A question's answer is stored with the model that gave it, or the reason it failed | pass | accepts the question, answers it, and stores the answer with the row, returns the row, not a blocking request, so a slow model cannot hold the connection, refuses a second question while one is open, shows the answer with the model that gave it, reports a question that could not be answered |
| Visibility | A follow-up shows in the running lane while it executes, then back where it started | pass | shows the card in Running while the provider is executing, carries a follow-up into Running and puts it back where it started, leaves the card where it is when the lane does not name Running |
| Visibility | A card names the reviewer that resolves, not the flag | pass | names the reviewer that resolves even when the card's own flag is off, says nothing about a reviewer when none resolves and none is required |
| Visibility | A request read by a run that never concluded reads as waiting, not delivered | pass | says a request was read by a run that never concluded, and keeps it waiting, hands the request back when the run that read it was cancelled |
| Visibility | An interrupt is reported as a sent cancellation, never as a command id | pass | presents a sent interrupt as a cancellation, not as a stored command, maps an interrupt to cancellation without recording a command |
| Visibility | A card takes a request as an appended comment, with author, time, and the run that read it | pass | says which run read a request and which one is still waiting, keeps every request in the order it was written |
| Visibility | A request starts the run that carries it, or says a live run is in the way | pass | sends a request and starts the run that will read it, saves the request when a run is already in the way |
| Visibility | The brief quotes the unread request, and no later run repeats it | pass | puts the newest request where the run reads scope, with who asked and when, quotes the unread request, then never quotes it again |
| Visibility | A hand-started run inherits the last completed run's conclusion | pass | hands a hand-started run the conclusion of the last completed one |
| Visibility | One tab's content is the only content on screen | pass | shows one tab's content at a time |
| Visibility | A task dialog is announced as one, holds focus inside, and Escape closes it | pass | announces itself as a dialog and holds focus inside it |
| Visibility | Older answers stay one line each until they are asked for | pass | keeps an older answer folded until it is asked for, states each run's verdict beside the answer it ended on |
| Visibility | A board wider than the window says which side hides lanes | pass | says which side hides lanes, and stops once they are all in view |
| Visibility | A lane states its cards' latest run, and keeps failed attempts as history | pass | counts a card's latest run, not every attempt it ever had |
| Visibility | A task states what each run answered, and opens the file it left in its own tab | pass | states each run's verdict beside the answer it ended on, opens a file's text without leaving the task, states each run's verdict with the answer it ended on |
| Visibility | A request keeps what was typed while another tab is open | pass | keeps a request that was typed while another tab was open |
| Visibility | A person can still read a board at 200 stages, each stage named | pass | renders every stage reachable by its own name |
| Visibility | A dependency is drawn between two tasks on the canvas, posting what the inspector posts | pass | draws a dependency between two tasks and keeps it after a reload, draws the task layer and posts the inspector's payload when an edge is drawn |
| Review | A completed worker run produces a separate review run on a distinct reviewer profile | pass | plans a review run on a distinct reviewer profile |
| Review | A reviewer resolving to the executor, or to a profile that would run the same model, is refused | pass | refuses a reviewer that resolves to the executor profile, refuses a distinct profile that would run the same model |
| Review | The operator can tell a review is pending without opening the node | pass | composes the input copy from the item's request |
| Review | A running review's own progress is readable from the node workspace, labelled as the review | pass | shows a review run's own progress, not only that it was created |
| Failure | A failed run states its retry reason in the console, not just a status | pass | states the reason a failed run stopped, beside its status |
| Failure | An automatic retry that could not be queued explains itself on the run | pass | records on the run why an automatic retry could not be queued |
| Failure | A steer the provider cannot take is disabled with the provider's own reason | pass | explains why steering is unavailable when the provider lacks mid-run input |
| Failure | A failed, retriable run reaches the attention inbox | pass | reports a retriable failure with its recorded reason |
| Retry | The replacement control offers a switch only for a settled run, and only once | pass | replaces a settled run on the node's executor, once |
| Retry | An accepted command reads as awaiting the executor until it is applied | pass | presents an accepted steer as awaiting the executor |
| Retry | Interrupt stops being offered once the run is terminal | pass | stops offering interrupt once the stream reports completion |
| Questions and answers | A dialog's answer is submitted through the command endpoint, once | pass | submits a chosen option through the command endpoint |
| Questions and answers | A control the provider does not support is disabled with its reason | pass | disables the answer with the provider's own reason |
| Questions and answers | Answering a finished run warns that it continues the run | pass | warns that answering a finished run's dialog continues it |
| Questions and answers | An approval is answered from the panel and reaches the engine | pass | approves a permission dialog from the panel, and the engine records the answer |
| Questions and answers | A live CLI's ask is answered by a click, and its command runs | live | apps/web/e2e/live-approval.spec.ts runs under `pnpm live:dialog` |
| Questions and answers | A refusal from the panel stops the live command and is recorded | live | apps/web/e2e/live-approval.spec.ts runs under `pnpm live:dialog` |
| Accessibility | Every interactive surface is reachable and named | pass | puts drag semantics and listeners on a labeled sibling handle, new board stays available on mobile and Escape restores focus |
| Accessibility | Splitting is decided at three levels — board, stage, card, in that order | pass | creates a child when only the board allows splitting, refuses a child when the card overrides the board off, reads the card before its stage and the stage before the board |
| Accessibility | The board can turn splitting on for every lane that inherits | pass | turns splitting on for the whole board |
| Accessibility | A lane can grant splitting or hand it back to the board | pass | lets the lane decide splitting, or leave it to the board, hands a lane back to the board's answer |
| Accessibility | Archiving a card moves it to the archived lane, so the lane and the state agree | pass | moves an archived card into the board's archived lane |
| Accessibility | Running an archived card is refused with a reason, not an internal error | pass | refuses to run an archived card and names the way back |
| Accessibility | A queued run may record the lane it parks in | pass | records where a queued run will park, records where a starting run will park, parks a manually started run in Ready instead of failing it |
| Accessibility | A person can move a card out of Intake into a lane that runs | pass | lets a person move a card out of Intake into a lane that runs, returns board, columns, nodes, edges, readiness, and event cursor |
| Accessibility | The engine never advances a card into a lane that asks a person | pass | stops a finished card at a lane that asks a person |
| Accessibility | A question is answered from the files a run left, not their names | pass | carries the card as it stands and what the latest run concluded, clips a file to the question's share and says where it stopped, names a file it could not read instead of showing nothing |
| Accessibility | A person can delete a card for good, and no view shows it afterwards | pass | deletes a card for good, and no view ever shows it again, keeps the run record of a deleted card, and refuses to delete one mid-run, refuses to treat a lane as a card |
| Accessibility | A person can take a run's files off the card, whole, to do the work elsewhere | pass | hands over a whole run as one archive, named for the run, answers 404 for a run the board does not know, carries every file, under its own name and its own bytes, keeps a name outside ASCII intact, because the header says it is UTF-8 |
| Accessibility | A screenshot pasted or dropped into the ask is attached to the question, and an answerer that takes images sees it | pass | attaches a dropped screenshot to the question it is asked with, writes the file down and keeps what it was on the row, refuses a file that is not an image the answerer can be shown, names the file, and says a text-only answerer never saw it, says the image is in front of the answerer when it is, sends the image beside the text, in the one message the CLI reads |
| Accessibility | A card whose run finished at a lane that asks a person says so, instead of reading as stuck | pass | stops a finished card at a lane that asks a person, says which lane a finished run could not enter without a person, drops that note once the card is no longer in the lane it was written for |
| Workbench | A person reaches another board, a task, or a run of that task from the keyboard alone | pass | opens on the keyboard shortcut and switches board from the palette, jumps to a task from the palette, and Escape puts the palette away, walks the list with the arrows and runs the highlighted command on Enter |
| Workbench | A reload returns to the board, the projection, and the task that were open | pass | a reload returns to the same board, projection, and open task, returns to the board and the open task a reload names |
| Workbench | Back undoes a board or projection switch, and a task opened is not a step to undo | pass | Back returns to the projection that was open before, writes the board and the projection as history entries, and a task without one |
| Workbench | A key pressed inside a list or a picker is answered there, not by the surface behind it | pass | Escape in the model picker closes the list and leaves Settings open, Escape in the picker inside a task closes the list, not the task, closes only itself on Escape, so the dialog it was opened in stays up |
| Workbench | A menu or a picker can be walked with the arrows | pass | the arrows walk the model list from the search field, the arrows walk the board menu |
| Workbench | The board narrows to the tasks a filter names, and puts them back on one click | pass | narrows the board to the tasks a filter names, and puts them back, narrows what the views draw and leaves the engine's answer whole |
| Workbench | A dependency is selected and deleted on the canvas, and stays deleted after a reload | pass | deletes the selected dependency with Delete, and it stays deleted, deletes the selected dependency from its popover |
| Workbench | A stage card hides the handles it cannot use and a counter that reads zero | pass | a stage card hides the handles it cannot use and the counters at zero, hides the stage's handles, which anchor its edges but cannot be dragged |
| Workbench | A board too big for one screen offers a map, and a card says what its run is doing | pass | the minimap arrives once the layer holds more than eight cards, a task whose run is waiting on a person is badged on the canvas, badges a card with its newest run, not its first |

## Citations that need attention

None: every criterion cites a case that ran and passed, or a live case
that runs under `pnpm live:dialog`.
