import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { NewRoomPost } from "../native/room.js";
import { NativeStore, type RoomPostRow } from "../native/store.js";
import { duckImageUrl } from "../shared/duck-colour.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import type { Role } from "../shared/pond-wire.js";
import { MirrorStore, OUTBOX_WINDOW_MS } from "./mirror-store.js";
import type { MirrorAdapter, MirrorMessage } from "./mirror-types.js";
import { RoomMirror } from "./room-mirror.js";
import { logger } from "../utils/logger.js";

const dirs: string[] = [];
/** Each Duck's own colour seed, by the author id its posts carry (never the session id). */
const DUCK_SEEDS: Record<string, string> = { s1: "seed-pip", s2: "seed-bo" };
beforeEach(() => {
  // A post is an updatable card only under the `roomCards` flag (the Room's own `toRoomPost` rule).
  vi.stubEnv("SQUEAK_ROOM_CARDS", "on");
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

class FakeAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  posts: { target: string; msg: MirrorMessage }[] = [];
  edits: { id: string; msg: MirrorMessage }[] = [];
  nextId: string | null | undefined = undefined;
  failEdit = false;
  /** Posts that throw before the next one is accepted (a network that is down). */
  failPosts = 0;
  gate: Promise<void> | null = null;
  n = 0;
  /** False: the platform's handler is out of date and nothing can be written. */
  writable = true;
  batch?: NonNullable<MirrorAdapter["batch"]> | undefined;
  constructor(readonly capabilities: { edit: boolean; customSender: boolean; threads?: boolean }) {}
  ready() {
    return this.writable;
  }
  async post(target: string, msg: MirrorMessage) {
    if (this.gate) await this.gate;
    if (this.failPosts > 0) {
      this.failPosts--;
      throw new Error("network down");
    }
    this.posts.push({ target, msg });
    return this.nextId === undefined ? `ext${++this.n}` : this.nextId;
  }
  deletes: { id: string; thread: unknown }[] = [];
  async delete(_t: string, id: string, thread?: unknown) {
    this.deletes.push({ id, thread });
    return true;
  }
  async edit(_t: string, id: string, msg: MirrorMessage) {
    if (this.failEdit) return false;
    this.edits.push({ id, msg });
    return true;
  }
}

function setup(opts: { adapter?: FakeAdapter; role?: Role | null; linked?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-"));
  dirs.push(dir);
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-"));
  dirs.push(dir2);
  const other = store.createProject({ name: "app", rootPath: dir2, defaultBranch: "main", kind: "folder" });
  const db = new Database(":memory:");
  const mstore = new MirrorStore(db);
  const room = Object.assign(new EventEmitter(), {
    post(input: NewRoomPost): RoomPostRow {
      const existing = input.id ? store.roomPostById(input.id) : null;
      if (existing) return existing;
      const row = store.addRoomPost({
        ...(input.id ? { id: input.id } : {}),
        projectId: input.projectId,
        authorKind: input.author.kind,
        authorId: input.author.id ?? null,
        authorName: input.author.name,
        sessionId: input.sessionId ?? null,
        kind: input.kind,
        level: input.level ?? "room",
        text: input.text,
        toSessionId: null,
        ...(input.threadOf ? { threadOf: input.threadOf } : {}),
        at: input.at ?? Date.now(),
      });
      room.emit("post", row);
      return row;
    },
    replyRef: (_projectId: string, id: string) => ({ threadOf: id }),
    editPost: (id: string, actor: { id: string }, text: unknown) => {
      const r = store.roomPostById(id)!;
      if ((r.authorId ?? "owner") !== actor.id) throw new Error("You can only change your own posts.");
      store.editRoomPost(id, String(text), Date.now());
      return store.roomPostById(id)!;
    },
    deletePost: (id: string, actor: { id: string }) => {
      const r = store.roomPostById(id)!;
      if ((r.authorId ?? "owner") !== actor.id) throw new Error("You can only change your own posts.");
      store.tombstoneRoomPost(id, Date.now());
      return store.roomPostById(id)!;
    },
    senderName: (r: RoomPostRow) => r.authorName,
    // A Duck is known by its post's author id here; the colour seed is its own, never the session id.
    colourSeedOf: (r: RoomPostRow) => (r.authorKind === "agent" ? (DUCK_SEEDS[r.authorId ?? ""] ?? null) : null),
  });
  const adapter = opts.adapter ?? new FakeAdapter({ edit: true, customSender: true });
  const posted: NewRoomPost[] = [];
  const realPost = room.post.bind(room);
  room.post = (i: NewRoomPost) => (posted.push(i), realPost(i));
  const mirror = new RoomMirror({
    room,
    feed: { store, turnsOf: () => [] },
    store: mstore,
    adapters: [adapter],
    accounts: { accountOf: (_p, org, user) => (opts.linked === false ? null : `acct-${org}-${user}`) },
    members: {
      memberOf: (_pond, accountId) =>
        opts.role === null ? null : { memberId: `m-${accountId}`, role: opts.role ?? "member" },
      policyOf: () => DEFAULT_POLICY,
    },
    postById: (id) => store.roomPostById(id),
    duckImageUrl,
    sleep: async () => {},
  });
  const stop = mirror.start();
  mstore.setBinding({ pondId: project.id, platform: "cliq", target: "chan", enabled: true });
  const add = (over: Partial<Parameters<NativeStore["addRoomPost"]>[0]> = {}): RoomPostRow =>
    store.addRoomPost({
      projectId: project.id,
      authorKind: "agent",
      authorId: "s1",
      authorName: "Pip",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "hello",
      toSessionId: null,
      at: Date.now(),
      ...over,
    });
  const emit = (row: RoomPostRow, ev: "post" | "post-updated" = "post") => room.emit(ev, row);
  const cardOf = (row: RoomPostRow, text: string) => {
    const fresh = { ...row, text, card: JSON.stringify({ headline: "Milestone", status: "Done", points: [] }) };
    return fresh;
  };
  return { store, project, other, mstore, room, adapter, mirror, stop, add, emit, cardOf, posted, db };
}

describe("RoomMirror outbound: a stale handler and batches", () => {
  it("a stale handler pauses the lane and loses nothing; once it is current again everything goes out in order", async () => {
    const t = setup();
    t.adapter.writable = false;
    t.emit(t.add({ text: "one" }));
    t.emit(t.add({ text: "two" }));
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(0);
    expect(t.mstore.outboxCount()).toBe(2);
    t.adapter.writable = true;
    t.mirror.resume("cliq");
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.text)).toEqual(["one", "two"]);
    expect(t.mstore.outboxCount()).toBe(0);
  });

  it("queued posts go out as one batch, in order, each with the id the platform gave it", async () => {
    const a = new FakeAdapter({ edit: true, customSender: true });
    const sent: string[][] = [];
    a.batch = {
      limit: 8,
      accepts: () => true,
      send: async (_t, msgs) => {
        sent.push(msgs.map((m) => m.text));
        return msgs.map((_m, i) => ({ id: `b${sent.length}_${i}` }));
      },
    };
    const t = setup({ adapter: a });
    a.writable = false;
    const rows = ["one", "two", "three"].map((text) => t.add({ text }));
    for (const r of rows) t.emit(r);
    await t.mirror.idle();
    a.writable = true;
    t.mirror.resume("cliq");
    await t.mirror.idle();
    expect(sent).toEqual([["one", "two", "three"]]);
    expect(rows.map((r) => t.mstore.externalIdOf("cliq", t.project.id, r.id))).toEqual(["b1_0", "b1_1", "b1_2"]);
    expect(t.mstore.outboxCount()).toBe(0);
  });

  it("a batch refused at its third post: the first two are done, the third is dead-lettered, the rest go in the next batch", async () => {
    const a = new FakeAdapter({ edit: true, customSender: true });
    const sent: string[][] = [];
    a.batch = {
      limit: 8,
      accepts: () => true,
      send: async (_t, msgs) => {
        sent.push(msgs.map((m) => m.text));
        return [{ id: "x1" }, { id: "x2" }, { refused: "Cliq refused the post" }];
      },
    };
    const t = setup({ adapter: a });
    a.writable = false;
    for (const text of ["one", "two", "three", "four"]) t.emit(t.add({ text }));
    await t.mirror.idle();
    a.writable = true;
    t.mirror.resume("cliq");
    await t.mirror.idle();
    // The one post left is not worth a batch: it goes the ordinary way.
    expect(sent).toEqual([["one", "two", "three", "four"]]);
    expect(t.adapter.posts.map((p) => p.msg.text)).toEqual(["four"]);
    expect(t.mstore.deadLetters("cliq", t.project.id).map((d) => d.reason)).toEqual(["Cliq refused the post"]);
    expect(t.mstore.outboxCount()).toBe(0);
  });
});

