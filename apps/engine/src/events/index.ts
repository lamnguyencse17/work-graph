import type { Event } from "@work-graph/contracts";

export interface EventSubscriber {
  /** Return false when the subscriber cannot accept another event. */
  enqueue(event: Event): boolean;
  close(): void;
}

export type Unsubscribe = () => void;

interface Subscription {
  subscriber: EventSubscriber;
  active: boolean;
}

function removeSubscription(
  boards: Map<string, Set<Subscription>>,
  boardId: string,
  subscriptions: Set<Subscription>,
  subscription: Subscription,
): void {
  if (!subscription.active) {
    return;
  }
  subscription.active = false;
  subscriptions.delete(subscription);
  if (subscriptions.size === 0 && boards.get(boardId) === subscriptions) {
    boards.delete(boardId);
  }
}

/** Fans already-durable events out to subscribers on the same board. */
export class EventBroker {
  readonly #boards = new Map<string, Set<Subscription>>();

  /**
   * How many connections this process is holding open, across every board.
   *
   * A count rather than a set of ids: `GET /health` reports it so an operator can
   * see a leak (a stream nobody closed) without knowing which board it is on.
   */
  get subscriberCount(): number {
    let count = 0;
    for (const subscriptions of this.#boards.values()) {
      count += subscriptions.size;
    }
    return count;
  }

  subscribe(boardId: string, subscriber: EventSubscriber): Unsubscribe {
    let subscriptions = this.#boards.get(boardId);
    if (subscriptions === undefined) {
      subscriptions = new Set();
      this.#boards.set(boardId, subscriptions);
    }
    const subscription: Subscription = { subscriber, active: true };
    subscriptions.add(subscription);

    return () => {
      removeSubscription(this.#boards, boardId, subscriptions, subscription);
    };
  }

  publish(event: Event): void {
    const subscriptions = this.#boards.get(event.board_id);
    if (subscriptions === undefined) {
      return;
    }

    for (const subscription of [...subscriptions]) {
      if (!subscription.active || !subscriptions.has(subscription)) {
        continue;
      }

      let accepted = false;
      try {
        accepted = subscription.subscriber.enqueue(event);
      } catch {
        // One broken subscriber must not interrupt the remaining fanout.
      }

      if (!accepted) {
        removeSubscription(
          this.#boards,
          event.board_id,
          subscriptions,
          subscription,
        );
        try {
          subscription.subscriber.close();
        } catch {
          // Closing a broken subscriber must not interrupt publication.
        }
      }
    }
  }
}
