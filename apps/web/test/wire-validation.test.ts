import { afterEach, describe, expect, it, vi } from "vitest";

import { openBoardStream } from "../src/lib/board-stream";
import { api, ApiError } from "../src/lib/api";

/**
 * The wire is validated in both directions.
 *
 * Requests were already parsed from the engine's schemas; these cover the other
 * half — an answer the client cannot read, and a stream frame that is not an
 * event. Both used to be a cast, which is a promise the compiler cannot keep.
 */

class FakeEventSource {
  static latest: FakeEventSource | null = null;
  readonly listeners = new Map<
    string,
    (message: MessageEvent<string>) => void
  >();
  closed = false;

  constructor(public readonly url: string) {
    FakeEventSource.latest = this;
  }

  addEventListener(type: string, handler: EventListener): void {
    this.listeners.set(
      type,
      handler as (message: MessageEvent<string>) => void,
    );
  }

  close(): void {
    this.closed = true;
  }

  emit(type: string, data: string): void {
    this.listeners.get(type)?.({ data } as MessageEvent<string>);
  }
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeEventSource.latest = null;
});

describe("a stream frame", () => {
  it("reaches the board when it is an event the contract defines", () => {
    vi.stubGlobal("EventSource", FakeEventSource);
    const seen: string[] = [];
    openBoardStream("b_1", (event) => seen.push(event.type));

    FakeEventSource.latest?.emit(
      "engine.ready",
      JSON.stringify({
        id: 1,
        type: "engine.ready",
        board_id: "b_1",
        actor_type: "engine",
        actor_id: "engine",
        payload: {},
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    );

    expect(seen).toEqual(["engine.ready"]);
  });

  it("is dropped when it is not, and the next frame still arrives", () => {
    // A truncated replay or a version skew must not put a half-object in front of
    // a component; it must also not close a stream that is still delivering.
    vi.stubGlobal("EventSource", FakeEventSource);
    const seen: string[] = [];
    openBoardStream("b_1", (event) => seen.push(event.type));

    FakeEventSource.latest?.emit("engine.ready", JSON.stringify({ type: 7 }));
    FakeEventSource.latest?.emit("engine.ready", "not json at all");
    FakeEventSource.latest?.emit(
      "engine.ready",
      JSON.stringify({
        id: 2,
        type: "engine.ready",
        board_id: "b_1",
        actor_type: "engine",
        actor_id: "engine",
        payload: {},
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    );

    expect(seen).toEqual(["engine.ready"]);
  });
});

describe("a response body", () => {
  it("is handed to the screen when it is the shape the client reads", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ boards: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    await expect(api.listBoards()).resolves.toEqual({ boards: [] });
  });

  it("reads a board that has no events yet", async () => {
    // `latest_event_id` is a cursor, and a board with no events answers 0. The
    // first version of this schema reused the row-id schema, which refuses 0, so
    // every fresh board came back as a malformed response.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              boards: [
                {
                  id: "b_1",
                  name: "B",
                  goal: "G",
                  default_executor_profile_id: null,
                  default_reviewer_profile_id: null,
                  allow_decompose: false,
                  created_at: "2026-12-13T12:51:06.302Z",
                  updated_at: "2026-12-13T12:51:06.302Z",
                  latest_event_id: 0,
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
      ),
    );

    await expect(api.listBoards()).resolves.toMatchObject({
      boards: [{ latest_event_id: 0 }],
    });
  });

  it("is refused by name when it is not", async () => {
    // The engine answered 200 with `{ boards: "none" }`. The old cast returned it,
    // and the board list rendered `.map` of a string.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ boards: "none" }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
      ),
    );

    await expect(api.listBoards()).rejects.toBeInstanceOf(ApiError);
    await expect(api.listBoards()).rejects.toMatchObject({
      code: "MALFORMED_RESPONSE",
    });
  });
});
