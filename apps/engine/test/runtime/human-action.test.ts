import { describe, expect, it } from "vitest";
import {
  parseHumanAction,
  stripHumanMarker,
} from "../../src/runtime/human-action";

describe("parseHumanAction", () => {
  it("reads a sign-in with its page", () => {
    const text =
      "The dashboard asked for a sign-in before it would show the report.\nHUMAN_REQUIRED login https://app.example.com/signin?next=%2Freports — sign in as the reporting user";

    expect(parseHumanAction(text)).toEqual({
      kind: "login",
      url: "https://app.example.com/signin?next=%2Freports",
      host: "app.example.com",
      instruction: "sign in as the reporting user",
    });
  });

  it("reads a step that has no page", () => {
    // A code from a phone, or a CLI sign-in: there is nothing to open, and the
    // card must still say what the person has to do.
    const text =
      "The CLI asked for a one-time code.\nHUMAN_REQUIRED mfa - — read the code from the authenticator app";

    expect(parseHumanAction(text)).toEqual({
      kind: "mfa",
      url: null,
      host: null,
      instruction: "read the code from the authenticator app",
    });
  });

  it("reads every kind the brief names", () => {
    const kinds = [
      "login",
      "mfa",
      "captcha",
      "consent",
      "payment",
      "upload",
      "other",
    ] as const;
    for (const kind of kinds) {
      expect(
        parseHumanAction(`Stopped.\nHUMAN_REQUIRED ${kind} - — do the thing`)
          ?.kind,
      ).toBe(kind);
    }
  });

  it("accepts the marker through backticks and without an instruction", () => {
    expect(
      parseHumanAction(
        "Stopped.\n`HUMAN_REQUIRED captcha https://x.test/check`",
      ),
    ).toEqual({
      kind: "captcha",
      url: "https://x.test/check",
      host: "x.test",
      instruction: "",
    });
  });

  it("refuses an unknown kind", () => {
    expect(
      parseHumanAction("HUMAN_REQUIRED dance https://x.test/ — no such kind"),
    ).toBeNull();
  });

  it("refuses a page that is not http or https, or that carries credentials", () => {
    expect(
      parseHumanAction("HUMAN_REQUIRED login file:///etc/passwd — no"),
    ).toBeNull();
    expect(
      parseHumanAction("HUMAN_REQUIRED login javascript:alert(1) — no"),
    ).toBeNull();
    expect(
      parseHumanAction("HUMAN_REQUIRED login https://user:secret@x.test/ — no"),
    ).toBeNull();
  });

  it("treats the marker in the middle of prose as no marker", () => {
    expect(
      parseHumanAction(
        "The brief says to write HUMAN_REQUIRED <kind> <url> at the end, and I did not need to.",
      ),
    ).toBeNull();
  });

  it("bounds the instruction and strips control characters", () => {
    const long = `HUMAN_REQUIRED other - — ${"a".repeat(400)}`;
    const parsed = parseHumanAction(long);
    expect(parsed?.instruction).toHaveLength(300);

    const noisy = parseHumanAction(
      "HUMAN_REQUIRED other - — line\u0000one\ttwo",
    );
    expect(noisy?.instruction).toBe("line one two");
  });

  it("answers null for an answer with no marker or no text", () => {
    expect(parseHumanAction(null)).toBeNull();
    expect(parseHumanAction("")).toBeNull();
    expect(parseHumanAction("Finished the report.")).toBeNull();
  });
});

describe("stripHumanMarker", () => {
  it("removes the marker line and keeps the answer", () => {
    expect(
      stripHumanMarker(
        "The dashboard asked for a sign-in.\nHUMAN_REQUIRED login https://app.example.com/login — sign in",
      ),
    ).toBe("The dashboard asked for a sign-in.");
  });

  it("leaves prose that mentions the marker alone", () => {
    const text =
      "The brief says to write HUMAN_REQUIRED <kind> <url> at the end.";
    expect(stripHumanMarker(text)).toBe(text);
  });
});
