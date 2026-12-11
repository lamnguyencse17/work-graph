# The graph view is the stage graph

## The rule

A column is a stage. The graph canvas draws **stages**, one node per stage: the
"In progress" column is the "In progress" node in the chart, carrying that
column's work. Board and graph are two views of the same stages, not two
different models.

Task dependencies — `blocks`, `reviews`, `produces`, `decomposes`, `informs`,
`follows`, `relates` — are a different relation. They are edges between work
items, they belong to a node, and they are shown in that node's inspector under
Dependencies. They are not the shape of the board and must not be drawn as the
board's structure.

Before this change the canvas rendered work nodes connected by dependency edges,
which made the board look like a dependency chart and made a column invisible as
a thing. That interpretation is replaced, not kept behind a toggle.

## What the canvas shows

- One node per `stage_nodes` entry, ordered by `order` (the column order), laid
  out left to right and continued on the next row once a row holds five. The
  sequence is one line; the wrap is only so the cards stay at a readable size —
  nine stages in a single row forced a fit zoom of 0.45, where every card paints
  as a blank white box.
- Each stage node names its column and carries what that column currently holds:
  total work, active, waiting, failed, retries, the WIP limit, and the stage's
  executor profile.
- Edges are the stage sequence: consecutive stages in `order`, labelled by the
  transition they represent. A stage graph is a line over the board's own
  columns, so v1 draws the line and nothing else.
- Selecting a stage selects its column's inspector, which already exists
  (`node-stage-panel.tsx`).

## What it does not show

- Work items as canvas nodes. They live in the board lanes, and in the stage
  node's counts.
- Dependency edges. They move to the node inspector's Dependencies surface,
  which creates, deletes, and bridges them.

## Where the facts come from

Every fact on a stage card is read from the stage node: its `stage.policy`
gives the WIP limit, its `stage.default_executor_profile_id` gives the
executor, and its id is what work nodes point at through `stage_node_id`. The
`columns` table is a mirror of the same stages, so reading it here would be a
second source that can disagree with the inspector — the first cut of this
canvas did exactly that and had to match stages to columns by workflow state to
recover a fact the stage already held.

Counts come from `summarizeColumn`, the same function the board lane uses, so a
card and its lane cannot disagree about what is active, waiting, or failed.
`active` is what is executing; `waiting` is a run holding its provider on a
human; `failed` includes cancelled and reclaimed, because a lane has always
counted them that way.

## Why this is a separation, not a rename

The dependency edges are correct data with the wrong home. Keeping them on the
canvas would keep inviting the read that the board's structure is task
dependency; deleting them would lose the relation. Moving them to the node they
belong to keeps both, and leaves the canvas with exactly one meaning.
