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

describe("idempotent device ask to join a Pond", () => {
  it("a repeat with the same key returns the first answer, token included", async () => {
    const { deps, rows } = world();
    await deps.store.put(`acctponds/u-aarav`, POND, JSON.stringify({ v: 1, ownerKey: "o" }));
    const ask = () =>
      call(deps, "POST", "/account/pond-devices", as("u-aarav", { "idempotency-key": "device-key-001" }), {
        pondId: POND,
        publicKey: PUB,
        client: "web",
      });
    const first = await ask();
    expect(first.status).toBe(200);
    expect(await ask()).toEqual(first);
    expect([...rows.keys()].filter((r) => r.startsWith(`${IDEMPOTENCY_PK}\u0000`))).toHaveLength(1);
  });
});
