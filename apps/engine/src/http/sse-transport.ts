import type { Event } from "@work-graph/contracts";
import type { EventSubscriber } from "../events";

export function formatEventFrame(event: Event): string {
  return `id: ${event.id}\nevent: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`;
}

export function formatHeartbeat(): string {
  return ": heartbeat\n\n";
}

/**
 * How much room a connection needs beyond the page it replays, against events that
 * arrive while that page drains.
 *
 * The capacity is a function of the page rather than a constant beside it: a
 * connection queues a whole replay page before its consumer starts, so a queue
 * smaller than the page closes itself mid-replay and the client sees an empty
 * stream — which is how a page size and a capacity drifted apart once already.
 *
 * The bound is a count, not bytes, and that is deliberate: the worst case is one
 * page of maximum-size frames (~66 KiB each, the contract's payload cap) plus the
 * headroom, so a stalled subscriber holds ~8.7 MB at most until the drain deadline
 * releases it. A byte budget would have to exceed that same worst case to keep
 * replay working, so it would add a knob without lowering the ceiling.
 */
export const REPLAY_HEADROOM = 32;

/** The queue capacity a connection replaying `pageSize` events needs. */
export function queueCapacityFor(pageSize: number): number {
  return pageSize + REPLAY_HEADROOM;
}

/** How long one frame may wait for a peer to accept more before it is given up. */
export const DEFAULT_DRAIN_TIMEOUT_MS = 30_000;

type WritableSocket = NodeJS.WritableStream & {
  destroyed: boolean;
  destroy: () => void;
};

/**
 * Writes one frame, waiting for the peer to accept it.
 *
 * `false` means the connection is finished: either the deadline expired for a peer
 * that never drained (the socket is destroyed here, so the caller's loop ends and
 * its cleanup runs) or the socket was already gone.
 */
export async function writeFrame(
  socket: WritableSocket,
  frame: string,
  deadlineMs: number,
): Promise<boolean> {
  if (socket.destroyed) return false;
  if (socket.write(frame)) return true;
  return waitForDrain(socket, deadlineMs);
}

function waitForDrain(
  socket: WritableSocket,
  deadlineMs: number,
): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (drained: boolean) => {
      clearTimeout(timer);
      socket.off("drain", onDrain);
      socket.off("close", onGone);
      socket.off("error", onGone);
      resolve(drained);
    };
    const onDrain = () => finish(true);
    const onGone = () => finish(false);
    const timer = setTimeout(() => {
      socket.destroy();
      finish(false);
    }, deadlineMs);
    timer.unref();
    socket.once("drain", onDrain);
    socket.once("close", onGone);
    socket.once("error", onGone);
  });
}

export interface SseSubscriberQueueOptions {
  capacity?: number;
  onClose?: () => void;
}

/** A bounded FIFO of SSE frames with a single waiting consumer. */
export class SseSubscriberQueue
  implements EventSubscriber, AsyncIterable<string>
{
  readonly #capacity: number;
  readonly #frames: string[] = [];
  readonly #waiters: Array<() => void> = [];
  readonly #onClose: (() => void) | undefined;
  #closed = false;

  constructor(options: SseSubscriberQueueOptions = {}) {
    const capacity = options.capacity ?? queueCapacityFor(0);
    if (!Number.isInteger(capacity) || capacity <= 0) {
      throw new Error("capacity must be a positive integer");
    }
    this.#capacity = capacity;
    this.#onClose = options.onClose;
  }

  enqueue(event: Event): boolean {
    if (this.#closed) {
      return false;
    }
    if (this.#frames.length >= this.#capacity) {
      this.close();
      return false;
    }

    this.#frames.push(formatEventFrame(event));
    this.#waiters.shift()?.();
    return true;
  }

  close(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#frames.length = 0;
    for (const wake of this.#waiters.splice(0)) {
      wake();
    }
    try {
      this.#onClose?.();
    } catch {
      // The queue is already closed; a transport error cannot reopen it.
    }
  }

  finish(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    for (const wake of this.#waiters.splice(0)) {
      wake();
    }
  }

  [Symbol.asyncIterator](): AsyncIterator<string> {
    return {
      next: async (): Promise<IteratorResult<string>> => {
        while (this.#frames.length === 0 && !this.#closed) {
          await new Promise<void>((resolve) => {
            this.#waiters.push(resolve);
          });
        }
        const frame = this.#frames.shift();
        if (frame === undefined) {
          return { done: true, value: undefined };
        }
        return { done: false, value: frame };
      },
    };
  }
}
