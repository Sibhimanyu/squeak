/* eslint-disable @typescript-eslint/no-explicit-any -- the relay is untyped CommonJS and its req/res are test carriers */
// Spec 19, slice 19.3: a person's private `readUpTo` marker and the short-lived presence and typing signals.
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { createRelay } = require(`${fn}handler.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const { createMemoryBucket } = require(`${fn}blob-memory.js`);
const { createLiveNotices, withRemovalNotice } = require(`${fn}live-notice.js`);
const scoped = require(`${fn}scoped.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const POND = "P".repeat(32);
const KEY_PHONE = Buffer.from("asha-phone-public-key").toString("base64url");
const KEY_MAC = Buffer.from("asha-mac-public-key").toString("base64url");

function world() {
  const rows = new Map<string, string>();
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const inPk = (pk: string) =>
    [...rows]
      .filter(([key]) => key.startsWith(`${pk}\u0000`))
      .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json }))
      .sort((a, b) => (a.doc < b.doc ? -1 : 1));
  const store = {
    ready: async () => true,
    get: async (pk: string, doc: string) => rows.get(k(pk, doc)) ?? null,
    put: async (pk: string, doc: string, json: string) => void rows.set(k(pk, doc), json),
    del: async (pk: string, doc: string) => void rows.delete(k(pk, doc)),
    list: async (pk: string) => inPk(pk),
    claim: async (pk: string, doc: string, json: string) => {
      if (rows.has(k(pk, doc))) return false;
      rows.set(k(pk, doc), json);
      return true;
    },
    range: async (pk: string, after: string | null, limit: number) =>
      inPk(pk)
        .filter((r) => after === null || r.doc > after)
        .slice(0, limit),
  };
  const published: string[] = [];
  const live: string[] = [];
  const streams = {
    channelId: async () => "chan",
    liveChannelId: async () => "live",
    publish: async (id: string, text: string) => void (id === "live" ? live : published).push(text),
    token: async () => ({}),
  };
  const people = withRemovalNotice(createPeople({ tables: createMemoryTables(schema) }), createLiveNotices(streams));
  const deps = { key: KEY, store, people, streams, blobs: createMemoryBucket() };
  return { rows, deps, people, live };
}

