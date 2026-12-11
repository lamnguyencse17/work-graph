"use client";

import { useEffect, useId, useRef, useState } from "react";

/**
 * Roughly two clamped lines in a 272px lane at 11px. It stands in only where
 * the layout engine cannot answer — jsdom, a lane measured while hidden — so a
 * clipped guide always has a way to open.
 */
const COLLAPSED_CHAR_BUDGET = 96;

function exceedsCollapsedLines(text: string): boolean {
  return text.length > COLLAPSED_CHAR_BUDGET;
}

/**
 * A lane's guide is seeded prose, and a seeded guide is routinely longer than
 * the two lines a lane can spare. Clamping it with no control left the rest
 * unreachable; this keeps the even two-line default and offers the whole text
 * in place once it does not fit.
 */
export function ColumnGuide({ text }: { text: string }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(() => exceedsCollapsedLines(text));
  const bodyId = useId();
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setExpanded(false);
    setOverflows(exceedsCollapsedLines(text));
    const element = ref.current;
    if (element === null) return;
    // Expanded text is not clamped, so it never reports overflow: measuring then
    // would clear `overflows` and unmount the control that collapses it again.
    // Expansion is the state, not a measurement result.
    const measure = () => {
      if (element.classList.contains("expanded")) return;
      const clipped = element.scrollHeight > element.clientHeight + 1;
      setOverflows(
        clipped || (element.clientHeight === 0 && exceedsCollapsedLines(text)),
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [text]);

  // Collapsing re-clamps the text, and the observer stayed quiet while it was
  // expanded, so the control re-measures against what is visible now.
  useEffect(() => {
    if (expanded) return;
    const element = ref.current;
    if (element === null) return;
    const clipped = element.scrollHeight > element.clientHeight + 1;
    setOverflows(
      clipped || (element.clientHeight === 0 && exceedsCollapsedLines(text)),
    );
  }, [expanded, text]);

  return (
    <div className="column-guide-frame">
      <div
        ref={ref}
        id={bodyId}
        className={`column-guide ${expanded ? "expanded" : ""}`}
        title={expanded ? undefined : text}
      >
        {text}
      </div>
      {overflows ? (
        <button
          type="button"
          className="column-guide-toggle"
          aria-expanded={expanded}
          aria-controls={bodyId}
          onClick={() => setExpanded((current) => !current)}
        >
          {expanded ? "Show less" : "Show more"}
        </button>
      ) : null}
    </div>
  );
}
