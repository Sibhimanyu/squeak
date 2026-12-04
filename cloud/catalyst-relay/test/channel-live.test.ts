// The Mac's own channel on `squeak-live` (ADR 0011, issue #838): a stamped channel write is one short notice {channel, seq, kind}
// to the devices subscribed with `GET /live?channel=<id>`, allowed only for the account the Mac is linked to or that Mac's key;
// the web side (webapp/test/channel-live.test.ts) answers each notice with one feed read from its cursor.
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const live = new URL("../live/", import.meta.url).pathname;
const { createHub } = require(`${live}hub.js`);
const { createMemoryBus } = require(`${live}fanout.js`);
const { createLiveServer, createAuth, createChannelAccess } = require(`${live}server.js`);
const { createRelay } = require(`${fn}handler.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const scoped = require(`${fn}scoped.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const MAC = "M".repeat(32);
const OTHER = "O".repeat(32);
const noticeText = (channel: string, seq: number, kind = "state") => JSON.stringify({ t: "cn", channel, seq, kind });

/** A store double with the feed's two extra calls (claim, range), as in live.test.ts. */
function memoryStore() {
  const rows = new Map<string, string>();
  const k = (pk: string, d: string) => `${pk}\u0000${d}`;
  return {
    rows,
    ready: async () => true,
    get: async (pk: string, d: string) => rows.get(k(pk, d)) ?? null,
    put: async (pk: string, d: string, j: string) => void rows.set(k(pk, d), j),
    del: async (pk: string, d: string) => void rows.delete(k(pk, d)),
    list: async () => [],
    claim: async (pk: string, d: string, j: string) => (rows.has(k(pk, d)) ? false : (rows.set(k(pk, d), j), true)),
    range: async (pk: string, after: string | null) =>
      [...rows]
        .filter(([key]) => key.startsWith(`${pk}\u0000`))
        .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json }))
        .filter((r) => after === null || r.doc > after)
        .sort((x, y) => (x.doc < y.doc ? -1 : 1)),
  };
}

