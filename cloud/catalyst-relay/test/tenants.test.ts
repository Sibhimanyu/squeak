import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { wrapCreateRelay } from "./transport";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const createRelay = wrapCreateRelay(require(`${fn}handler.js`).createRelay);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const schema = require(`${fn}people-schema.json`);
const { noticeTag } = require(`${fn}scoped.js`);
const crypto = require("node:crypto");

const KEY = "k".repeat(43);
const MAC_A = "A".repeat(30);
const MAC_B = "B".repeat(30);
const POND = "P".repeat(30);
type User = { userId: string; email: string; name: string } | null;
const U1: User = { userId: "u1", email: "pat@example.com", name: "Pat" };
const U2: User = { userId: "u2", email: "lee@example.com", name: "Lee" };

function setup(opts: { limits?: { requests: number; bytes: number }; hosted?: boolean } = {}) {
  const rows = new Map<string, string>();
  const published: Array<[string, string]> = [];
  const clock = { t: Date.UTC(2026, 10, 11, 12) };
  const state: { who: User } = { who: U1 };
  const deps: any = {
    key: KEY,
    people: createPeople({ tables: createMemoryTables(schema) }),
    now: () => clock.t,
    limits: opts.limits,
    hosted: opts.hosted,
    currentUser: async () => state.who,
    store: {
      ready: async () => true,
      get: async (pk: string, doc: string) => rows.get(`${pk}|${doc}`) ?? null,
      put: async (pk: string, doc: string, json: string) => void rows.set(`${pk}|${doc}`, json),
      del: async (pk: string, doc: string) => void rows.delete(`${pk}|${doc}`),
      list: async (pk: string) =>
        [...rows].filter(([k]) => k.startsWith(`${pk}|`)).map(([k, json]) => ({ doc: k.split("|")[1], json })),
    },
    streams: {
      channelId: async () => "shared",
      publish: async (id: string, text: string) => void published.push([id, text]),
      token: async (id: string, name: string) => ({ url: "u", key: `tok-${id}-${name}`, "wss-id": "w" }),
    },
  };
  return { deps, rows, published, clock, state };
}

