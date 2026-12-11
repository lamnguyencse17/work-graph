# Hermes ACP spike

This directory holds a non-production probe for the Hermes ACP transport. It is deliberately outside the normal test glob and is not wired into the engine.

## What it proves

- The ACP stdio handshake, capabilities, `session/new`, `session/list`, and unknown-id behavior of the installed Hermes version.
- Whether the protocol returns enough metadata to drive an editor-like session UI without guessing.

It does **not** send `session/prompt`, so it makes no provider request and proves nothing about turn streaming, turn completion, steering, or resume after a real turn.

## Run

```sh
python3 apps/engine/test/spikes/hermes-acp/probe.py \
  --hermes-home /path/to/isolated/hermes-home
```

Use an isolated Hermes home. The ACP adapter starts a host gateway; a real home can attach to the user's running gateway. The probe sets `HERMES_GATEWAY_LOCK_DIR` and `XDG_STATE_HOME` under the chosen home to avoid that collision. It terminates its child process, but a cold isolated home can leave a gateway supervisor process behind; check and stop only the process whose command line contains that home path.

`--keep` retains the generated home and working directory for inspection. The default removes both.

## Observed environment

- Hermes `0.23.4`
- Probe run 2026-11-30
- `session/new` was created under a temporary home with no model call
- See `docs/research/hermes-transport.md` for the transcript summary and recommendation.