describe("RoomMirror outbound", () => {
  it("mirrors a room-level message and skips agents-level posts", async () => {
    const t = setup();
    t.emit(t.add({ text: "hi" }));
    t.emit(t.add({ level: "agents", text: "private" }));
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.text)).toEqual(["hi"]);
    expect(t.adapter.posts[0]!.msg.sender).toEqual({
      kind: "duck",
      name: "Pip",
      colourSeed: "seed-pip",
      avatarUrl: duckImageUrl("seed-pip"),
    });
  });

  it("gives each Duck its own picture from its own colour seed, and none when the seed is unknown", async () => {
    const t = setup();
    t.emit(t.add({ authorId: "s1", authorName: "Pip", text: "one" }));
    t.emit(t.add({ authorId: "s2", authorName: "Bo", text: "two" }));
    t.emit(t.add({ authorId: "ghost", authorName: "Zed", text: "three" }));
    await t.mirror.idle();
    const senders = t.adapter.posts.map((p) => p.msg.sender);
    expect(senders[0]!.avatarUrl).toBe(duckImageUrl("seed-pip"));
    expect(senders[1]!.avatarUrl).toBe(duckImageUrl("seed-bo"));
    expect(duckImageUrl("seed-pip")).not.toBe(duckImageUrl("seed-bo"));
    expect(senders[2]).toEqual({ kind: "duck", name: "Zed" });
  });

  it("leaves the owner's posts and a linked person's \"via Squeak\" posts without a Duck picture", async () => {
    const t = setup();
    t.emit(t.add({ authorKind: "person", authorId: "owner", authorName: "Sam", text: "mine" }));
    t.emit(t.add({ authorKind: "person", authorId: "acct-1", authorName: "Asha", text: "hers" }));
    await t.mirror.idle();
    expect(t.adapter.posts[0]!.msg.sender).toEqual({ kind: "person", name: "Sam", self: true });
    expect(t.adapter.posts[1]!.msg.sender).toEqual({ kind: "person", name: "Asha \u00b7 via Squeak" });
  });

  it("skips working lines", async () => {
    const t = setup();
    t.emit(t.add({ kind: "working", text: "took it" }));
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(0);
  });

  it("uses the custom sender when the platform has one, a bold prefix when not", async () => {
    const custom = setup();
    custom.emit(custom.add({ text: "a" }));
    await custom.mirror.idle();
    expect(custom.adapter.posts[0]!.msg.text).toBe("a");

    const plain = setup({ adapter: new FakeAdapter({ edit: true, customSender: false }) });
    plain.emit(plain.add({ text: "a" }));
    await plain.mirror.idle();
    expect(plain.adapter.posts[0]!.msg.text).toBe("**Pip:** a");
  });

  it("never edits a chat line: its post-updated is ignored", async () => {
    const t = setup();
    const row = t.add({ text: "a" });
    t.emit(row);
    await t.mirror.idle();
    t.emit({ ...row, text: "a (edited)" }, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.edits).toHaveLength(0);
    expect(t.adapter.posts).toHaveLength(1);
  });

  it("never edits a Duck line that later gains a card, and posts nothing new", async () => {
    const t = setup();
    const row = t.add({ text: "a line" });
    t.emit(row);
    await t.mirror.idle();
    t.emit(t.cardOf(row, "a line, summarised"), "post-updated");
    await t.mirror.idle();
    expect(t.adapter.edits).toHaveLength(0);
    expect(t.adapter.posts).toHaveLength(1);
    expect(t.adapter.posts[0]!.msg.sender.kind).toBe("duck");
  });

  it("keeps a line a line even when its id was never found", async () => {
    const a = new FakeAdapter({ edit: true, customSender: true });
    a.nextId = null;
    const t = setup({ adapter: a });
    const row = t.add({ text: "a line" });
    t.emit(row);
    await t.mirror.idle();
    t.emit(t.cardOf(row, "summarised"), "post-updated");
    await t.mirror.idle();
    expect(a.posts).toHaveLength(1);
    expect(a.edits).toHaveLength(0);
  });

  it("treats an update of a never-sent post as its first send", async () => {
    const t = setup();
    const row = t.cardOf(t.add({ text: "x" }), "x");
    t.emit(row, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(1);
    expect(t.mstore.kindOf("cliq", t.project.id, row.id)).toBe("card");
  });

  it("posts a card as Squeak with the Duck's name first, then edits it in place", async () => {
    const t = setup();
    const row = t.cardOf(t.add({ text: "working" }), "working");
    t.emit(row);
    await t.mirror.idle();
    expect(t.adapter.posts[0]!.msg.sender).toEqual({ kind: "room", name: "Squeak" });
    expect(t.adapter.posts[0]!.msg.text).toBe("**Pip**\nworking");
    t.emit(t.cardOf(row, "done"), "post-updated");
    await t.mirror.idle();
    expect(t.adapter.edits).toEqual([{ id: "ext1", msg: expect.objectContaining({ text: "**Pip**\ndone" }) }]);
    expect(t.adapter.posts).toHaveLength(1);
  });

  it("posts a new line for a card update when the platform cannot edit", async () => {
    const t = setup({ adapter: new FakeAdapter({ edit: false, customSender: true }) });
    const row = t.cardOf(t.add(), "one");
    t.emit(row);
    t.emit(t.cardOf(row, "two"), "post-updated");
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.text)).toEqual(["**Pip**\none", "**Pip**\ntwo"]);
  });

  it("posts a new line when the id was never found", async () => {
    const a = new FakeAdapter({ edit: true, customSender: true });
    a.nextId = null;
    const t = setup({ adapter: a });
    const row = t.cardOf(t.add(), "one");
    t.emit(row);
    await t.mirror.idle();
    expect(t.mstore.externalIdOf("cliq", t.project.id, row.id)).toBeNull();
    t.emit(t.cardOf(row, "two"), "post-updated");
    await t.mirror.idle();
    expect(a.edits).toHaveLength(0);
    expect(a.posts).toHaveLength(2);
  });

  it("falls back to a new line when an edit is refused", async () => {
    const t = setup();
    const row = t.cardOf(t.add(), "one");
    t.emit(row);
    await t.mirror.idle();
    t.adapter.failEdit = true;
    t.emit(t.cardOf(row, "two"), "post-updated");
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(2);
  });

  it("ignores a post that came from the mirror itself", async () => {
    const t = setup();
    t.emit(t.add({ id: "mx:cliq:77", authorKind: "person", authorName: "Ana" }));
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(0);
  });

  it("ignores unbound and disabled ponds, and binds by pond id not name", async () => {
    const t = setup();
    // `other` has the same name as the bound pond but no binding.
    t.emit(t.add({ projectId: t.other.id }));
    t.mstore.setBinding({ pondId: t.project.id, platform: "cliq", target: "chan", enabled: false });
    t.emit(t.add());
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(0);
    t.mstore.setBinding({ pondId: t.project.id, platform: "cliq", target: "chan", enabled: true });
    t.emit(t.add());
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(1);
  });

  it("sends in order, one at a time, and merges rapid edits of a waiting card", async () => {
    const t = setup();
    const first = t.cardOf(t.add({ text: "x" }), "v0");
    t.emit(first);
    await t.mirror.idle();
    let release!: () => void;
    t.adapter.gate = new Promise((r) => (release = r));
    const second = t.add({ text: "second" });
    t.emit(second); // posting, holds the lane
    t.emit(t.cardOf(first, "v1"), "post-updated");
    t.emit(t.cardOf(first, "v2"), "post-updated");
    t.emit(t.cardOf(first, "v3"), "post-updated");
    t.adapter.gate = null;
    release();
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.text)).toEqual(["**Pip**\nv0", "second"]);
    expect(t.adapter.edits.map((e) => e.msg.text)).toEqual(["**Pip**\nv3"]);
  });

  it("stops after unsubscribe", async () => {
    const t = setup();
    t.stop();
    t.emit(t.add());
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(0);
  });
});

