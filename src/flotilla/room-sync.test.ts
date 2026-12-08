import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { IDEMPOTENCY_KEY } from "../shared/pond-wire.js";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { Room } from "../native/room.js";
import type { RoomView } from "../native/room-view.js";
import type { DecidePorts } from "../native/room-task-decide.js";
import { RoomTasks, type RoomTask } from "../native/room-tasks.js";
import { NativeStore } from "../native/store.js";
import type { SessionRow } from "../native/types.js";
import { randomId, sealAt, signedText, signText } from "./crypto.js";
import { FlotillaRoutes } from "./mount.js";
import { FlotillaService, type LivePresence } from "./service.js";
import {
  readInboxDoc,
  readRoomDoc,
  readRoomTaskDoc,
  RoomSync,
  ROOM_INBOX_LIFE_MS,
  AMBIENT_TASK_WRITE_MS,
  ownerOfflineLine,
  roomDocOf,
} from "./room-sync.js";
import type { FlotillaBridge } from "./bridge.js";
import { admitMember } from "./admit-member.test-fixture.js";
import { named } from "./named-account.test-fixture.js";

let rtdb: FakeRtdb;
let url: string;
const dirs: string[] = [];
beforeAll(async () => {
  rtdb = new FakeRtdb();
  url = await rtdb.start();
});
afterAll(async () => {
  await rtdb.stop();
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});

const clock = { now: Date.now() };
/** The live connections' word on whether the Owner's Mac is running (cloud-layer.md, "Live notices"). */
const ownerAway = { v: false };
const BULK_POSTS = 205;
/** What people and Ducks said: the Room's own lines about the Pond (someone joined) are Squeak's. */
const said = <T extends { author: { name: string } }>(posts: T[]): T[] =>
  posts.filter((p) => p.author.name !== "Squeak");

interface Mac {
  dir: string;
  service: FlotillaService;
  /** This Mac's own clock; a Member whose clock is behind the Owner's. */
  at: { now: number };
}

function mac(name: string, at: { now: number } = clock, presenceOf?: () => Promise<LivePresence[]>): Mac {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "flotilla-room-"));
  dirs.push(dir);
  const service = new FlotillaService({
    store: new RtdbRest(url),
    supportDir: dir,
    account: named(name),
    nest: name + "-mac",
    now: () => at.now,
    ...(presenceOf ? { presenceOf } : {}),
  });
  return { dir, service, at };
}

