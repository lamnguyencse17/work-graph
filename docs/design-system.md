# Work Graph - Design System Plan

## Source

The visual direction comes from a local design note, `taste.md`.

The formal token block is normative for color, typography, spacing, radius, and component geometry. The embedded frontend skill explicitly excludes dashboards and dense product UI, so its marketing-page layouts do not apply to the board, graph, or run console.

## Design read

Single-user AI workbench. Notion-inspired editorial calm with dense graph and board views. Restrained live motion. Product UI hierarchy over marketing decoration. UX is the primary success criterion, and maximum visibility is a layout constraint rather than an optional detail.

Dials:

- DESIGN_VARIANCE: 4
- MOTION_INTENSITY: 4
- VISUAL_DENSITY: 6

## Tokens

Primary:

- Primary purple: #5645d4
- Primary pressed: #4534b3
- Brand navy: #0a1530
- Canvas: #ffffff
- Surface: #f6f5f4
- Surface soft: #fafaf9
- Hairline: #e5e3df
- Hairline strong: #c8c4be
- Ink: #1a1a1a
- Slate: #5d5b54
- Steel: #787671
- Accent note: the primary violet was reviewed against the "LLM UI smells" critique and kept by the
  operator. It is a single chosen token with 6.57:1 contrast against white, and the surface carries no
  gradient, glass, or aurora — the critique's target is a default accent shipped alongside those, not a
  hue chosen from this document.
- Success: #1aae39
- Warning: #dd5b00
- Error: #e03131

Geometry:

- Buttons and inputs: 8px radius.
- Cards and panels: 12px radius.
- Badges and tabs: full radius.
- Base spacing: 4px.
- Primary spacing increments: 8px, 12px, 16px, 20px, 24px, 32px.

Typography:

- Notion Sans when a licensed asset is available.
- Inter-based fallback as documented in the source guide.
- 14px controls and secondary text.
- 16px body.
- 18-22px product headings.
- Tabular numerals for counts, timing, and usage.

## Product surfaces

### Board

- Horizontal columns with stable widths.
- Compact node cards.
- Node cards show platform, model, reviewer, run state, attention state, and retry state.
- Column header shows count, WIP limit, live activity, failures, retries, and guide entry point.
- Live nodes show a semantic activity indicator.
- Waiting nodes show a distinct human-attention treatment.
- Drag uses dnd-kit and triggers policy validation.

### Graph

- React Flow canvas with custom node cards.
- Graph nodes show platform, model, reviewer, state, and retry state without opening the inspector.
- ELK automatic layout by workflow stage.
- Typed edge styles.
- Minimap and fit-view controls.
- Selection synchronizes with the inspector.
- Node state colors follow semantic tokens, not decorative gradients.

### Inspector

- Right-side panel for the selected node.
- Tabs: Overview, Graph, Activity, Conversation, Artifacts, Decisions.
- Overview shows goal, state, platform, model, executor, reviewer, workspace, retry classification, and acceptance criteria.
- Activity shows normalized live events.
- Decisions shows questions, approvals, reviewer findings, and overrides.
- History shows every platform/model change and retry attempt.

### Run console

- Live assistant text and tool activity.
- Current step, platform, model, reviewer, and usage summary.
- Human input composer.
- Approve, reject, pause, resume, cancel, and retry controls from provider capabilities.
- Failed runs always show retry choices or a non-retriable reason.
- Raw output is available only through an explicit diagnostic view.

### Retry dialog

- Shows failed run, attempt number, error class, and retryability.
- Offers same configuration, different model, different platform, checkpoint resume, or continuation.
- Disables unsupported choices with a reason.
- Previews preserved artifacts, interactions, and reviewer context.
- Requires an explicit reason for non-retriable override.

### Attention inbox

- Cross-board list of waiting questions, approvals, failures, retries, and review items.
- Deep links to the exact interaction or retry decision.
- No team assignment or presence concepts.

## Visibility rules

1. Every active node exposes current activity without opening the inspector.
2. Every waiting node exposes the exact human decision needed.
3. Every failed node exposes retryability and next actions.
4. Every review node exposes reviewer identity, platform, model, and findings.
5. Every platform limitation is visible rather than simulated.
6. Stale or disconnected state is explicit.

## Performance UX

- Scope live updates to the affected card, graph node, inspector, or run.
- Virtualize long activity and artifact lists.
- Defer heavy panels and graph layout work.
- Keep controls responsive while tokens stream.
- Never trade visibility for a full-page loading state.

## Component rules

- Purple is for primary actions and active selection.
- Navy is for structural headers and graph tooling.
- Semantic colors are reserved for real state.
- No gradients, glows, decorative dots, or fake terminal chrome.
- Borders carry structure; shadows are limited to overlays.
- One verb per action across the product.
- Loading, empty, error, paused, and waiting states are designed explicitly.

## Motion

- 150-200ms transitions.
- Animate transform and opacity only.
- Motion communicates state change, live activity, or hierarchy.
- No infinite decorative animation.
- `prefers-reduced-motion` disables pulsing and graph animation.

## Accessibility

- WCAG AA contrast minimum.
- Visible keyboard focus.
- Drag alternatives through menus or keyboard commands.
- Graph nodes and edges have accessible labels.
- Live event regions do not spam screen readers.
- Color is never the only state signal.

## Responsive behavior

The product is desktop-first but must remain usable on narrower screens:

- Board columns scroll horizontally.
- Graph becomes a focused single-node view on small screens.
- Inspector becomes a drawer.
- Run console remains reachable from the node card.

## Explicitly not used

- Marketing hero sections.
- Decorative illustrations.
- Pricing or testimonial components.
- Pill-shaped primary buttons.
- Generic dashboard card grids.
- Fake product screenshots.
- Unowned default shadcn styling.