async function call(deps: unknown, method: string, url: string, headers: Record<string, string>, body?: unknown) {
  const req: any = new EventEmitter();
  req.method = method;
  req.url = `/server/squeak_relay${url}`;
  req.headers = headers;
  let status = 0;
  let text = "";
  const res: any = {
    writeHead: (s: number) => void (status = s),
    end: (t?: string) => void (text = t ?? ""),
  };
  const done = createRelay(deps)(req, res);
  setImmediate(() => {
    if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
  await done;
  let json: any;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status, json };
}

const as = (userId: string) => ({
  "x-squeak-account": scoped.issueAppToken(KEY, userId, `${userId}@example.com`, Date.now(), 3_600_000).token,
});

const live = new URL("../live/", import.meta.url).pathname;
const { createHub, HERE_TTL_MS, TYPING_TTL_MS } = require(`${live}hub.js`);
const { createMemoryBus } = require(`${live}fanout.js`);

async function room() {
  const w = world();
  await w.people.upsertAccount({ userId: "u-sam", email: "sam@example.com", name: "Sam" });
  await w.people.upsertAccount({ userId: "u-asha", email: "u-asha@example.com", name: "Asha" });
  await w.people.createPond({ pondId: POND, ownerUserId: "u-sam", name: "Greenroom" });
  await w.people.addMember({ pondId: POND, userId: "u-asha", role: "member" });
  return w;
}
const read = `/ponds/${POND}/read`;

describe("readUpTo is private and monotonic", () => {
  it("A sets it, B cannot read it, and A's value never moves backwards", async () => {
    const { deps, rows } = await room();
    expect((await call(deps, "GET", read, as("u-asha"))).json).toEqual({ readUpTo: null, notifiedUpTo: null });
    expect((await call(deps, "PUT", read, as("u-asha"), { readUpTo: 12 })).json).toEqual({ readUpTo: 12 });
    expect((await call(deps, "GET", read, as("u-asha"))).json).toEqual({ readUpTo: 12, notifiedUpTo: null });
    // the other member has their own marker, not Asha's
    expect((await call(deps, "GET", read, as("u-sam"))).json).toEqual({ readUpTo: null, notifiedUpTo: null });
    expect((await call(deps, "PUT", read, as("u-sam"), { readUpTo: 3 })).json).toEqual({ readUpTo: 3 });
    expect((await call(deps, "GET", read, as("u-asha"))).json).toEqual({ readUpTo: 12, notifiedUpTo: null });
    // never backwards: an older value answers the one held
    expect((await call(deps, "PUT", read, as("u-asha"), { readUpTo: 5 })).json).toEqual({ readUpTo: 12 });
    expect((await call(deps, "PUT", read, as("u-asha"), { readUpTo: 12 })).json).toEqual({ readUpTo: 12 });
    expect((await call(deps, "PUT", read, as("u-asha"), { readUpTo: 20 })).json).toEqual({ readUpTo: 20 });
    expect((await call(deps, "GET", read, as("u-asha"))).json).toEqual({ readUpTo: 20, notifiedUpTo: null });
    // it is nowhere in the shared feed, the documents or the lists
    const feed = await call(deps, "GET", `/changes?pond=${POND}&since=0`, as("u-sam"));
    expect(JSON.stringify(feed.json)).not.toContain("readUpTo");
    const list = await call(deps, "GET", `/list?path=${encodeURIComponent(`channels/${POND}/room`)}`, {
      "x-squeak-relay": KEY,
    });
    expect(JSON.stringify(list.json ?? {})).not.toContain("readUpTo");
    expect([...rows.keys()].filter((k) => k.includes("readupto")).length).toBe(2);
  });

  it("notifiedUpTo (19.11) is private, monotonic and independent of readUpTo", async () => {
    const { deps, rows } = await room();
    const notified = `/ponds/${POND}/notified`;
    expect((await call(deps, "PUT", notified, as("u-asha"), { notifiedUpTo: 7 })).json).toEqual({ notifiedUpTo: 7 });
    expect((await call(deps, "GET", read, as("u-asha"))).json).toEqual({ readUpTo: null, notifiedUpTo: 7 });
    expect((await call(deps, "GET", read, as("u-sam"))).json).toEqual({ readUpTo: null, notifiedUpTo: null });
    expect((await call(deps, "PUT", notified, as("u-asha"), { notifiedUpTo: 3 })).json).toEqual({ notifiedUpTo: 7 });
    expect((await call(deps, "PUT", notified, as("u-asha"), { notifiedUpTo: 9 })).json).toEqual({ notifiedUpTo: 9 });
    // the old-style PUT still works and leaves the other marker alone
    expect((await call(deps, "PUT", read, as("u-asha"), { readUpTo: 4 })).json).toEqual({ readUpTo: 4 });
    expect((await call(deps, "GET", read, as("u-asha"))).json).toEqual({ readUpTo: 4, notifiedUpTo: 9 });
    const feed = await call(deps, "GET", `/changes?pond=${POND}&since=0`, as("u-sam"));
    expect(JSON.stringify(feed.json)).not.toContain("notifiedUpTo");
    expect([...rows.keys()].filter((k) => k.includes("notifiedupto")).length).toBe(1);
    expect((await call(deps, "PUT", notified, as("u-stranger"), { notifiedUpTo: 1 })).status).toBe(403);
    expect((await call(deps, "PUT", notified, {}, { notifiedUpTo: 1 })).status).toBe(401);
    expect((await call(deps, "GET", notified, as("u-asha"))).status).toBe(405);
    for (const bad of [
      { notifiedUpTo: -1 },
      { notifiedUpTo: 1.5 },
      { notifiedUpTo: "3" },
      {},
      { notifiedUpTo: 1, readUpTo: 2 },
    ])
      expect((await call(deps, "PUT", notified, as("u-asha"), bad)).status).toBe(400);
  });

  it("refuses a stranger, no sign-in, a pond token, and bad values", async () => {
    const { deps } = await room();
    expect((await call(deps, "GET", read, as("u-stranger"))).status).toBe(403);
    expect((await call(deps, "PUT", read, as("u-stranger"), { readUpTo: 1 })).status).toBe(403);
    expect((await call(deps, "GET", read, {})).status).toBe(401);
    expect((await call(deps, "GET", read, { "x-squeak-pond-token": "x" })).status).toBe(401);
    for (const bad of [{ readUpTo: -1 }, { readUpTo: 1.5 }, { readUpTo: "3" }, {}, { readUpTo: 1, notifiedUpTo: 2 }])
      expect((await call(deps, "PUT", read, as("u-asha"), bad)).status).toBe(400);
    expect((await call(deps, "POST", read, as("u-asha"), {})).status).toBe(405);
  });
});

describe("presence and typing signals", () => {
  const device = (hub: any, userId: string, ponds: string[]) => {
    const events: Array<{ event: string | null; data: any }> = [];
    const ready = hub.open({
      userId,
      deviceId: `dev-${userId}`,
      ponds,
      send: (event: string | null, data: unknown) => events.push({ event, data }),
      end: () => undefined,
    });
    return { ready, events };
  };
  const flush = async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  };

  it("typing and here reach the other member's live channel, not a non-member's, and expire", async () => {
    const inPond = new Set([`${POND}:ann`, `${POND}:bob`]);
    const people = { isMember: async (p: string, u: string) => inPond.has(`${p}:${u}`) };
    let t = 1_000_000;
    const bus = createMemoryBus();
    const hub = createHub({ people, fanout: bus.instance(), now: () => t });
    hub.start();
    const ann = device(hub, "ann", [POND]);
    const bob = device(hub, "bob", [POND]);
    const eve = device(hub, "eve", [POND]); // not a member: refused at open
    await Promise.all([ann.ready, bob.ready, eve.ready]);

    expect(await hub.typing("ann", POND)).toBe(true);
    expect(await hub.here("ann", POND)).toBe(true);
    await flush();
    expect(bob.events.filter((e) => e.event === "typing").map((e) => e.data)).toEqual([{ pond: POND, user: "ann" }]);
    expect(bob.events.filter((e) => e.event === "here").map((e) => e.data)).toEqual([
      { pond: POND, user: "ann", ttlMs: HERE_TTL_MS },
    ]);
    expect(ann.events.filter((e) => e.event === "typing" || e.event === "here")).toEqual([]);
    expect(eve.events.filter((e) => e.event === "typing" || e.event === "here")).toEqual([]);

    // a non-member's signal is rejected and goes nowhere
    expect(await hub.typing("eve", POND)).toBe(false);
    expect(await hub.here("eve", POND)).toBe(false);
    await flush();
    expect(bob.events.filter((e) => e.data?.user === "eve")).toEqual([]);

    expect(hub.signalsOf(POND)).toMatchObject({ here: ["ann"], typing: ["ann"] });
    t += TYPING_TTL_MS + 1;
    expect(hub.signalsOf(POND)).toMatchObject({ here: ["ann"], typing: [] });
    t += HERE_TTL_MS;
    expect(hub.signalsOf(POND)).toMatchObject({ here: [], typing: [] });
    hub.sweep();
    expect(hub.signalsOf("other")).toMatchObject({ here: [], typing: [] });
    hub.stop();
  });
});
