# Board editing contract

The board must be a place you can build a workflow in, not a place you look at one. This
file is the contract two workers build against in parallel: the engine worker below the
API headings, the web worker below "Screen". Where this file and the code disagree, this
file wins until it is corrected in a commit.

Vocabulary: a **stage** is a node with `kind = "stage"`. It is what the board draws as a
column and what the graph draws as a node. A **task** is a work node; it belongs to exactly
one stage through `stage_node_id`. There is no separate column entity and none may be
reintroduced.

## API

All errors use the existing envelope: `{ code, message }` with a 4xx status. Codes named
here are the ones the screen branches on.

### POST /api/boards

```jsonc
{ "name": "Release train", "goal": "Ship 1.0",
  "template": "default" | "scratch" | "software" | "research" | "writing" | "ops", // omitted means "default"
  "stages": [{ "name": "Done", "workflow_state": "done" }] }  // only with template "scratch", optional
```

- `default`: six stages, Triage, Ready, Running, Review, Done, Archived, in that order,
  with the policy from `createDefaultColumns`.
- `software`, `research`, `writing`, `ops`: the four domain boards. Each is the same
  six-lane workflow machine (`triage`, `ready`, `running`, `review`, `done`, `archived`)
  with that domain's stage names, guides, required artifacts and required checks. A
  non-coding board carries no software-engineering check: `research` review asks for
  `source_list`, `synthesis`, `sources_cited` and `claims_traceable`; `writing` asks for
  `draft`, `style_check`, `voice_consistency` and `readability`; `ops` asks for
  `change_log`, `verification_evidence`, `rollback_plan` and `verification_recorded`.
  `software` review asks for `diff_summary`, `test_result`, `unit` and `typecheck`.
- `scratch`: one stage named `Done` whose `workflow_state` is `done`, and whose policy
  marks it as the definition of done: `satisfying_states: ["done"]`, every other stage
  may transition into it. If `stages` is supplied it replaces that single stage, and each
  entry becomes a stage in the order given.
- Stages are created as **stage nodes**. No row is written to the `columns` table — that
  table is being removed (B-03).
- Response 201: `{ ...board, latest_event_id }` as today.

### POST /api/nodes

Existing route, sharpened: `kind` defaults to `"work"`, not to something the caller
forgot. A work node requires `stage_node_id` naming an existing stage on the same board;
otherwise 400 `STAGE_REQUIRED`. Its `column_id` is derived from that stage, never
supplied by the caller.

### DELETE /api/nodes/:id

- Work node: always archived, 200 with the node, `workflow_state` set to `archived`.
  Corrected during implementation: a work node cannot be deleted at all, because its
  `node.created` event references it and the events table is append-only by trigger, so
  the cascade fails and a delete that succeeded would erase the trail that explains the
  node. Archiving keeps the row, the runs and the events.
- Stage node holding work nodes: 409 `STAGE_NOT_EMPTY` with `{ count }` in the error
  detail. Empty stage: 204.
- Unknown id: 404 `NODE_NOT_FOUND`.

### PATCH /api/columns/:id

Keeps its meaning (a stage's name, guide, policy) and is the only route that edits a
stage. Adding `guide_markdown` and `description` to what it accepts is required for the
screen to edit a stage's guide in place.

## Screen

Everything below is one feature: a board you can construct. Empty states, disabled
states, confirmations and keyboard paths are part of it, not polish for later.

1. **Board creation** offers the six templates — Template, Scratch and the four domain
   boards. The choice is visible before creating,
   and scratch shows the definition-of-done stage it will create with a one-line
   explanation of what that stage means.
2. **Add stage** is a card-shaped control at the end of the board, always reachable, never
   pushed below the fold by long guides. It creates a stage with a name and an optional
   guide.
3. **Stage header** clamps its guide to two lines with the full text available from the
   stage's settings panel. No text may overflow the card boundary at any width.
4. **Delete a stage** lives in stage settings, is refused with the node count when the
   stage holds tasks, and asks for confirmation naming what will be lost.
5. **Add task** lives on each stage, creates a work node in that stage with title and
   optional body, and the task appears without a page reload.
6. **Delete a task** lives on the task card, asks for confirmation, and keeps the run
   history (archive, not delete) when the task has runs.
7. **The board name is a switcher**: its chevron opens a list of boards from
   `GET /api/boards`, selecting one loads that graph, and the current board is marked.
   If the API cannot list boards the chevron is not rendered at all — an affordance that
   does nothing is worse than none.
8. **Empty board** says what to do next in one line with the add-stage control beside it.
9. Every control is reachable by keyboard, has an accessible name, and every destructive
   action is confirmable and cancellable.

## Out of scope for this contract

Provider profiles, default executor/model configuration (B-01), graph edge editing (B-17)
and the attention surface (B-18). They are separate contracts.
