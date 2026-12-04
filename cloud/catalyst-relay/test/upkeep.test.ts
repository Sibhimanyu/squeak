// Scheduled upkeep (upkeep.js, issue #841): each keyless job does its work, stops at its bound, and a second run is a no-op.
// Runs over the relay's in-memory doubles (store, people tables, bucket); nothing touches the live machine.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const fn = new URL("../functions/squeak_relay/", import.meta.url).pathname;
const { runUpkeep } = require(`${fn}upkeep.js`);
const { createPeople } = require(`${fn}people.js`);
const { createMemoryTables } = require(`${fn}people-memory.js`);
const { createBlobs } = require(`${fn}blobs.js`);
const { createMemoryBucket } = require(`${fn}blob-memory.js`);
const { createRoomCloud } = require(`${fn}room-cloud.js`);
const { createFeed } = require(`${fn}feed.js`);
const { ROOM_KINDS } = require(`${fn}kinds.js`);
const schema = require(`${fn}people-schema.json`);
const upkeepIndex = require("../functions/squeak_upkeep/index.js");

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const pond = (n: number) => `Pond${String(n).padStart(3, "0")}`.padEnd(22, "x");

function world(opts: { roomCapBytes?: number } = {}) {
  const rows = new Map<string, string>();
  const k = (pk: string, doc: string) => `${pk}\u0000${doc}`;
  const inPk = (pk: string) =>
    [...rows]
      .filter(([key]) => key.startsWith(`${pk}\u0000`))
      .map(([key, json]) => ({ doc: key.split("\u0000")[1]!, json }))
      .sort((a, b) => (a.doc < b.doc ? -1 : 1));
  const store = {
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
  const clock = { t: NOW };
  const now = () => clock.t;
  const people = createPeople({ tables: createMemoryTables(schema), now });
  const bucket = createMemoryBucket();
  const blobs = createBlobs({ store, bucket, now });
  const roomCloud = createRoomCloud({ store, feed: createFeed(store), blobs, capBytes: opts.roomCapBytes });
  const run = (extra: Record<string, unknown> = {}) => runUpkeep({ store, people, blobs, roomCloud, now, ...extra });
  const snapshot = () => JSON.stringify([...rows].filter(([key]) => !key.startsWith("upkeep\u0000")));
  return { rows, store, people, bucket, blobs, clock, run, snapshot, now };
}
type World = ReturnType<typeof world>;

async function makePond(w: World, id: string) {
  await w.people.upsertAccount({ userId: "u1", email: "owner@example.com", name: "Owner" });
  await w.people.createPond({ pondId: id, ownerUserId: "u1", name: "greenroom" });
}
const invite = (w: World, pondId: string, inviteId: string, email: string, expiresAt: number) =>
  w.people.createInvite({ inviteId, pondId, email, role: "member", invitedBy: "u1", expiresAt });

describe("invites", () => {
  it("settles lapsed invites, clears finished ones a week on, stops at its bound, then does nothing", async () => {
    const w = world();
    await makePond(w, pond(1));
    for (let i = 1; i <= 3; i++) await invite(w, pond(1), `inv-${i}`, `p${i}@example.com`, NOW + DAY);
    w.clock.t = NOW + 2 * DAY; // all three lapsed a day ago
    const first = await w.run({ job: "hourly", limits: { invites: 2 } });
    expect(first.jobs.invites).toMatchObject({ expired: 2, cleared: 0, more: true });
    const second = await w.run({ job: "hourly", limits: { invites: 2 } });
    expect(second.jobs.invites).toMatchObject({ expired: 1, more: false });
    expect((await w.people.getInvite("inv-1")).state).toBe("expired");
    // The slots they held are back: the Pond has only its Owner.
    expect((await w.people.membersOf(pond(1))).length).toBe(1);
    const before = await w.run({ job: "hourly" });
    expect(before.jobs.invites).toMatchObject({ expired: 0, cleared: 0, more: false });
    w.clock.t = NOW + 10 * DAY; // finished ones past their week
    expect((await w.run({ job: "hourly" })).jobs.invites).toMatchObject({ expired: 0, cleared: 3 });
    expect((await w.run({ job: "hourly" })).jobs.invites).toMatchObject({ expired: 0, cleared: 0 });
  });
});

describe("short-lived rows", () => {
  const put = (w: World, pk: string, doc: string, v: object) => w.store.put(pk, doc, JSON.stringify(v));

  it("deletes idempotency rows past 24 h, keeps fresh ones, is a no-op the second time", async () => {
    const w = world();
    await put(w, "idem", "a-old", { at: NOW - 2 * DAY, status: 200, body: {} });
    await put(w, "idem", "b-fresh", { at: NOW - 1000, status: 200, body: {} });
    await put(w, "idem", "c-junk", {});
    const r = await w.run({ job: "hourly" });
    expect(r.jobs.idem.deleted).toBe(2);
    expect(await w.store.get("idem", "b-fresh")).not.toBeNull();
    const after = w.snapshot();
    expect((await w.run({ job: "hourly" })).jobs.idem.deleted).toBe(0);
    expect(w.snapshot()).toBe(after);
  });

  it("stops at its delete bound and carries on from its cursor next run", async () => {
    const w = world();
    for (let i = 0; i < 10; i++) await put(w, "idem", `d${String(i).padStart(2, "0")}`, { at: 0 });
    const limits = { rowScan: 4, rowDelete: 3 };
    const seen: number[] = [];
    for (let i = 0; i < 8; i++) {
      const r = await w.run({ job: "hourly", limits });
      expect(r.jobs.idem.deleted).toBeLessThanOrEqual(3);
      seen.push(r.jobs.idem.deleted);
    }
    expect((await w.store.list("idem")).length).toBe(0);
    expect(seen.reduce((a, b) => a + b, 0)).toBe(10);
  });

  it("drops rate counters older than two days and one-time Zoho rows older than a day", async () => {
    const w = world();
    await put(w, "devreq-rate", "u-old", { since: NOW - 3 * DAY, n: 5 });
    await put(w, "invite-mail", "d-new", { since: NOW - DAY, n: 1 });
    await put(w, "zoho-photo", "n-old", { data: "x", at: NOW - 2 * DAY });
    await put(w, "zoho-photo", "n-new", { data: "x", at: NOW - 1000 });
    const r = await w.run({ job: "hourly" });
    expect(r.jobs["rate-devreq"].deleted).toBe(1);
    expect(r.jobs["rate-invite-mail"].deleted).toBe(0);
    expect(r.jobs["zoho-photo"].deleted).toBe(1);
    expect(await w.store.get("zoho-photo", "n-new")).not.toBeNull();
  });
});

describe("per-Pond and per-Mac jobs (daily)", () => {
  const post = (w: World, id: string, doc: string, seq: number, pad: number) =>
    w.store.put(`channels/${id}/${[...ROOM_KINDS][0]}`, doc, JSON.stringify({ seq, box: "b".repeat(pad) }));

  it("sweeps orphan blobs, pages the Room past its cap, drops stale device requests", async () => {
    const w = world({ roomCapBytes: 1000 });
    await makePond(w, pond(1));
    const kind = [...ROOM_KINDS][0];
    // An orphan blob (its post never arrived, over an hour old) and one whose post is there.
    await w.bucket.put(`${pond(1)}/orphan-blob-0000001`, Buffer.from("x"));
    await w.store.put(
      `blobs/${pond(1)}`,
      "orphan-blob-0000001",
      JSON.stringify({ v: 1, size: 1, at: NOW - 2 * 60 * 60 * 1000, kind, doc: "gone", by: "d" }),
    );
    await post(w, pond(1), "held", 1, 10);
    await w.store.put(
      `blobs/${pond(1)}`,
      "held-blob-000000001",
      JSON.stringify({ v: 1, size: 1, at: NOW - 2 * 60 * 60 * 1000, kind, doc: "p9", by: "d" }),
    );
    // A Room over the 1000 byte cap.
    for (let i = 2; i <= 9; i++) await post(w, pond(1), `p${i}`, i, 300);
    // Device requests: one stale, one live.
    await w.store.put(`channels/${pond(1)}/devreqs`, "old", JSON.stringify({ at: NOW - 2 * DAY }));
    await w.store.put(`channels/${pond(1)}/devreqs`, "live", JSON.stringify({ at: NOW - 1000 }));
    const r = await w.run();
    expect(r.errors).toEqual([]);
    expect(r.jobs.ponds).toMatchObject({ walked: 1, blobBytesFreed: 1, devreqsDropped: 1 });
    expect(r.jobs.ponds.roomRemoved).toBeGreaterThan(0);
    expect(await w.store.get(`blobs/${pond(1)}`, "orphan-blob-0000001")).toBeNull();
    expect(await w.store.get(`blobs/${pond(1)}`, "held-blob-000000001")).not.toBeNull();
    expect(await w.store.get(`channels/${pond(1)}/devreqs`, "old")).toBeNull();
    expect(await w.store.get(`channels/${pond(1)}/devreqs`, "live")).not.toBeNull();
    // The oldest posts went, the newest stay, and a note says so.
    expect(await w.store.get(`channels/${pond(1)}/${kind}`, "p9")).not.toBeNull();
    expect(await w.store.get(`channels/${pond(1)}/${kind}`, "held")).toBeNull();
    expect(await w.store.get(`channels/${pond(1)}/roomnote`, "trim")).not.toBeNull();
    // Second run: nothing more to do, nothing changes.
    const after = w.snapshot();
    const again = await w.run();
    expect(again.jobs.ponds).toMatchObject({ blobBytesFreed: 0, roomRemoved: 0, devreqsDropped: 0 });
    expect(w.snapshot()).toBe(after);
  });

  it("walks Ponds a slice at a time and starts over after the last one", async () => {
    const w = world();
    for (let i = 1; i <= 5; i++) await makePond(w, pond(i)).catch(() => undefined);
    for (let i = 1; i <= 5; i++)
      await w.people.createPond({ pondId: pond(i), ownerUserId: "u1", name: "n" }).catch(() => undefined);
    const walked: number[] = [];
    for (let i = 0; i < 4; i++) walked.push((await w.run({ limits: { ponds: 2 } })).jobs.ponds.walked);
    expect(walked).toEqual([2, 2, 1, 2]);
    expect(await w.store.get("upkeep", "ponds")).not.toBeNull(); // mid-walk again after the wrap
  });

  it("drops stale device requests of linked Macs, bounded per run", async () => {
    const w = world();
    for (let i = 1; i <= 3; i++) {
      await w.store.put("maclinks", `mac${i}`, JSON.stringify({ userId: "u1" }));
      await w.store.put(`channels/mac${i}/devreqs`, "old", JSON.stringify({ at: 0 }));
      await w.store.put(`channels/mac${i}/devresults`, "old", JSON.stringify({ denied: true }));
    }
    const a = await w.run({ limits: { macs: 2 } });
    expect(a.jobs.macs).toMatchObject({ walked: 2, devreqsDropped: 4 });
    const b = await w.run({ limits: { macs: 2 } });
    expect(b.jobs.macs).toMatchObject({ walked: 1, devreqsDropped: 2 });
    const after = w.snapshot();
    const c = await w.run({ limits: { macs: 2 } });
    expect(c.jobs.macs.devreqsDropped).toBe(0);
    expect(w.snapshot()).toBe(after);
  });

  describe("own-channel feed retention", () => {
    const row = (seq: number, at: number) => JSON.stringify({ seq, kind: "live", id: "t", doc: null, at });
    const feedRows = (w: World, mac: string) =>
      [...w.rows.keys()]
        .filter((key) => key.startsWith(`feed/${mac}\u0000`))
        .map((key) => Number(key.split("\u0000")[1]));
    const seed = async (w: World, mac: string, ats: number[]) => {
      await w.store.put("maclinks", mac, JSON.stringify({ userId: "u1" }));
      for (const [i, at] of ats.entries())
        await w.store.put(`feed/${mac}`, String(i + 1).padStart(12, "0"), row(i + 1, at));
    };

    it("prunes rows older than the window, keeps the young ones, and a second run does nothing", async () => {
      const w = world();
      await seed(w, "mac1", [NOW - 3 * DAY, NOW - 2 * DAY, NOW - 1000, NOW - 10]);
      const a = await w.run();
      expect(a.jobs.macs).toMatchObject({ feedRowsPruned: 2 });
      expect(feedRows(w, "mac1")).toEqual([3, 4]);
      const after = w.snapshot();
      const b = await w.run();
      expect(b.jobs.macs.feedRowsPruned).toBe(0);
      expect(w.snapshot()).toBe(after);
    });

    it("never deletes the newest row, even when it is older than the window", async () => {
      const w = world();
      await seed(w, "mac1", [NOW - 5 * DAY, NOW - 4 * DAY, NOW - 3 * DAY]);
      const a = await w.run();
      expect(a.jobs.macs).toMatchObject({ feedRowsPruned: 2 });
      expect(feedRows(w, "mac1")).toEqual([3]);
      expect(createFeed(w.store).enabled).toBe(true);
      expect(await createFeed(w.store).head("mac1")).toBe(3);
      expect((await w.run()).jobs.macs.feedRowsPruned).toBe(0);
      expect(feedRows(w, "mac1")).toEqual([3]);
    });

    it("is bounded per Mac per run and carries on the next run", async () => {
      const w = world();
      await seed(
        w,
        "mac1",
        [1, 2, 3, 4, 5, 6].map((n) => NOW - 5 * DAY + n),
      );
      const a = await w.run({ limits: { feedDelete: 2 } });
      expect(a.jobs.macs.feedRowsPruned).toBe(2);
      expect(feedRows(w, "mac1")).toEqual([3, 4, 5, 6]);
      await w.run({ limits: { feedDelete: 2 } });
      await w.run({ limits: { feedDelete: 2 } });
      expect(feedRows(w, "mac1")).toEqual([6]);
    });

    it("leaves Pond feeds alone and is a daily job", async () => {
      const w = world();
      await w.store.put(`feed/${pond(1)}`, "000000000001", row(1, 0));
      await w.store.put(`feed/${pond(1)}`, "000000000002", row(2, 0));
      await seed(w, "mac1", [0, 0, 0]);
      const h = await w.run({ job: "hourly" });
      expect(h.jobs.macs).toBeUndefined();
      expect(feedRows(w, "mac1")).toEqual([1, 2, 3]);
      await w.run();
      expect(feedRows(w, pond(1))).toEqual([1, 2]);
    });

    it("a client behind the oldest kept row is told to reset, one at the head is not", async () => {
      const w = world();
      await seed(w, "mac1", [NOW - 3 * DAY, NOW - 2 * DAY, NOW - 1000, NOW - 10]);
      await w.run();
      const feed = createFeed(w.store);
      expect(await feed.changes("mac1", 0, 100)).toMatchObject({ reset: true, changes: [], next: 4, more: false });
      expect(await feed.changes("mac1", 1, 100)).toMatchObject({ reset: true, next: 4 });
      const ok = await feed.changes("mac1", 2, 100);
      expect(ok.reset).toBeUndefined();
      expect(ok.changes.map((c: { seq: number }) => c.seq)).toEqual([3, 4]);
      expect(await feed.changes("mac1", 4, 100)).toMatchObject({ changes: [], next: 4 });
    });
  });

  it("a feed with a gap and no floor pages normally; reset needs a floor and a cursor below it", async () => {
    const w = world();
    const feed = createFeed(w.store);
    const row = (n: number) => JSON.stringify({ seq: n, kind: "pond", id: "p", doc: {}, at: 1 });
    // Seq 2 was taken but its row never written.
    for (const n of [1, 3, 4]) await w.store.put(`feed/${pond(1)}`, String(n).padStart(12, "0"), row(n));
    const gap = await feed.changes(pond(1), 1, 100);
    expect(gap.reset).toBeUndefined();
    expect(gap.changes.map((c: { seq: number }) => c.seq)).toEqual([3, 4]);
    // Pruned: floor is the highest deleted seq.
    for (const n of [5, 6]) await w.store.put(`feed/${pond(1)}`, String(n).padStart(12, "0"), row(n));
    expect(await feed.prune(pond(1), 10, 2)).toBe(2);
    expect(await w.store.get("feedfloor", pond(1))).toBe("3");
    expect(await feed.changes(pond(1), 2, 100)).toMatchObject({ reset: true, next: 6 });
    const atFloor = await feed.changes(pond(1), 3, 100);
    expect(atFloor.reset).toBeUndefined();
    expect(atFloor.changes.map((c: { seq: number }) => c.seq)).toEqual([4, 5, 6]);
  });

  it("the hourly run leaves the Pond and Mac walks to the daily one", async () => {
    const w = world();
    const r = await w.run({ job: "hourly" });
    expect(r.jobs.ponds).toBeUndefined();
    expect(r.jobs.macs).toBeUndefined();
  });
});

describe("run guards", () => {
  it("a job that throws is reported and the others still run", async () => {
    const w = world();
    const people = { ...w.people, sweepInvites: async () => Promise.reject(new Error("boom")) };
    const r = await runUpkeep({ store: w.store, people, now: w.now, job: "hourly" });
    expect(r.errors).toEqual(["invites"]);
    expect(r.jobs.idem).toBeDefined();
  });

  it("stops starting jobs once its time budget is spent", async () => {
    const w = world();
    let t = NOW;
    const r = await runUpkeep({
      store: w.store,
      people: w.people,
      now: () => (t += 1000),
      limits: { budgetMs: 2500 },
    });
    expect(Object.values(r.jobs).some((j: any) => j.skipped === "budget")).toBe(true);
  });

  it("reads the schedule's job from the cron parameter, daily when missing", () => {
    expect(upkeepIndex.jobOf({ getCronParam: () => "hourly" })).toBe("hourly");
    expect(upkeepIndex.jobOf({ getCronParam: () => "" })).toBe("daily");
    expect(upkeepIndex.jobOf({})).toBe("daily");
  });
});