describe("the live service: channel subscription", () => {
  async function serve() {
    const store = memoryStore();
    // Ann's Mac is linked to Ann; Bob has none. OTHER is a channel Ann's Mac claimed.
    store.rows.set(`maclinks\u0000${MAC}`, JSON.stringify({ userId: "ann", email: "ann@x.co" }));
    const bus = createMemoryBus();
    const hub = createHub({
      people: { isMember: async () => false },
      fanout: bus.instance(),
      channels: createChannelAccess({ store }),
    });
    hub.start();
    const tenants = {
      authenticate: async (k: string) =>
        k === "a".repeat(43)
          ? { userId: "ann", macId: MAC }
          : k === "b".repeat(43)
            ? { userId: "bob", macId: "B".repeat(32) }
            : null,
    };
    const server = createLiveServer({
      hub,
      auth: createAuth({ key: KEY, scoped, tenants }),
      people: { isMember: async () => false, membersOf: async () => [] },
      lastSeen: { read: async () => null },
      log: () => undefined,
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const token = (user: string) => scoped.issueAppToken(KEY, user, `${user}@x.co`, Date.now(), 60_000).token;
    const stop = () => {
      hub.stop();
      server.closeAllConnections();
      server.close();
    };
    return { base, bus, hub, token, stop };
  }

  async function open(base: string, headers: Record<string, string>, query = `channel=${MAC}`) {
    const abort = new AbortController();
    const res = await fetch(`${base}/live?${query}`, {
      headers: { "x-squeak-device": "d1", "x-squeak-client": "web/1", ...headers },
      signal: abort.signal,
    });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let text = "";
    const until = async (needle: string) => {
      while (!text.includes(needle)) text += dec.decode((await reader.read()).value);
      return text;
    };
    return { res, until, abort, text: () => text };
  }

  it("lets the linked account subscribe, sends {channel, seq, kind} after a stamped write, and nothing to others", async () => {
    const s = await serve();
    try {
      const ann = await open(s.base, { "x-squeak-account": s.token("ann") });
      expect(await ann.until("hello")).toContain(`"channels":["${MAC}"]`);
      expect(ann.text()).toContain('"refused":[]');
      await s.bus.publish(noticeText(MAC, 7));
      await ann.until("notice");
      expect(ann.text()).toContain(`event: notice\ndata: {"channel":"${MAC}","seq":7,"kind":"state"}`);
      // A notice for a channel nobody here watches goes nowhere (and no content ever travels).
      await s.bus.publish(noticeText(OTHER, 8));
      expect(ann.text()).not.toContain(OTHER);
      ann.abort.abort();
    } finally {
      s.stop();
    }
  });

  it("refuses a channel the account is not linked to, in hello.refused, and sends it no notices", async () => {
    const s = await serve();
    try {
      const bob = await open(s.base, { "x-squeak-account": s.token("bob") });
      await bob.until("hello");
      expect(bob.text()).toContain(`"refused":["${MAC}"]`);
      expect(bob.text()).toContain('"channels":[]');
      await s.bus.publish(noticeText(MAC, 1));
      await new Promise((r) => setTimeout(r, 30));
      expect(bob.text()).not.toContain("event: notice");
      // An unknown channel (not linked, not claimed) is refused for the account too.
      const stray = await open(s.base, { "x-squeak-account": s.token("ann") }, `channel=${OTHER}`);
      await stray.until("hello");
      expect(stray.text()).toContain(`"refused":["${OTHER}"]`);
      bob.abort.abort();
      stray.abort.abort();
    } finally {
      s.stop();
    }
  });

  it("lets a Mac's own key watch its own channel and no other Mac's", async () => {
    const s = await serve();
    try {
      const own = await open(s.base, { "x-squeak-mac-key": "a".repeat(43) });
      await own.until("hello");
      expect(own.text()).toContain(`"channels":["${MAC}"]`);
      const foreign = await open(s.base, { "x-squeak-mac-key": "b".repeat(43) });
      await foreign.until("hello");
      expect(foreign.text()).toContain(`"refused":["${MAC}"]`);
      own.abort.abort();
      foreign.abort.abort();
    } finally {
      s.stop();
    }
  });

  it("an old client without channel= is unchanged: a Pond-only subscription still works", async () => {
    const s = await serve();
    try {
      const ann = await open(s.base, { "x-squeak-account": s.token("ann") }, "");
      await ann.until("hello");
      expect(ann.text()).not.toContain('"channels"');
      ann.abort.abort();
    } finally {
      s.stop();
    }
  });
});

describe("the relay: a channel write is stamped and announced", () => {
  async function call(relay: any, method: string, path: string, body?: unknown) {
    const req: any = new EventEmitter();
    req.method = method;
    req.url = `/server/squeak_relay${path}`;
    req.headers = { "x-squeak-relay": KEY };
    let status = 0;
    let text = "";
    const done = relay(req, {
      writeHead: (s: number) => void (status = s),
      end: (t?: string) => void (text = t ?? ""),
    } as any);
    setImmediate(() => {
      if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
      req.emit("end");
    });
    await done;
    return { status, json: text ? JSON.parse(text) : null };
  }

  function build() {
    const published: string[] = [];
    const store = memoryStore();
    const relay = createRelay({
      key: KEY,
      people: createPeople({ tables: createMemoryTables(schema) }),
      store,
      streams: {
        channelId: async () => null,
        liveChannelId: async () => "live-chan",
        publish: async (id: string, text: string) => void published.push(`${id} ${text}`),
        token: async () => ({}),
      },
    });
    return { relay, published, store };
  }
  const doc = { box: "b", sig: "s", device: "d", at: 1 };
  const put = (relay: any, kind: string, id: string) =>
    call(relay, "PUT", `/doc?path=${encodeURIComponent(`channels/${MAC}/${kind}/${id}`)}`, { doc });

  it("a state write takes the channel's next seq, stores the document untouched, and publishes one short notice", async () => {
    const { relay, published, store } = build();
    expect((await put(relay, "state", "snap")).status).toBe(204);
    expect(published).toEqual([`live-chan ${noticeText(MAC, 1)}`]);
    expect(JSON.parse(store.rows.get(`channels/${MAC}/state\u0000snap`)!)).toEqual(doc);
    expect((await put(relay, "commands", "c1")).status).toBe(204);
    expect(published[1]).toBe(`live-chan ${noticeText(MAC, 2, "commands")}`);
    // The feed carries metadata only: the kind and id, never the sealed document.
    const feed = await call(relay, "GET", `/changes?pond=${MAC}&since=0`);
    expect(feed.json.changes).toEqual([
      { seq: 1, kind: "state", id: "snap", doc: null },
      { seq: 2, kind: "commands", id: "c1", doc: null },
    ]);
    expect(feed.json.next).toBe(2);
  });

  it("a delete is stamped too, and kinds that are not the channel's feed (media, a history page) are not", async () => {
    const { relay, published } = build();
    await put(relay, "state", "snap");
    await call(relay, "DELETE", `/doc?path=${encodeURIComponent(`channels/${MAC}/state/snap`)}`);
    await put(relay, "media", "m1");
    expect(published.map((p) => JSON.parse(p.slice(10)).seq)).toEqual([1, 2]);
    const head = await call(relay, "GET", `/changes?pond=${MAC}&since=head`);
    expect(head.json.next).toBe(2);
  });

  it("a client behind the pruned part of the feed is told to reset, then continues from the end", async () => {
    const { relay, store } = build();
    for (const id of ["a", "b", "c", "d"]) await put(relay, "state", id);
    // The retention job (upkeep.js) removed seqs 1 and 2.
    store.rows.delete(`feed/${MAC}\u0000000000000001`);
    store.rows.delete(`feed/${MAC}\u0000000000000002`);
    store.rows.set(`feedfloor\u0000${MAC}`, "2");
    const behind = await call(relay, "GET", `/changes?pond=${MAC}&since=1`);
    expect(behind.status).toBe(200);
    expect(behind.json).toEqual({ reset: true, changes: [], next: 4, more: false });
    const caught = await call(relay, "GET", `/changes?pond=${MAC}&since=2`);
    expect(caught.json.reset).toBeUndefined();
    expect(caught.json.changes.map((c: { seq: number }) => c.seq)).toEqual([3, 4]);
    expect((await call(relay, "GET", `/changes?pond=${MAC}&since=4`)).json).toMatchObject({ changes: [], next: 4 });
  });

  it("a store without a feed stays silent and the write still lands", async () => {
    const published: string[] = [];
    const rows = new Map<string, string>();
    const relay = createRelay({
      key: KEY,
      people: createPeople({ tables: createMemoryTables(schema) }),
      store: {
        ready: async () => true,
        get: async (pk: string, d: string) => rows.get(`${pk}/${d}`) ?? null,
        put: async (pk: string, d: string, j: string) => void rows.set(`${pk}/${d}`, j),
        del: async () => undefined,
        list: async () => [],
      },
      streams: {
        channelId: async () => null,
        liveChannelId: async () => "live-chan",
        publish: async (id: string, text: string) => void published.push(text),
        token: async () => ({}),
      },
    });
    expect((await put(relay, "state", "snap")).status).toBe(204);
    expect(published).toEqual([]);
    expect(rows.size).toBe(1);
  });
});
