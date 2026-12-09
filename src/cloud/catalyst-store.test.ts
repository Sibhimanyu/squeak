import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";

import { CatalystStore } from "./catalyst-store.js";

const KEY = "relay-key-relay-key-1234";
const POND_TOKEN = "pm.pond.member.9999999999.mac";

interface Fake {
  url: string;
  docs: Map<string, unknown>;
  requests: string[];
  tokenBodies: Array<Record<string, unknown>>;
  stop(): Promise<void>;
}

/** An in-process stand-in for the `squeak_relay` function: the contract's routes, key-checked. */
async function fakeRelay(): Promise<Fake> {
  const docs = new Map<string, unknown>();
  const requests: string[] = [];
  const tokenBodies: Array<Record<string, unknown>> = [];
  const server = http.createServer((req, res) => {
    const url = new URL((req.url ?? "/").replace("/server/squeak_relay", ""), "http://relay");
    requests.push(`${req.method} ${url.pathname}`);
    const asKey = req.headers["x-squeak-relay"] === KEY;
    const asPond = req.headers["x-squeak-pond-token"] === POND_TOKEN && !req.headers["x-squeak-relay"];
    // A pond token opens documents and the pond's own stream, never the store-wide `/token`.
    if (!asKey && !(asPond && url.pathname !== "/token")) {
      res.writeHead(401);
      return void res.end();
    }
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>) : {};
      const path = url.searchParams.get("path") ?? "";
      const json = (status: number, value: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(value));
      };
      if (url.pathname === "/doc" && req.method === "GET") {
        return docs.has(path) ? json(200, { doc: docs.get(path) }) : (res.writeHead(404), void res.end());
      }
      if (url.pathname === "/doc" && req.method === "PUT") {
        docs.set(path, body.doc);
        return void (res.writeHead(204), res.end());
      }
      if (url.pathname === "/doc" && req.method === "DELETE") {
        docs.delete(path);
        return void (res.writeHead(204), res.end());
      }
      if (url.pathname === "/list") {
        const prefix = `${url.searchParams.get("prefix")}/`;
        const items = [...docs]
          .filter(([p]) => p.startsWith(prefix))
          .map(([p, doc]) => ({ id: p.slice(prefix.length), doc }));
        return json(200, { items });
      }
      if (url.pathname === "/token") {
        tokenBodies.push(body);
        return json(200, { url: "in1-dms.zoho.in", key: "tk", wssId: `w-${String(body.name)}` });
      }
      res.writeHead(404);
      res.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/server/squeak_relay`,
    docs,
    requests,
    tokenBodies,
    stop: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const relays: Fake[] = [];
afterEach(async () => {
  while (relays.length) await relays.pop()!.stop();
});

async function until(condition: () => boolean, ms = 3000): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > ms) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("CatalystStore documents", () => {
  it("gets, sets, lists and deletes through the relay with the key header", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const store = new CatalystStore({ baseUrl: relay.url, relayKey: KEY });
    expect(await store.get("channels/abc/state/x")).toBeNull();
    await store.set("channels/abc/state/x", { box: "b1", sig: "s", device: "d", at: 5.9 });
    expect(relay.docs.get("channels/abc/state/x")).toEqual({ box: "b1", sig: "s", device: "d", at: 5 });
    await store.set("channels/abc/state/y", { box: "b2" });
    expect(await store.get("channels/abc/state/x")).toEqual({ box: "b1", sig: "s", device: "d", at: 5 });
    const list = await store.list("channels/abc/state");
    expect(list.map((item) => item.id).sort()).toEqual(["x", "y"]);
    await store.delete("channels/abc/state/x");
    await store.delete("channels/abc/state/x");
    expect(await store.get("channels/abc/state/x")).toBeNull();
  });

  it("fails with a fixed sentence, never the body, on a wrong key", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const store = new CatalystStore({ baseUrl: relay.url, relayKey: "wrong-wrong-wrong-1234" });
    await expect(store.get("channels/abc/state/x")).rejects.toThrow("catalyst get failed: 401");
  });
});

describe("CatalystStore with a pond token", () => {
  it("sends the token instead of the relay key, and reads and writes through it", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const seen: Array<Record<string, string>> = [];
    const store = new CatalystStore({
      baseUrl: relay.url,
      pondToken: POND_TOKEN,
      fetch: async (url, init) => {
        seen.push(init?.headers as Record<string, string>);
        return fetch(url, init);
      },
    });
    await store.set("channels/abc/joins/r1", { box: "b", sig: "s", device: "d", at: 1 });
    expect(await store.get("channels/abc/joins/r1")).toMatchObject({ box: "b" });
    expect((await store.list("channels/abc/joins")).map((i) => i.id)).toEqual(["r1"]);
    expect(seen.every((h) => h["x-squeak-pond-token"] === POND_TOKEN && !("x-squeak-relay" in h))).toBe(true);
  });

  it("is refused when the token is wrong, and needs exactly one credential", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const store = new CatalystStore({ baseUrl: relay.url, pondToken: "pm.wrong" });
    await expect(store.get("channels/abc/state/x")).rejects.toThrow("catalyst get failed: 401");
    expect(() => new CatalystStore({ baseUrl: relay.url })).toThrow(/one of them/);
    expect(() => new CatalystStore({ baseUrl: relay.url, relayKey: KEY, pondToken: POND_TOKEN })).toThrow(
      /one of them/,
    );
  });
});

describe("CatalystStore watch without squeak-live (issue #839)", () => {
  it("only polls: it opens no WebSocket and asks the relay for no stream token, for a relay key or a pond token", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const WebSocketBefore = globalThis.WebSocket;
    const opened: string[] = [];
    globalThis.WebSocket = class {
      constructor(url: string) {
        opened.push(url);
        throw new Error("a daemon store must not open a WebSocket");
      }
    } as unknown as typeof WebSocket;
    try {
      for (const credential of [{ relayKey: KEY }, { pondToken: POND_TOKEN }]) {
        const store = new CatalystStore({ baseUrl: relay.url, ...credential, pollMs: 20 });
        const sources: string[] = [];
        const stop = store.watch("channels/abc/tcmds", (source) => sources.push(String(source)));
        await until(() => sources.filter((s) => s === "poll").length >= 2);
        expect(sources[0]).toBe("first");
        expect(sources.every((s) => s === "first" || s === "poll")).toBe(true);
        expect(store.streamHealthy()).toBe(false);
        expect(store.liveState()).toBeNull();
        stop();
        store.close();
      }
    } finally {
      globalThis.WebSocket = WebSocketBefore;
    }
    expect(opened).toEqual([]);
    expect(relay.requests).not.toContain("POST /token");
    expect(relay.requests).not.toContain("POST /pond-stream");
    expect(relay.tokenBodies).toEqual([]);
  });

  it("stops polling once its watch is released", async () => {
    const relay = await fakeRelay();
    relays.push(relay);
    const store = new CatalystStore({ baseUrl: relay.url, relayKey: KEY, pollMs: 15 });
    let polls = 0;
    const stop = store.watch("channels/abc/tcmds", (source) => {
      if (source === "poll") polls += 1;
    });
    await until(() => polls >= 1);
    stop();
    const seen = polls;
    await new Promise((r) => setTimeout(r, 80));
    expect(polls).toBe(seen);
  });
});

const POND = "p".repeat(22);
const enc = new TextEncoder();

/** A scripted `squeak-live` and relay in one fetch: the SSE stream is a controller the test writes events to. */
function liveWorld() {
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

const liveStores: CatalystStore[] = [];
afterEach(() => {
  while (liveStores.length) liveStores.pop()!.close();
});

function lastSeenStore(fetch: (url: string, init?: RequestInit) => Promise<Response>, live = true) {
  return new CatalystStore({
    baseUrl: "https://relay.test",
    macKey: "mac-key-mac-key-12345",
    ...(live ? { live: { url: "https://live.test/", deviceId: "d".repeat(32), fetch } } : {}),
    fetch,
  });
}

const answer =
  (body: unknown, status = 200) =>
  async () =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

describe("CatalystStore.memberLastSeen (squeak-live GET /presence)", () => {
  it("is now for a member online, the lapse time for one offline, and nothing for one never seen", async () => {
    const fetch = vi.fn(
      answer({
        members: [
          { userId: "u1", online: true, lastSeen: null },
          { userId: "u2", online: false, lastSeen: 1_700_000_000_000 },
          { userId: "u3", online: false, lastSeen: null },
        ],
      }),
    );
    const s = lastSeenStore(fetch);
    const before = Date.now();
    const rows = (await s.memberLastSeen("pond-1"))!;
    expect(rows.map((r) => r.accountId)).toEqual(["u1", "u2"]);
    expect(rows[0]!.at).toBeGreaterThanOrEqual(before);
    expect(rows[1]).toEqual({ accountId: "u2", at: 1_700_000_000_000 });
    const [url, init] = fetch.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe("https://live.test/presence?pond=pond-1");
    expect((init.headers as Record<string, string>)["x-squeak-mac-key"]).toBe("mac-key-mac-key-12345");
  });

  it("is null without squeak-live, on a refusal and on a network failure: never a guess", async () => {
    expect(await lastSeenStore(vi.fn(answer({})), false).memberLastSeen("p")).toBeNull();
    expect(await lastSeenStore(answer({ error: "signin" }, 401)).memberLastSeen("p")).toBeNull();
    expect(
      await lastSeenStore(async () => {
        throw new Error("offline");
      }).memberLastSeen("p"),
    ).toBeNull();
  });
});

function makeLive(w: ReturnType<typeof liveWorld>, states: string[], live = true) {
  const store = new CatalystStore({
    baseUrl: "https://relay.test",
    macKey: "mac-key-mac-key-1234567",
    fetch: w.fetchLike,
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
  liveStores.push(store);
  return store;
}

describe("the store's one live stream", () => {
  it("is Live after the hello, wakes the Pond's watchers on a notice, and says Reconnecting when the stream drops", async () => {
    const w = liveWorld();
    const states: string[] = [];
    const store = makeLive(w, states);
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
    const w = liveWorld();
    const store = new CatalystStore({
      baseUrl: "https://relay.test",
      macKey: "mac-key-mac-key-1234567",
      fetch: w.fetchLike,
    });
    liveStores.push(store);
    expect(store.liveState()).toBeNull();
    store.watch(`channels/${POND}/room`, () => undefined);
    expect(w.calls.some((c) => c.startsWith("/live"))).toBe(false);
  });
});
