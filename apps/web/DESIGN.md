---
version: alpha
name: Work Graph
description: Dense local AI workbench with editorial calm, maximum visibility, and restrained live motion.
colors:
  primary: "#5645d4"
  primaryPressed: "#4534b3"
  navy: "#0a1530"
  canvas: "#ffffff"
  surface: "#f6f5f4"
  surfaceSoft: "#fafaf9"
  hairline: "#e5e3df"
  hairlineStrong: "#c8c4be"
  ink: "#1a1a1a"
  slate: "#5d5b54"
  steel: "#787671"
  success: "#1aae39"
  warning: "#dd5b00"
  error: "#e03131"
typography:
  body-md:
    fontFamily: Inter
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.45
    letterSpacing: "0px"
  body-lg:
    fontFamily: Inter
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: "0px"
  heading-sm:
    fontFamily: Inter
    fontSize: 18px
    fontWeight: 650
    lineHeight: 1.3
    letterSpacing: "-0.02em"
  heading-md:
    fontFamily: Inter
    fontSize: 22px
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.02em"
rounded:
  sm: 8px
  md: 12px
  lg: 16px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 20px
  xxl: 24px
  xxxl: 32px
components:
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    rounded: "{rounded.sm}"
    padding: 12px
  button-primary-hover:
    backgroundColor: "{colors.primaryPressed}"
    textColor: "#ffffff"
    rounded: "{rounded.sm}"
    padding: 12px
  panel:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: 16px
  surface:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: 16px
  divider:
    backgroundColor: "{colors.hairline}"
    textColor: "{colors.ink}"
    size: 1px
  badge-active:
    backgroundColor: "{colors.primary}"
    textColor: "#ffffff"
    rounded: 999px
    padding: 8px
  badge-warning:
    backgroundColor: "{colors.warning}"
    textColor: "{colors.ink}"
    rounded: 999px
    padding: 8px
  badge-error:
    backgroundColor: "{colors.error}"
    textColor: "#ffffff"
    rounded: 999px
    padding: 8px
  badge-success:
    backgroundColor: "{colors.success}"
    textColor: "{colors.ink}"
    rounded: 999px
    padding: 8px
  sidebar:
    backgroundColor: "{colors.navy}"
    textColor: "#ffffff"
    rounded: "{rounded.md}"
    padding: 16px
  surface-soft:
    backgroundColor: "{colors.surfaceSoft}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: 16px
  input:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.ink}"
    rounded: "{rounded.sm}"
    padding: 12px
  secondary-text:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.slate}"
    rounded: "{rounded.sm}"
    padding: 12px
  meta-text:
    backgroundColor: "{colors.canvas}"
    textColor: "{colors.steel}"
    rounded: "{rounded.sm}"
    padding: 12px
  input-border:
    backgroundColor: "{colors.hairlineStrong}"
    textColor: "{colors.ink}"
    size: 1px
---

## Overview

Work Graph is a single-user, local-first AI workbench. The UI favors dense board and graph views, clear state, fast selection, and visible execution context. It is not a marketing site.

## Colors

Purple is reserved for primary actions and active selection. Navy structures the shell and graph tooling. Semantic colors communicate real run state. Borders carry hierarchy; shadows are limited to overlays.

## Typography

Inter-based system fallback. Controls and secondary text use 14px. Product headings use 18-22px. Counts, timing, and usage use tabular numerals.

## Layout

Desktop-first with a persistent board rail, top bar, scrolling board columns, graph canvas, and right inspector. Narrow screens keep the board scrollable and turn the inspector into a drawer.

## Elevation & Depth

Flat surfaces with hairline borders. Overlays alone use elevated shadows.

## Shapes

Controls use 8px radius, cards and panels use 12px radius, badges use full radius.

## Components

Primary buttons are purple. Secondary buttons use canvas plus a strong hairline. Node cards expose platform, model, reviewer, run state, attention, and retry state without opening the inspector.

## Do's and Don'ts

Do keep state visible, keyboard reachable, and color secondary to text. Do not add gradients, decorative glows, fake terminal chrome, pill-shaped primary buttons, team identity, or generic dashboard card grids.
