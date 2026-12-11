import type { ProviderCapabilityManifest } from "../../runtime/provider";
import { ProviderRunError } from "../../runtime/provider";

/**
 * The stream-json surface Claude Code's own help text advertises. `streaming`
 * and `mid_run_input` are the legacy snapshot members the Hermes adapter also
 * carries, so both adapters cross the run boundary through one shape.
 */
export interface ClaudeCapabilities extends ProviderCapabilityManifest {
  readonly streaming: boolean;
  /** Legacy alias of `steering`; the command endpoint gates on this key. */
  readonly mid_run_input: boolean;
}

/** Version whose `--help` text the requirements below were read from. */
export const CLAUDE_PROBED_VERSION = "2.1.333";

/**
 * The line the requirements were read from, derived from the constant above: a
 * hand-written copy let the version the docs cite drift from the one enforced.
 */
const PROBED_VERSION_LINE = CLAUDE_PROBED_VERSION.split(".")
  .slice(0, 2)
  .join(".");

/**
 * The capability set one help-text probe can honestly support. One dialog is
 * claimed and three stay false: the permission round trip was measured two ways
 * against 2.1.339 (an MCP tool named by `--permission-prompt-tool` took the ask
 * and its verdict decided the turn), and the live gate proved an answer applied,
 * a second refused, and an unanswered ask refused at settlement — while no
 * question, plan, or elicitation round trip has been observed, and a flag is not
 * a proof.
 */
export const CLAUDE_CAPABILITIES: ClaudeCapabilities = {
  streaming: true,
  // `-p` reads stream-json from stdin while writing it to stdout, so a human
  // message reaches a running child. Verified live in Task 16: mid-run input
  // arrived as a queued follow-up turn and an interrupt settled from the same
  // channel.
  transport: "bidirectional_stream_json",
  protocol_version: "stream-json-v1",
  // Executing `--help` proves reachability, not an observed turn.
  source_liveness: "unverified",
  session_identity: true,
  exact_resume: true,
  resume_fallback: "none",
  // Mid-run input arrives as a queued follow-up turn, not in the running turn.
  steering: false,
  mid_run_input: false,
  interrupt: true,
  // The transport is the per-run MCP prompt tool in `prompt-channel.ts`, not a
  // `control_response`: print mode never raises a `control_request`. Measured
  // 2026-12-08 on 2.1.339 and gated live (see `docs/adapters/claude.md`).
  permission_prompts: true,
  question_prompts: false,
  plan_dialogs: false,
  elicitation: false,
  usage: true,
  // Cost was measured once, but the adapter has no seam that emits it yet.
  cost: false,
  context_window: null,
  structured_activity: true,
  access_modes: ["workspace_write"],
};

/**
 * Each requirement pairs a readable label with the exact help-text snippets
 * that must accompany it. A flag present without the value the adapter needs
 * (for example `--output-format` that no longer offers `stream-json`) fails.
 */
interface RequiredFlag {
  readonly label: string;
  readonly evidence: readonly string[];
}

const REQUIRED_FLAGS: readonly RequiredFlag[] = [
  { label: "-p, --print", evidence: ["-p, --print"] },
  {
    label: "--input-format stream-json",
    evidence: ["--input-format", '"stream-json" (realtime streaming input)'],
  },
  {
    label: "--output-format stream-json",
    evidence: ["--output-format", '"stream-json" (realtime streaming)'],
  },
  {
    label: "--include-partial-messages",
    evidence: ["--include-partial-messages"],
  },
  { label: "--allowedTools", evidence: ["--allowedTools"] },
  { label: "--disallowedTools", evidence: ["--disallowedTools"] },
  { label: "--resume", evidence: ["--resume"] },
  { label: "--session-id", evidence: ["--session-id"] },
  // Abort is a `control_request` on the same SDK host channel that answers
  // print-mode permission prompts; losing the host option removes that seam.
  // `--permission-prompt-tool` is not required here: the help text omits it
  // while the parser accepts it (measured), so the flag is proven by the live
  // gate rather than by a help snippet.
  {
    label: "control request host channel",
    evidence: ["--permission-prompts", '"host" (the SDK host'],
  },
];

export class ClaudeCapabilityError extends ProviderRunError {
  constructor(detail: string) {
    super("invalid_provider_capabilities", "non_retriable");
    this.message = `Claude Code does not expose the required surface: ${detail}`;
  }
}

/**
 * Fails closed rather than degrading: a manifest that quietly dropped resume
 * or partial messages would still produce runs whose snapshots lie about what
 * the adapter did. The version line is gated for the same reason - a different
 * line means the flags were never probed there.
 */
export function detectClaudeCapabilities(input: {
  readonly version: string;
  readonly helpText: string;
}): ClaudeCapabilities {
  const [, major, minor] =
    /^(\d+)\.(\d+)\.\d+/.exec(input.version.trim()) ?? [];
  if (major === undefined || minor === undefined) {
    throw new ClaudeCapabilityError(
      `version "${input.version}" is not a parseable Claude Code version`,
    );
  }
  if (`${major}.${minor}` !== PROBED_VERSION_LINE) {
    throw new ClaudeCapabilityError(
      `version "${input.version}" is outside the probed ${PROBED_VERSION_LINE}.x line`,
    );
  }

  // Help text wraps mid-sentence, so flags and their values are matched with
  // whitespace flattened; otherwise a re-wrap would look like a lost flag.
  const help = input.helpText.replace(/\s+/g, " ");
  const missing = REQUIRED_FLAGS.filter((flag) =>
    flag.evidence.some((fragment) => !help.includes(fragment)),
  ).map((flag) => flag.label);
  if (missing.length > 0) {
    throw new ClaudeCapabilityError(`missing ${missing.join(", ")}`);
  }
  return CLAUDE_CAPABILITIES;
}