describe("RoomMirror inbound", () => {
  const msg = (over = {}) => ({
    platform: "cliq",
    pondId: "",
    externalMessageId: "m1",
    externalUser: { orgId: "o1", userId: "u1", name: "Ana" },
    text: "hello team",
    ...over,
  });

  it("posts a member's message once, as a person, even on duplicate delivery", () => {
    const t = setup();
    const a = t.mirror.receive(msg({ pondId: t.project.id }));
    const b = t.mirror.receive(msg({ pondId: t.project.id }));
    expect(a).toMatchObject({ ok: true, duplicate: false });
    expect(b).toMatchObject({ ok: true, duplicate: true });
    const rows = t.store.roomPosts(t.project.id, { limit: 10 });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      authorKind: "person",
      authorName: "Ana",
      authorId: "m-acct-o1-u1",
      id: "mx:cliq:m1",
    });
  });

  it("does not echo its own inbound post back out", async () => {
    const t = setup();
    t.mirror.receive(msg({ pondId: t.project.id }));
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(0);
  });

  it("refuses a Viewer", () => {
    const t = setup({ role: "viewer" });
    const r = t.mirror.receive(msg({ pondId: t.project.id }));
    expect(r).toMatchObject({ ok: false, reason: "refused" });
    expect(t.store.roomPosts(t.project.id, { limit: 10 })).toHaveLength(0);
  });

  it("refuses a non-member and an unlinked user", () => {
    const nm = setup({ role: null });
    expect(nm.mirror.receive(msg({ pondId: nm.project.id }))).toMatchObject({ ok: false, reason: "not-member" });
    const ul = setup({ linked: false });
    expect(ul.mirror.receive(msg({ pondId: ul.project.id }))).toMatchObject({ ok: false, reason: "not-linked" });
    expect(ul.store.roomPosts(ul.project.id, { limit: 10 })).toHaveLength(0);
  });

  it("refuses a pond that is not mirrored", () => {
    const t = setup();
    expect(t.mirror.receive(msg({ pondId: t.other.id }))).toMatchObject({ ok: false, reason: "not-bound" });
  });

  it("addresses the Duck whose mirrored message was replied to", async () => {
    const t = setup();
    const duck = t.add({ text: "ready", sessionId: "chat1" });
    t.emit(duck);
    await t.mirror.idle();
    const ext = t.mstore.externalIdOf("cliq", t.project.id, duck.id)!;
    t.mirror.receive(msg({ pondId: t.project.id, replyToExternalId: ext, text: "thanks" }));
    expect(t.posted.at(-1)!.text).toBe("@Pip thanks");
  });

  it("does not add a second @Name when the text already has it", async () => {
    const t = setup();
    const duck = t.add({ text: "ready", sessionId: "chat1" });
    t.emit(duck);
    await t.mirror.idle();
    const ext = t.mstore.externalIdOf("cliq", t.project.id, duck.id)!;
    t.mirror.receive(msg({ pondId: t.project.id, replyToExternalId: ext, text: "@Pip go" }));
    expect(t.posted.at(-1)!.text).toBe("@Pip go");
  });
});

