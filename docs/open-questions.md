# Work Graph - Open Questions

These decisions were open before implementation. Nine are settled and recorded
below with the surface that answers them; one remains open.

## Settled

### 1. Hermes live event surface

Question: which supported Hermes gateway or CLI surface provides the most stable
live event stream for a profile-owned run?

Settled: the CLI's JSONL stream, normalized by the adapter into the same event
vocabulary Claude produces. `docs/adapters/hermes.md` records the contract and
`apps/engine/scripts/live-provider-gate.ts` proves it live on the installed CLI.

### 2. Hermes session steering

Question: can the selected Hermes surface accept human input during an active run
without modifying Hermes?

Settled: no mid-run steering; an interrupt is the supported mid-run act, and it
settles the run as cancelled. The capability manifest says so per platform rather
than the screen guessing, and a question that needs more than the card's snapshot is
handed to a run instead.

### 3. Claude Code installed version

Question: which installed Claude Code version and stream-json flags are available on
the target machine?

Settled: measured on the installed CLI and recorded in `docs/adapters/claude.md`;
stream-json printing needs `--verbose` on 2.1.334 and later, and the capability probe
reads the version rather than assuming it.

### 4. Local data root

Question: should default data live under ~/.local/share/work-graph or a
user-configurable path from first run?

Settled: `WORK_GRAPH_DATA_ROOT`, defaulting to `<cwd>/.work-graph`. The desktop shell
points it at the app's own Application Support directory, and the runbook names both.

### 5. Default executor roster

Question: which Hermes profiles exist and what roles should they map to?

Settled: profiles are per install and the person labels them. Resolution walks node
→ stage → board (`packages/workflow/src/resolution.ts`), and the Executors tab is where
they are created and edited.

### 6. Default approval policy

Question: which actions require human approval by default?

Settled: the lane declares it, not the product. `human_required`,
`reviewer_required`, `conditional` and `none` are policy on each stage; the engine
enters a lane on its own only when the lane asks nobody, and a person's own move
supplies the approval. A finished run that stops at an approval lane leaves
`advance_pending` on the card so it never reads as stuck.

### 7. Graph layout default

Question: should graph view default to stage-based ELK layout or free-form positions?

Settled: deterministic positions derived from the workflow state and row
(`apps/web/src/lib/dependency-graph.ts`), so the same graph draws the same way twice.
There is no manual pinning.

### 8. Native shell priority

Question: is Tauri part of the first usable release or strictly optional later?

Settled: built as the last phase and installed; the shell starts the engine, loads the
local UI, and stops the engine on close. Signing the bundle is out of scope by
operator ruling, and OS notifications are wired but unproven on an unsigned build.

### 9. First live provider smoke target

Question: which bounded, read-only task should prove the Hermes adapter first?

Settled: `pnpm live:providers` runs the same bounded turn on both installed CLIs, and
`pnpm live:dialog` adds the browser path that answers a real approval. Both are
recorded in `PROGRESS.md`.

## Still open

### 10. Workspace cleanup and retention

Question: when should scratch workspaces and raw streams be deleted?

Current behaviour: nothing is deleted automatically. Workspaces and raw provider
streams stay until a person removes them, and a card deleted for good is a tombstone
so its runs keep their record.

What decides it: how much disk a month of runs costs here, and whether an artifact
that is still referenced by a card may be pruned. A retention rule needs a measured
number before it can be written, and the runbook already says what to back up first.
