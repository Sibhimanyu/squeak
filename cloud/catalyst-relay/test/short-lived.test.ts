/* eslint-disable @typescript-eslint/no-explicit-any -- the relay is untyped CommonJS and its req/res are test carriers */
// Short-lived state in Cache (short-lived.js, issue #840): the Mac's seenAt stamp lives in a Cache segment with a TTL, NoSQL is the
// fallback when Cache errors and the floor copy for a Mac gone longer than Cache keeps it. The cache is the in-memory double on a
// clock the test owns; nothing here touches Catalyst or the live machine.
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { createRelay } = require(`${fn}handler.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const { createMemoryCache } = require(`${fn}cache-memory.js`);
const { createCatalystCache } = require(`${fn}cache-catalyst.js`);
const { withShortLived } = require(`${fn}short-lived.js`);
const scoped = require(`${fn}scoped.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
// handler.js keeps its once-a-minute stamp throttle per Mac id at module level, so every world gets its own Mac.
let MAC = "";
let worlds = 0;
const MAC_KEY = "m".repeat(43);
const HOUR = 3_600_000;

function world(withCache: boolean) {
  MAC = "M".repeat(31) + String.fromCharCode(65 + worlds++);
  const t = { now: 10_000_000_000 };
  const rows = new Map<string, string>();
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const puts: string[] = [];
  const store = {
    ready: async () => true,
    get: async (pk: string, doc: string) => rows.get(k(pk, doc)) ?? null,
    put: async (pk: string, doc: string, json: string) => {
      puts.push(pk);
      rows.set(k(pk, doc), json);
    },
    del: async (pk: string, doc: string) => void rows.delete(k(pk, doc)),
    list: async (pk: string) =>
      [...rows]
        .filter(([key]) => key.startsWith(`${pk}\u0000`))
        .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json })),
  };
  const cache = createMemoryCache(() => t.now);
  const deps: any = {
    key: KEY,
    store,
    now: () => t.now,
    people: createPeople({ tables: createMemoryTables(schema) }),
    streams: { channelId: async () => "chan", publish: async () => undefined, token: async () => ({}) },
    ...(withCache ? { cache, seenFloor: new Map() } : {}),
  };
  const hashed = createHash("sha256").update(MAC_KEY).digest("base64url");
  rows.set(k("mac-keys", hashed), JSON.stringify({ userId: "u1", macId: MAC, createdAt: 1 }));
  rows.set(k("maclinks", MAC), JSON.stringify({ userId: "u1", email: "u1@example.com" }));
  rows.set(k("accounts/u1", MAC), JSON.stringify({ macId: MAC, name: "Pat's Mac", linkedAt: 1 }));
  return { t, rows, deps, cache, puts, k };
}