async function call(deps: unknown, method: string, url: string, headers: Record<string, string> = {}, body?: unknown) {
  const req: any = new EventEmitter();
  req.method = method;
  req.url = `/server/squeak_relay${url}`;
  req.headers = headers;
  let status = 0;
  let text = "";
  const res: any = { writeHead: (s: number) => (status = s), end: (t?: string) => (text = t ?? "") };
  const done = createRelay(deps)(req, res);
  setImmediate(() => {
    if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
  await done;
  return { status, json: text ? JSON.parse(text) : undefined, text };
}

const provision = (f: ReturnType<typeof setup>, macId = MAC_A, name?: string) =>
  call(f.deps, "POST", "/account/macs/provision", { cookie: "x" }, { macId, ...(name ? { name } : {}) });
const mk = (key: string) => ({ "x-squeak-mac-key": key, "x-squeak-client": "mac/2.35.0" });
const doc = { box: "sealed", sig: "s", device: "d", at: 1 };
const put = (f: ReturnType<typeof setup>, key: string, ch: string, kind = "state", d = doc) =>
  call(f.deps, "PUT", `/doc?path=channels/${ch}/${kind}/d1`, mk(key), { doc: d });
const get = (f: ReturnType<typeof setup>, key: string, ch: string, kind = "state") =>
  call(f.deps, "GET", `/doc?path=channels/${ch}/${kind}/d1`, mk(key));

async function twoMacs(f = setup()) {
  f.state.who = U1;
  const a = (await provision(f, MAC_A)).json.key as string;
  f.state.who = U2;
  const b = (await provision(f, MAC_B)).json.key as string;
  return { f, a, b };
}

describe("provisioning a per-Mac key", () => {
  it("returns the key once and stores only its hash", async () => {
    const f = setup();
    const r = await provision(f, MAC_A, "Pat's Mac");
    expect(r.status).toBe(200);
    expect(r.json.macId).toBe(MAC_A);
    expect(r.json.key).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(r.json.header).toBe("x-squeak-mac-key");
    expect(r.json.rotated).toBe(false);
    const stored = JSON.stringify([...f.rows]);
    expect(stored).not.toContain(r.json.key);
    const hash = crypto.createHash("sha256").update(r.json.key).digest("base64url");
    expect(f.rows.has(`mac-keys|${hash}`)).toBe(true);
    // nothing returns the key again: a second provision is a new key
    const again = await provision(f, MAC_A);
    expect(again.json.rotated).toBe(true);
    expect(again.json.key).not.toBe(r.json.key);
    expect(JSON.stringify([...f.rows])).not.toContain(again.json.key);
  });

  it("refuses a macId owned by another account, even after revocation of its key", async () => {
    const { f } = await twoMacs();
    f.state.who = U2;
    expect((await provision(f, MAC_A)).status).toBe(403);
    f.state.who = U1;
    expect((await call(f.deps, "DELETE", `/account/macs/${MAC_A}`, { cookie: "x" })).status).toBe(204);
    f.state.who = U2;
    expect((await provision(f, MAC_A)).status).toBe(403); // the channel claim stays with the first account
  });

  it("DELETE revokes (owner only) and the key then gets 401", async () => {
    const { f, a } = await twoMacs();
    f.state.who = U2;
    expect((await call(f.deps, "DELETE", `/account/macs/${MAC_A}`, { cookie: "x" })).status).toBe(403);
    f.state.who = null;
    expect((await call(f.deps, "DELETE", `/account/macs/${MAC_A}`, {})).status).toBe(401);
    f.state.who = U1;
    expect((await get(f, a, MAC_A)).status).toBe(404);
    expect((await call(f.deps, "DELETE", `/account/macs/${MAC_A}`, { cookie: "x" })).status).toBe(204);
    expect((await get(f, a, MAC_A)).status).toBe(401);
    expect((await call(f.deps, "DELETE", `/account/macs/${MAC_A}`, { cookie: "x" })).status).toBe(404);
    // a freed slot: the account can provision again
    expect((await provision(f, MAC_A)).status).toBe(200);
  });
});

describe("tenant isolation", () => {
  it("a Mac key works in its own channel", async () => {
    const { f, a } = await twoMacs();
    expect((await put(f, a, MAC_A)).status).toBe(204);
    const r = await get(f, a, MAC_A);
    expect(r.status).toBe(200);
    expect(r.json.doc.box).toBe("sealed");
    expect((await call(f.deps, "GET", `/list?prefix=channels/${MAC_A}/state`, mk(a))).json.items).toHaveLength(1);
  });

  it("Mac A cannot read, write, delete, list, or stream Mac B's channel", async () => {
    const { f, a, b } = await twoMacs(setup({ hosted: true }));
    expect((await put(f, b, MAC_B)).status).toBe(204);
    expect((await get(f, a, MAC_B)).status).toBe(403);
    expect((await put(f, a, MAC_B)).status).toBe(403);
    expect((await call(f.deps, "DELETE", `/doc?path=channels/${MAC_B}/state/d1`, mk(a))).status).toBe(403);
    expect((await call(f.deps, "GET", `/list?prefix=channels/${MAC_B}/state`, mk(a))).status).toBe(403);
    expect(f.rows.get(`channels/${MAC_B}/state|d1`)).toContain("sealed");
    // streams: a Mac key gets the shared stream, whose hosted notices are opaque
    const ta = (await call(f.deps, "POST", "/token", mk(a), { name: "n" })).json;
    const tb = (await call(f.deps, "POST", "/token", mk(b), { name: "n" })).json;
    expect(ta.key).toBe("tok-shared-n");
    expect(tb.key).toBe("tok-shared-n");
    // pond tokens and revocations only for its own ponds
    expect((await call(f.deps, "POST", "/pond-token", mk(a), { pondId: MAC_B, memberId: "m1" })).status).toBe(403);
    expect((await call(f.deps, "POST", "/pond-revoke", mk(a), { pondId: MAC_B, memberId: "m1" })).status).toBe(403);
    // account routes only for itself
    expect((await call(f.deps, "POST", "/account/unlink", mk(a), { macId: MAC_B })).status).toBe(403);
    expect((await call(f.deps, "GET", "/account/avatar?userId=u2", mk(a))).status).toBe(403);
    expect((await call(f.deps, "GET", "/account/avatar?userId=u1", mk(a))).status).toBe(404);
  });

  it("a Mac claims its pond channels first-come, another Mac cannot take them, the count is capped", async () => {
    const { f, a, b } = await twoMacs();
    expect((await put(f, a, POND, "pond")).status).toBe(204);
    expect((await get(f, b, POND, "pond")).status).toBe(403);
    expect((await put(f, b, POND, "pond")).status).toBe(403);
    expect((await call(f.deps, "POST", "/pond-token", mk(a), { pondId: POND, memberId: "m1" })).status).toBe(200);
    for (let i = 0; i < 62; i++) expect((await put(f, a, `C${i}`.padEnd(24, "c"))).status).toBe(204);
    expect((await put(f, a, "D".repeat(24))).status).toBe(403);
  });

  it("a Mac key cannot link another Mac's id or another account's ticket", async () => {
    const { f, a } = await twoMacs();
    f.state.who = U2;
    const t2 = (await call(f.deps, "POST", "/account/link-ticket", {})).json.ticket;
    f.state.who = U1;
    const t1 = (await call(f.deps, "POST", "/account/link-ticket", {})).json.ticket;
    expect((await call(f.deps, "POST", "/account/link", mk(a), { ticket: t2, macId: MAC_A, name: "x" })).status).toBe(
      403,
    );
    expect((await call(f.deps, "POST", "/account/link", mk(a), { ticket: t1, macId: MAC_B, name: "x" })).status).toBe(
      403,
    );
    expect((await call(f.deps, "POST", "/account/link", mk(a), { ticket: t1, macId: MAC_A, name: "x" })).status).toBe(
      200,
    );
  });

  it("hosted publishes only the opaque tag; self-hosted is unchanged", async () => {
    for (const hosted of [true, false]) {
      const { f, a } = await twoMacs(setup({ hosted }));
      await put(f, a, MAC_A);
      expect(f.published).toEqual([
        ["shared", JSON.stringify(hosted ? { t: noticeTag(MAC_A) } : { p: `channels/${MAC_A}/state` })],
      ]);
      if (hosted) expect(f.published[0]![1]).not.toContain(MAC_A);
    }
  });

  it("pins the tag vector (the same one is in the daemon's tests)", () => {
    expect(noticeTag("A".repeat(30))).toBe("uhjd2c2uhsob5iRwl6Scxr");
    expect(noticeTag(MAC_A)).not.toBe(noticeTag(MAC_B));
  });
});

describe("phones (pairing credentials) stay working and confined", () => {
  // A paired phone holds the Mac's grant: the Mac's own key as `ck` (a hosted Mac) or a pond token (a web guest).
  it("a phone using its Mac's key reaches that Mac's channel and nothing else", async () => {
    const { f, a, b } = await twoMacs();
    expect((await put(f, a, MAC_A, "commands")).status).toBe(204);
    expect((await put(f, b, MAC_B, "state")).status).toBe(204);
    expect((await get(f, a, MAC_B)).status).toBe(403);
  });
});

describe("per-account daily limits", () => {
  it("429 quota past the day's requests, shared by an account's Macs, and it resets next day", async () => {
    const f = setup({ limits: { requests: 5, bytes: 1_000_000 } });
    const a = (await provision(f, MAC_A)).json.key;
    const a2 = (await provision(f, MAC_B)).json.key; // same account U1
    let ok = 0;
    for (let i = 0; i < 3; i++) if ((await get(f, i % 2 ? a : a2, i % 2 ? MAC_A : MAC_B)).status !== 429) ok++;
    expect(ok).toBe(3);
    expect((await get(f, a, MAC_A)).status).not.toBe(429);
    expect((await get(f, a2, MAC_B)).status).not.toBe(429);
    const over = await get(f, a, MAC_A);
    expect(over.status).toBe(429);
    expect(over.json).toEqual({ error: "quota" });
    expect((await get(f, a2, MAC_B)).status).toBe(429);
    // the operator and other accounts are not limited by it
    expect((await call(f.deps, "GET", `/doc?path=channels/${MAC_A}/state/d1`, { "x-squeak-relay": KEY })).status).toBe(
      404,
    );
    f.clock.t += 24 * 3600_000;
    expect((await get(f, a, MAC_A)).status).not.toBe(429);
  });
});

describe("per-Mac Cliq ingest tokens", () => {
  const TOKEN = "t".repeat(43);
  const OTHER = "o".repeat(43);
  const RELAY = "R".repeat(43);
  const reg = (f: ReturnType<typeof setup>, key: string | null, body: unknown, extra: Record<string, string> = {}) =>
    call(f.deps, "POST", "/account/macs/cliq-token", { ...(key ? mk(key) : {}), ...extra }, body);
  const cliq = (
    f: ReturnType<typeof setup>,
    token: string,
    channel = RELAY,
    d: unknown = { box: "{}", sig: "s", at: 1 },
  ) =>
    call(f.deps, "PUT", `/doc?path=channels/${channel}/cliq/${"f".repeat(64)}`, { "x-squeak-cliq": token }, { doc: d });

  it("registers with the Mac's own key only, storing a hash and never the token", async () => {
    const { f, a } = await twoMacs();
    expect((await reg(f, null, { channel: RELAY, token: TOKEN })).status).toBe(401);
    expect((await reg(f, null, { channel: RELAY, token: TOKEN }, { cookie: "x" })).status).toBe(401);
    expect((await reg(f, null, { channel: RELAY, token: TOKEN }, { "x-squeak-relay": KEY })).status).toBe(401);
    expect((await reg(f, "z".repeat(43), { channel: RELAY, token: TOKEN })).status).toBe(401);
    expect((await call(f.deps, "GET", "/account/macs/cliq-token", mk(a))).status).toBe(405);
    expect((await reg(f, a, { channel: RELAY, token: "short" })).status).toBe(400);
    expect((await reg(f, a, { channel: "no", token: TOKEN })).status).toBe(400);
    expect((await reg(f, a, { channel: RELAY, token: TOKEN, extra: 1 })).status).toBe(400);
    const ok = await reg(f, a, { channel: RELAY, token: TOKEN });
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ ok: true });
    const stored = f.rows.get(`cliq-tokens|${RELAY}`)!;
    expect(stored).not.toContain(TOKEN);
    expect(JSON.parse(stored)).toMatchObject({ macId: MAC_A, userId: "u1" });
  });

  it("accepts a post with the channel's token, rejects a wrong token, another channel and other kinds", async () => {
    const { f, a, b } = await twoMacs();
    await reg(f, a, { channel: RELAY, token: TOKEN });
    const ok = await cliq(f, TOKEN);
    expect(ok.status).toBe(200);
    expect(ok.json).toEqual({ ok: true });
    expect(f.rows.has(`channels/${RELAY}/cliq|${"f".repeat(64)}`)).toBe(true);
    expect((await cliq(f, OTHER)).status).toBe(401);
    expect((await cliq(f, TOKEN, "Z".repeat(43))).status).toBe(401); // its token is bound to its channel
    expect((await cliq(f, "")).status).toBe(401);
    const state = await call(
      f.deps,
      "PUT",
      `/doc?path=channels/${RELAY}/state/d1`,
      { "x-squeak-cliq": TOKEN },
      { doc },
    );
    expect(state.status).toBe(401);
    expect((await call(f.deps, "GET", `/doc?path=channels/${RELAY}/cliq/d`, { "x-squeak-cliq": TOKEN })).status).toBe(
      401,
    );
    // another Mac cannot take the channel over, nor register a token for it
    expect((await reg(f, b, { channel: RELAY, token: OTHER })).status).toBe(403);
    expect((await cliq(f, OTHER)).status).toBe(401);
    // re-registering replaces the old token
    await reg(f, a, { channel: RELAY, token: OTHER });
    expect((await cliq(f, TOKEN)).status).toBe(401);
    expect((await cliq(f, OTHER)).status).toBe(200);
  });

  it("keeps the old shared CLIQ_KEY working during migration, and refuses it when unset", async () => {
    const { f } = await twoMacs();
    f.deps.cliqKey = "s".repeat(43);
    expect((await cliq(f, "s".repeat(43))).status).toBe(200);
    expect((await cliq(f, "x".repeat(43))).status).toBe(401);
    f.deps.cliqKey = undefined;
    expect((await cliq(f, "s".repeat(43))).status).toBe(401);
  });
});

