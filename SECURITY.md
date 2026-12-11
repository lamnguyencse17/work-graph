# Work Graph - Security Architecture

## Security posture

Work Graph is a single-user local application. It still handles high-value assets: source code, provider credentials, agent transcripts, filesystem paths, shell commands, and external writes.

The security goal is to keep provider execution scoped, make high-risk actions visible, and prevent untrusted model output from becoming authority.

## Assets and risks

| Asset | Risk | Primary control |
|---|---|---|
| Provider credentials | Theft or accidental disclosure | Existing provider auth; never store secrets in SQLite |
| Source code and local files | Unauthorized modification | Workspace scoping and tool allowlists |
| Shell execution | Destructive commands | Approval gates and restricted tool profiles |
| Graph and task content | Prompt injection | Treat all external content as untrusted data |
| Agent transcripts | Sensitive data leakage | Local storage, redaction, no default telemetry |
| Local HTTP API | Cross-origin command execution | Loopback bind, local token, Origin checks |
| Provider subprocesses | Runaway cost or execution | Turn, time, and budget limits |
| Event stream | Replay or unauthorized observation | Local session token and per-board event scope |
| Filesystem artifacts | Path traversal | Canonical path containment checks |

## Trust boundaries

    Browser UI
        |
        | local token + Origin-checked HTTP
        v
    Next.js BFF / Fastify engine
        |
        +-------------------+
        |                   |
    SQLite + files    Provider subprocesses
    (durable truth)   Hermes / Claude Code
                          |
                          | scoped tools and workspace
                          v
                    User repositories and services

Model output is never trusted to:

- choose its own credentials
- approve its own high-risk action
- mutate workflow policy
- invent graph edges without validation
- bypass run ownership
- write outside its workspace unless explicitly granted

## Secrets management

- Use Hermes profile authentication for Hermes runs.
- Use Claude Code OAuth or environment-based authentication for Claude runs.
- Do not copy provider secrets into Work Graph's database.
- Do not print secrets into events, logs, or SSE payloads.
- `.env*` files are local-only and gitignored except `.env.example`.
- Raw provider transcripts may contain sensitive values and must be stored locally with restrictive permissions.

## Local API security

- Bind to 127.0.0.1 by default.
- Generate a local session token on first run.
- Require the token for mutating routes and event streams.
- Validate Origin on state-changing HTTP requests.
- Disable CORS by default.
- Do not expose the engine to LAN or public interfaces without an explicit future design.

## Input validation

- Validate all HTTP bodies with Zod or the repository's chosen schema library.
- Validate provider events before persistence or UI delivery.
- Validate transition proposals against a strict schema.
- Treat file paths as untrusted until canonicalized and checked against workspace roots.
- Treat attachment names as opaque labels, never paths.

## AI execution security

- Every run has an explicit workspace.
- Every provider profile has an explicit tool permission set.
- High-risk actions require human approval by default.
- Workers cannot alter board policy, column definitions, or their own permissions.
- Orchestrators may create nodes and edges only within delegated authority.
- Platform and model are immutable within a run. Retry creates a new audited run.
- Retry cannot bypass approval, reviewer separation, workspace scope, or credential boundaries.
- Provider output is parsed as data, not executed as code.
- No raw provider stdout is rendered as trusted HTML.

## Logging and redaction

- Structured logs use IDs, status, durations, and error classes.
- Secrets and authorization headers are redacted.
- Local paths may be stored in durable records but should be masked in notifications.
- Event payloads have size limits.
- Raw streams are separate from normalized events.

## Dependency and supply-chain security

- Pin the package manager and lockfile.
- Review native dependencies before allowing install scripts.
- Run dependency audit in CI.
- Keep provider CLIs outside the application dependency tree when possible.
- Record adapter-tested provider versions.

## Hard AI rules

R1. Never expose, copy, or log provider credentials.

R2. Never write directly to Hermes Kanban SQLite files.

R3. Never treat model output as permission to execute a high-risk action.

R4. Never allow a worker to approve its own transition or external write.

R5. Never render raw provider output as trusted HTML.

R6. Never write outside the assigned workspace without an explicit grant.

R7. Never store team, identity, or collaboration data because those features are out of scope.

R8. Never bypass Origin, token, path-containment, or schema validation to make a test pass.

R9. Never claim a provider capability that has not been observed or documented.

R10. Never silently widen scope from planning to implementation.

R11. Never change platform or model inside an active run.

R12. Never let an orchestrator satisfy a required reviewer role.

R13. Never retry around an approval, credential, workspace, or reviewer boundary.

## Incident response

1. Stop the affected run.
2. Revoke or rotate the relevant provider credential through the provider's own flow.
3. Inspect the durable event log and raw provider transcript.
4. Identify affected workspaces and external writes.
5. Restore from the last known-good workspace or version-control state.
6. Add a regression test before resuming.
7. Record the incident in project history without copying secrets into the repository.
