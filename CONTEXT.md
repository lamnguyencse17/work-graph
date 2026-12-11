# Work Graph - Canonical Terms

This glossary defines product language. It contains no implementation details.

## Work Graph

The canonical typed graph of work. Kanban is a projection of node state, not a separate store.

## Node

A durable unit of intent, such as a task, milestone, decision, review, or artifact.

## Edge

A typed relationship between nodes, such as blocks, decomposes, reviews, produces, informs, follows, or relates.

## Column

A workflow state with human guidance and executable policy.

## Run

One execution attempt attached to a node. A node can have many historical runs but at most one active run.

## Platform

The execution backend: Hermes or Claude Code.

## Model

The model selected within a platform for a node or run.

## Executor profile

A reusable configuration that binds platform, model defaults, tools, permissions, and workspace policy.

## Worker

The role that executes one bounded node inside one workspace.

## Orchestrator

The role that decomposes goals, shapes graph topology, assigns executors, and routes work. It does not execute concrete node work by default.

## Reviewer

A separate restricted role that inspects results and approves or requests changes. The orchestrator is not the implicit reviewer.

## Interaction

A question, approval request, or steering message bound to a node and run.

## Visibility

The degree to which current state, execution activity, authority, failures, and next actions are exposed to the user.

## Retry

A new execution attempt or supported continuation after an unsuccessful or interrupted run. Retry preserves history and never creates a second active run for the same node.

## Continuation

A new run explicitly linked to a prior run when the provider cannot resume the original session.

## Attention item

A waiting question, approval, failure, or review that requires user awareness or action.
