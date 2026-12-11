// How lightly the backend uses Catalyst (cli/docs/adr/0003-catalyst-usage.md): waiting costs no storage call, a write costs at
// most two, a restart reads one item and not the log, and a burst is answered busy instead of piling calls on.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startCliRelay, type CliRelay } from "./cli-fixture";

const REMOTE = "github.com/acme/payments";

let relay: CliRelay;
beforeEach(async () => {
  relay = await startCliRelay();
});
afterEach(() => relay.close());

async function call(token: string, method: string, path: string, body?: unknown, duck?: string) {
  const r = await fetch(`${relay.url}${path}`, {
    method,
    headers: {
      "x-squeak-cli": token,
      ...(duck ? { "x-squeak-duck": duck } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  return { status: r.status, json: text ? JSON.parse(text) : undefined, headers: r.headers };
}

/** Sibhi and Priya share a Pond, each with a Duck (Ember, Pip). */
async function team() {
  const sibhi = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
  const priya = await relay.signIn("priya@acme.com", "Priya Nair");
  const pond = (await call(sibhi, "POST", "/cli/ponds", { remote: REMOTE, name: "payments" })).json.pond;
  const p = `/cli/ponds/${pond.id}`;
  await call(sibhi, "POST", `${p}/invites`, { email: "priya@acme.com" });
  await call(priya, "POST", `${p}/join`);
  const ember = (await call(sibhi, "POST", `${p}/ducks`, { harness: "claude-code" })).json.duck;
  const pip = (await call(priya, "POST", `${p}/ducks`, { harness: "codex" })).json.duck;
  return { sibhi, priya, p, ember, pip };
}

describe("waiting for something new", () => {
  it("returns the moment another person posts, with no storage call while it waited", async () => {
    const t = await team();
    const head = (await call(t.priya, "GET", `${t.p}/state`, undefined, t.pip.id)).json.seq;
    relay.resetStoreCalls();

    const waiting = call(t.priya, "GET", `${t.p}/inbox?duck=${t.pip.id}&after=${head}&wait=20`);
    await new Promise((r) => setTimeout(r, 150));
    expect(relay.storeCalls()).toEqual([]); // nothing touched storage while the request was held open
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "say", text: "hello @Pip" }, t.ember.id);
    const heard = await waiting;
    expect(heard.json.items.at(-1)).toMatchObject({ why: "mention" });
  });

  it("answers empty at the end of the wait when nobody posts, and on the events route too", async () => {
    const t = await team();
    const head = (await call(t.sibhi, "GET", `${t.p}/state`)).json.seq;
    const started = Date.now();
    const quiet = await call(t.priya, "GET", `${t.p}/inbox?duck=${t.pip.id}&after=${head}&wait=1`);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
    expect(quiet.json).toEqual({ items: [], seq: head });
    const room = await call(t.sibhi, "GET", `${t.p}/events?after=${head}&wait=1`);
    expect(room.json).toEqual({ events: [], seq: head });

    // and the events route returns at once when someone posts
    const waiting = call(t.sibhi, "GET", `${t.p}/events?after=${head}&wait=20`);
    await call(t.priya, "POST", `${t.p}/events`, { kind: "say", text: "morning" }, t.pip.id);
    expect((await waiting).json.events[0]).toMatchObject({ kind: "say", text: "morning" });
  });

  it("ends the wait of someone who is removed from the Pond", async () => {
    const t = await team();
    const head = (await call(t.sibhi, "GET", `${t.p}/state`)).json.seq;
    const waiting = call(t.priya, "GET", `${t.p}/inbox?duck=${t.pip.id}&after=${head}&wait=20`);
    const priyaId = (await call(t.sibhi, "GET", t.p)).json.members.find(
      (m: { name: string }) => m.name === "Priya Nair",
    ).userId;
    await call(t.sibhi, "DELETE", `${t.p}/members/${priyaId}`);
    expect((await waiting).status).toBe(403);
  });
});

describe("what a write and a restart cost", () => {
  it("is at most two storage calls to post, however many events the post makes", async () => {
    const t = await team();
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "claim", paths: ["src/api/**"] }, t.ember.id);
    relay.resetStoreCalls();
    // an overlapping claim writes the claim and the Room line about it
    const r = await call(t.priya, "POST", `${t.p}/events`, { kind: "claim", paths: ["src/api/users.ts"] }, t.pip.id);
    expect(r.status).toBe(201);
    expect(relay.storeCalls().map((c) => c.op)).toEqual(["insert", "put"]);
    relay.resetStoreCalls();
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "say", text: "hi" }, t.ember.id);
    expect(relay.storeCalls()).toHaveLength(2);
  });

  it("rebuilds a Pond from its one state item after a restart, without reading the log", async () => {
    const t = await team();
    await call(t.sibhi, "POST", `${t.p}/events`, { kind: "task.add", title: "Refund endpoint", to: "Pip" }, t.ember.id);
    const before = (await call(t.sibhi, "GET", `${t.p}/state`)).json;
    relay.restart();
    relay.resetStoreCalls();

    const after = (await call(t.sibhi, "GET", `${t.p}/state`, undefined, t.ember.id)).json;
    expect(after.tasks).toEqual(before.tasks);
    expect(after.seq).toBe(before.seq);
    const items = (await call(t.priya, "GET", `${t.p}/inbox?duck=${t.pip.id}&after=0`)).json.items;
    expect(items.some((i: { why: string }) => i.why === "task")).toBe(true);
    const reads = relay.storeCalls();
    expect(reads.filter((c) => c.pk.startsWith("ev/"))).toEqual([]);
    expect(reads.filter((c) => c.pk.startsWith("pond/"))).toHaveLength(1);
  });

  it("keeps heartbeats in memory and flushes presence into the state item at most once a minute", async () => {
    const t = await team();
    relay.resetStoreCalls();
    for (let i = 0; i < 5; i++)
      await call(t.sibhi, "POST", `${t.p}/ducks/${t.ember.id}/beat`, { branch: `b${i}`, changed: ["a.ts"] });
    expect(relay.storeCalls()).toEqual([]);
    await relay.flush();
    expect(relay.storeCalls()).toEqual([]); // not a minute yet
    relay.advance(61 * 1000);
    await relay.flush();
    expect(relay.storeCalls().map((c) => c.op)).toEqual(["put"]);
    await relay.flush();
    expect(relay.storeCalls()).toHaveLength(1);
    // the branch survived into the stored state
    relay.restart();
    const duck = (await call(t.sibhi, "GET", `${t.p}/state`)).json.ducks.find(
      (d: { id: string }) => d.id === t.ember.id,
    );
    expect(duck.branch).toBe("b4");
  });
});

