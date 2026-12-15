import type { Run, WorkNode } from "@work-graph/contracts";

/**
 * A step a run handed to a person, read from the card's metadata.
 *
 * The note names the run that wrote it, so it is stale the moment another run
 * exists: someone who signs in and presses Run has answered it, and the card must
 * not keep asking. Nothing here trusts the record — the kind is a closed set, the
 * address is http(s) or absent, and the instruction is text, never markup.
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

export interface HumanActionNote {
  readonly run_id: number;
  readonly kind: HumanActionKind;
  readonly url: string | null;
  readonly host: string | null;
  readonly instruction: string;
}

const LABELS: Record<HumanActionKind, string> = {
  login: "Sign-in needed",
  mfa: "One-time code needed",
  captcha: "Human check needed",
  consent: "Consent needed",
  payment: "Payment confirmation needed",
  upload: "File selection needed",
  other: "A person is needed",
};

export function humanActionLabel(kind: HumanActionKind): string {
  return LABELS[kind];
}

function isKind(value: unknown): value is HumanActionKind {
  return (
    typeof value === "string" &&
    (HUMAN_ACTION_KINDS as readonly string[]).includes(value)
  );
}

export function humanActionNote(
  node: WorkNode,
  run: Run | null,
): HumanActionNote | null {
  if (run === null) return null;
  const meta = (node.metadata ?? {}) as Record<string, unknown>;
  const note = meta.human_required;
  if (note === null || typeof note !== "object") return null;
  const record = note as Record<string, unknown>;
  if (record.run_id !== run.id) return null;
  if (!isKind(record.kind)) return null;
  const url = record.url;
  if (url !== null && typeof url !== "string") return null;
  if (typeof url === "string" && !/^https?:\/\//i.test(url)) return null;
  const host = record.host;
  if (host !== null && typeof host !== "string") return null;
  return {
    run_id: run.id,
    kind: record.kind,
    url,
    host,
    instruction:
      typeof record.instruction === "string" ? record.instruction : "",
  };
}