async function call(deps: unknown, method: string, url: string, headers: Record<string, string>, body?: unknown) {
  const req: any = new EventEmitter();
  req.method = method;
  req.url = `/server/squeak_relay${url}`;
  req.headers = headers;
  let status = 0;
  let text = "";
  const res: any = { writeHead: (s: number) => void (status = s), end: (x?: string) => void (text = x ?? "") };
  const done = createRelay(deps)(req, res);
  setImmediate(() => {
    if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
  await done;
  return { status, json: text ? JSON.parse(text) : undefined };
}

const account = () => ({
  "x-squeak-account": scoped.issueAppToken(KEY, "u1", "u1@example.com", Date.now(), 3_600_000).token,
});
const macs = async (deps: unknown) => (await call(deps, "GET", "/account/macs", account())).json.macs[0];
const asMac = (deps: unknown) =>
  call(deps, "GET", `/doc?path=channels/${MAC}/state/snapshot`, { "x-squeak-mac-key": MAC_KEY });

describe("the Mac's seenAt in Cache", () => {
  it("is written to Cache and not to NoSQL on every stamp, and /account/macs reads it back", async () => {
    const w = world(true);
    await asMac(w.deps);
    expect(await macs(w.deps)).toMatchObject({ seenAt: w.t.now, state: "online" });
    expect(await w.cache.get(`macseen:${MAC}`)).toBe(JSON.stringify({ at: w.t.now }));
    const first = w.puts.filter((p) => p === "macseen").length;
    expect(first).toBe(1); // the floor copy, once
    for (let i = 0; i < 5; i++) {
      w.t.now += 61_000;
      await asMac(w.deps);
    }
    expect(w.puts.filter((p) => p === "macseen").length).toBe(1); // five more stamps, no more NoSQL writes
    expect(w.cache.state.puts).toBe(6);
    expect(await macs(w.deps)).toMatchObject({ seenAt: w.t.now, state: "online" });
  });

  it("renews the floor copy in NoSQL at most every six hours", async () => {
    const w = world(true);
    await asMac(w.deps);
    w.t.now += 5 * HOUR;
    await asMac(w.deps);
    expect(w.puts.filter((p) => p === "macseen").length).toBe(1);
    w.t.now += 2 * HOUR;
    await asMac(w.deps);
    expect(w.puts.filter((p) => p === "macseen").length).toBe(2);
    expect(JSON.parse(w.rows.get(w.k("macseen", MAC))!).at).toBe(w.t.now);
  });

  it("keeps online, asleep and offline exactly as before (the same states with and without Cache)", async () => {
    for (const withCache of [false, true]) {
      const w = world(withCache);
      await asMac(w.deps);
      const stamped = w.t.now;
      for (const [age, state] of [
        [60_000, "online"],
        [30 * 60_000, "asleep"],
        [11 * HOUR, "asleep"],
        [13 * HOUR, "offline"],
        [47 * HOUR, "offline"],
        // past Cache's 48 h TTL: the NoSQL floor copy still says offline, with a seenAt
        [3 * 24 * HOUR, "offline"],
      ] as const) {
        w.t.now = stamped + age;
        expect(await macs(w.deps)).toMatchObject({ state, seenAt: stamped, lastSeenAt: stamped });
      }
    }
  });

  it("expires from Cache after its TTL (fake clock), leaving the NoSQL floor copy to answer", async () => {
    const w = world(true);
    await asMac(w.deps);
    const stamped = w.t.now;
    w.t.now = stamped + 47 * HOUR;
    expect(await w.cache.get(`macseen:${MAC}`)).not.toBeNull();
    w.t.now = stamped + 49 * HOUR;
    expect(await w.cache.get(`macseen:${MAC}`)).toBeNull();
    expect(await macs(w.deps)).toMatchObject({ state: "offline", seenAt: stamped });
  });

  it("falls back to NoSQL when Cache errors: stamping and reading both still work", async () => {
    const w = world(true);
    w.cache.state.failing = true;
    await asMac(w.deps);
    expect(JSON.parse(w.rows.get(w.k("macseen", MAC))!).at).toBe(w.t.now);
    expect(await macs(w.deps)).toMatchObject({ seenAt: w.t.now, state: "online" });
    // Cache comes back with nothing in it: a miss reads NoSQL, and the next stamp goes to Cache again.
    w.cache.state.failing = false;
    expect(await macs(w.deps)).toMatchObject({ seenAt: w.t.now });
    w.t.now += 61_000;
    await asMac(w.deps);
    expect(await macs(w.deps)).toMatchObject({ seenAt: w.t.now });
    expect(await w.cache.get(`macseen:${MAC}`)).toBe(JSON.stringify({ at: w.t.now }));
  });

  it("reads NoSQL when a cache read errors even though the value is in Cache", async () => {
    const w = world(true);
    await asMac(w.deps);
    w.cache.state.failing = true;
    expect(await macs(w.deps)).toMatchObject({ seenAt: w.t.now });
  });

  it("unlink drops the Cache entry and the NoSQL row", async () => {
    const w = world(true);
    await asMac(w.deps);
    const r = await call(w.deps, "POST", "/account/unlink", { "x-squeak-mac-key": MAC_KEY }, { macId: MAC });
    expect(r.status).toBeLessThan(300);
    expect(await w.cache.get(`macseen:${MAC}`)).toBeNull();
    expect(w.rows.has(w.k("macseen", MAC))).toBe(false);
  });
});

describe("withShortLived", () => {
  it("is the store itself without a cache and leaves other pks in NoSQL", async () => {
    const store: any = { get: async () => "x", put: async () => undefined, del: async () => undefined };
    expect(withShortLived(store, undefined)).toBe(store);
    const cache = createMemoryCache();
    const wrapped = withShortLived(store, cache);
    await wrapped.put("lastseen", "u1", "{}");
    expect(cache.state.puts).toBe(0);
  });
});

describe("the Catalyst Cache adapter", () => {
  it("treats a null value and a 404 as a miss, updates with the TTL when a put is refused, and ignores a 404 delete", async () => {
    const calls: unknown[][] = [];
    const segment = {
      getValue: async (key: string) => {
        if (key === "gone") throw Object.assign(new Error("nf"), { statusCode: 404 });
        return key === "deleted" ? null : "v";
      },
      put: async (...a: unknown[]) => {
        calls.push(["put", ...a]);
        throw new Error("exists");
      },
      update: async (...a: unknown[]) => void calls.push(["update", ...a]),
      delete: async () => {
        throw Object.assign(new Error("nf"), { statusCode: 404 });
      },
    };
    const cache = createCatalystCache(segment);
    expect(await cache.get("k")).toBe("v");
    expect(await cache.get("deleted")).toBeNull();
    expect(await cache.get("gone")).toBeNull();
    await cache.put("k", "{}", 48);
    expect(calls).toEqual([
      ["put", "k", "{}", 48],
      ["update", "k", "{}", 48],
    ]);
    await expect(cache.del("k")).resolves.toBeUndefined();
  });
});