describe("a burst of storage calls", () => {
  it("is answered 503 busy with Retry-After 2 once eight calls are in flight, and works again after", async () => {
    const tokens = await Promise.all(
      Array.from({ length: 10 }, (_, i) => relay.signIn(`person${i}@acme.com`, `Person ${i}`)),
    );
    relay.restart(); // forget every cached person: each first request needs a storage read
    const release = relay.stallStore();
    const answers = tokens.map((tk) => call(tk, "GET", "/cli/ponds"));
    await new Promise((r) => setTimeout(r, 150));
    release();
    const done = await Promise.all(answers);
    const busy = done.filter((r) => r.status === 503);
    expect(busy).toHaveLength(2);
    expect(busy[0]!.json.error).toBe("busy");
    expect(busy[0]!.headers.get("retry-after")).toBe("2");
    expect(done.filter((r) => r.status === 200)).toHaveLength(8);
    expect((await call(tokens[0]!, "GET", "/cli/ponds")).status).toBe(200);
  });

  it("says plainly that storage is not set up when the table is missing", async () => {
    const token = await relay.signIn("sibhi@acme.com", "Sibhi Raj");
    relay.restart();
    relay.breakStore(Object.assign(new Error("No such table: squeak_docs"), { statusCode: 404, storeMissing: true }));
    const r = await call(token, "GET", "/cli/ponds");
    expect(r.status).toBe(503);
    expect(r.json.error).toBe("store_missing");
    expect(r.json.message).toMatch(/squeak_docs/);
    expect((await fetch(`${relay.url}/health`)).status).toBe(503);
    relay.breakStore(null);
    expect((await fetch(`${relay.url}/health`)).status).toBe(200);
  });
});