/** The Owner's host side: a real Room, Tasks and store, wired to the sync (no session host needed). */
function ownerHost(service: FlotillaService, deliver?: (sessionId: string, text: string) => void) {
  const store = new NativeStore(":memory:");
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "room-folder-"));
  dirs.push(folder);
  const project = store.createProject({ name: "site", rootPath: folder, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sibhi", now: () => clock.now, ...(deliver ? { deliver } : {}) });
  const ports: DecidePorts = {};
  const tasks = new RoomTasks({
    store,
    room,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    send: async () => undefined,
    newThread: async () => ({}) as SessionRow,
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    enabled: () => false,
    now: () => clock.now,
    decisionPorts: () => ports,
  });
  const sync = new RoomSync({ service, room, tasks, store, now: () => clock.now, debounceMs: 1 });
  sync.start();
  return { store, project, room, tasks, sync, ports };
}

async function admit(owner: Mac, pondId: string, who: Mac, role: "member" | "viewer" = "member") {
  await admitMember(owner.service, who.service, pondId, role);
  await who.service.refresh(pondId);
}

function memberSync(who: Mac) {
  // A Member's Mac has a Room and Tasks too (its own, unused); the sync only reads and posts for a pond it is a member of.
  const store = new NativeStore(":memory:");
  const room = new Room({ store, now: () => who.at.now });
  const tasks = new RoomTasks({
    store,
    room,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    send: async () => undefined,
    newThread: async () => ({}) as SessionRow,
    enabled: () => false,
  });
  return new RoomSync({ service: who.service, room, tasks, store, now: () => who.at.now, debounceMs: 1 });
}

describe("the Room reaches Members", () => {
  let A: Mac;
  let B: Mac;
  let V: Mac;
  let pondId = "";
  let host: ReturnType<typeof ownerHost>;
  let bSync: RoomSync;
  let vSync: RoomSync;
  let bAt: { now: number };

  beforeAll(async () => {
    A = mac("Sibhi");
    bAt = { now: clock.now };
    B = mac("Aarav", bAt, async () => [{ memberId: A.service.me.id, online: !ownerAway.v }]);
    V = mac("Vera");
    host = ownerHost(A.service);
    pondId = (await A.service.createPond({ name: "Site", projectId: host.project.id })).id;
    await admit(A, pondId, B);
    await admit(A, pondId, V, "viewer");
    bSync = memberSync(B);
    vSync = memberSync(V);
  });

  it("publishes the Room's people and Duck posts, sealed, and a Member's Mac reads them in order", async () => {
    const first = host.room.personPost(host.project.id, "Shall we start with the footer?");
    const duck = host.room.post({
      projectId: host.project.id,
      author: { kind: "agent", id: "sess-1", name: "Maple" },
      sessionId: "sess-1",
      kind: "message",
      text: "On it: footer first.",
    });
    host.room.post({
      projectId: host.project.id,
      author: { kind: "agent", id: "sess-1", name: "Maple" },
      kind: "handoff",
      level: "agents",
      text: "coordination chatter",
    });
    host.room.post({
      projectId: host.project.id,
      author: { kind: "squeak", name: "Squeak" },
      id: "sq:start:abc",
      kind: "working",
      text: "a Squeak line",
    });
    await host.sync.idle();
    const page = await bSync.page(pondId);
    expect(said(page.posts).map((p) => p.text)).toEqual(["Shall we start with the footer?", "On it: footer first."]);
    // The order is the cloud's (this fake store has no numbers, so time then the Owner's own order); seqs only ever rise.
    expect(page.posts.every((p, i, all) => i === 0 || p.seq > all[i - 1]!.seq)).toBe(true);
    expect(page.latestSeq).toBe(page.posts.at(-1)!.seq);
    expect(first.seq).toBeLessThan(duck.seq);
    // A Duck's chat id is the Owner's Mac's own and never leaves it.
    expect(JSON.stringify(page.posts)).not.toContain("sess-1");
    expect(said(page.posts)[0]!.author).toMatchObject({ kind: "person", name: "Sibhi", id: A.service.me.id });
    // What the cloud holds is opaque.
    const raw = await new RtdbRest(url).list(`channels/${pondId}/room`);
    // Two posts and the Room's lines about the Pond (made, joined, and the policy the fixture sets for the Owner).
    expect(raw.length).toBe(6);
    expect(JSON.stringify(raw)).not.toContain("footer");
    // A viewer watches the Room too.
    expect(said((await vSync.page(pondId)).posts)).toHaveLength(2);
  });

  it("a Member posts while the Owner's Mac runs: it lands in the Room as theirs and comes back to everyone", async () => {
    const sent = await bSync.post(pondId, "Footer is fine by me.");
    expect(sent.offline).toBe(false);
    // Every Member reads it at once, from the Member's own signed document, before the Owner's Mac has applied it.
    expect((await bSync.page(pondId)).posts.map((p) => p.text)).toContain("Footer is fine by me.");
    await A.service.pass(pondId);
    await host.sync.idle();
    const row = host.store.roomPostById(`m-${sent.id}`);
    expect(row).toMatchObject({ authorKind: "person", authorName: "Aarav", text: "Footer is fine by me." });
    const page = await bSync.page(pondId);
    expect(said(page.posts).at(-1)).toMatchObject({
      text: "Footer is fine by me.",
      author: { name: "Aarav", kind: "person" },
    });
    expect(page.ownerOffline).toBeUndefined();
    // The inbox is empty again.
    expect(await new RtdbRest(url).list(`channels/${pondId}/rposts`)).toEqual([]);
  });

  it("while the Owner's Mac is away: Members read, post, and see the offline line; the posts wait in order and apply when it returns", async () => {
    ownerAway.v = true;
    clock.now += 60_000;
    bAt.now = clock.now;
    const first = await bSync.post(pondId, "one");
    expect(first).toMatchObject({ offline: true });
    expect(first.line).toBe(ownerOfflineLine("Sibhi"));
    expect(first.line).toBe("Sibhi's Mac is offline; Ducks will pick this up when it's back");
    // A clock a little behind makes this one older than the next, though written later.
    bAt.now = clock.now - 5_000;
    await bSync.post(pondId, "two (earlier clock)");
    bAt.now = clock.now + 1_000;
    await bSync.post(pondId, "three");
    const waiting = await bSync.page(pondId);
    expect(waiting.ownerOffline?.line).toBe(ownerOfflineLine("Sibhi"));
    // Members read the waiting posts now, with the Owner's Mac away.
    expect(
      said(waiting.posts)
        .slice(-3)
        .map((p) => p.text),
    ).toEqual(["two (earlier clock)", "one", "three"]);
    // The Owner's Mac returns: it applies them in the order they were written.
    ownerAway.v = false;
    await A.service.pass(pondId);
    await host.sync.idle();
    const mine = host.store
      .roomPosts(host.project.id, { limit: 50 })
      .filter((r) => r.authorName === "Aarav")
      .map((r) => r.text);
    expect(mine.slice(-3)).toEqual(["two (earlier clock)", "one", "three"]);
    const after = await bSync.page(pondId);
    expect(after.ownerOffline).toBeUndefined();
    expect(
      said(after.posts)
        .slice(-3)
        .map((p) => p.text),
    ).toEqual(["two (earlier clock)", "one", "three"]);
    expect(after.posts.slice(-3).every((p, i, all) => i === 0 || p.seq > all[i - 1]!.seq)).toBe(true);
  });

  it("a posted message and a Task request carry a fresh valid key; readInboxDoc keeps or drops it (21.6a)", async () => {
    const put = vi.spyOn(FlotillaService.prototype as unknown as { put: () => Promise<void> }, "put");
    try {
      const sent = await bSync.post(pondId, "keyed");
      const task = await bSync.makeTask(pondId, `m-${sent.id}`).catch(() => null);
      const written = (put.mock.calls as unknown as Array<[unknown, string, string, Record<string, unknown>]>)
        .filter(([, kind]) => kind === "rposts")
        .map(([, , , doc]) => doc);
      expect(written.length).toBeGreaterThanOrEqual(task ? 2 : 1);
      for (const doc of written) {
        expect(doc["key"]).toMatch(IDEMPOTENCY_KEY);
        expect(readInboxDoc(doc)?.key).toBe(doc["key"]);
      }
    } finally {
      put.mockRestore();
    }
    const base = { v: 1, id: "p1", text: "hi", at: 5 };
    expect(readInboxDoc({ ...base, key: "k-12345678" })?.key).toBe("k-12345678");
    expect(readInboxDoc({ ...base, key: "k".repeat(200) })).toEqual({ ...base });
    expect(readInboxDoc(base)).toEqual({ ...base });
    expect(readInboxDoc({ ...base, text: "", leave: true, key: "k-12345678" })).toMatchObject({
      key: "k-12345678",
      act: { leave: true, key: "k-12345678" },
    });
    expect(readInboxDoc({ ...base, text: "", task: { messageId: "m1" }, key: "bad" })).toEqual({
      ...base,
      text: "",
      task: { messageId: "m1" },
    });
  });

  it("applies a waiting post once, however often the inbox is replayed", async () => {
    const sent = await bSync.post(pondId, "only once");
    const store = new RtdbRest(url);
    const doc = (await store.list(`channels/${pondId}/rposts`)).find((d) => d.id === sent.id)!.doc;
    await A.service.pass(pondId);
    await host.sync.idle();
    await store.set(`channels/${pondId}/rposts/${sent.id}`, doc);
    await A.service.pass(pondId);
    await host.sync.idle();
    const count = host.store.roomPosts(host.project.id, { limit: 200 }).filter((r) => r.text === "only once").length;
    expect(count).toBe(1);
    expect(await store.list(`channels/${pondId}/rposts`)).toEqual([]);
  });

  it("a viewer, or a Member the Owner made a viewer, cannot post; a post already waiting from one is dropped", async () => {
    await expect(vSync.post(pondId, "hello")).rejects.toThrow(/viewer can only watch/);
    // Written straight into the inbox by a client that skipped the check: the Owner's Mac drops it.
    const id = `${clock.now.toString(36).padStart(9, "0")}-${randomId(6)}`;
    await rawInbox(V, pondId, id, "let me in");
    await A.service.pass(pondId);
    await host.sync.idle();
    expect(host.store.roomPosts(host.project.id, { limit: 200 }).some((r) => r.text === "let me in")).toBe(false);
    expect(await new RtdbRest(url).list(`channels/${pondId}/rposts`)).toEqual([]);

    await A.service.membership.changeRole(pondId, B.service.me.id, "viewer");
    await B.service.refresh(pondId);
    await expect(bSync.post(pondId, "muted")).rejects.toThrow(/viewer can only watch/);
    const late = `${clock.now.toString(36).padStart(9, "0")}-${randomId(6)}`;
    await rawInbox(B, pondId, late, "sneaked in");
    await A.service.pass(pondId);
    await host.sync.idle();
    expect(host.store.roomPosts(host.project.id, { limit: 200 }).some((r) => r.text === "sneaked in")).toBe(false);
    expect((await bSync.page(pondId)).canPost).toBe(false);
    await A.service.membership.changeRole(pondId, B.service.me.id, "member");
    await B.service.refresh(pondId);
    expect((await bSync.page(pondId)).canPost).toBe(true);
  });

  it("only the Owner's own Room documents count: a Member's `room` document is ignored", async () => {
    await rawDoc(B, pondId, "room", "forged1", {
      v: 1,
      seq: 999,
      id: "forged1",
      author: { kind: "person", name: "Sibhi" },
      kind: "message",
      level: "room",
      text: "I am the owner",
      at: clock.now,
    });
    const page = await bSync.page(pondId);
    expect(page.posts.map((p) => p.text)).not.toContain("I am the owner");
    await new RtdbRest(url).delete(`channels/${pondId}/room/forged1`);
  });

  it("Tasks reach Members as they change; a suggestion nobody took up stays private", async () => {
    const msg = host.room.personPost(host.project.id, "Please fix the footer links");
    const task = host.tasks.fromMessage(host.project.id, msg.id);
    await host.sync.idle();
    let tasks = (await bSync.page(pondId)).tasks;
    expect(tasks.find((t) => t.id === task.id)).toMatchObject({
      messageId: msg.id,
      title: task.title,
      state: "waiting",
    });
    expect(JSON.stringify(tasks)).not.toContain("discussion");
    // It changes on the Owner's Mac: Members see the new state.
    clock.now += 1_000;
    const work = host.tasks.workShell;
    work.apply({
      t: "move",
      task: task.id,
      event: { type: "hand", to: { sessionId: "s1", title: "Pip", newThread: false } },
      at: clock.now,
    });
    work.apply({
      t: "move",
      task: task.id,
      event: {
        type: "turn-ended",
        outcome: "finished",
        reply: "Footer links fixed.",
        taskPause: false,
        now: clock.now,
      },
      at: clock.now,
    });
    await host.sync.idle();
    tasks = (await bSync.page(pondId)).tasks;
    expect(tasks.find((t) => t.id === task.id)).toMatchObject({ state: "done", result: "Footer links fixed." });
  });

  it("a Task's pause, failures and plan fields reach Members when they change (19.18)", async () => {
    const msg = host.room.personPost(host.project.id, "Tidy the settings page");
    const task = host.tasks.fromMessage(host.project.id, msg.id);
    await host.sync.idle();
    clock.now += 1_000;
    const next = {
      ...task,
      paused: { at: clock.now },
      failures: 2,
      plan: { state: "proposed" as const, priorMode: "acceptEdits" },
      updatedAt: clock.now,
    };
    host.store.saveRoomTask({
      id: task.id,
      projectId: host.project.id,
      messageId: task.messageId,
      data: JSON.stringify(next),
      updatedAt: clock.now,
    });
    host.tasks.emit("task", { projectId: host.project.id, task: next });
    await host.sync.idle();
    const seen = (await bSync.page(pondId)).tasks.find((t) => t.id === task.id);
    expect(seen).toMatchObject({ paused: { at: clock.now }, failures: 2, plan: { state: "proposed" } });
    expect(JSON.stringify(seen)).not.toContain("priorMode");
  });

  it("ambient card progress (a task event whose cloud document is unchanged) never publishes", async () => {
    const msg = host.room.personPost(host.project.id, "Check the sitemap links");
    const task = host.tasks.fromMessage(host.project.id, msg.id);
    await host.sync.idle();
    host.tasks.emit("task", { projectId: host.project.id, task });
    await host.sync.idle();
    const changed = vi.spyOn(host.sync as unknown as { changed(p: string): void }, "changed");
    for (let i = 0; i < 20; i++) {
      host.tasks.emit("task", { projectId: host.project.id, task: { ...task, card: { version: i } } as never });
    }
    expect(changed).not.toHaveBeenCalled();
    host.tasks.emit("task", { projectId: host.project.id, task: { ...task, title: "Another title" } });
    expect(changed).toHaveBeenCalledTimes(1);
    changed.mockRestore();
    await host.sync.idle();
  });

  it("the cloud keeps the whole Room, not the newest 200: older pages walk back by seq", async () => {
    for (let i = 0; i < BULK_POSTS; i++) host.room.personPost(host.project.id, `bulk ${i}`);
    await host.sync.idle();
    const raw = await new RtdbRest(url).list(`channels/${pondId}/room`);
    expect(raw.length).toBeGreaterThanOrEqual(BULK_POSTS);
    const page = await bSync.page(pondId, { limit: 200 });
    expect(page.posts.at(-1)!.text).toBe(`bulk ${BULK_POSTS - 1}`);
    const older = await bSync.page(pondId, { before: page.posts[0]!.seq, limit: 200 });
    expect(older.posts.length).toBeGreaterThan(0);
    expect(said(older.posts)[0]!.text).toBe("Shall we start with the footer?");
  });

  it("an edit and a delete reach the cloud as editedAt and deletedAt (19.4, flag on)", async () => {
    process.env.SQUEAK_ROOM_POST_THREADS = "on";
    try {
      const p = host.room.personPost(host.project.id, "edit me later");
      const q = host.room.personPost(host.project.id, "delete me later");
      await host.sync.idle();
      expect((await bSync.page(pondId)).posts.find((x) => x.id === p.id)?.editedAt).toBeUndefined();
      host.room.editPost(p.id, { kind: "person", id: "owner" }, "edited text");
      host.room.deletePost(q.id, { kind: "person", id: "owner" });
      await host.sync.idle();
      const posts = (await bSync.page(pondId, { limit: 200 })).posts;
      const edited = posts.find((x) => x.id === p.id)!;
      expect(edited.text).toBe("edited text");
      expect(edited.editedAt).toBeGreaterThan(0);
      const gone = posts.find((x) => x.id === q.id)!;
      expect(gone.text).toBe("");
      expect(gone.deletedAt).toBeGreaterThan(0);
    } finally {
      delete process.env.SQUEAK_ROOM_POST_THREADS;
    }
  });

  it("a trace line reaches Members, and when it grows in place the new text follows (16.2b)", async () => {
    const id = `fb:trace:sess-trace:t1`;
    host.room.post({
      id,
      projectId: host.project.id,
      author: { kind: "agent", id: "sess-trace", name: "Maple" },
      sessionId: "sess-trace",
      kind: "message",
      text: "Maple changed the footer for Sibhi",
      noWake: true,
    });
    await host.sync.idle();
    const find = async () => (await bSync.page(pondId, { limit: 200 })).posts.find((x) => x.text.startsWith("Maple "));
    const first = await find();
    expect(first?.text).toBe("Maple changed the footer for Sibhi");
    expect(first?.id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(JSON.stringify(first)).not.toContain("sess-trace");
    expect(host.store.updateRoomPostText(id, "Maple changed 2 files for Sibhi")).toBe(true);
    host.room.emit("post-updated", host.store.roomPostById(id)!);
    await host.sync.idle();
    const grown = await find();
    expect(grown?.text).toBe("Maple changed 2 files for Sibhi");
    expect(grown?.id).toBe(first?.id);
  });

  it("a post that waited longer than a week is dropped unread", async () => {
    const old = `${(clock.now - ROOM_INBOX_LIFE_MS - 1000).toString(36).padStart(9, "0")}-${randomId(6)}`;
    await rawInbox(B, pondId, old, "ancient", clock.now - ROOM_INBOX_LIFE_MS - 1000);
    await A.service.pass(pondId);
    await host.sync.idle();
    expect(host.store.roomPosts(host.project.id, { limit: 300 }).some((r) => r.text === "ancient")).toBe(false);
  });

  it("answers over the host routes: a Member reads the page and posts, the Owner's own pond is refused", async () => {
    const sync = bSync;
    const routes = new FlotillaRoutes({
      service: B.service,
      bridge: {} as FlotillaBridge,
      remoteOf: async () => null,
      startOwn: async () => ({ sessionId: "x" }),
      roomSync: sync,
    });
    const call = async (method: string, parts: string[], body: Record<string, unknown> = {}, query = "") => {
      let out: { status: number; body: Record<string, unknown> & { posts: unknown[] } } | null = null;
      await routes.handle({
        req: {} as never,
        res: {} as never,
        method,
        parts,
        url: new URL(`http://x/native/${parts.join("/")}${query}`),
        body: async () => body,
        json: (status: number, b: unknown) => void (out = { status, body: b as { posts: unknown[] } }),
      });
      return out as unknown as { status: number; body: Record<string, unknown> & { posts: unknown[] } };
    };
    const got = await call("GET", ["ponds", pondId, "room"], {}, "?limit=3");
    expect(got.status).toBe(200);
    expect(got.body.posts).toHaveLength(3);
    expect(got.body).toMatchObject({ threads: [], turns: [], canPost: true });
    const posted = await call("POST", ["ponds", pondId, "room"], { text: "from the route" });
    expect(posted.status).toBe(202);
    expect(posted.body).toMatchObject({ queued: true });
    expect((await call("POST", ["ponds", pondId, "room"], { text: "x", extra: 1 })).status).toBe(400);
    expect((await call("GET", ["ponds", pondId, "room"], {}, "?since=abc")).status).toBe(400);
    const own = new FlotillaRoutes({
      service: A.service,
      bridge: {} as FlotillaBridge,
      remoteOf: async () => null,
      startOwn: async () => ({ sessionId: "x" }),
      roomSync: host.sync,
    });
    let status = 0;
    await own.handle({
      req: {} as never,
      res: {} as never,
      method: "GET",
      parts: ["ponds", pondId, "room"],
      url: new URL("http://x/native/ponds/x/room"),
      body: async () => ({}),
      json: (s: number) => void (status = s),
    });
    expect(status).toBe(400);
  });

  it("after a Member is removed the pond key changes and the rest still read the Room", async () => {
    const C = mac("Chris");
    await admit(A, pondId, C);
    const before = (await bSync.page(pondId)).posts.length;
    await A.service.membership.removeMember(pondId, C.service.me.id);
    await host.sync.idle();
    await B.service.refresh(pondId);
    const after = await bSync.page(pondId);
    expect(after.posts.length).toBe(before);
    expect(after.posts.map((p) => p.text)).toContain(`bulk ${BULK_POSTS - 1}`);
  });
});

describe("Members see the whole Room: detail, plan cards, canvas cards, comments", () => {
  let A: Mac;
  let B: Mac;
  let V: Mac;
  let pondId = "";
  let host: ReturnType<typeof ownerHost>;
  let bSync: RoomSync;
  let vSync: RoomSync;
  const delivered: Array<{ sid: string; text: string }> = [];
  let planId = "";

  const apply = async () => {
    await A.service.pass(pondId);
    await host.sync.idle();
  };

  beforeAll(async () => {
    A = mac("Sibhi");
    B = mac("Aarav");
    V = mac("Vera");
    host = ownerHost(A.service, (sid, text) => void delivered.push({ sid, text }));
    pondId = (await A.service.createPond({ name: "Site", projectId: host.project.id })).id;
    await admit(A, pondId, B);
    await admit(A, pondId, V, "viewer");
    bSync = memberSync(B);
    vSync = memberSync(V);
    await A.service.setPresence(pondId, {});
  });

  it("a spec+plan card, a line's detail and a canvas card reach Members; the Owner's folder stays home", async () => {
    const plan = host.room.post({
      projectId: host.project.id,
      author: { kind: "agent", id: "sess-1", name: "Maple" },
      sessionId: "sess-1",
      kind: "plan",
      text: "Plan: redo the footer",
      detail: "Spec: links.\nPlan: 1. fix hrefs",
    });
    planId = plan.id;
    host.room.post({
      projectId: host.project.id,
      author: { kind: "agent", id: "sess-1", name: "Maple" },
      sessionId: "sess-1",
      kind: "needs",
      text: "Need a decision",
      detail: "Which footer layout?",
    });
    host.room.post({
      projectId: host.project.id,
      author: { kind: "agent", id: "sess-1", name: "Maple" },
      sessionId: "sess-1",
      kind: "done",
      text: "Footer done",
      canvases: [
        {
          id: "abc123",
          path: "/Users/owner/secret/canvas",
          slug: "footer",
          title: "Footer deck",
          artboards: 3,
        },
      ],
    });
    await host.sync.idle();
    for (const sync of [bSync, vSync]) {
      const page = await sync.page(pondId);
      expect(said(page.posts).map((p) => p.kind)).toEqual(["plan", "needs", "done"]);
      expect(said(page.posts)[0]).toMatchObject({
        text: "Plan: redo the footer",
        detail: "Spec: links.\nPlan: 1. fix hrefs",
      });
      expect(said(page.posts)[1]!.detail).toBe("Which footer layout?");
      expect(said(page.posts)[2]!.canvases).toEqual([{ id: "abc123", title: "Footer deck", artboards: 3 }]);
    }
    expect(JSON.stringify((await bSync.page(pondId)).posts)).not.toContain("/Users/owner");
    // Plain posts stay as thin as before.
    expect(Object.keys((await bSync.page(pondId)).posts[1]!)).not.toContain("canvases");
  });

  it("a Member's comment on a plan card reaches that Duck like the Owner's, and lands in the Room as a reply", async () => {
    delivered.length = 0;
    const sent = await bSync.post(pondId, "Please keep the old logo.", planId);
    await apply();
    const row = host.store.roomPostById(`m-${sent.id}`);
    expect(row).toMatchObject({ authorName: "Aarav", replyTo: planId, kind: "message" });
    expect(delivered).toEqual([
      {
        sid: "sess-1",
        text: `[Room] Aarav commented on your plan "Plan: redo the footer":\nPlease keep the old logo.`,
      },
    ]);
    const posts = (await vSync.page(pondId)).posts;
    expect(posts.at(-1)).toMatchObject({ text: "Please keep the old logo.", replyTo: planId });
  });

  it("a comment from a viewer or a demoted Member is dropped, and one on a card that is not a plan is too", async () => {
    delivered.length = 0;
    const rpost = async (who: Mac, id: string, doc: unknown) => rawDoc(who, pondId, "rposts", id, doc);
    const at = clock.now;
    await rpost(V, "000000001-viewer", { v: 1, id: "000000001-viewer", text: "no", at, replyTo: planId });
    const note = host.room.personPost(host.project.id, "just a message");
    await rpost(B, "000000002-notplan", { v: 1, id: "000000002-notplan", text: "hm", at, replyTo: note.id });
    await apply();
    expect(delivered).toEqual([]);
    expect(host.store.roomPostById("m-000000001-viewer")).toBeNull();
    // A reply to a post that is not a plan is a thread reply now (roomPostThreads is on): it lands in the Room but reaches no Duck.
    expect(host.store.roomPostById("m-000000002-notplan")).toMatchObject({ threadOf: note.id, replyTo: note.id });
    await A.service.membership.changeRole(pondId, B.service.me.id, "viewer");
    await B.service.refresh(pondId);
    await rpost(B, "000000003-muted", { v: 1, id: "000000003-muted", text: "hm", at, replyTo: planId });
    await apply();
    expect(delivered).toEqual([]);
    expect(host.store.roomPostById("m-000000003-muted")).toBeNull();
    await A.service.membership.changeRole(pondId, B.service.me.id, "member");
    await B.service.refresh(pondId);
  });

  it("a Room published before these fields existed is written again once, so Members see its detail", async () => {
    const port = A.service.roomPort(pondId);
    const old = roomDocOf(host.store.roomPostById(planId)!, port.ownerId)!;
    delete old.detail;
    await port.put("room", planId, old);
    expect((await bSync.page(pondId)).posts.find((p) => p.id === planId)!.detail).toBeUndefined();
    // A restart of the Owner's Mac: a fresh sync learns what the cloud holds.
    const again = new RoomSync({
      service: A.service,
      room: host.room,
      tasks: host.tasks,
      store: host.store,
      now: () => clock.now,
    });
    await again.publish(pondId);
    expect((await bSync.page(pondId)).posts.find((p) => p.id === planId)!.detail).toContain("Plan: 1. fix hrefs");
  });

  it("answers over the host route with replyTo, and refuses one that is not a card id", async () => {
    const routes = new FlotillaRoutes({
      service: B.service,
      bridge: {} as FlotillaBridge,
      remoteOf: async () => null,
      startOwn: async () => ({ sessionId: "x" }),
      roomSync: bSync,
    });
    const call = async (body: Record<string, unknown>) => {
      let status = 0;
      await routes.handle({
        req: {} as never,
        res: {} as never,
        method: "POST",
        parts: ["ponds", pondId, "room"],
        url: new URL(`http://x/native/ponds/${pondId}/room`),
        body: async () => body,
        json: (s: number) => void (status = s),
      });
      return status;
    };
    expect(await call({ text: "ok", replyTo: planId })).toBe(202);
    expect(await call({ text: "bad", replyTo: "no way" })).toBe(400);
    expect(await call({ text: "bad", replyTo: 5 })).toBe(400);
  });
});

describe("a Member reacts, edits, deletes and replies in threads (19.5b)", () => {
  let A: Mac;
  let B: Mac;
  let C: Mac;
  let V: Mac;
  let pondId = "";
  let host: ReturnType<typeof ownerHost>;
  let bSync: RoomSync;
  let vSync: RoomSync;
  const apply = async () => {
    await A.service.pass(pondId);
    await A.service.applyQueuedActsOf(pondId);
    await host.sync.idle();
  };
  const posts = async (sync: RoomSync) => (await sync.page(pondId, { limit: 200 })).posts;

  beforeAll(async () => {
    process.env.SQUEAK_ROOM_POST_THREADS = "on";
    A = mac("Sibhi");
    B = mac("Aarav");
    C = mac("Cara");
    V = mac("Vera");
    host = ownerHost(A.service);
    pondId = (await A.service.createPond({ name: "Site", projectId: host.project.id })).id;
    await admit(A, pondId, B);
    await admit(A, pondId, C);
    await admit(A, pondId, V, "viewer");
    bSync = memberSync(B);
    vSync = memberSync(V);
    await A.service.setPresence(pondId, {});
  });
  afterAll(() => {
    delete process.env.SQUEAK_ROOM_POST_THREADS;
  });

  it("a reaction adds and toggles off, shows for everyone, and a repeat of the same act changes nothing", async () => {
    const note = host.room.personPost(host.project.id, "Footer first?");
    await apply();
    const on = { key: "react-key-0001", react: { postId: note.id, emoji: "👍", on: true } };
    await B.service.queueForOwner(pondId, on);
    await apply();
    expect((await posts(vSync)).find((p) => p.id === note.id)?.reactions).toEqual({ "👍": [B.service.me.id] });
    // The same act again, and the same state under a new key: still one reaction.
    await B.service.queueForOwner(pondId, on);
    await B.service.queueForOwner(pondId, { key: "react-key-0002", react: on.react });
    await apply();
    expect((await posts(bSync)).find((p) => p.id === note.id)?.reactions).toEqual({ "👍": [B.service.me.id] });
    await B.service.queueForOwner(pondId, { key: "react-key-0003", react: { ...on.react, on: false } });
    await apply();
    expect((await posts(bSync)).find((p) => p.id === note.id)?.reactions).toBeUndefined();
  });

  it("a viewer's reaction is refused", async () => {
    const note = host.room.personPost(host.project.id, "Viewer cannot react");
    await apply();
    await rawDoc(V, pondId, "rposts", "000000010-vreact", {
      v: 1,
      id: "000000010-vreact",
      text: "",
      at: clock.now,
      key: "react-viewer-01",
      react: { postId: note.id, emoji: "👍", on: true },
    });
    await apply();
    expect(host.store.postReactions([note.id]).size).toBe(0);
  });

  it("a Member reacts to and edits their own post in the Member's document; delete leaves a tombstone", async () => {
    const sent = await bSync.post(pondId, "my first words");
    await apply();
    const id = `m-${sent.id}`;
    await B.service.queueForOwner(pondId, { key: "edit-key-00001", editPost: { postId: id, text: "my better words" } });
    await B.service.queueForOwner(pondId, { key: "react-key-0010", react: { postId: id, emoji: "🎉", on: true } });
    await apply();
    const edited = (await posts(vSync)).find((p) => p.id === id)!;
    expect(edited).toMatchObject({ text: "my better words", reactions: { "🎉": [B.service.me.id] } });
    expect(edited.editedAt).toBeGreaterThan(0);
    await B.service.queueForOwner(pondId, { key: "delete-key-0001", deletePost: { postId: id } });
    await apply();
    const gone = (await posts(vSync)).find((p) => p.id === id)!;
    expect(gone.text).toBe("");
    expect(gone.deletedAt).toBeGreaterThan(0);
  });

  it("a Member cannot edit or delete another person's post", async () => {
    const note = host.room.personPost(host.project.id, "owner words");
    const theirs = await bSync.post(pondId, "Aarav words");
    await apply();
    await B.service.queueForOwner(pondId, { key: "edit-key-00002", editPost: { postId: note.id, text: "hijack" } });
    await B.service.queueForOwner(pondId, { key: "delete-key-0002", deletePost: { postId: note.id } });
    await C.service.queueForOwner(pondId, {
      key: "edit-key-00003",
      editPost: { postId: `m-${theirs.id}`, text: "hijack" },
    });
    await C.service.queueForOwner(pondId, { key: "delete-key-0003", deletePost: { postId: `m-${theirs.id}` } });
    await apply();
    expect(host.store.roomPostById(note.id)).toMatchObject({ text: "owner words", deletedAt: null });
    expect(host.store.roomPostById(`m-${theirs.id}`)).toMatchObject({ text: "Aarav words", deletedAt: null });
  });

  it("a Member's reply to a normal post is a thread reply, readable by every Member, and a repeat does not duplicate", async () => {
    const root = host.room.personPost(host.project.id, "Thread root");
    await apply();
    const sent = await bSync.post(pondId, "In the thread", root.id);
    await apply();
    const row = host.store.roomPostById(`m-${sent.id}`);
    expect(row).toMatchObject({ authorName: "Aarav", threadOf: root.id, replyTo: root.id });
    // A Duck's update on the same thread reaches Members too.
    host.room.post({
      projectId: host.project.id,
      author: { kind: "agent", id: "sess-9", name: "Maple" },
      sessionId: "sess-9",
      kind: "message",
      text: "Update from a Duck",
      threadOf: root.id,
    });
    await apply();
    const seen = await posts(vSync);
    expect(seen.find((p) => p.id === `m-${sent.id}`)).toMatchObject({ threadOf: root.id, text: "In the thread" });
    expect(seen.find((p) => p.text === "Update from a Duck")?.threadOf).toBe(root.id);
    await apply();
    expect((await posts(vSync)).filter((p) => p.text === "In the thread")).toHaveLength(1);
  });

  it("with the flag off, a Member's react changes nothing and a reply to a normal post is dropped", async () => {
    const note = host.room.personPost(host.project.id, "Flag off");
    await apply();
    process.env.SQUEAK_ROOM_POST_THREADS = "off";
    try {
      await B.service.queueForOwner(pondId, {
        key: "react-key-0020",
        react: { postId: note.id, emoji: "👍", on: true },
      });
      const sent = await bSync.post(pondId, "no thread", note.id);
      await apply();
      expect(host.store.postReactions([note.id]).size).toBe(0);
      expect(host.store.roomPostById(`m-${sent.id}`)).toBeNull();
    } finally {
      delete process.env.SQUEAK_ROOM_POST_THREADS;
    }
  });
});

describe("a Member's Room documents", () => {
  it("reads the new fields, drops a wrong one without losing the post, and still reads an older document", () => {
    const post = {
      v: 1,
      seq: 3,
      id: "p1",
      author: { kind: "agent", name: "Maple" },
      kind: "plan",
      level: "room",
      text: "Plan",
      at: 5,
    };
    expect(readRoomDoc(post)).toEqual(post);
    const full = {
      ...post,
      detail: "body",
      replyTo: "p0",
      canvases: [{ id: "c1", title: "Deck", artboards: 2 }],
    };
    expect(readRoomDoc(full)).toEqual(full);
    expect(readRoomDoc({ ...full, detail: 7, replyTo: "bad id", canvases: [{ id: 1 }, full.canvases[0]] })).toEqual({
      ...post,
      canvases: full.canvases,
    });
    expect(readInboxDoc({ v: 1, id: "p1", text: "hi", at: 5, replyTo: "p0" })).toEqual({
      v: 1,
      id: "p1",
      text: "hi",
      at: 5,
      replyTo: "p0",
    });
    expect(readInboxDoc({ v: 1, id: "p1", text: "hi", at: 5, replyTo: "bad id" })).toEqual({
      v: 1,
      id: "p1",
      text: "hi",
      at: 5,
    });
  });
});

describe("a Member's Tasks are never held for the Owner's approval", () => {
  let A: Mac;
  let B: Mac;
  let pondId = "";
  let host: ReturnType<typeof ownerHost>;
  let bSync: RoomSync;

  const apply = async () => {
    await A.service.pass(pondId);
    await host.sync.idle();
  };

  beforeAll(async () => {
    A = mac("Sibhi");
    B = mac("Aarav");
    host = ownerHost(A.service);
    pondId = (await A.service.createPond({ name: "Site", projectId: host.project.id })).id;
    await admit(A, pondId, B);
    bSync = memberSync(B);
    // The Owner's Mac watches its Room for "make it a task", as the host does.
    host.tasks.attach(host.room as never);
    await A.service.setPresence(pondId, {});
  });

  it("a Member has no per-Member switch: the view carries no canStartTasks", async () => {
    const view = (await A.service.view(pondId)).members.find((m) => m.id === B.service.me.id)!;
    expect(view).not.toHaveProperty("canStartTasks");
    expect(view).not.toHaveProperty("caps");
    expect(view.can).toMatchObject({ "answer-question": true });
  });

  it("Make task from a Member's Mac is made by the Owner's Mac and is not held for approval (13.1b)", async () => {
    const said = await bSync.post(pondId, "The footer links point nowhere");
    await apply();
    const postId = `m-${said.id}`;
    const queued = await bSync.makeTask(pondId, postId);
    expect(queued.offline).toBe(false);
    // Not a Task until the Owner's Mac applies it.
    expect((await bSync.page(pondId)).tasks).toEqual([]);
    await apply();
    expect(await new RtdbRest(url).list(`channels/${pondId}/rposts`)).toEqual([]);
    const made = host.tasks.list(host.project.id).find((t) => t.messageId === postId)!;
    expect(made.approval).toBeUndefined();
    const mine = (await bSync.page(pondId)).tasks.find((t) => t.id === made.id)!;
    expect(mine.needsApproval).toBeUndefined();
  });

  it("a Member's 'make it a task' words make a Task the same way, not held", async () => {
    const said = await bSync.post(pondId, "make it a task: fix the footer links");
    await apply();
    const made = host.tasks.list(host.project.id).find((t) => t.messageId === `m-${said.id}`)!;
    expect(made.approval).toBeUndefined();
    expect((await bSync.page(pondId)).tasks.find((t) => t.id === made.id)?.needsApproval).toBeUndefined();
  });

  it("under startDucks room (the default) a Member's Make task is not held: the Room's decider starts the Duck", async () => {
    await A.service.setPolicy(pondId, { startDucks: "room" });
    try {
      const said = await bSync.post(pondId, "Please look at the sitemap");
      await apply();
      await bSync.makeTask(pondId, `m-${said.id}`);
      await apply();
      const made = host.tasks.list(host.project.id).find((t) => t.messageId === `m-${said.id}`)!;
      expect(made.approval).toBeUndefined();
      // The Member's page says what the policy lets them do in the Room.
      expect((await bSync.page(pondId)).can).toEqual({ "post-room": true, "make-task": true });
    } finally {
      await A.service.setPolicy(pondId, { startDucks: "members" });
    }
  });

  it("a viewer cannot make a Task, and a Make task written past the check is dropped", async () => {
    const V = mac("Vera");
    await admit(A, pondId, V, "viewer");
    const vSync = memberSync(V);
    await expect(vSync.makeTask(pondId, "anything")).rejects.toThrow(/viewer can only watch/);
    const target = host.room.personPost(host.project.id, "Please check the sitemap");
    const id = `${clock.now.toString(36).padStart(9, "0")}-${randomId(6)}`;
    await rawDoc(V, pondId, "rposts", id, { v: 1, id, text: "", at: clock.now, task: { messageId: target.id } });
    await apply();
    expect(host.tasks.list(host.project.id).some((t) => t.messageId === target.id)).toBe(false);
    expect(await new RtdbRest(url).list(`channels/${pondId}/rposts`)).toEqual([]);
  });

  it("answers over the host route with a strict body, and refuses a bad message id", async () => {
    const routes = new FlotillaRoutes({
      service: B.service,
      bridge: {} as FlotillaBridge,
      remoteOf: async () => null,
      startOwn: async () => ({ sessionId: "x" }),
      roomSync: bSync,
    });
    const call = async (body: Record<string, unknown>) => {
      let out: { status: number; body: Record<string, unknown> } | null = null;
      await routes.handle({
        req: {} as never,
        res: {} as never,
        method: "POST",
        parts: ["ponds", pondId, "room", "tasks"],
        url: new URL(`http://x/native/ponds/${pondId}/room/tasks`),
        body: async () => body,
        json: (status: number, b: unknown) => void (out = { status, body: b as Record<string, unknown> }),
      });
      return out as unknown as { status: number; body: Record<string, unknown> };
    };
    const ok = await call({ messageId: "p1" });
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({ queued: true });
    expect((await call({ messageId: "p1", extra: 1 })).status).toBe(400);
    expect((await call({ messageId: 7 })).status).toBe(400);
  });
});

describe("Room documents are checked as they are read", () => {
  it("rejects anything but the shapes Swift and Node share", () => {
    const post = {
      v: 1,
      seq: 3,
      id: "p1",
      author: { kind: "person", id: "m1", name: "Aarav" },
      kind: "message",
      level: "room",
      text: "hi",
      at: 5,
    };
    expect(readRoomDoc(post)).toEqual(post);
    expect(readRoomDoc({ ...post, level: "agents" })).toBeNull();
    expect(readRoomDoc({ ...post, v: 2 })).toBeNull();
    expect(readRoomDoc({ ...post, seq: 0 })).toBeNull();
    expect(readRoomDoc({ ...post, author: { kind: "squeak", name: "Squeak" } })).toBeNull();
    expect(readRoomDoc({ ...post, id: "bad id" })).toBeNull();
    expect(readInboxDoc({ v: 1, id: "p1", text: "hi", at: 5 })).toEqual({ v: 1, id: "p1", text: "hi", at: 5 });
    expect(readInboxDoc({ v: 1, id: "p1", text: 7, at: 5 })).toBeNull();
    expect(readInboxDoc({ v: 1, id: "p1", text: "", at: 5, task: { messageId: "p0" } })).toEqual({
      v: 1,
      id: "p1",
      text: "",
      at: 5,
      task: { messageId: "p0" },
    });
    expect(readInboxDoc({ v: 1, id: "p1", text: "", at: 5, task: { messageId: 4 } })).toBeNull();
    const task = {
      v: 1,
      id: "t1",
      messageId: "p1",
      title: "Fix",
      text: "Fix it",
      state: "working",
      createdAt: 1,
      updatedAt: 2,
    };
    expect(readRoomTaskDoc(task)).toEqual(task);
    expect(readRoomTaskDoc({ ...task, needsApproval: { name: "Aarav" } })).toEqual({
      ...task,
      needsApproval: { name: "Aarav" },
    });
    expect(readRoomTaskDoc({ ...task, needsApproval: "yes" })).toBeNull();
    expect(readRoomTaskDoc({ ...task, state: "open" })).toBeNull();
    expect(readRoomTaskDoc({ ...task, updatedAt: "x" })).toBeNull();
  });
});

/** A document written the way a client would, signed as `who`, with whatever body it likes. */
async function rawDoc(who: Mac, pondId: string, kind: string, docId: string, value: unknown) {
  const identity = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "identity.json"), "utf8")).identity;
  const pond = JSON.parse(fs.readFileSync(path.join(who.dir, "flotilla", "ponds.json"), "utf8")).ponds[pondId];
  const docPath = `channels/${pondId}/${kind}/${docId}`;
  const box = `${pond.current}.${sealAt(pond.keys[String(pond.current)], docPath, value)}`;
  await new RtdbRest(url).set(docPath, {
    box,
    sig: signText(identity.privateKey, signedText(docPath, box)),
    device: who.service.me.id,
    at: clock.now,
  });
}