describe("MirrorStore", () => {
  it("adds the kind column to a table made without it", () => {
    const db = new Database(":memory:");
    db.exec(
      `CREATE TABLE mirror_message (platform TEXT NOT NULL, pond_id TEXT NOT NULL, post_id TEXT NOT NULL, external_id TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')), PRIMARY KEY (platform, pond_id, post_id))`,
    );
    db.prepare(
      `INSERT INTO mirror_message (platform, pond_id, post_id, external_id) VALUES ('cliq','p','a','e')`,
    ).run();
    const m = new MirrorStore(db);
    new MirrorStore(db);
    expect(m.kindOf("cliq", "p", "a")).toBe("line");
    expect(m.externalIdOf("cliq", "p", "a")).toBe("e");
  });

  it("keeps one binding per pond and platform and maps both ways", () => {
    const t = setup();
    t.mstore.setBinding({ pondId: "p", platform: "cliq", target: "a", enabled: true });
    t.mstore.setBinding({ pondId: "p", platform: "cliq", target: "b", enabled: true });
    expect(t.mstore.getBinding("p", "cliq")).toEqual({ pondId: "p", platform: "cliq", target: "b", enabled: true });
    t.mstore.setMessage("cliq", "p", "post1", "e1");
    expect(t.mstore.externalIdOf("cliq", "p", "post1")).toBe("e1");
    expect(t.mstore.postIdOf("cliq", "p", "e1")).toBe("post1");
    expect(t.mstore.postIdOf("slack", "p", "e1")).toBeNull();
  });

  it("drops mappings older than 30 days on the next write", () => {
    const t = setup();
    t.mstore.setMessage("cliq", "p", "old", "e0");
    t.db.prepare(`UPDATE mirror_message SET created_at = datetime('now', '-31 days') WHERE post_id = 'old'`).run();
    t.mstore.setMessage("cliq", "p", "new", "e1");
    expect(t.mstore.externalIdOf("cliq", "p", "old")).toBeNull();
    expect(t.mstore.kindOf("cliq", "p", "old")).toBeNull();
    expect(t.mstore.externalIdOf("cliq", "p", "new")).toBe("e1");
  });
});

