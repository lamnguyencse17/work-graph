"use client";

import { Check, ChevronDown, Search } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";

export interface PickableModel {
  id: string;
  // `| undefined` because the contract's model carries the key as optional, and
  // under exactOptionalPropertyTypes an optional-with-undefined is not the same
  // shape as a narrower optional.
  label?: string | null | undefined;
  provider?: string | null | undefined;
}

/**
 * What a person reads first. The id is a machine key — `deepseek-v4.1-flash:1017`
 * says port 1017 to the engine and nothing to a reader — so the readable form is
 * the words the id is made of, and the exact id stays underneath for the cases
 * where the difference is the whole point.
 */
export function modelName(model: PickableModel): string {
  if (model.label !== undefined && model.label !== null && model.label !== "") {
    return model.label;
  }
  const stem = model.id.includes("/")
    ? model.id.slice(model.id.lastIndexOf("/") + 1)
    : model.id;
  // A trailing `:1017` is the endpoint's port, not part of the name; the exact id
  // stays visible underneath for the rows that differ only by it.
  const words = stem
    .replace(/:\d+$/, "")
    .replace(/[-_:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (words === "") return model.id;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * A model chooser that says where each model comes from.
 *
 * A native select can only render one string per option, which is how the same
 * lane came to offer `deepseek-v4.1-flash`, `deepseek-v4.1-flash:1017` and
 * `ollama.com deepseek-v4.1-flash` with nothing to tell them apart. This one
 * names where each model comes from, and filters on name, provider or id.
 */
export function ModelPicker({
  label,
  hint,
  value,
  models,
  onChange,
  emptyLabel,
  emptyValue = "",
  groupFallback,
}: {
  label: string;
  hint?: string;
  value: string | null;
  models: readonly PickableModel[];
  onChange: (next: string | null) => void;
  /** The entry that means "no choice here", e.g. the profile's own default. */
  emptyLabel: string;
  emptyValue?: string;
  /** What to call models whose provider the engine did not record. */
  groupFallback: string;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();

  useEffect(() => {
    if (!open) return;
    function onPointerDown(event: MouseEvent) {
      if (root.current === null) return;
      if (!root.current.contains(event.target as Node)) setOpen(false);
    }
    document.addEventListener("mousedown", onPointerDown);
    return () => document.removeEventListener("mousedown", onPointerDown);
  }, [open]);

  const chosen = models.find((model) => model.id === (value ?? ""));
  const flattened = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matching = models.filter((model) => {
      if (needle === "") return true;
      return `${modelName(model)} ${model.id} ${model.provider ?? ""}`
        .toLowerCase()
        .includes(needle);
    });
    const byProvider = new Map<string, PickableModel[]>();
    for (const model of matching) {
      const key =
        model.provider === undefined || model.provider === null
          ? groupFallback
          : model.provider;
      const bucket = byProvider.get(key) ?? [];
      bucket.push(model);
      byProvider.set(key, bucket);
    }
    return [...byProvider.values()].flat();
  }, [groupFallback, models, query]);

  function choose(next: string) {
    onChange(next === emptyValue ? null : next);
    setOpen(false);
    setQuery("");
  }

  /**
   * The picker owns its own keys while it is open.
   *
   * Escape closes the list and stops there: the picker is opened inside
   * Settings, and the dialog's own Escape handler is on `document`, so a key
   * that bubbled would close the surface the person is still working in. The
   * arrows walk the options, which is the only way to choose a model without a
   * mouse in a list this long.
   */
  function onPopoverKeyDown(
    event: ReactKeyboardEvent<HTMLInputElement | HTMLUListElement>,
  ): void {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      // The dialog that holds this picker listens for Escape on `document`, and
      // React's root listener can be that same node: a synthetic stop alone
      // would leave the dialog's handler running.
      event.nativeEvent.stopImmediatePropagation();
      setOpen(false);
      setQuery("");
      trigger.current?.focus();
      return;
    }
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const options = [
      ...(popover.current?.querySelectorAll<HTMLElement>("[role=option]") ??
        []),
    ];
    if (options.length === 0) return;
    event.preventDefault();
    const current = options.indexOf(document.activeElement as HTMLElement);
    if (current === -1) {
      // From the search field: down enters the list at the top, up at the end.
      (event.key === "ArrowDown" ? options[0] : options.at(-1))?.focus();
      return;
    }
    if (event.key === "ArrowUp" && current === 0) {
      // Up from the first row goes back to the field the person was typing in.
      popover.current
        ?.querySelector<HTMLElement>("input[type=search]")
        ?.focus();
      return;
    }
    const next =
      event.key === "ArrowDown"
        ? Math.min(current + 1, options.length - 1)
        : Math.max(current - 1, 0);
    options[next]?.focus();
  }

  return (
    <div className="model-picker" ref={root}>
      <span className="model-picker-label" id={`${listId}-label`}>
        {label}
      </span>
      <button
        ref={trigger}
        type="button"
        className="model-picker-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${listId}-label`}
        aria-describedby={hint === undefined ? undefined : `${listId}-hint`}
        onClick={() => {
          setOpen((current) => !current);
          setQuery("");
        }}
      >
        <span className="model-picker-value">
          {value === null || value === "" ? (
            <span className="model-picker-empty">{emptyLabel}</span>
          ) : (
            <>
              <span className="model-picker-name">
                {chosen === undefined ? value : modelName(chosen)}
              </span>
              <span className="model-picker-provider">
                {chosen?.provider ?? groupFallback}
              </span>
            </>
          )}
        </span>
        <ChevronDown size={14} />
      </button>
      {hint === undefined ? null : (
        <span className="field-hint" id={`${listId}-hint`}>
          {hint}
        </span>
      )}
      {open ? (
        <div className="model-picker-popover" ref={popover}>
          <div className="model-picker-search">
            <Search size={14} />
            <input
              ref={(node) => {
                node?.focus();
              }}
              type="search"
              aria-label={`Search ${label.toLowerCase()} models`}
              placeholder="Search by name or provider"
              value={query}
              onKeyDown={onPopoverKeyDown}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </div>
          <ul
            className="model-picker-list"
            role="listbox"
            aria-label={label}
            onKeyDown={onPopoverKeyDown}
          >
            <li>
              <button
                type="button"
                role="option"
                aria-selected={(value ?? "") === emptyValue}
                className="model-option"
                onClick={() => choose(emptyValue)}
              >
                <span className="model-option-name">{emptyLabel}</span>
                {(value ?? "") === emptyValue ? <Check size={14} /> : null}
              </button>
            </li>
            {flattened.map((model) => (
              <li key={model.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={value === model.id}
                  className="model-option"
                  onClick={() => choose(model.id)}
                  title={model.id}
                >
                  <span className="model-option-text">
                    <span className="model-option-name">
                      {modelName(model)}
                    </span>
                    {/* Where it comes from is the part that tells two similar
                        names apart; the id itself is not the person's problem. */}
                    <span className="model-option-id">
                      {model.provider ?? groupFallback}
                    </span>
                  </span>
                  {value === model.id ? <Check size={14} /> : null}
                </button>
              </li>
            ))}
            {flattened.length === 0 ? (
              <li>
                <p className="model-group">No model matches “{query}”.</p>
              </li>
            ) : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
