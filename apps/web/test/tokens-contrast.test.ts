import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * The palette claims WCAG AA for text. A claim in a comment is not a check, and
 * the tokens are the kind of thing that gets nudged a few points lighter for how
 * it looks on a retina screen. This reads the real `:root` block and measures it.
 *
 * The measurement is the WCAG 2.2 relative-luminance ratio, applied to the pairs
 * the stylesheets actually paint: body text on each surface, and the tinted inks
 * on the tints that carry them.
 */
const globals = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "../src/app/globals.css"),
  "utf8",
);

function tokens(): Map<string, string> {
  const root = globals.slice(globals.indexOf(":root {"));
  const block = root.slice(0, root.indexOf("\n}"));
  const found = new Map<string, string>();
  for (const match of block.matchAll(/(--[a-z0-9-]+):\s*(#[0-9a-fA-F]{6});/g)) {
    const [, name, hex] = match as unknown as [string, string, string];
    found.set(name, hex.toLowerCase());
  }
  // An alias is a token whose value names another token.
  for (const match of block.matchAll(
    /(--[a-z0-9-]+):\s*var\((--[a-z0-9-]+)\);/g,
  )) {
    const [, name, target] = match as unknown as [string, string, string];
    const value = found.get(target);
    if (value !== undefined) found.set(name, value);
  }
  return found;
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => {
    const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(foreground: string, background: string): number {
  const a = luminance(foreground);
  const b = luminance(background);
  const [light, dark] = a > b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}

const SURFACES = ["--canvas", "--surface", "--surface-soft", "--surface-muted"];
const INKS = [
  "--ink",
  "--slate",
  "--steel",
  "--ink-muted",
  "--danger-ink",
  "--warning-ink",
];
const TINTED = [
  { ink: "--danger-ink", background: "--danger-bg" },
  { ink: "--danger-ink", background: "--danger-bg-soft" },
  { ink: "--danger-ink", background: "--danger-bg-strong" },
  { ink: "--warning-ink", background: "--warning-bg" },
];

describe("text contrast", () => {
  const palette = tokens();

  it("defines every token the measurement needs", () => {
    const missing = [
      ...SURFACES,
      ...INKS,
      ...TINTED.map((pair) => pair.background),
    ]
      .filter((name) => !palette.has(name))
      .filter((name, index, all) => all.indexOf(name) === index);

    expect(missing).toEqual([]);
  });

  it("holds AA on every surface for every text ink", () => {
    const failures = INKS.flatMap((ink) =>
      SURFACES.flatMap((surface) => {
        const ratio = contrast(palette.get(ink)!, palette.get(surface)!);
        return ratio >= 4.5
          ? []
          : [`${ink} on ${surface}: ${ratio.toFixed(2)}:1`];
      }),
    );

    expect(failures).toEqual([]);
  });

  it("holds AA for an ink on its own tint", () => {
    const failures = TINTED.flatMap(({ ink, background }) => {
      const ratio = contrast(palette.get(ink)!, palette.get(background)!);
      return ratio >= 4.5
        ? []
        : [`${ink} on ${background}: ${ratio.toFixed(2)}:1`];
    });

    expect(failures).toEqual([]);
  });
});
