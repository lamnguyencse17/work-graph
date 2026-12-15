"use client";

import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  useEffect,
} from "react";

/**
 * What a file's bytes look like as a document.
 *
 * Three shapes cover what a run leaves behind: JSON is reprinted with two spaces so
 * it can be read, Markdown is rendered as structure — headings, lists, code — and
 * everything else is shown as it is, in a monospace block. The renderer builds
 * elements, never HTML: a model's output is data, and a markdown string that
 * happened to contain a tag must not become one.
 */
export function ArtifactPreview({
  name,
  path,
  text,
  truncated,
  onQuote,
}: {
  name: string;
  /** Where the file sits on disk, so a request can name it instead of inlining it. */
  path: string;
  text: string;
  truncated: boolean;
  /** Hand this copy to the card's next request; null when nothing may be quoted. */
  onQuote: ((quote: string) => void) | null;
}) {
  const [copied, setCopied] = useState<"idle" | "done" | "failed">("idle");
  // The reader's highlight, held here because the click that quotes it is a click
  // away: the browser collapses a selection when the button takes focus.
  const [selected, setSelected] = useState("");
  // A quote is composed before it is sent: the box is seeded with the passage and
  // the reader can add the sentence they are actually asking about.
  const [composing, setComposing] = useState<string | null>(null);
  const [quoted, setQuoted] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const format = formatOf(name);
  const shown = useMemo(
    () => (format === "json" ? prettyJson(text) : text),
    [format, text],
  );

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(shown);
      setCopied("done");
    } catch {
      setCopied("failed");
    }
  }

  /** Remember what is highlighted inside this preview, and forget it otherwise. */
  const captureSelection = useCallback(() => {
    const body = bodyRef.current;
    const selection = window.getSelection();
    const anchor = selection?.anchorNode ?? null;
    if (
      body === null ||
      selection === null ||
      anchor === null ||
      !body.contains(anchor)
    ) {
      setSelected("");
      return;
    }
    setSelected(selection.toString().trim());
  }, []);

  /**
   * The preview is a text surface, not a control: a reader highlights inside it
   * with the mouse or the keyboard, so the listeners live on the node rather than
   * as JSX handlers on a non-interactive element.
   */
  useEffect(() => {
    const body = bodyRef.current;
    if (body === null) return;
    body.addEventListener("mouseup", captureSelection);
    body.addEventListener("keyup", captureSelection);
    return () => {
      body.removeEventListener("mouseup", captureSelection);
      body.removeEventListener("keyup", captureSelection);
    };
  }, [captureSelection]);

  // A quote is the passage the reader pointed at. The whole file is not quoted as
  // text — a long file is unreadable in a request and the run can open it — so the
  // second action names the file's path instead.
  function beginSelectionQuote(): void {
    if (selected.length === 0) return;
    setQuoted(false);
    setComposing(`> from ${name}\n\n${selected}`);
  }

  function beginPathQuote(): void {
    setQuoted(false);
    setComposing(`> file: ${path}`);
  }

  /**
   * Enter adds the composed quote to the request and leaves the reader where they
   * are: the request is written in another tab, but quoting is reading, and a tab
   * switch mid-read throws away the file they were reading.
   */
  function commitQuote(): void {
    if (onQuote === null || composing === null) return;
    const text = composing.trim();
    if (text.length === 0) return;
    onQuote(text);
    setComposing(null);
    setQuoted(true);
  }

  return (
    <div className="artifact-preview" aria-labelledby={headingId}>
      <div className="artifact-preview-bar">
        <span className="artifact-preview-name" id={headingId}>
          {name}
        </span>
        <span className="artifact-preview-format">{format}</span>
        <span className="artifact-preview-actions">
          <button type="button" onClick={() => void copy()}>
            {copied === "done"
              ? "Copied"
              : copied === "failed"
                ? "Copy failed"
                : "Copy"}
          </button>
          {onQuote === null ? null : (
            <>
              <button
                type="button"
                onClick={beginSelectionQuote}
                onMouseDown={(event) => event.preventDefault()}
                disabled={selected.length === 0}
                title={
                  selected.length === 0
                    ? "Select some text in this file first"
                    : "Quote the selected passage"
                }
              >
                Quote selection
              </button>
              <button
                type="button"
                onClick={beginPathQuote}
                title="Quote the file's path, so a run can read the file itself"
              >
                Quote path
              </button>
            </>
          )}
        </span>
      </div>
      {composing === null ? null : (
        <div className="artifact-quote-box">
          <label
            className="artifact-quote-label"
            htmlFor={`${headingId}-quote`}
          >
            Add to your request
          </label>
          <textarea
            id={`${headingId}-quote`}
            className="artifact-quote-input"
            value={composing}
            // The composer opens because a reader selected text; focus belongs on
            // it, and a callback ref says so without the banned attribute.
            ref={(node) => {
              node?.focus();
            }}
            rows={Math.min(8, composing.split("\n").length + 1)}
            onChange={(event) => setComposing(event.currentTarget.value)}
            onKeyDown={(event) => {
              // Enter adds it; a newline in a quote is a shift-enter away, because
              // the common case is one passage and one sentence about it.
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                commitQuote();
              }
              if (event.key === "Escape") setComposing(null);
            }}
          />
          <div className="artifact-quote-actions">
            <button type="button" onClick={commitQuote}>
              Add to request
            </button>
            <button type="button" onClick={() => setComposing(null)}>
              Cancel
            </button>
            <span className="artifact-quote-hint">
              Enter adds it · Shift+Enter for a new line
            </span>
          </div>
        </div>
      )}
      {quoted && composing === null ? (
        <p className="artifact-quote-done" role="status">
          Added to your request. It is waiting in the Thread tab.
        </p>
      ) : null}
      <div className="artifact-preview-body" ref={bodyRef}>
        {format === "markdown" ? (
          <Markdown text={shown} />
        ) : (
          <pre className="artifact-preview-text">{shown}</pre>
        )}
      </div>
      {truncated ? (
        <p className="artifact-preview-note">
          Only the first part of the file is shown.
        </p>
      ) : null}
    </div>
  );
}

