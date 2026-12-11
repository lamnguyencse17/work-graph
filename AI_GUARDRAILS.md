# Work Graph - AI Guardrails

## Current status

Phases 1–9 are implemented and verified in this checkout on `main`; provider adapters, SSE serving, and runtime orchestration exist.

Future code changes require explicit authorization. Do not scaffold further application code, install dependencies, create databases, start providers, or mutate real Hermes state unless the user explicitly authorizes the exact implementation phase and action.

## Anti-looping rules

L1. Three-attempt rule: after three evidence-based failures on the same hypothesis, stop and report what was learned.

L2. Ten-minute check: during long work, state the current target, evidence, and next verification.

L3. Prove behavior: a written file or green typecheck is not proof that a provider stream or UI flow works.

L4. One problem at a time: do not combine graph semantics, adapter behavior, and visual polish in one unverified change.

L5. Read before write: inspect the owning contract, caller, and test before editing.

L6. Error text is truth: fix the actual failing layer before changing approach.

## Anti-spiral rules

S1. Keep the first implementation vertical: one graph, one column policy, one adapter, one live card.

S2. Maximum three files between focused test runs.

S3. Revert to the last known-good state when a fix increases complexity without improving evidence.

S4. Do not add Postgres, Redis, Kafka, Kubernetes, auth users, roles, or team features.

S5. Checkpoint before provider process, filesystem, Git, or external-write changes.

## Development rules

BP1. Start every session by reading `AGENTS.md`, `PROGRESS.md`, and the contract for the active phase.

BP2. Write a failing test before non-trivial logic.

BP3. Prefer the existing graph, workflow, event, and adapter abstractions over parallel implementations.

BP4. Keep provider-specific parsing inside adapters.

BP5. Treat all provider and model output as untrusted input.

BP6. Keep durable truth in SQLite and filesystem artifacts, not React state.

BP7. Record adapter capability differences honestly.

BP8. Do not invent APIs, CLI flags, event types, or provider behavior.

## Decision priority

Security > simplicity > graph correctness > workflow determinism > UI polish > performance > convenience.

## Common failure modes

FM1. Building a generic graph editor before defining typed edge semantics.

FM2. Turning every custom column into a hardcoded status branch.

FM3. Letting an agent propose and approve the same transition.

FM4. Coupling the UI directly to Hermes or Claude event formats.

FM5. Using polling where the product promises realtime streaming.

FM6. Adding collaboration infrastructure to a single-user product.

FM7. Treating Hermes Kanban's database as a supported integration API.

FM8. Building Claude support before the Hermes adapter proves the core contract.

## Session start checklist

1. Read `AGENTS.md`.
2. Read `PROGRESS.md`.
3. Read the active phase in `MASTER_PLAN.md`.
4. Read the relevant contract under `docs/`.
5. Check `git status --short` and current branch.
6. Restate the exact implementation target and verification command.
7. Confirm implementation is authorized for this session.

## Session end checklist

1. Run the focused tests.
2. Run typecheck or compile for changed TypeScript.
3. Re-read the changed artifact at the current revision.
4. Update `PROGRESS.md` with verified results only.
5. Report unverified surfaces explicitly.
6. Commit only when the user authorizes a commit.

## Emergency brake

Stop immediately if:

- a provider receives an unexpected credential scope
- a run writes outside its workspace
- model output attempts to change policy or permissions
- a destructive command lacks approval
- the graph engine produces a cycle or impossible readiness state
- a test requires real user data or real external writes without authorization

The halt sequence is: stop the run, preserve logs, inspect the event trail, report the exact boundary, and wait for direction.
