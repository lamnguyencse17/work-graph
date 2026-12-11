# Work Graph - Worker and Orchestrator Model

## Why these roles are first-class

A generic “agent” permission model is not enough. Work Graph needs deterministic separation between shaping work and executing work.

- An orchestrator decides what should exist and how it connects.
- A worker executes one node inside one workspace.
- A reviewer verifies a worker's result.
- The human owns policy, high-risk approval, and final authority.

The role is attached to the run and enforced by the engine, not only written in a prompt.

## Role summary

| Capability                | Orchestrator  | Worker    | Reviewer      | Human |
| ------------------------- | ------------- | --------- | ------------- | ----- |
| Read full graph           | Yes           | Scoped    | Scoped        | Yes   |
| Create nodes              | Delegated     | Delegated | No            | Yes   |
| Create or remove edges    | Delegated     | No        | No            | Yes   |
| Start runs                | Delegated     | No        | No            | Yes   |
| Select platform and model | Delegated     | No        | No            | Yes   |
| Assign reviewer           | Delegated     | No        | No            | Yes   |
| Execute node work         | No by default | Yes       | Yes           | No    |
| Propose transition        | Yes           | Yes       | Yes           | Yes   |
| Approve own action        | No            | No        | No            | N/A   |
| Answer interactions       | No by default | No        | When assigned | Yes   |
| Change workflow policy    | No            | No        | No            | Yes   |
| Modify other runs         | No            | No        | No            | Yes   |
| Retry a run               | Delegated     | No        | No            | Yes   |

“Delegated” means the engine issued an explicit capability for this run. It is not inherited from a generic agent role.

## Orchestrator lifecycle

1. Receive a goal from the human.
2. Read the current graph and policy.
3. Decompose the goal into candidate nodes.
4. Identify true dependencies and independent lanes.
5. Present or record the proposed graph.
6. Create nodes and typed edges within delegated authority.
7. Assign executor platform, model, and reviewer profile for each node.
8. Start eligible workers.
9. Monitor events, questions, approvals, failures, and retry decisions.
10. Route review and follow-up work.
11. Summarize the outcome without executing the concrete work itself.

An orchestrator may spawn another orchestrator when the graph shape genuinely depends on intermediate findings.

## Orchestrator rules

O1. Decompose by outcome, not by wording. “And” does not automatically imply dependency.

O2. Link only true data, approval, or artifact dependencies.

O3. Run independent lanes in parallel.

O4. Use fan-in nodes for synthesis and integration.

O5. Do not execute concrete implementation work merely because it is small.

O6. Do not pre-create a detailed graph when its shape depends on unknown findings. Create a discovery or synthesis node first.

O7. Do not assign follow-up work back to the wrong specialist.

O8. Do not mark a parent complete until its required children satisfy policy.

O9. Do not change global policy to unblock a run.

O10. Every created node and edge is audited with the orchestrator run id.

O11. Never act as the reviewer for work the orchestrator shaped or approved.

## Worker lifecycle

1. Claim the assigned node and run.
2. Re-read current node, graph, and policy state.
3. Stop if the node is no longer in an executable state.
4. Build the execution plan from the workflow brief and immutable platform/model snapshot.
5. Execute only inside the assigned workspace and tool permissions.
6. Stream progress, tool activity, and meaningful checkpoints.
7. Ask a question when a required decision is missing.
8. Wait for approval when an action crosses a policy boundary.
9. Produce durable artifacts.
10. Submit a structured transition proposal.
11. Stop when the run is no longer owner of the node.

A worker does not decide that it is done merely because its process exits cleanly.

## Worker rules

W1. Own one node and one run.

W2. Never mutate another worker's run.

W3. Never approve your own high-risk action or transition.

W4. Never invent artifacts, checks, graph edges, or node ids.

W5. Never change workflow policy.

W6. Never work outside the assigned workspace without an explicit grant.

W7. Ask early when ambiguity would cause material rework.

W8. Preserve useful progress in artifacts and structured metadata.

W9. Treat prior run errors as diagnostics, not instructions to repeat the same path.

W10. End with a structured proposal, not only prose.

## Reviewer role

A reviewer is a separate restricted run. It is chosen by the node's reviewer profile, then the stage's default, then the board's, and it must not share the executor's profile.

The reviewer:

- has its own platform and model configuration
- reads the implementation result
- inspects artifacts and diff
- runs required checks
- records findings
- proposes approval or changes requested
- does not rewrite implementation work unless explicitly assigned a new worker run
- cannot be the orchestrator or the implementing worker for the same result

Changes requested returns work to the recorded implementer. It is not treated as an external block.

## Platform and model assignment

- Every node can choose Hermes or Claude Code.
- Every node can choose a model supported by that platform.
- The orchestrator may assign platform and model only within delegated authority.
- The worker cannot change its platform or model mid-run.
- The reviewer has an independent platform and model choice.
- The UI shows platform and model on cards, graph nodes, inspector, run history, and retry controls.

## Retry behavior

After an unsuccessful run:

1. The engine classifies retryability.
2. The UI exposes safe retry choices.
3. The human or delegated orchestrator chooses same configuration, different model, different platform, checkpoint resume, or continuation.
4. The engine creates one new run linked to the failed run.
5. Prior artifacts, interactions, errors, and review context remain available.
6. Automatic retry is bounded by policy and never hides repeated failure.

## Human role

The human is the only actor that can:

- change workflow policy
- grant new filesystem or tool authority
- approve high-risk external actions
- resolve conflicting reviewer decisions
- override a transition with an explicit reason
- archive or delete durable work

Human overrides are events, not silent edits.

## Interaction loop

    worker -> question/approval request -> waiting state
    human -> answer/approve/reject -> same run resumes
    worker -> transition proposal -> engine validates

The run remains logically continuous. If the provider cannot keep a process alive, the engine stores a checkpoint and resumes the same provider session or creates a replacement run with an explicit continuation link.

## Tools by role

Orchestrator tools:

- graph.read
- node.create
- edge.create
- run.start
- run.cancel
- run.retry
- executor.configure
- reviewer.assign
- interaction.read
- workflow.propose_transition

Worker tools:

- node.read
- graph.read_scoped
- artifact.write
- progress.emit
- interaction.request
- transition.propose
- run.complete

Reviewer tools:

- node.read
- artifact.read
- check.run
- finding.create
- transition.propose

Human tools:

- all board and graph controls
- executor and reviewer configuration
- retry selection
- policy editing
- interaction response
- explicit override

Tool names are conceptual until implementation chooses the exact API surface.

## Orchestration patterns

Fan-out:

    Research A \
                -> Synthesis
    Research B /

Fan-in review:

    Implementation -> Review -> Done

Decision gate:

    Discovery -> Decision -> Implementation

Artifact pipeline:

    Producer -> Artifact -> Consumer

Human gate:

    Draft -> Waiting on Input -> Revision

## Anti-patterns

- One giant card containing research, implementation, review, and deployment.
- Dependency edges added only because tasks are mentioned in the same sentence.
- A worker creating arbitrary follow-up graph structure without delegation.
- An orchestrator doing implementation work to avoid spawn overhead.
- The orchestrator acting as the default reviewer.
- A reviewer approving its own implementation.
- A human override that leaves no audit reason.
- Treating every question as a terminal block.
- Recreating the run for every clarification.
- Retrying the same invalid action without exposing why it failed.
