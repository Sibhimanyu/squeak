// The daemon's store starts one LiveClient (issue #130): a notice reads the change feed and wakes the watchers of that Pond,
// its state is the Mac's one connection state, and without squeak-live the old notice path is unchanged.
import { afterEach, describe, expect, it } from "vitest";

import { CatalystStore, type StreamSocket } from "./catalyst-store.js";
import { DEFAULT_LIVE_URL, createCloudStore, liveOptionsFor, liveServiceUrl, resolveLiveUrl } from "./config.js";
import type { CloudLocation } from "./location.js";

const POND = "p".repeat(22);
const enc = new TextEncoder();

/** A scripted `squeak-live` and relay in one fetch: the SSE stream is a controller the test writes events to. */
function world() {
  const calls: string[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  let liveUp = true;
  let seq = 0;
  const fetchLike = async (url: string): Promise<Response> => {
    const u = new URL(url);
    calls.push(`${u.pathname}${u.search}`);
    if (u.pathname.endsWith("/live")) {
      if (!liveUp) return new Response(null, { status: 503 });
      const body = new ReadableStream<Uint8Array>({
        start(c) {
          stream = c;
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    }
    if (u.pathname.endsWith("/changes")) {
      const since = u.searchParams.get("since");
      if (since === "head") return Response.json({ changes: [], next: seq, more: false });
      const fresh = Number(since) < seq ? [{ seq, kind: "room", id: "r1", doc: { box: "x" } }] : [];
      return Response.json({ changes: fresh, next: seq, more: false });
    }
    return new Response(null, { status: 404 });
  };
  return {
    calls,
    fetchLike,
    say: (event: string, data: unknown) =>
      stream?.enqueue(enc.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)),
    drop: () => stream?.close(),
    setUp: (up: boolean) => (liveUp = up),
    bump: () => ++seq,
  };
}

const stores: CatalystStore[] = [];
afterEach(() => {
  while (stores.length) stores.pop()!.close();
});

async function until(condition: () => boolean, ms = 2000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

function make(w: ReturnType<typeof world>, states: string[], live = true) {
  const store = new CatalystStore({
    baseUrl: "https://relay.test",
    macKey: "mac-key-mac-key-1234567",
    fetch: w.fetchLike,
    socket: () => {
      throw new Error("the old Data Streams socket must not open when squeak-live is configured");
    },
    ...(live
      ? {
          live: {
            url: "https://live.test",
            deviceId: "dev-1",
            fetch: w.fetchLike,
            onState: (s: string) => states.push(s),
            pollMs: 40,
            retryMinMs: 20,
            retryMaxMs: 40,
          },
        }
      : {}),
  });
  stores.push(store);
  return store;
}

describe("the store's one live stream", () => {
  it("is Live after the hello, wakes the Pond's watchers on a notice, and says Reconnecting when the stream drops", async () => {
    const w = world();
    const states: string[] = [];
    const store = make(w, states);
    expect(store.liveState()).toBe("reconnecting");
    let woke = 0;
    store.watch(`channels/${POND}/room`, (source) => {
      if (source === "stream") woke += 1;
    });
    await until(() => w.calls.some((c) => c.startsWith("/live?")));
    expect(w.calls.find((c) => c.startsWith("/live?"))).toContain(`pond=${POND}`);
    w.say("hello", { ponds: [POND], refused: [] });
    await until(() => store.liveState() === "live");
    expect(store.streamHealthy()).toBe(true);
    expect(states).toEqual(["live"]);

    // The first hello seeds the Pond's cursor at its end; a notice then reads the feed and wakes the watcher.
    await until(() => w.calls.some((c) => c.includes("since=head")));
    w.say("notice", { pond: POND, seq: w.bump(), kind: "room" });
    await until(() => woke > 0);
    expect(w.calls.some((c) => /\/changes\?pond=.*since=0/.test(c))).toBe(true);

    w.setUp(false);
    w.drop();
    await until(() => store.liveState() === "reconnecting");
    expect(store.streamHealthy()).toBe(false);
    expect(states).toEqual(["live", "reconnecting"]);

    // The fallback: with no stream, the poll still reads the feed and wakes the watcher, so nothing stays stale.
    const before = woke;
    w.bump();
    await until(() => woke > before);
  });

  it("without squeak-live there is no live state and the old path is untouched", () => {
    const w = world();
    const sockets: StreamSocket[] = [];
    const store = new CatalystStore({
      baseUrl: "https://relay.test",
      macKey: "mac-key-mac-key-1234567",
      fetch: w.fetchLike,
      socket: () => {
        const s = { send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null };
        sockets.push(s);
        return s;
      },
      retryMinMs: 1_000_000,
    });
    stores.push(store);
    expect(store.liveState()).toBeNull();
    store.watch(`channels/${POND}/room`, () => undefined);
    expect(w.calls.some((c) => c.startsWith("/live"))).toBe(false);
  });

  it("a pond token or the relay key never opens a live stream", () => {
    const w = world();
    const store = new CatalystStore({
      baseUrl: "https://relay.test",
      relayKey: "relay-key-relay-key-1234",
      fetch: w.fetchLike,
      socket: () => ({ send() {}, close() {}, onopen: null, onmessage: null, onclose: null, onerror: null }),
      live: { url: "https://live.test", deviceId: "d" },
    });
    stores.push(store);
    expect(store.liveState()).toBeNull();
  });

  it("the live service's URL is https, or plain http on this machine only", () => {
    expect(liveServiceUrl("https://squeak-live.example.in/")).toBe("https://squeak-live.example.in");
    expect(liveServiceUrl("http://127.0.0.1:9000")).toBe("http://127.0.0.1:9000");
    expect(liveServiceUrl("http://live.example.in")).toBeNull();
    expect(liveServiceUrl(["https://u", "p@live.example.in"].join(":"))).toBeNull();
    expect(liveServiceUrl(undefined)).toBeNull();
  });
});

const HOSTED: CloudLocation = {
  provider: "catalyst",
  relayUrl: "https://relay.test",
  relayKey: "mac-key-mac-key-1234567",
  hosted: true,
};

describe("a hosted Mac opens no Data Streams socket (issue #839)", () => {
  it("a pond-scoped member store wakes its watchers on a live notice, signed in with the Mac's key", async () => {
    const w = world();
    const headers: Array<Record<string, string>> = [];
    const fetchLike = async (url: string, init?: RequestInit): Promise<Response> => {
      if (new URL(url).pathname.endsWith("/live")) headers.push(init?.headers as Record<string, string>);
      return w.fetchLike(url);
    };
    const store = new CatalystStore({
      baseUrl: "https://relay.test",
      pondToken: "pond-token-pond-token-1234",
      fetch: fetchLike,
      socket: () => {
        throw new Error("no Data Streams socket for a hosted member store");
      },
      live: {
        url: "https://live.test",
        deviceId: "dev-pond",
        macKey: "mac-key-mac-key-1234567",
        fetch: fetchLike,
        pollMs: 40,
        retryMinMs: 20,
        retryMaxMs: 40,
      },
    });
    stores.push(store);
    let woke = 0;
    store.watch(`channels/${POND}/room`, (source) => {
      if (source === "stream") woke += 1;
    });
    await until(() => w.calls.some((c) => c.startsWith("/live?")));
    w.say("hello", { ponds: [POND], refused: [] });
    await until(() => store.liveState() === "live");
    await until(() => w.calls.some((c) => c.includes("since=head")));
    w.say("notice", { pond: POND, seq: w.bump(), kind: "room" });
    await until(() => woke > 0);
    expect(headers[0]?.["x-squeak-mac-key"]).toBe("mac-key-mac-key-1234567");
    expect(headers[0]?.["x-squeak-pond-token"]).toBeUndefined();
  });

  it("a hosted store for the Mac's Pond and a member store both open zero WebSockets to Data Streams", async () => {
    const w = world();
    const sockets: string[] = [];
    const socket = (url: string): StreamSocket => {
      sockets.push(url);
      throw new Error(`unexpected WebSocket ${url}`);
    };
    const own = createCloudStore(HOSTED, { fetch: w.fetchLike, socket });
    const live = liveOptionsFor(HOSTED, { fetch: w.fetchLike }, "pond:abc");
    expect(live?.url).toBe(DEFAULT_LIVE_URL);
    const member = new CatalystStore({
      baseUrl: "https://relay.test",
      pondToken: "pond-token-pond-token-1234",
      fetch: w.fetchLike,
      socket,
      live: { ...live!, pollMs: 40 },
    });
    stores.push(own as CatalystStore, member);
    own.watch(`channels/${POND}/room`, () => undefined);
    member.watch(`channels/${POND}/room`, () => undefined);
    await new Promise((r) => setTimeout(r, 120));
    expect(sockets.filter((u) => /-dms\.zoho\./.test(u))).toEqual([]);
    expect(sockets).toEqual([]);
    expect(w.calls.some((c) => c.endsWith("/token") || c.endsWith("/pond-stream"))).toBe(false);
    expect((own as CatalystStore).liveState()).not.toBeNull();
  });

  it("live defaults to production for a hosted Mac, can be overridden or turned off, and never applies to an owner's key", () => {
    expect(liveOptionsFor(HOSTED)?.url).toBe(DEFAULT_LIVE_URL);
    expect(liveOptionsFor(HOSTED, { liveUrl: "https://other.example.in" })?.url).toBe("https://other.example.in");
    expect(resolveLiveUrl("off")).toBeNull();
    expect(liveOptionsFor({ ...HOSTED, hosted: undefined } as unknown as CloudLocation)).toBeUndefined();
  });
});