describe("RoomMirror durable outbound queue", () => {
  const DAY = 24 * 60 * 60_000;

  /** A second mirror on the same state db and Room: what a restarted host builds. Its clock and timers are the test's. */
  function mirrorOn(t: ReturnType<typeof setup>, adapter: FakeAdapter, clock: { now: number }) {
    const timers: Array<{ fn: () => void; ms: number; live: boolean }> = [];
    const mirror = new RoomMirror({
      room: t.room,
      feed: { store: t.store, turnsOf: () => [] },
      store: t.mstore,
      adapters: [adapter],
      accounts: { accountOf: () => null },
      members: { memberOf: () => null, policyOf: () => DEFAULT_POLICY },
      postById: (id) => t.store.roomPostById(id),
      sleep: async () => {},
      now: () => clock.now,
      timer: (fn, ms) => {
        const entry = { fn, ms, live: true };
        timers.push(entry);
        return () => {
          entry.live = false;
        };
      },
    });
    return { mirror, timers, fire: () => timers.filter((x) => x.live).forEach((x) => ((x.live = false), x.fn())) };
  }

  /** The test's own mirror replaces the one `setup` started, so a Room event is not sent twice. */
  function fresh(adapter: FakeAdapter, clock: { now: number }) {
    const t = setup({ adapter });
    t.stop();
    return { t, ...mirrorOn(t, adapter, clock) };
  }

  it("keeps a send across a restart and delivers it, in order, when the network is back", async () => {
    const adapter = new FakeAdapter({ edit: true, customSender: true });
    adapter.failPosts = 99;
    const clock = { now: 1_000_000 };
    const first = fresh(adapter, clock);
    const stop1 = first.mirror.start();
    first.t.emit(first.t.add({ text: "one" }));
    first.t.emit(first.t.add({ text: "two" }));
    await first.mirror.idle();
    expect(adapter.posts).toHaveLength(0);
    expect(first.t.mstore.outboxCount()).toBe(2);
    stop1();

    // The host restarts: a new RoomMirror on the same db, the network is up.
    adapter.failPosts = 0;
    const second = mirrorOn(first.t, adapter, clock);
    second.mirror.start();
    await second.mirror.idle();
    expect(adapter.posts.map((p) => p.msg.text)).toEqual(["one", "two"]);
    expect(first.t.mstore.outboxCount()).toBe(0);
  });

  it("retries with backoff and the same post goes out once when it works", async () => {
    const adapter = new FakeAdapter({ edit: true, customSender: true });
    adapter.failPosts = 3; // one whole round of quick retries fails
    const clock = { now: 5_000_000 };
    const t = fresh(adapter, clock);
    t.mirror.start();
    t.t.emit(t.t.add({ text: "later" }));
    await t.mirror.idle();
    expect(adapter.posts).toHaveLength(0);
    expect(t.timers.filter((x) => x.live)).toHaveLength(1);
    expect(t.timers.at(-1)!.ms).toBe(30_000);

    clock.now += 30_000;
    t.fire();
    await t.mirror.idle();
    expect(adapter.posts.map((p) => p.msg.text)).toEqual(["later"]);
    expect(t.t.mstore.outboxCount()).toBe(0);
  });

  it("keeps per-lane order: a later post waits behind one that is backing off", async () => {
    const adapter = new FakeAdapter({ edit: true, customSender: true });
    adapter.failPosts = 3;
    const clock = { now: 9_000_000 };
    const t = fresh(adapter, clock);
    t.mirror.start();
    t.t.emit(t.t.add({ text: "first" }));
    await t.mirror.idle();
    t.t.emit(t.t.add({ text: "second" }));
    await t.mirror.idle();
    expect(adapter.posts).toHaveLength(0);
    clock.now += 30_000;
    t.fire();
    await t.mirror.idle();
    expect(adapter.posts.map((p) => p.msg.text)).toEqual(["first", "second"]);
  });

  it("merges a waiting edit into the queued send of the same post", async () => {
    const adapter = new FakeAdapter({ edit: true, customSender: true });
    adapter.failPosts = 3;
    const clock = { now: 2_000_000 };
    const t = fresh(adapter, clock);
    t.mirror.start();
    const row = t.t.add({ text: "card v1" });
    t.t.emit(t.t.cardOf(row, "card v1"));
    await t.mirror.idle();
    t.t.emit(t.t.cardOf(row, "card v2"), "post-updated");
    await t.mirror.idle();
    expect(t.t.mstore.outboxCount()).toBe(1);
    clock.now += 30_000;
    t.fire();
    await t.mirror.idle();
    expect(adapter.posts).toHaveLength(1);
    expect(adapter.posts[0]!.msg.text).toContain("card v2");
  });

  it("gives up after the 7-day window with one log line and no text in it", async () => {
    const adapter = new FakeAdapter({ edit: true, customSender: true });
    adapter.failPosts = 999;
    const clock = { now: 1_000_000 };
    const t = fresh(adapter, clock);
    const warn = vi.spyOn(logger, "warn").mockImplementation(() => undefined);
    t.mirror.start();
    t.t.emit(t.t.add({ text: "secret-looking text" }));
    await t.mirror.idle();
    expect(t.t.mstore.outboxCount()).toBe(1);

    clock.now += OUTBOX_WINDOW_MS - DAY; // still inside the window
    t.fire();
    await t.mirror.idle();
    expect(t.t.mstore.outboxCount()).toBe(1);

    warn.mockClear();
    clock.now += 2 * DAY; // past it
    t.fire();
    await t.mirror.idle();
    expect(t.t.mstore.outboxCount()).toBe(0);
    const gaveUp = warn.mock.calls.filter((c) => String(c[0]).includes("gave up"));
    expect(gaveUp).toHaveLength(1);
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret-looking text");
    warn.mockRestore();
  });

  it("never posts twice when the platform returned an id but the bookkeeping failed", async () => {
    const adapter = new FakeAdapter({ edit: true, customSender: true });
    const clock = { now: 3_000_000 };
    const t = fresh(adapter, clock);
    const real = t.t.mstore.setMessage.bind(t.t.mstore);
    let broke = 3; // a whole round of quick retries
    vi.spyOn(t.t.mstore, "setMessage").mockImplementation((...a: Parameters<typeof real>) => {
      if (broke-- > 0) throw new Error("disk busy");
      real(...a);
    });
    t.mirror.start();
    t.t.emit(t.t.add({ text: "once" }));
    await t.mirror.idle();
    expect(adapter.posts).toHaveLength(1);
    clock.now += 30_000;
    t.fire();
    await t.mirror.idle();
    expect(adapter.posts).toHaveLength(1);
    expect(
      t.t.mstore.externalIdOf("cliq", t.t.project.id, t.t.mstore.recentMessages("cliq", t.t.project.id, 1)[0]!.postId),
    ).toBe("ext1");
    expect(t.t.mstore.outboxCount()).toBe(0);
  });

  it("keeps the queue table when the store is opened again on an existing db", () => {
    const db = new Database(":memory:");
    const a = new MirrorStore(db);
    a.outboxEnqueue({ platform: "cliq", pondId: "p", postId: "x", op: "post", as: "line", msg: "{}" }, 5, null);
    const b = new MirrorStore(db);
    expect(b.outboxCount()).toBe(1);
  });
});