type Format = "markdown" | "json" | "text";

function formatOf(name: string): Format {
  const extension = name.toLowerCase().split(".").at(-1) ?? "";
  if (extension === "md" || extension === "markdown" || extension === "mdx") {
    return "markdown";
  }
  if (extension === "json" || extension === "jsonl") return "json";
  return "text";
}

function prettyJson(text: string): string {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    // A file that is not valid JSON is shown as it is rather than replaced by an
    // error: the bytes are the evidence, and a truncated preview is often exactly
    // why it does not parse.
    return text;
  }
}

/**
 * Markdown as structure, not as HTML.
 *
 * Headings, list items, block quotes and fenced code each become their own element;
 * inline emphasis stays literal, because rendering it means parsing a syntax that
 * every model spells slightly differently, for no gain a reader asked for.
 */
function Markdown({ text }: { text: string }) {
  const blocks: { kind: string; level?: number; text: string }[] = [];
  let fence: string[] | null = null;

  for (const line of text.split("\n")) {
    if (fence !== null) {
      if (line.trimStart().startsWith("```")) {
        blocks.push({ kind: "code", text: fence.join("\n") });
        fence = null;
        continue;
      }
      fence.push(line);
      continue;
    }
    if (line.trimStart().startsWith("```")) {
      fence = [];
      continue;
    }
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    if (heading !== null) {
      blocks.push({
        kind: "heading",
        level: heading[1]!.length,
        text: heading[2] ?? "",
      });
      continue;
    }
    if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(line)) {
      blocks.push({ kind: "rule", text: "" });
      continue;
    }
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (item !== null) {
      blocks.push({ kind: "item", text: item[1] ?? "" });
      continue;
    }
    const quote = /^\s*>\s?(.*)$/.exec(line);
    if (quote !== null) {
      blocks.push({ kind: "quote", text: quote[1] ?? "" });
      continue;
    }
    if (line.trim().length === 0) {
      blocks.push({ kind: "blank", text: "" });
      continue;
    }
    blocks.push({ kind: "paragraph", text: line });
  }
  if (fence !== null) blocks.push({ kind: "code", text: fence.join("\n") });

  return (
    <div className="artifact-markdown">
      {blocks.map((block, index) => {
        const key = `${block.kind}-${index}`;
        switch (block.kind) {
          case "heading": {
            const Level = `h${Math.min(block.level ?? 1, 4)}` as
              "h1" | "h2" | "h3" | "h4";
            return <Level key={key}>{block.text}</Level>;
          }
          case "code":
            return (
              <pre className="artifact-preview-text" key={key}>
                {block.text}
              </pre>
            );
          case "item":
            return (
              <p className="artifact-markdown-item" key={key}>
                {block.text}
              </p>
            );
          case "quote":
            return (
              <blockquote className="artifact-markdown-quote" key={key}>
                {block.text}
              </blockquote>
            );
          case "rule":
            return <hr key={key} />;
          case "blank":
            return null;
          default:
            return (
              <p className="artifact-markdown-paragraph" key={key}>
                {block.text}
              </p>
            );
        }
      })}
    </div>
  );
}