const rawInbox = (who: Mac, pondId: string, id: string, text: string, at = clock.now) =>
  rawDoc(who, pondId, "rposts", id, { v: 1, id, text, at });

describe("a Member decides on a work card (Room v3)", () => {
  let A: Mac;
  let B: Mac;
  let pondId = "";
  let host: ReturnType<typeof ownerHost>;
  let bSync: RoomSync;
  const responded: Array<{ id: string; approver: unknown }> = [];
  let taskId = "";
  let chatId = "";

  const apply = async () => {
    await A.service.pass(pondId);
    await host.sync.idle();
  };
  const ask = (command: string) => host.store.createRequest(chatId, "tool", { toolName: "Bash", input: { command } });

  beforeAll(async () => {
    A = mac("Sibhi");
    B = mac("Aarav");
    host = ownerHost(A.service);
    pondId = (await A.service.createPond({ name: "Cards", projectId: host.project.id })).id;
    await admit(A, pondId, B);
    bSync = memberSync(B);
    host.tasks.attach(host.room as never);
    Object.assign<DecidePorts, DecidePorts>(host.ports, {
      respond: (id, input) => {
        responded.push({ id, approver: (input as { approver?: unknown }).approver });
        host.store.resolveRequest(id, input as never);
        return null;
      },
    });
    const chat = host.store.createSession({
      cwd: host.store.getProject(host.project.id)!.rootPath,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Pip",
    });
    chatId = chat.id;
    taskId = "task-card-1";
    host.store.saveRoomTask({
      id: taskId,
      projectId: host.project.id,
      messageId: "p1",
      updatedAt: clock.now,
      data: JSON.stringify({
        id: taskId,
        messageId: "p1",
        text: "Notarise 0.2.55",
        title: "Notarise 0.2.55",
        state: "working",
        discussion: [],
        createdAt: clock.now,
        updatedAt: clock.now,
        handedTo: { sessionId: chatId, title: "Pip", newThread: false },
      }),
    });
    await A.service.setPresence(pondId, {});
  });

  it("is applied by the Owner's Mac as that Member: the card names them, and a replay under the same key does nothing", async () => {
    const q = ask("notarytool submit");
    const sent = await bSync.decide(pondId, taskId, { action: "allow", requestId: q.id, key: "member-card-0001" });
    expect(sent.offline).toBe(false);
    // Nothing is decided until the Owner's Mac applies it.
    expect(host.tasks.get(taskId)!.task.decisions).toBeUndefined();
    await apply();
    expect(responded).toEqual([{ id: q.id, approver: { id: B.service.me.id, name: "Aarav", kind: "person" } }]);
    expect(host.tasks.get(taskId)!.task.decisions).toEqual([
      expect.objectContaining({ kind: "allow", by: { id: B.service.me.id, name: "Aarav" } }),
    ]);
    // The same key again (a retry under a new document): applied once.
    await bSync.decide(pondId, taskId, { action: "allow", requestId: q.id, key: "member-card-0001" });
    await apply();
    expect(responded).toHaveLength(1);
    expect(host.tasks.get(taskId)!.task.decisions).toHaveLength(1);
  });

  it("a viewer cannot decide, and a decision written past the check is dropped", async () => {
    const V = mac("Vera");
    await admit(A, pondId, V, "viewer");
    const vSync = memberSync(V);
    await expect(vSync.decide(pondId, taskId, { action: "retry" })).rejects.toThrow(/viewer can only watch/);
    const q = ask("rm -rf build");
    const id = `${clock.now.toString(36).padStart(9, "0")}-${randomId(6)}`;
    await rawDoc(V, pondId, "rposts", id, {
      v: 1,
      id,
      text: "",
      at: clock.now,
      card: { taskId, action: "deny", requestId: q.id },
    });
    await apply();
    expect(responded).toHaveLength(1);
    expect(host.tasks.get(taskId)!.task.denied).toBeUndefined();
  });

  it("answers over the host route with a strict body, and refuses a bad action", async () => {
    const routes = new FlotillaRoutes({
      service: B.service,
      bridge: {} as FlotillaBridge,
      remoteOf: async () => null,
      startOwn: async () => ({ sessionId: "x" }),
      roomSync: bSync,
    });
    const call = async (parts: string[], method: string, body: Record<string, unknown>, query = "") => {
      let out: { status: number; body: Record<string, unknown> } | null = null;
      await routes.handle({
        req: {} as never,
        res: {} as never,
        method,
        parts,
        url: new URL(`http://x/native/${parts.join("/")}${query}`),
        body: async () => body,
        json: (status: number, b: unknown) => void (out = { status, body: b as Record<string, unknown> }),
      });
      return out as unknown as { status: number; body: Record<string, unknown> };
    };
    const base = ["ponds", pondId, "room", "tasks", taskId];
    const ok = await call(base, "POST", { action: "changes", text: "Also the docs" });
    expect(ok.status).toBe(202);
    expect(ok.body).toMatchObject({ queued: true });
    expect((await call(base, "POST", { action: "retry", extra: 1 })).status).toBe(400);
    expect((await call(base, "POST", { action: "explode" })).status).toBe(400);
    // The Member's own "while you were away": needs a read time.
    const away = await call(["ponds", pondId, "room", "away"], "GET", {}, "?since=0");
    expect(away.status).toBe(200);
    expect(away.body).toMatchObject({ since: 0, items: expect.any(Array) });
    expect((await call(["ponds", pondId, "room", "away"], "GET", {})).status).toBe(400);
  });
});

