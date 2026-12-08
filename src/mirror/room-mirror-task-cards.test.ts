// A Task's one mirrored card, fed from WorkState's change feed and the card projection (never from Room posts):
// one post, then edits as the Task moves; thread turns and the hidden fb:/ot: rows mirror nothing.

import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it } from "vitest";

import { NativeStore, type RoomPostRow } from "../native/store.js";
import type { RoomTask } from "../native/room-task-types.js";
import { buildWorkCard } from "../native/room-work-card.js";
import { createWorkState, memoryWorkStore } from "../native/work-state/index.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import { MirrorStore } from "./mirror-store.js";
import type { MirrorAdapter, MirrorMessage } from "./mirror-types.js";
import { RoomMirror } from "./room-mirror.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

class FakeAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  readonly capabilities = { edit: true, customSender: true };
  posts: MirrorMessage[] = [];
  edits: { id: string; msg: MirrorMessage }[] = [];
  n = 0;
  async post(_target: string, msg: MirrorMessage) {
    this.posts.push(msg);
    return `ext${++this.n}`;
  }
  async edit(_t: string, id: string, msg: MirrorMessage) {
    this.edits.push({ id, msg });
    return true;
  }
}

const T0 = 1_700_000_000_000;
const SESSION = "chat-1";
const DUCK = "duck-1";

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mirror-cards-"));
  dirs.push(dir);
  const store = new NativeStore(":memory:");
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const POND = project.id;
  const ws = createWorkState({ store: memoryWorkStore({ ducks: { [SESSION]: { pond: POND, duckId: DUCK } } }) });
  const row: RoomTask = {
    id: "t1",
    messageId: "p1",
    text: "Fix the footer cutoff",
    title: "Fix the footer cutoff",
    state: "working",
    discussion: [],
    createdAt: T0,
    updatedAt: T0 + 1000,
    handedTo: { sessionId: SESSION, duckId: DUCK, title: "Pip", newThread: false },
  };
  // The Room's card, built the way `WorkCards.project` builds it: the Task's own view from WorkState.
  const card = (id: string) => {
    const view = ws.task(id);
    if (!view) return null;
    return buildWorkCard({
      task: row,
      askedBy: { kind: "person", id: "owner", name: "Sibhi" },
      duck: { duckId: DUCK, name: "Pip", sessionId: SESSION },
      steps: { stepCount: 2, files: [] },
      view,
      version: view.version,
    });
  };
  const room = Object.assign(new EventEmitter(), {
    post: () => ({}) as RoomPostRow,
    replyRef: (_p: string, id: string) => ({ threadOf: id }),
    editPost: () => ({}) as RoomPostRow,
    deletePost: () => ({}) as RoomPostRow,
    senderName: () => "Pip",
  });
  const adapter = new FakeAdapter();
  const mstore = new MirrorStore(new Database(":memory:"));
  const mirror = new RoomMirror({
    room,
    feed: { store, turnsOf: () => [] },
    store: mstore,
    adapters: [adapter],
    accounts: { accountOf: () => null },
    members: { memberOf: () => null, policyOf: () => DEFAULT_POLICY },
    postById: (id) => store.roomPostById(id),
    taskCards: { watch: (fn) => ws.watch(fn), card },
    sleep: async () => {},
  });
  mirror.start();
  mstore.setBinding({ pondId: POND, platform: "cliq", target: "chan", enabled: true });
  let seq = 0;
  let at = T0;
  return { store, project, ws, adapter, mirror, room, mstore, POND, next: () => ++seq, tick: () => ++at };
}

