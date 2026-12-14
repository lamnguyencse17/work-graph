"use client";
import "@/app/attention.css";

import { Bell, Check } from "lucide-react";
import type { Ref } from "react";
import type { AttentionItem } from "../lib/attention";

export interface AttentionInboxProps {
  readonly items: readonly AttentionItem[];
  readonly onSelect: (nodeId: string) => void;
  readonly onAcknowledge: (runId: number) => void;
  /**
   * Approve every parked advance at once. The items carry the destination the
   * lane named, so the batch proposes what a person would have proposed by
   * dragging each card — it cannot move a card anywhere the board did not
   * already allow.
   */
  readonly onApproveAdvances: (items: readonly AttentionItem[]) => void;
}

/** Copy lives with the surface that renders it, not with the derivation. */
function describe(item: AttentionItem): {
  readonly headline: string;
  readonly detail: string;
} {
  switch (item.kind) {
    case "needs_approval":
      return {
        headline: `Approval needed: ${item.request_title ?? item.node_title}`,
        detail: item.request_prompt ?? "This run is waiting for approval.",
      };
    case "needs_input":
      return {
        headline: `Input needed: ${item.request_title ?? item.node_title}`,
        detail: item.request_prompt ?? "This run is waiting for an answer.",
      };
    case "failed_retriable":
      return {
        headline: `Retry available: ${item.node_title}`,
        detail:
          item.retry_reason ?? "The run stopped and can be retried from here.",
      };
    case "advance_pending":
      return {
        headline: `Ready to advance: ${item.node_title}`,
        detail: `Its run finished. The lane waits for approval to enter ${item.advance_to_state ?? "the next state"}.`,
      };
    case "completed_unseen":
      return {
        headline: `Completed: ${item.node_title}`,
        detail: `Attempt ${item.attempt} finished; open the node to review it.`,
      };
  }
}

/**
 * The inbox is a panel in the rail, and a collapsed rail has no room for one.
 * This is the same news in 32 pixels: a bell and the count, shown only when the
 * panel cannot be (collapsed rail, or a window narrow enough to hide it), so an
 * approval waiting behind a collapsed rail is still visible. Clicking it opens
 * the rail and focuses the panel it was standing in for.
 */
export function AttentionBell({
  items,
  onOpen,
}: {
  readonly items: readonly AttentionItem[];
  readonly onOpen: () => void;
}) {
  const count = items.length;
  return (
    <button
      type="button"
      className={`attention-bell ${count > 0 ? "has-items" : ""}`}
      aria-label={
        count === 0
          ? "Attention: nothing waiting"
          : count === 1
            ? "Attention: 1 item waiting"
            : `Attention: ${count} items waiting`
      }
      title={count === 0 ? "Nothing is waiting on a human" : `${count} waiting`}
      onClick={onOpen}
    >
      <Bell size={16} aria-hidden="true" />
      {count > 0 ? (
        <span className="attention-bell-count" aria-hidden="true">
          {count}
        </span>
      ) : null}
    </button>
  );
}

/**
 * The inbox shows derived attention only. Selecting an item opens its node,
 * which is what turns a completed item from unseen into seen.
 */
export function AttentionInbox({
  items,
  onSelect,
  onAcknowledge,
  onApproveAdvances,
  sectionRef,
}: AttentionInboxProps & {
  /** Focus target for the collapsed-rail bell; the panel is not focusable otherwise. */
  readonly sectionRef?: Ref<HTMLElement>;
}) {
  const advances = items.filter((item) => item.kind === "advance_pending");
  return (
    <section
      className="attention-inbox"
      aria-label="Attention inbox"
      ref={sectionRef}
      tabIndex={-1}
    >
      <div className="attention-heading">
        <Bell size={15} aria-hidden="true" />
        <span>Attention</span>
        <span className="attention-count" role="status">
          {items.length === 1 ? "1 item" : `${items.length} items`}
        </span>
      </div>
      {advances.length === 0 ? null : (
        <div className="attention-batch">
          {/* One press for the whole backlog: a person who has read three
              finished cards should not have to drag each one to the same lane. */}
          <button
            type="button"
            className="button secondary attention-batch-approve"
            onClick={() => onApproveAdvances(advances)}
          >
            {advances.length === 1
              ? "Approve ready advance"
              : `Approve ${advances.length} ready advances`}
          </button>
        </div>
      )}
      {items.length === 0 ? (
        <p className="attention-empty">Nothing needs a human right now.</p>
      ) : (
        <ul className="attention-list">
          {items.map((item) => {
            const { headline, detail } = describe(item);
            return (
              <li key={item.id}>
                <button
                  type="button"
                  className="attention-item"
                  data-node-id={item.node_id}
                  aria-label={
                    item.request_title === null
                      ? headline
                      : `${headline} (${item.node_title})`
                  }
                  onClick={() => onSelect(item.node_id)}
                >
                  <strong>{headline}</strong>
                  <span className="attention-detail">{detail}</span>
                </button>
                {item.kind === "completed_unseen" ? (
                  <button
                    type="button"
                    className="attention-ack"
                    aria-label={`Dismiss completion for ${item.node_title}`}
                    onClick={() => onAcknowledge(item.run_id)}
                  >
                    <Check size={14} aria-hidden="true" />
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