describe("the Member publish reads the Room through RoomView", () => {
  const DAY = 86_400_000;
  let A: Mac;
  let host: ReturnType<typeof ownerHost>;
  let pondId = "";

  beforeAll(async () => {
    A = mac("Sibhi");
    host = ownerHost(A.service);
    pondId = (await A.service.createPond({ name: "View", projectId: host.project.id })).id;
  });

  const cloud = async (kind: "room" | "rtasks") => (await A.service.roomPort(pondId).list(kind)).map((d) => d.id);

  it("a settled card 3 days old is published as a Task document, so a Member sees it", async () => {
    const created = clock.now - 3 * DAY;
    const task: RoomTask = {
      id: "t-old",
      messageId: "p-old",
      text: "Fix the footer links",
      title: "Fix the footer links",
      state: "done",
      discussion: [],
      createdAt: created,
      updatedAt: created,
      handedTo: { sessionId: "s-old", title: "Pip", newThread: false },
    };
    host.store.saveRoomTask({
      id: task.id,
      projectId: host.project.id,
      messageId: task.messageId,
      data: JSON.stringify(task),
      updatedAt: task.updatedAt,
    });
    await host.sync.publish(pondId);
    expect(await cloud("rtasks")).toHaveLength(1);
    const [doc] = await A.service.roomPort(pondId).list("rtasks");
    expect(readRoomTaskDoc(doc!.value)).toMatchObject({ messageId: "p-old", state: "done" });
  });

  it("an absorbed post is never published, and one published before it was absorbed is deleted from the cloud", async () => {
    const kept = host.room.personPost(host.project.id, "stays a message");
    const replaced = host.room.personPost(host.project.id, "a card replaces this");
    await host.sync.publish(pondId);
    expect(await cloud("room")).toEqual(expect.arrayContaining([kept.id, replaced.id]));
    host.store.absorbRoomPosts("t-card", [replaced.id]);
    await host.sync.publish(pondId);
    const after = await cloud("room");
    expect(after).toContain(kept.id);
    expect(after).not.toContain(replaced.id);
    // a fresh sync (a restart of the Owner's Mac) does not publish it either
    const again = new RoomSync({
      service: A.service,
      room: host.room,
      tasks: host.tasks,
      store: host.store,
      now: () => clock.now,
    });
    await again.publish(pondId);
    expect(await cloud("room")).not.toContain(replaced.id);
  });
});