describe("Task cards in the Room mirror", () => {
  it("one card per Task: posted once, then edited in place working -> needs you -> done", async () => {
    const t = setup();
    const { ws, POND } = t;
    ws.apply({ t: "task.made", pond: POND, task: "t1", spec: { text: "Fix it", title: "Fix it" }, at: t.tick() });
    ws.apply({
      t: "act",
      task: "t1",
      action: "go",
      by: { id: "owner", name: "Owner" },
      args: { to: { sessionId: SESSION, duckId: DUCK, title: "Pip", newThread: false } },
      at: t.tick(),
    });
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(1);
    expect(t.adapter.posts[0]!.sender).toEqual({ kind: "room", name: "Squeak" });
    expect(t.adapter.posts[0]!.text).toContain("**Fix the footer cutoff**");

    ws.apply({
      t: "turn.started",
      session: SESSION,
      seq: t.next(),
      turnId: "u1",
      origin: { kind: "task", taskId: "t1" },
      text: "Fix it",
      at: t.tick(),
    });
    await t.mirror.idle();
    expect(t.adapter.edits.at(-1)!.msg.text).toContain("Pip · Working");
    const before = t.adapter.edits.length;

    ws.apply({
      t: "request",
      session: SESSION,
      id: "r1",
      need: { kind: "question", requestId: "r1", text: "Which footer?", options: ["Mac", "Web"] },
      at: t.tick(),
    });
    await t.mirror.idle();
    expect(t.adapter.edits).toHaveLength(before + 1);
    const asking = t.adapter.edits.at(-1)!;
    expect(asking.id).toBe("ext1");
    expect(asking.msg.text).toContain("Pip · Needs you");
    expect(asking.msg.text).toContain("Which footer?");
    expect(asking.msg.text).toContain("- Mac\n- Web");

    ws.apply({ t: "request", session: SESSION, id: "r1", need: null, at: t.tick() });
    ws.apply({
      t: "turn.ended",
      session: SESSION,
      seq: t.next(),
      turnId: "u1",
      outcome: "done",
      reply: "Footer fixed. It no longer clips.",
      at: t.tick(),
    });
    await t.mirror.idle();
    const last = t.adapter.edits.at(-1)!;
    expect(last.id).toBe("ext1");
    expect(last.msg.text).toContain("Pip · Done");
    expect(last.msg.text).toContain("Footer fixed.");
    // Never a second post, whatever the Task did.
    expect(t.adapter.posts).toHaveLength(1);
    expect(t.mstore.kindOf("cliq", POND, "task:t1")).toBe("card");
  });

  it("a Task that moves faster than the first send is edited behind it, never posted twice", async () => {
    const t = setup();
    const { ws, POND } = t;
    ws.apply({ t: "task.made", pond: POND, task: "t1", spec: { text: "Fix it", title: "Fix it" }, at: t.tick() });
    ws.apply({
      t: "act",
      task: "t1",
      action: "go",
      by: { id: "owner", name: "Owner" },
      args: { to: { sessionId: SESSION, duckId: DUCK, title: "Pip", newThread: false } },
      at: t.tick(),
    });
    ws.apply({
      t: "turn.started",
      session: SESSION,
      seq: t.next(),
      turnId: "u1",
      origin: { kind: "task", taskId: "t1" },
      text: "Fix it",
      at: t.tick(),
    });
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(1);
    expect(t.adapter.edits.every((e) => e.id === "ext1")).toBe(true);
  });

  it("a thread turn (the Hi) makes no Task and mirrors nothing", async () => {
    const t = setup();
    t.ws.apply({
      t: "turn.started",
      session: SESSION,
      seq: t.next(),
      turnId: "u9",
      origin: { kind: "thread", duckId: DUCK },
      text: "Hi",
      at: t.tick(),
    });
    t.ws.apply({
      t: "turn.ended",
      session: SESSION,
      seq: t.next(),
      turnId: "u9",
      outcome: "done",
      reply: "Hello!",
      at: t.tick(),
    });
    await t.mirror.idle();
    expect(t.ws.read({ pond: t.POND }).tasks).toEqual([]);
    expect(t.adapter.posts).toHaveLength(0);
    expect(t.adapter.edits).toHaveLength(0);
  });

  it("hidden fb: and ot: rows never mirror, though they are still stored", async () => {
    const t = setup();
    const add = (id: string, over: Record<string, unknown> = {}) =>
      t.store.addRoomPost({
        id,
        projectId: t.POND,
        authorKind: "person",
        authorId: "owner",
        authorName: "Owner",
        sessionId: null,
        kind: "message",
        level: "room",
        text: "Hi",
        toSessionId: null,
        at: 2_500,
        ...over,
      });
    add("root", { text: "a plan", authorKind: "agent", authorId: "x", authorName: "Duck" });
    add("reply", { threadOf: "root", at: 2_000 });
    const ot = add("ot:chat:t1");
    const fb = add("fb:task:1", { authorKind: "agent", authorId: "x", authorName: "Duck", text: "Done." });
    expect(t.store.hideThreadHiRows()).toBeGreaterThan(0);
    t.room.emit("post", ot);
    t.room.emit("post", fb);
    t.room.emit("post-updated", fb);
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(0);
    expect(t.adapter.edits).toHaveLength(0);
    expect(t.store.roomPostById("fb:task:1")).not.toBeNull();
  });
});