describe("history in the cloud (kind hist)", () => {
  const TOKEN = "h".repeat(43);
  const OTHER = "g".repeat(43);
  const reg = (f: ReturnType<typeof setup>, key: string | null, body: unknown) =>
    call(f.deps, "POST", "/account/macs/hist-token", key ? mk(key) : {}, body);
  const hput = (f: ReturnType<typeof setup>, key: string, token: string | null, name: string, box = "sealed") =>
    call(
      f.deps,
      "PUT",
      `/doc?path=channels/${MAC_A}/hist/${name}`,
      { ...mk(key), ...(token ? { "x-squeak-hist": token } : {}) },
      { doc: { box } },
    );
  const hdel = (f: ReturnType<typeof setup>, key: string, token: string | null, name: string) =>
    call(f.deps, "DELETE", `/doc?path=channels/${MAC_A}/hist/${name}`, {
      ...mk(key),
      ...(token ? { "x-squeak-hist": token } : {}),
    });

  it("registers with the Mac's own key and lets that Mac rotate a lost token", async () => {
    const { f, a, b } = await twoMacs();
    expect((await reg(f, null, { channel: MAC_A, token: TOKEN })).status).toBe(401);
    expect((await reg(f, a, { channel: MAC_A, token: "short" })).status).toBe(400);
    expect((await reg(f, a, { channel: MAC_A, token: TOKEN, extra: 1 })).status).toBe(400);
    expect((await reg(f, b, { channel: MAC_A, token: TOKEN })).status).toBe(403); // not that Mac's channel
    expect((await reg(f, a, { channel: MAC_A, token: TOKEN })).status).toBe(200);
    expect(f.rows.get(`hist-tokens|${MAC_A}`)).not.toContain(TOKEN);
    // a Mac that lost its token re-registers with its own key, with or without `previous`; the old token stops working
    expect((await reg(f, a, { channel: MAC_A, token: OTHER })).status).toBe(200);
    expect((await reg(f, a, { channel: MAC_A, token: TOKEN, previous: "x".repeat(43) })).status).toBe(200);
    expect((await reg(f, a, { channel: MAC_A, token: OTHER })).status).toBe(200);
    expect((await hput(f, a, TOKEN, "idx")).status).toBe(403);
    expect((await hput(f, a, OTHER, "idx")).status).toBe(204);
  });

  it("lets only the token's holder write or delete; the key alone reads, and /list is closed", async () => {
    const { f, a, b } = await twoMacs();
    await reg(f, a, { channel: MAC_A, token: TOKEN });
    expect((await hput(f, a, null, "idx")).status).toBe(403);
    expect((await hput(f, a, OTHER, "idx")).status).toBe(403);
    expect((await hput(f, a, TOKEN, "idx", "one")).status).toBe(204);
    const read = await call(f.deps, "GET", `/doc?path=channels/${MAC_A}/hist/idx`, mk(a));
    expect(read.status).toBe(200);
    expect(read.json.doc.box).toBe("one");
    expect((await hdel(f, a, null, "idx")).status).toBe(403);
    expect((await call(f.deps, "GET", `/list?prefix=channels/${MAC_A}/hist`, mk(a))).status).toBe(403);
    expect((await hdel(f, a, TOKEN, "idx")).status).toBe(204);
    expect(f.rows.has(`channels/${MAC_A}/hist|idx`)).toBe(false);
    // another account's Mac cannot even read the channel
    expect((await call(f.deps, "GET", `/doc?path=channels/${MAC_A}/hist/idx`, mk(b))).status).toBe(403);
  });
});