describe("a working Task's ambient card progress is written at most once every 15 s", () => {
  let A: Mac;
  let host: ReturnType<typeof ownerHost>;
  let pondId = "";
  let sync: RoomSync;
  let tasks: unknown[] = [];
  const doc = (over: Record<string, unknown> = {}, card: Record<string, unknown> = {}) => ({
    id: "t-amb",
    messageId: "p-amb",
    text: "Fix",
    title: "Fix",
    state: "working",
    createdAt: 1,
    updatedAt: clock.now,
    card: {
      id: "t-amb",
      postId: "p-amb",
      title: "Fix",
      askedBy: { kind: "person", id: "u1", name: "Asha" },
      duck: { duckId: "d1", name: "Pip", sessionId: "chat" },
      status: "working",
      stepCount: 1,
      currentStep: "Reading",
      files: [{ path: "a.ts", edited: true, added: 1, removed: 0 }],
      startedAt: 1,
      decisions: [],
      version: 1,
      settled: false,
      ...card,
    },
    ...over,
  });
  let puts = 0;
  const putsOf = () => puts;

  beforeAll(async () => {
    A = mac("Sibhi");
    host = ownerHost(A.service);
    // The host's own sync would publish the real (empty) view on a pass and delete the fake Task: only `sync` publishes here.
    host.sync.stop();
    pondId = (await A.service.createPond({ name: "Ambient", projectId: host.project.id })).id;
    const real = A.service.roomPort.bind(A.service);
    vi.spyOn(A.service, "roomPort").mockImplementation((id: string) => {
      const port = real(id);
      return {
        ...port,
        put: (kind: string, docId: string, v: unknown) => {
          if (kind === "rtasks" && docId === "t-amb") puts += 1;
          return port.put(kind, docId, v);
        },
      };
    });
    const view = { read: () => ({ rows: [], tasks }) } as unknown as RoomView;
    sync = new RoomSync({
      service: A.service,
      room: host.room,
      tasks: host.tasks,
      store: host.store,
      view,
      now: () => clock.now,
      debounceMs: 1,
    });
  });
  afterAll(() => {
    sync.stop();
    vi.restoreAllMocks();
  });

  it("holds ambient-only changes, writes other changes at once, and schedules the final state", async () => {
    tasks = [doc()];
    await sync.publish(pondId);
    expect(putsOf()).toBe(1);

    // step, step count, version and file counts change every second: nothing is written inside the 15 s
    const timers = vi.spyOn(globalThis, "setTimeout");
    for (let i = 2; i <= 6; i++) {
      clock.now += 1_000;
      tasks = [
        doc(
          {},
          {
            stepCount: i,
            currentStep: `Step ${i}`,
            version: i,
            files: [{ path: "a.ts", edited: true, added: i, removed: 1 }],
          },
        ),
      ];
      await sync.publish(pondId);
    }
    expect(putsOf()).toBe(1);
    // a publish is owed once the throttle runs out
    const owed = timers.mock.calls.find(
      ([, ms]) => typeof ms === "number" && ms > 9_000 && ms <= AMBIENT_TASK_WRITE_MS + 5,
    );
    expect(owed).toBeDefined();
    timers.mockRestore();

    // any other change writes at once
    clock.now += 1_000;
    tasks = [
      doc({}, { stepCount: 7, status: "asking", moment: { kind: "approval", requestId: "r1", text: "Run it?" } }),
    ];
    await sync.publish(pondId);
    expect(putsOf()).toBe(2);
    clock.now += 1_000;
    tasks = [doc({ state: "done" }, { stepCount: 8, status: "done", settled: true, outcome: "Done" })];
    await sync.publish(pondId);
    expect(putsOf()).toBe(3);
  });

  it("writes the held final state once the throttle has run out", async () => {
    clock.now += 60_000;
    tasks = [doc({}, { stepCount: 20, version: 20 })];
    await sync.publish(pondId);
    const before = putsOf();
    tasks = [doc({}, { stepCount: 21, version: 21, currentStep: "Last" })];
    clock.now += 1_000;
    await sync.publish(pondId);
    expect(putsOf()).toBe(before);
    clock.now += AMBIENT_TASK_WRITE_MS;
    await sync.publish(pondId);
    expect(putsOf()).toBe(before + 1);
    const [raw] = (await A.service.roomPort(pondId).list("rtasks")).filter((d) => d.id === "t-amb");
    expect(readRoomTaskDoc(raw!.value)!.card).toMatchObject({ stepCount: 21, currentStep: "Last" });
  });

  it("the trailing publish fires by itself", async () => {
    clock.now += 60_000;
    tasks = [doc({}, { stepCount: 30, version: 30 })];
    await sync.publish(pondId);
    const before = putsOf();
    const timers = vi.spyOn(globalThis, "setTimeout");
    tasks = [doc({}, { stepCount: 31, version: 31, currentStep: "Final" })];
    clock.now += 2_000;
    await sync.publish(pondId);
    expect(putsOf()).toBe(before);
    const fire = timers.mock.calls.filter(([, ms]) => typeof ms === "number" && ms > 9_000).at(-1)![0] as () => void;
    timers.mockRestore();
    clock.now += AMBIENT_TASK_WRITE_MS;
    fire();
    await vi.waitFor(() => expect(putsOf()).toBe(before + 1));
  });
});