describe("RoomMirror delete and edited lines", () => {
  it("a Room delete of a mirrored post deletes it on the platform, in its thread when it was a reply", async () => {
    const t = setup();
    const root = t.add({ text: "root" });
    t.emit(root);
    const reply = t.add({ text: "reply", threadOf: root.id });
    t.emit(reply);
    await t.mirror.idle();
    t.store.tombstoneRoomPost(reply.id, Date.now());
    t.emit(t.store.roomPostById(reply.id)!, "post-updated");
    t.store.tombstoneRoomPost(root.id, Date.now());
    t.emit(t.store.roomPostById(root.id)!, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.deletes.map((d) => d.id)).toEqual(["ext2", "ext1"]);
    expect(t.adapter.deletes[0]!.thread).toEqual({ rootExternalId: "ext1", chatId: null });
    expect(t.adapter.deletes[1]!.thread).toBeUndefined();
  });

  it("a post that never reached the platform, or that came from it, is not deleted there", async () => {
    const t = setup();
    const never = t.add({ text: "never sent" });
    t.store.tombstoneRoomPost(never.id, Date.now());
    t.emit(t.store.roomPostById(never.id)!, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.deletes).toEqual([]);
  });

  it("an edited Duck line is not edited in place: its new text goes as 'Edited:' in the line's thread, once per version", async () => {
    const t = setup({ adapter: new FakeAdapter({ edit: true, customSender: true, threads: true }) });
    const row = t.add({ text: "a" });
    t.emit(row);
    await t.mirror.idle();
    t.store.editRoomPost(row.id, "b", 1000);
    const edited = t.store.roomPostById(row.id)!;
    t.emit(edited, "post-updated");
    t.emit(edited, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.edits).toHaveLength(0);
    expect(t.adapter.posts).toHaveLength(2);
    const notice = t.adapter.posts[1]!.msg;
    expect(notice.text).toBe("Edited: b");
    expect(notice.sender).toMatchObject({ kind: "duck", name: "Pip" });
    expect(notice.thread).toEqual({ rootExternalId: "ext1", chatId: null });
    // A second edit is a new version; a reaction (no new edit) is not.
    t.store.editRoomPost(row.id, "c", 2000);
    t.emit(t.store.roomPostById(row.id)!, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.msg.text)).toEqual(["a", "Edited: b", "Edited: c"]);
  });

  it("where the platform has no threads the edit goes as a plain 'Edited:' line", async () => {
    const t = setup();
    const row = t.add({ text: "a" });
    t.emit(row);
    await t.mirror.idle();
    t.store.editRoomPost(row.id, "b", 1000);
    t.emit(t.store.roomPostById(row.id)!, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.posts[1]!.msg).toMatchObject({ text: "Edited: b", sender: { name: "Pip" } });
    expect(t.adapter.posts[1]!.msg.thread).toBeUndefined();
  });

  it("an edited Member line is announced as the same Member sender", async () => {
    const t = setup();
    const row = t.add({ authorKind: "person", authorId: "acct-1", authorName: "Asha", text: "hers" });
    t.emit(row);
    await t.mirror.idle();
    t.store.editRoomPost(row.id, "hers, fixed", 5);
    t.emit(t.store.roomPostById(row.id)!, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.posts[1]!.msg.sender).toEqual({ kind: "person", name: "Asha \u00b7 via Squeak" });
    expect(t.adapter.posts[1]!.msg.text).toBe("Edited: hers, fixed");
  });

  it("an Owner line still edits in place", async () => {
    const t = setup();
    const row = t.add({ authorKind: "person", authorId: "owner", authorName: "Sam", text: "mine" });
    t.emit(row);
    await t.mirror.idle();
    t.store.editRoomPost(row.id, "mine v2", 5);
    t.emit(t.store.roomPostById(row.id)!, "post-updated");
    await t.mirror.idle();
    expect(t.adapter.edits.map((e) => e.msg.text)).toEqual(["mine v2"]);
    expect(t.adapter.posts).toHaveLength(1);
  });
});
