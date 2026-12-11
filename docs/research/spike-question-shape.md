# Spike: does the host prompt tool answer `AskUserQuestion`?

Date: 2026-12-08. CLI 2.1.339, model `claude-haiku-4-5-20251001`. Harness:
`apps/engine/test/spikes/claude-question-shape/probe.py` and `mcp-server.mjs`.

## The question

The adapter advertises `permission_prompts` and keeps `question_prompts` false because
"the SDK answers a question by returning the chosen options inside `updatedInput`, and that
shape has no proof here" (`apps/engine/src/providers/claude/provider.ts`, `CLAUDE_ANSWERS_QUESTIONS`).
The open fact was the exact shape. A question is raised the same way a permission is — through
the per-run stdio MCP prompt tool on `--permission-prompt-tool` — so the probe used that
transport and asked the model to raise one.

## Method, and why the first result was thrown away

The first run's final text was `red`, which looked like an answer. It was not: the prompt named
`red` and `green` as the options, so the model could name one without receiving anything. The
proof was rebuilt around a token the prompt never contains — `wg-<6 hex>`, generated per run and
returned by the tool. Only an answer that actually travelled can put it in the model's reply.

Every run: one bounded turn, `--permission-prompts host --permission-mode manual`,
`--permission-prompt-tool mcp__wg-question__ask_permission`, `--strict-mcp-config`,
`--allowedTools Read`, everything else on the deny list. Success is the token in the final text.

## Results

The ask arrives exactly like a permission ask, with the question nested in `input`:

```json
{
  "tool_name": "AskUserQuestion",
  "input": {
    "questions": [
      {
        "question": "Which build code should the note use?",
        "header": "Build code",
        "options": [
          { "label": "Production build (PROD)", "description": "…" },
          { "label": "Development build (DEV)", "description": "…" }
        ],
        "multiSelect": false
      }
    ]
  },
  "tool_use_id": "toolu_01K3agPFScJn17U7StehTb9L"
}
```

The tool result decides nothing. Five candidate shapes, each a full turn:

| Shape            | `tools/call` result                                                           | Model's final text                                                           |
| ---------------- | ----------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `answers-map`    | `{"behavior":"allow","updatedInput":{…input,"answers":{"<question>":token}}}` | "…didn't receive your answer. Could you please select one of these options?" |
| `answers-header` | same, keyed by `header`                                                       | "I've asked you both questions. Please select…" (two-question run)           |
| `answers-array`  | `answers: [{question, answer}]`                                               | "…you didn't select an answer."                                              |
| `selected`       | `questions` echoed with `selected: token` on each                             | "I'm waiting for your answer."                                               |
| `plain-text`     | content text = the token, no verdict object                                   | "…you didn't select an option."                                              |

A two-question call answered with a full map (`answers-map`, both questions) also came back
unanswered: "the question dialog didn't get a response. Try again?" — so the failure is not the
partial map alone.

## What this proves, and what it does not

- The host prompt tool **raises** an `AskUserQuestion` and **cannot answer it**: every shape
  returns the turn as unanswered, with the options restated and no token. The CLI's own capability
  string says the same thing — `ask_user_question_unanswered_v1`.
- Therefore `question_prompts` must stay false on this transport: an interaction a human answers
  would have no delivery mechanism, which is exactly the wedge the adapter's comment refuses.
- The debt line "only the first question in an `AskUserQuestion` call is carried" is moot: no
  question is carried.
- Not measured here: whether an SDK/host channel (`control_request`) can answer a question. Print
  mode never raises one (`docs/research/spike-permission-prompt-tool.md`), so that path needs a
  different integration, not another shape.

A question dialog on this adapter therefore waits on a transport that does not exist yet, and the
honest UI is the one shipped: the ask is declined on the wire so the turn continues instead of
dying at its budget.
