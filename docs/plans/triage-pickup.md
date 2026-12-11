# Triage pickup and decomposition

## The problem

`triage` is a waiting room nobody serves. The engine starts a run only from
`POST /api/nodes/:id/runs` (the Run button) or a retry after a failure, and triage's
own policy allows moves to `todo`, `blocked`, `archived` only — so a card sits until a
person drags it and then clicks Run. The column exists, but it has no one whose job it is.

Hermes Kanban's board has the same column doing a different job: a specifier picks the
card up, fills in the body, and either routes it onward or splits it into children with
parents. Work decomposes itself; the person supplies intent, not dispatch.

## The mapping

| Hermes Kanban                     | Work Graph today                                   | This plan                                    |
| --------------------------------- | -------------------------------------------------- | -------------------------------------------- |
| `triage` status                   | `workflow_state = triage`, `allowed_to` todo/blocked | same, plus a pickup run                       |
| specifier profile                 | none                                                | the triage column's executor is the specifier |
| `kanban_create` fan-out, `parents`| `parent_node_id` and dependency edges               | the specifier may create children, as deps    |
| "decompose, don't execute"        | agents propose, the engine validates a transition    | unchanged, and enforced at the boundary       |
| dispatcher tick                   | none                                                | the engine's dispatch loop on entry to triage |

The pattern is borrowed; nothing reads or writes a Hermes Kanban database.

## The toggle

Decomposition is tickable, and off by default.

- `column.policy.allow_decompose: boolean` — the triage column's default, set with the
  rest of its policy.
- `node.metadata`-free, first-class override `allow_decompose_override: boolean | null` —
  the tick on the card. Effective value is node, then column, then `false`. Same shape as
  the existing executor and reviewer overrides, so one projection answers it.

What the tick changes, and where the change is enforced:

| Tick | The pickup run may                                                     | Engine refuses                              |
| ---- | ---------------------------------------------------------------------- | ------------------------------------------- |
| off  | write the node's body, acceptance criteria; propose `todo` or `blocked` | create any child node for this parent        |
| on   | the same, plus create child nodes wired as dependencies of the parent   | anything else the policy does not already allow |

The refusal is at the boundary, not in the brief: the create-child endpoint resolves the
effective flag from the parent's policy and rejects a run whose flag is false, so the
prompt and the guard cannot disagree.

A decomposed parent becomes the fan-in. Each child gets a `blocks` edge into the parent
and a `decomposes` edge from it: `blocks` is what `evaluateReadiness` gates on
(`packages/graph/src/ready.ts:234`, and `isGateEdge` admits only `blocks` —
`packages/graph/src/policy.ts:23`), `decomposes` records the structure. So the parent's
own run waits on its children exactly as any node waits on its dependencies, and no
"decomposed" state has to be invented.

## Phases

1. Policy fields and migration `0010_decompose_policy.sql` — column default plus node
   override, defaulted off for existing boards.
   Verify: contracts schema test; migration applied to a scratch sqlite and read back.
2. Effective policy in the projection, and the tick on the card and in the inspector.
   Verify: web test that the tick persists as a node override and reads back as inherited
   when cleared.
3. Dispatch: a transition into triage with a resolved executor queues exactly one pickup
   run, bounded by policy version and the one-live-run rule, with an event per pickup.
   Verify: engine http test — one run on entry, no second run while one is live.
4. The specifier brief: a `compile-brief` variant that names the tick, the transitions it
   may propose, and the children it may create when the tick is on.
   Verify: workflow test asserting the brief's text for both states of the tick.
5. Child creation behind the flag at the engine boundary.
   Verify: engine test — refused when unticked, accepted and wired when ticked.
6. Children on the parent, and the pickup run visible on the card.
   Verify: e2e case.

Auto-start on ready — the thing that makes the Run button unnecessary — is a separate
phase and needs its own go; it changes when work starts, not who picks it up.

## Landed

- [x] Column policy `allow_decompose`, node `allow_decompose_override`, migration
      `0010_decompose_policy.sql`. Evidence: `packages/contracts/test/column.test.ts`,
      `apps/engine/test/db.test.ts` (11 migrations), the patch round-trip in
      `apps/engine/test/http/server.test.ts`.
- [x] Dispatch: `RunCommandService.startPickup` queues at the stage executor's
      orchestrator model and answers null otherwise; fired on creation and on a
      transition into triage. Evidence: `apps/engine/test/http/executor-configuration.test.ts`
      ("triage pickup"), three cases.
- [x] The brief's `## Triage pickup` section, for both states of the tick.
      Evidence: `packages/workflow/test/compile-brief.test.ts`.
- [x] `POST /api/nodes/:id/children` behind the grant, with blocks and decomposes
      edges, a twelve-child bound, and children that cannot fan out themselves.
      Evidence: same engine file, "child creation", both cases.
- [x] The three-way control in the inspector and the card's `may split` mark.
      Evidence: `apps/web/test/node-workspace.test.tsx`, `apps/web/e2e/decompose-grant.spec.ts`.
- [x] Children are visible where every relationship is: the parent's Dependencies
      tab already lists incoming `blocks` and outgoing `decomposes`.

## The same door for executions

A lane that runs dispatches itself the way triage does: one hook after any create or
move asks `startPickup` and then `startAutomatic`, so the board never depends on a
person pressing Run. The blocking codes of `evaluateReadiness` decide the refusal —
an unsatisfied `blocks` source, an unsatisfied parent, or a cycle — while the
provisioning reasons it also reports (workspace availability) stay out of the gate,
because no lane requires a workspace today and the manual door never consulted it.
When a card reaches Done, the cards it blocks are asked again in the same pass.

The Run button remains: it is the on-demand route to the same queue.

## Known limits

- One pickup per entry into triage. A card whose pickup run ends without a proposed
  move stays in triage until a person moves it: there is no retry-the-pickup loop yet,
  and inventing one without a bound would let a specifier spin.
- Children inherit the parent's stage, so a child in triage is picked up too. Depth is
  one by construction — a child is never granted decomposition.

## Out of scope

- No Hermes Kanban database reads or writes; the pattern only.
- No agent-authored policy change: the specifier proposes a transition, the engine
  validates it, and the tick is a human field.
- No new node kind: a child is a task with a parent, as the graph already models it.
