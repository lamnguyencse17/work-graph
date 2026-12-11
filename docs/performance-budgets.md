# Performance budgets

A budget is a number the suite can fail on. Anything else is an aspiration, so each
row below names the measurement, the threshold, and where it is taken. The numbers
come from measurements already taken in this repo, not from a target someone guessed:
they are set just above what the code does today, so a regression trips them and an
ordinary change does not.

## Engine under publish load

| Budget                                                             | Threshold                                                             | Measured where                                                      |
| ------------------------------------------------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Frames accepted by one stalled subscriber before the queue refuses | ≤ 115 (queue capacity 100 + kernel absorption)                        | `http-sse-backpressure.test.ts`, printed as `stalledAcceptedFrames` |
| Bytes buffered for one stalled subscriber                          | ≤ 7.5 MB (today: 7,091,719 for 115 × 61,669-byte frames)              | same                                                                |
| Frames delivered to a healthy subscriber while another is stalled  | no loss: every published id, in order                                 | same, `healthyDelivered=136` of 136                                 |
| Connections left open after a subscriber is cut off                | ≤ 1 (the stalled peer itself; today 2 with a healthy reader attached) | same, `openConnectionsAfterCutoff`                                  |

The first three are assertions today. The fourth is printed and not asserted, which is
the honest gap: the stalled peer is expected to linger until the idle deadline exists,
and asserting the current number would lock the defect in.

## Replay and resume

| Budget                                            | Threshold                                             | Measured where                                                     |
| ------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------ |
| Replay frames for one `Last-Event-ID` resume      | exactly the events missed, ≤ `SSE_REPLAY_LIMIT` (100) | `http-sse.test.ts` (>cap), `http-sse-backpressure.test.ts` (==cap) |
| Duplicate frames after reconnect                  | 0                                                     | `http-sse-backpressure.test.ts`                                    |
| Heartbeats or subscriptions left after disconnect | 0                                                     | same, counted by timer identity                                    |

## Web

| Budget                          | Threshold                                  | Measured where                                       |
| ------------------------------- | ------------------------------------------ | ---------------------------------------------------- |
| End-to-end suite wall clock     | ≤ 60 s (today: 16.0 s for 9 specs)         | `pnpm exec playwright test` in `apps/web`            |
| Board render, 50 stages         | ≤ 2,000 ms (today: 173 ms for 100 tasks)   | `pnpm perf` — `test/perf/board-render.perf.test.tsx` |
| Board render, 100 stages        | ≤ 2,000 ms (today: 212 ms for 200 tasks)   | same                                                 |
| Board render, 200 stages        | ≤ 2,000 ms (today: 251 ms for 400 tasks)   | same                                                 |
| Board snapshot read, 200 stages | ≤ 400 ms (today: 22 ms for 400 work nodes) | `pnpm perf` — `test/perf/board-query.perf.test.ts`   |

The render ceilings are the numbers the harness asserts (`BUDGET_MS = 2_000` in
`board-render.perf.test.tsx:61`, `400` in `board-query.perf.test.ts:31`). The 800 ms figure
quoted here earlier was the first target and is not what the suite fails on: a jsdom render on a
loaded machine is a wall clock, and a ceiling that tight turns an ordinary change red.

`pnpm perf` is a separate gate because these are wall clocks: `pnpm check` excludes
`*.perf.test.*`, so an ordinary change never turns a busy machine into a red build. The
numbers above are the first measurements this harness took; each ceiling is set well above its
measurement so a render or query that becomes quadratic trips it, and a slower machine does not.

The board-size row was empty until this harness existed. A budget with no measurement behind it is
worse than no budget: the next person tunes the threshold to whatever the code
happens to do. The harness that filled it is a jsdom render of the board at 50,
100 and 200 stages with the frame time printed, so the first run sets the number and
the second run guards it.

## Repo gates

| Budget               | Threshold                                      | Measured where         |
| -------------------- | ---------------------------------------------- | ---------------------- |
| `pnpm check`         | ≤ 180 s (today: 74–77 files, ~1,855 tests)     | CI log                 |
| Any single test file | ≤ 30 s, and every network-free suite under 5 s | vitest per-file timing |

A test that needs a timeout above 30 s is a test whose wait is unbounded somewhere.
Two cases in the backpressure file already carry `30_000` for that reason, and both
of them are waiting on a socket that the fix for the skipped case would make
deterministic.

## What a budget failure means

Not "the machine was slow". The first question is whether the measured surface
changed — a new subscriber path, a wider frame, an extra query per publish — and the
second is whether the budget was honest. Adjust a threshold only with a measurement
that shows the new cost is the cost of something the product wants.

## Status

`B-21` closed in `69fb4d1`. Both harnesses exist and fail on regression: `pnpm perf` runs
`board-render.perf.test.tsx` and `board-query.perf.test.ts`, each asserting the ceiling beside
its measurement. `pnpm check` excludes `*.perf.test.*` so a busy machine cannot turn an ordinary
change into a red build, which is why the perf gate is its own command.
