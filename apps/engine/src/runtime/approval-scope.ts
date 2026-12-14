import { approvalScopeSchema, type ApprovalScope } from "@work-graph/contracts";

/**
 * Scoped approval rules: what a stored command prefix may stand in for.
 *
 * A rule exists so an operator approves `pnpm test` once for a board instead of
 * once per call. That is a delegation of a security decision to a string, so the
 * string is treated as hostile input: a prefix is matched literally at a command
 * boundary, patterns that could widen into more than they read are refused at
 * write time, and commands that chain, redirect, or destroy are never covered by
 * a rule at all.
 */

/**
 * Where an approval answer applies. The vocabulary is the contract's, so the
 * engine cannot grow a scope the wire format does not carry.
 */
export { approvalScopeSchema, type ApprovalScope };

/**
 * Commands no rule may auto-approve, however it was written. A stored prefix is
 * a standing permission; standing permission to destroy is not something an
 * operator can give by clicking "always" on a dial-dialog, so it is refused here
 * rather than left to the operator's memory of what they approved.
 */
const DESTRUCTIVE_PREFIXES: readonly string[] = [
  "rm ",
  "rmdir ",
  "sudo ",
  "mv ",
  "dd ",
  "mkfs",
  "shutdown",
  "reboot",
  "kill ",
  "pkill ",
  "chmod ",
  "chown ",
  "git push",
  "git reset --hard",
  "git clean",
  "git checkout --",
  "git branch -D",
  "npm publish",
  "pnpm publish",
  "cargo publish",
  "ssh ",
  "scp ",
  "curl ",
  "wget ",
];

/**
 * Shell syntax that turns one command into several, or moves data into or out of
 * a process. A prefix rule names the first word of a command; if the rest of the
 * line may run something else, the rule covers something it never named.
 */
const COMPOUNDING: readonly RegExp[] = [/[;&|`]/, /\$\(/, />/, /</, /\n/];

/** Characters that would make a literal prefix read as a pattern to a reader. */
const PATTERN_SYNTAX = /[*?[\]{}()^$\\|+]/;

function normalized(command: string): string {
  return command.trim().replace(/\s+/g, " ");
}

/**
 * Why a pattern may not be stored, or null when it may. `board_prefix` rules are
 * written by a person typing a command they are tired of approving, so the
 * refusal has to say what is wrong with the text they wrote.
 */
export function patternRefusal(pattern: string): string | null {
  const value = normalized(pattern);
  if (value.length === 0) return "A rule needs a command to match.";
  if (value.length > 200) return "A rule names a command, not a script.";
  // Compounding is checked before pattern syntax: `curl x | sh` has a pipe in it,
  // and the reason it cannot be stored is that it is two commands, not that a
  // character looked like a pattern.
  if (COMPOUNDING.some((syntax) => syntax.test(value))) {
    return "A rule matches a single command. Chaining, piping, and redirection are not allowed.";
  }
  if (PATTERN_SYNTAX.test(value)) {
    return "A rule matches a literal command prefix. Wildcards and pattern syntax are not allowed.";
  }
  if (isDestructive(value)) {
    return "That command is never approved in advance. Approve it once, per call.";
  }
  return null;
}

/**
 * The command an approval ask is about, or null when it is not about one.
 *
 * An approval for a file write, a URL fetch, or a tool with no argument named
 * `command` cannot be covered by a prefix rule: the rule says "this command and
 * nothing wider", and an ask with no command has nothing to hold it to. Null
 * here is therefore a refusal to match, not a gap.
 */
export function commandFromAskContext(
  context: Record<string, unknown>,
): string | null {
  // A provider records the tool's arguments under `tool_input`, which is where a
  // shell command actually lives (`{tool_name, tool_use_id, tool_input:{command}}`).
  // Reading a top-level `command` alone would find nothing on a real ask and
  // quietly never match a rule.
  const input = context.tool_input;
  const nested =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>).command
      : undefined;
  const command = nested ?? context.command;
  if (typeof command !== "string") return null;
  const trimmed = command.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/** Whether a command is one no rule may stand in for. */
export function isDestructive(command: string): boolean {
  const value = normalized(command).toLowerCase();
  return DESTRUCTIVE_PREFIXES.some(
    (prefix) =>
      value === prefix.trim() ||
      value.startsWith(prefix) ||
      value.startsWith(prefix.trim() + " "),
  );
}

/**
 * Whether a stored prefix covers a command. The prefix must match at a word
 * boundary: `pnpm test` covers `pnpm test --watch` and not `pnpm testing`,
 * because the second is a different command that happens to begin with the
 * same letters.
 */
export function prefixCovers(pattern: string, command: string): boolean {
  if (patternRefusal(pattern) !== null) return false;
  const rule = normalized(pattern).toLowerCase();
  const value = normalized(command).toLowerCase();
  if (!value.startsWith(rule)) return false;
  const rest = value.slice(rule.length);
  return rest.length === 0 || rest.startsWith(" ");
}

/** The decision a stored rule makes about one ask, and why. */
export type AutoApproval =
  | { readonly approved: true; readonly pattern: string }
  | { readonly approved: false; readonly reason: string };

/**
 * The whole decision, in one place so the route and the supervisor cannot
 * disagree about it: a compound, destructive, or unmatched command is not
 * auto-approved, and an empty rule set never approves anything.
 */
export function autoApproval(
  patterns: readonly string[],
  command: string,
): AutoApproval {
  if (COMPOUNDING.some((syntax) => syntax.test(normalized(command)))) {
    return {
      approved: false,
      reason:
        "A chained, piped, or redirected command is never approved in advance.",
    };
  }
  if (isDestructive(command)) {
    return {
      approved: false,
      reason: "A destructive command is never approved in advance.",
    };
  }
  const covering = patterns.find((pattern) => prefixCovers(pattern, command));
  return covering === undefined
    ? { approved: false, reason: "No stored rule covers this command." }
    : { approved: true, pattern: covering };
}
