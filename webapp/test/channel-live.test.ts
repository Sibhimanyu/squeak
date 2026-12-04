// The web own-Mac view on `squeak-live` (ADR 0011, issue #838): one stream for the channel, one feed read per notice from the
// cursor, a repeated or older seq dropped, and a plain wake when the feed cannot be read.
import { describe, expect, it } from "vitest";

import { watchChannelLive } from "../src/relay/channel-live.js";

const MAC = "M".repeat(32);
const OTHER = "O".repeat(32);

/** An SSE stream that the test writes to; fetch returns it. */
function sseFetch() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const urls: Array<{ url: string; headers: Record<string, string> }> = [];
  const impl = async (url: string, init?: RequestInit) => {
    urls.push({ url, headers: init?.headers as Record<string, string> });
    const body = new ReadableStream<Uint8Array>({
      start: (c) => void (controller = c),
    });
    init?.signal?.addEventListener("abort", () => {
      try {
        controller.close();
      } catch {
        // already closed
      }
    });
    return { ok: true, status: 200, body } as unknown as Response;
  };
  return {
    impl,
    urls,
    send: (event: string, data: unknown) =>
      controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
  };
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 1));
};

describe("the web own-Mac view on the stream", () => {
  function watch(
    opts: { feed?: (channel: string, since: number | string) => Promise<{ next: number; more: boolean }> } = {},
  ) {
    const sse = sseFetch();
    const reads: Array<[string, number | string]> = [];
    const wakes: unknown[] = [];
    let head = 4;
    const w = watchChannelLive({
      headers: { "x-squeak-account": "tok" },
      base: "https://live.example",
      deviceId: "web1",
      channels: () => [MAC],
      readFeed:
        opts.feed ??
        (async (channel: string, since: number | string) => {
          reads.push([channel, since]);
          if (since === "head") return { next: head, more: false };
          return { next: head, more: false };
        }),
      wake: (info: unknown) => void wakes.push(info),
      pollMs: 3_600_000,
      fetch: sse.impl,
    });
    return { w, sse, reads, wakes, setHead: (n: number) => void (head = n) };
  }

  it("opens one stream for the channel with the caller's header, and takes the head once on hello", async () => {
    const t = watch();
    await settle();
    expect(t.sse.urls).toHaveLength(1);
    expect(t.sse.urls[0]!.url).toBe(`https://live.example/live?channel=${MAC}`);
    expect(t.sse.urls[0]!.headers["x-squeak-account"]).toBe("tok");
    t.sse.send("hello", { ponds: [], channels: [MAC], refused: [] });
    await settle();
    expect(t.reads).toEqual([[MAC, "head"]]);
    t.w.stop();
  });

  it("a notice is one feed read from the cursor and one wake; a repeated seq is dropped", async () => {
    const t = watch();
    await settle();
    t.sse.send("hello", { ponds: [], channels: [MAC], refused: [] });
    await settle();
    t.reads.length = 0;
    t.wakes.length = 0;
    t.setHead(5);
    t.sse.send("notice", { channel: MAC, seq: 5, kind: "state" });
    await settle();
    expect(t.reads).toEqual([[MAC, 4]]);
    expect(t.wakes).toEqual([{ kind: "change", channel: MAC }]);
    // The second stream of a handover (or a replay) says seq 5 again, and an older seq: neither reads anything.
    t.sse.send("notice", { channel: MAC, seq: 5, kind: "state" });
    t.sse.send("notice", { channel: MAC, seq: 3, kind: "state" });
    await settle();
    expect(t.reads).toHaveLength(1);
    expect(t.wakes).toHaveLength(1);
    // A notice for a channel this view does not watch, and a malformed one, read nothing.
    t.sse.send("notice", { channel: OTHER, seq: 9, kind: "state" });
    t.sse.send("notice", { seq: 9 });
    await settle();
    expect(t.reads).toHaveLength(1);
    t.w.stop();
  });

  it("falls back to waking the listeners when the feed cannot be read", async () => {
    let calls = 0;
    const t = watch({
      feed: async () => {
        calls += 1;
        throw new Error("changes 404");
      },
    });
    await settle();
    t.sse.send("hello", { ponds: [], channels: [MAC], refused: [] });
    await settle();
    t.wakes.length = 0;
    t.sse.send("notice", { channel: MAC, seq: 1, kind: "state" });
    await settle();
    expect(calls).toBeGreaterThan(1);
    expect(t.wakes).toEqual([{ kind: "change", channel: MAC }]);
    t.w.stop();
  });
});
