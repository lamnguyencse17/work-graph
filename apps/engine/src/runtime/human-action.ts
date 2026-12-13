/**
 * A step that only a person can take.
 *
 * Not every wall is a login: a one-time code, a CAPTCHA, a consent or payment
 * confirmation, a file picker, a signature — the run meets these and must not
 * pretend otherwise. It also must never type a credential, guess a code, or solve
 * a challenge designed to prove a human is there. So the convention is one marker
 * line, the only channel a one-shot adapter has:
 *
 *     HUMAN_REQUIRED <kind> <url|-> — <what the person must do>
 *
 * The kind is a closed set, the target is an http(s) page or `-` when the action
 * has no page (a CLI login, a code read from a phone), and the sentence after the
 * dash is shown to the person as text and nothing else. The engine strips the
 * marker from the answer the thread quotes and puts the hand-off on the card.
 */

export const HUMAN_ACTION_KINDS = [
  "login",
  "mfa",
  "captcha",
  "consent",
  "payment",
  "upload",
  "other",
] as const;

export type HumanActionKind = (typeof HUMAN_ACTION_KINDS)[number];

export interface HumanActionRequired {
  readonly kind: HumanActionKind;
  /** The page that needs the person, or null when the action has no page. */
  readonly url: string | null;
  readonly host: string | null;
  /** The model's own sentence, bounded and stripped of control characters. */
  readonly instruction: string;
}

const MARKER = "HUMAN_REQUIRED";
/** Only the tail is scanned: an answer that hands off ends there. */
const SCAN_CHARS = 4_096;
const MAX_URL = 2_048;
const MAX_INSTRUCTION = 300;
const MAX_LINES = 10;
const LINE = new RegExp(
  `^${MARKER}\\s+(${HUMAN_ACTION_KINDS.join("|")})\\s+(\\S+)(?:\\s*[—–:-]\\s*(.*))?$`,
);

/** The wrapper a model puts around an inline value: backticks, quotes, emphasis. */
function unwrap(line: string): string {
  return line
    .trim()
    .replace(/^[`"'*_]+|[`"'*_]+$/g, "")
    .trim();
}

function cleanInstruction(value: string | undefined): string {
  if (value === undefined) return "";
  // Control characters would break the card's layout; a marker line is text.
  let kept = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    kept += code < 32 || code === 127 ? " " : character;
  }
  return kept.replace(/\s+/g, " ").trim().slice(0, MAX_INSTRUCTION);
}

/** The marker line's parts, if the answer carries one. */
function marker(
  text: string,
): { kind: string; target: string; note: string } | null {
  const tail = text.slice(-SCAN_CHARS);
  const lines = tail.split(/\r?\n/);
  let examined = 0;
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = unwrap(lines[index] ?? "");
    if (line === "") continue;
    examined += 1;
    if (examined > MAX_LINES) break;
    const match = LINE.exec(line);
    if (match !== null) {
      return {
        kind: match[1] ?? "other",
        target: match[2] ?? "-",
        note: match[3] ?? "",
      };
    }
  }
  return null;
}

function page(value: string): { url: string; host: string } | null {
  if (value === "-" || value.length > MAX_URL) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  // The person's click must not be aimed anywhere else, and an address carrying a
  // username and password is a credential in a URL.
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (url.username !== "" || url.password !== "") return null;
  return { url: url.toString(), host: url.host };
}

/**
 * The hand-off an answer asks for, or null. A target that is neither `-` nor an
 * http(s) address without credentials is refused rather than passed on: a card
 * that opens nothing is better than a card that opens the wrong thing.
 */
export function parseHumanAction(
  text: string | null | undefined,
): HumanActionRequired | null {
  if (typeof text !== "string" || text.trim() === "") return null;
  const found = marker(text);
  if (found === null) return null;
  const kind = found.kind as HumanActionKind;
  if (!HUMAN_ACTION_KINDS.includes(kind)) return null;
  const target = page(found.target);
  if (found.target !== "-" && target === null) return null;
  return {
    kind,
    url: target?.url ?? null,
    host: target?.host ?? null,
    instruction: cleanInstruction(found.note),
  };
}

/**
 * The answer without the marker line, so the thread quotes what the model said
 * rather than the sentinel.
 */
export function stripHumanMarker(text: string): string {
  return text
    .split(/\r?\n/)
    .filter((line) => !LINE.test(unwrap(line)))
    .join("\n")
    .trimEnd();
}
