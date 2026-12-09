import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FakeRtdb } from "../remote/fake-rtdb.js";
import { RtdbRest } from "../remote/rtdb-rest.js";
import { Room } from "../native/room.js";
import type { DecidePorts } from "../native/room-task-decide.js";
import { RoomTasks, type RoomTask } from "../native/room-tasks.js";
import { NativeStore } from "../native/store.js";
import type { SessionRow } from "../native/types.js";
import { randomId, sealAt, signedText, signText } from "./crypto.js";
import { FlotillaRoutes } from "./mount.js";
import { FlotillaService, type LivePresence } from "./service.js";
import { readRoomTaskDoc, RoomSync, ownerOfflineLine } from "./room-sync.js";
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
});
