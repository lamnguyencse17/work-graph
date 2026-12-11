# One node kind

## The ruling

The operator runs tasks. Five node types existed to carry review gates, phase
boundaries and artifact hand-offs through *node type*, and none of that vocabulary
was used: the live graph holds two stages and five tasks, and no milestone,
decision, review or artifact row has ever existed.

So the model collapses to one work node kind. A node is either a **stage** (a lane
with workflow policy) or **work** (a unit of intent a run executes). `type` goes
away, and with it the edge semantics that only made sense across types.

## Target contract

- `kind: "stage" | "work"` is the only discriminator. `WorkNode.type` and
  `StageNode.type` are removed; `NodeType` and `nodeTypeSchema` are deleted.
- Edge types reduce to `blocks`, `decomposes`, `informs`, `follows`, `relates`.
  `reviews` and `produces` existed to gate a target on a review node's approval
  or an artifact node's availability, so their readiness rules go with them.
- Reviewer separation survives, because it never depended on node type: an
  explicit `reviewer_profile_id`, otherwise the stage's reviewer profile
  (`docs/domain-model.md` rules 1 and 3; rule 2 — "a review node connected by a
  `reviews` edge" — is removed with the edge).
- Terminal states collapse to the workflow's own default (`done`) with
  `policy.satisfying_states` still able to override it per stage. The per-type
  defaults (resolved, approved, available) are deleted.
- The database drops `nodes.type` and narrows the edges check to the five
  remaining types. Every existing row is already `task` or `stage`.

## Slices, each with its gate

1. Contracts — `nodeTypeSchema`, `WorkNode.type`, `StageNode.type`, edge enum and
   required-rule map. Gate: `pnpm --filter @work-graph/contracts test`.
2. Graph package — readiness rules, satisfying-state defaults, invalidation and
   policy switches that read a node type. Gate: `@work-graph/graph` tests.
3. Workflow package — transition and brief compilation that branch on type.
   Gate: `@work-graph/workflow` tests.
4. Engine — schema, migration `0009`, mappers, repositories, HTTP input schemas,
   reviewer resolution, templates, e2e seed. Gate: engine tests.
5. Web — the type chip and picker, the edge picker, node fixtures. Gate: web
   tests.
6. Docs and PROGRESS. Gate: `pnpm check` and `pnpm build`.

## What this does not change

Run roles (worker, orchestrator, reviewer) are execution roles attached to a run,
not node kinds, and stay. `review_required` and `reviewer_profile_id` stay. A
review run is still a run whose role is `reviewer`, still answered through the
interaction loop.
