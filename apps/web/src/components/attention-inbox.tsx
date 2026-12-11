"use client";
import "@/app/attention.css";

import { Bell, Check } from "lucide-react";
import type { AttentionItem } from "../lib/attention";

export interface AttentionInboxProps {
  readonly items: readonly AttentionItem[];
  readonly onSelect: (nodeId: string) => void;
  readonly onAcknowledge: (runId: number) => void;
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
    case "completed_unseen":
      return {
        headline: `Completed: ${item.node_title}`,
        detail: `Attempt ${item.attempt} finished; open the node to review it.`,
      };
  }
}

/**
 * The inbox shows derived attention only. Selecting an item opens its node,
 * which is what turns a completed item from unseen into seen.
 */
export function AttentionInbox({
  items,
  onSelect,
  onAcknowledge,
}: AttentionInboxProps) {
  return (
    <section className="attention-inbox" aria-label="Attention inbox">
      <div className="attention-heading">
        <Bell size={15} aria-hidden="true" />
        <span>Attention</span>
        <span className="attention-count" role="status">
          {items.length === 1 ? "1 item" : `${items.length} items`}
        </span>
      </div>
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
