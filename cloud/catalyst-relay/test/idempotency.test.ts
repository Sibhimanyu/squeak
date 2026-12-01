// Idempotent creating requests (21.6c): an unsealed creating route that carries a key (Idempotency-Key header or body `key`)
// answers a repeat with the first response for 24 h and creates, queues and mails nothing again. A different key, a different
// account, no key, a refusal and an entry past 24 h all run afresh. Sealed documents are not touched (no key to read).
import { createRequire } from "node:module";
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { createRelay } = require(`${fn}handler.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const { IDEMPOTENCY_PK } = require(`${fn}relay-keys.js`);
const scoped = require(`${fn}scoped.js`);
const schema = require(`${fn}people-schema.json`);

const KEY = "k".repeat(43);
const POND = "P".repeat(32);
const DAY = 24 * 60 * 60 * 1000;
const PUB = Buffer.from("device-a-public-key").toString("base64url");

function world() {
  const rows = new Map<string, string>();
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const store = {
    ready: async () => true,
    get: async (pk: string, doc: string) => rows.get(k(pk, doc)) ?? null,
    put: async (pk: string, doc: string, json: string) => void rows.set(k(pk, doc), json),
    del: async (pk: string, doc: string) => void rows.delete(k(pk, doc)),
    range: async (pk: string, after: string | null, limit: number) =>
      [...rows]
        .filter(([key]) => key.startsWith(`${pk}\u0000`))
        .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json }))
        .filter((r) => !after || r.doc > after)
        .sort((a, b) => (a.doc < b.doc ? -1 : 1))
        .slice(0, limit),
    list: async (pk: string) =>
      [...rows]
        .filter(([key]) => key.startsWith(`${pk}\u0000`))
        .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json })),
  };
  const clock = { t: Date.now() };
  const people = createPeople({ tables: createMemoryTables(schema), now: () => clock.t });
  const sent: Array<{ to: string }> = [];
  const deps = {
    key: KEY,
    store,
    people,
    now: () => clock.t,
    mailRetryMs: 0,
    streams: { channelId: async () => "chan", publish: async () => undefined, token: async () => ({}) },
    mail: { send: async (m: { to: string }) => void sent.push(m) },
  };
  return { rows, deps, people, sent, clock };
}

async function call(deps: unknown, method: string, url: string, headers: Record<string, string>, body?: unknown) {
  const req: any = new EventEmitter();
  req.method = method;
  req.url = `/server/squeak_relay${url}`;
  req.headers = headers;
  let status = 0;
  let text = "";
  const res: any = { writeHead: (s: number) => void (status = s), end: (t?: string) => void (text = t ?? "") };
  const done = createRelay(deps)(req, res);
  setImmediate(() => {
    if (body !== undefined) req.emit("data", Buffer.from(JSON.stringify(body)));
    req.emit("end");
  });
  await done;
  return { status, json: text ? JSON.parse(text) : undefined };
}

const as = (userId: string, extra: Record<string, string> = {}) => ({
  "x-squeak-account": scoped.issueAppToken(KEY, userId, `${userId}@example.com`, Date.now(), 3_600_000 * 72).token,
  ...extra,
});
const invite = (deps: unknown, from: string, emails: string[], key?: string) =>
  call(deps, "POST", `/ponds/${POND}/invites`, as(from, key ? { "idempotency-key": key } : {}), {
    emails,
    role: "member",
    pondName: "greenroom",
  });
const count = async (people: any, pondId = POND) => (await people.listForPond({ userId: "sibhi" }, pondId)).length;

describe("idempotent invite create", () => {
  it("a repeat with the same key returns the first response and creates one invite and one email", async () => {
    const { deps, people, sent } = world();
    const first = await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    const again = await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    expect(first.status).toBe(200);
    expect(again).toEqual(first);
    expect(await count(people)).toBe(1);
    expect(sent).toHaveLength(1);
  });

  it("a key in the body works the same as the header", async () => {
    const { deps, people } = world();
    const post = () =>
      call(deps, "POST", `/ponds/${POND}/invites`, as("sibhi"), {
        emails: ["asha@example.com"],
        role: "member",
        pondName: "greenroom",
        key: "body-key-0001",
      });
    const first = await post();
    expect(await post()).toEqual(first);
    expect(await count(people)).toBe(1);
  });

  it("a different key creates another invite", async () => {
    const { deps, people } = world();
    await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    await invite(deps, "sibhi", ["bea@example.com"], "invite-key-0002");
    expect(await count(people)).toBe(2);
  });

  it("the key is the caller's own: another account with the same key is not answered from it", async () => {
    const { deps } = world();
    await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    expect((await invite(deps, "eve", ["x@example.com"], "invite-key-0001")).status).toBe(403);
  });

  it("an entry past 24 h is not replayed", async () => {
    const { deps, people, clock } = world();
    const first = await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    clock.t += DAY + 1000;
    const later = await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    expect(later.json).not.toEqual(first.json);
    expect(later.json.results[0].status).toBe("already-invited");
    expect(await count(people)).toBe(1);
  });

  it("no key, or an invalid one, is not deduped; a refusal is not kept", async () => {
    const { deps, rows } = world();
    const a = await invite(deps, "sibhi", ["asha@example.com"]);
    const b = await invite(deps, "sibhi", ["asha@example.com"], "short");
    expect(a.json.results[0].status).toBe("invited");
    expect(b.json.results[0].status).toBe("already-invited");
    const refused = await invite(deps, "eve", ["x@example.com"], "invite-key-0009");
    expect(refused.status).toBe(403);
    expect([...rows.keys()].filter((r) => r.startsWith(`${IDEMPOTENCY_PK}\u0000`))).toHaveLength(0);
  });
});

const idemRows = (rows: Map<string, string>) => [...rows].filter(([r]) => r.startsWith(`${IDEMPOTENCY_PK}\u0000`));
const stale = (rows: Map<string, string>, n: number, at: number, tag = "s") => {
  for (let i = 0; i < n; i++)
    rows.set(
      `${IDEMPOTENCY_PK}\u0000${tag}${String(i).padStart(3, "0")}`,
      JSON.stringify({ at, status: 200, body: {} }),
    );
};

describe("idempotent device ask to join a Pond", () => {
  const setup = async () => {
    const w = world();
    await w.deps.store.put(`acctponds/u-aarav`, POND, JSON.stringify({ v: 1, ownerKey: "o" }));
    const ask = () =>
      call(w.deps, "POST", "/account/pond-devices", as("u-aarav", { "idempotency-key": "device-key-001" }), {
        pondId: POND,
        publicKey: PUB,
        client: "web",
      });
    return { ...w, ask };
  };

  it("keeps no token at rest, and a repeat issues a fresh valid join token for the one device", async () => {
    const { rows, clock, ask } = await setup();
    const first = await ask();
    expect(first.status).toBe(200);
    const kept = idemRows(rows);
    expect(kept).toHaveLength(1);
    expect(kept[0]![1]).not.toContain(first.json.token);
    expect(kept[0]![1]).not.toContain("token");
    clock.t += 5000;
    const again = await ask();
    expect(again.status).toBe(200);
    expect(again.json.reqId).toBe(first.json.reqId);
    expect(again.json.token).not.toBe(first.json.token);
    expect(scoped.verify(KEY, again.json.token, Date.now() + 5000)).toBeTruthy();
    expect([...rows.keys()].filter((r) => r.startsWith(`channels/${POND}/devreqs`))).toHaveLength(1);
  });

  it("a repeat after the device was removed is refused, not re-issued", async () => {
    const { deps, ask } = await setup();
    const first = await ask();
    await deps.store.put(`revoked/${POND}`, first.json.reqId, "1");
    expect((await ask()).status).toBe(403);
  });
});

describe("idempotency rows expire for real", () => {
  it("a read of an expired row deletes it", async () => {
    const { deps, rows, clock } = world();
    await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    expect(idemRows(rows)).toHaveLength(1);
    const [row] = idemRows(rows);
    clock.t += DAY + 1000;
    // Another route's replay would only read; here the same key runs afresh and the old row is gone before the new write.
    const deleted: string[] = [];
    const del = deps.store.del;
    deps.store.del = async (pk: string, doc: string) => (deleted.push(`${pk}\u0000${doc}`), del(pk, doc));
    await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    expect(deleted).toContain(row![0]);
  });

  it("a write deletes up to 5 expired rows and leaves live ones", async () => {
    const { deps, rows, clock } = world();
    stale(rows, 12, clock.t - DAY - 1000);
    stale(rows, 3, clock.t - 1000, "live");
    await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    expect(idemRows(rows).filter(([r]) => r.includes("\u0000s"))).toHaveLength(7);
    expect(idemRows(rows).filter(([r]) => r.includes("\u0000live"))).toHaveLength(3);
    await invite(deps, "sibhi", ["bea@example.com"], "invite-key-0002");
    expect(idemRows(rows).filter(([r]) => r.includes("\u0000s"))).toHaveLength(2);
  });

  it("the sweep reads a bounded number of rows", async () => {
    const { deps, rows, clock } = world();
    stale(rows, 100, clock.t - DAY - 1000);
    const asked: number[] = [];
    const range = deps.store.range;
    deps.store.range = async (pk: string, after: string | null, limit: number) => (
      asked.push(limit),
      range(pk, after, limit)
    );
    await invite(deps, "sibhi", ["asha@example.com"], "invite-key-0001");
    expect(asked.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(20);
    expect(idemRows(rows).filter(([r]) => r.includes("\u0000s"))).toHaveLength(95);
  });
});
