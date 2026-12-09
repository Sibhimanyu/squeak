// A Task's lines, fed from WorkState's change feed and the card projection (never from Room posts): the Duck says
// "On it", then each state once (never an edit); thread turns and the hidden fb:/ot: rows mirror nothing.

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
import { duckImageUrl } from "../shared/duck-colour.js";
import { DEFAULT_POLICY } from "../shared/pond-policy.js";
import { MirrorStore } from "./mirror-store.js";
import { PostAnswerLost, type MirrorAdapter, type MirrorMessage } from "./mirror-types.js";
import { RoomMirror } from "./room-mirror.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

class FakeAdapter implements MirrorAdapter {
  readonly platform = "cliq";
  capabilities: { edit: boolean; customSender: boolean; threads?: boolean } = {
    edit: true,
    customSender: true,
    threads: true,
  };
  posts: MirrorMessage[] = [];
  edits: { id: string; msg: MirrorMessage }[] = [];
  n = 0;
  /** The next post lands on the platform but the call throws (a relay answer that timed out). */
  timeoutNext = false;
  /** The next post lands but its answer is lost and the channel read-back cannot see it yet. */
  answerLostNext = false;
  /** `findPosted` cannot answer (the read-back failed too). */
  lookupDown = false;
  /** On an answer lost, the message really is in the channel. */
  landed = false;
  /** What the channel holds, for `findPosted`. */
  channel: { id: string; sender: string; text: string }[] = [];
  async post(_target: string, msg: MirrorMessage) {
    this.posts.push(msg);
    const id = `ext${++this.n}`;
    if (this.answerLostNext) {
      this.answerLostNext = false;
      if (this.landed) this.channel.push({ id, sender: msg.sender.name, text: msg.text });
      throw new PostAnswerLost();
    }
    this.channel.push({ id, sender: msg.sender.name, text: msg.text });
    if (this.timeoutNext) {
      this.timeoutNext = false;
      throw new Error("timed out waiting for Cliq");
    }
    return id;
  }
  async findPosted(_t: string, msg: MirrorMessage) {
    if (this.lookupDown) throw new Error("offline");
    return this.channel.find((m) => m.sender === msg.sender.name && m.text === msg.text)?.id ?? null;
  }
  async edit(_t: string, id: string, msg: MirrorMessage) {
    this.edits.push({ id, msg });
    return true;
  }
}

const T0 = 1_700_000_000_000;
const SESSION = "chat-1";
const DUCK = "duck-1";

function setup(opts: { threadsOn?: boolean; store?: MirrorStore; adapter?: FakeAdapter } = {}) {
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
  const holder = { duckId: DUCK, name: "Pip" };
  const card = (id: string) => {
    const view = ws.task(id);
    if (!view) return null;
    return buildWorkCard({
      task: row,
      askedBy: { kind: "person", id: "owner", name: "Sibhi" },
      duck: { duckId: holder.duckId, name: holder.name, sessionId: SESSION, colourSeed: "seed-pip" },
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
  const adapter = opts.adapter ?? new FakeAdapter();
  const mstore = opts.store ?? new MirrorStore(new Database(":memory:"));
  const mirror = new RoomMirror({
    room,
    feed: { store, turnsOf: () => [] },
    store: mstore,
    adapters: [adapter],
    accounts: { accountOf: () => null },
    members: { memberOf: () => null, policyOf: () => DEFAULT_POLICY },
    postById: (id) => store.roomPostById(id),
    taskCards: { watch: (fn) => ws.watch(fn), card },
    duckImageUrl,
    ...(opts.threadsOn === undefined ? {} : { threadsOn: () => opts.threadsOn as boolean }),
    sleep: async () => {},
  });
  mirror.start();
  mstore.setBinding({ pondId: POND, platform: "cliq", target: "chan", enabled: true });
  let seq = 0;
  let at = T0;
  return { store, project, ws, adapter, mirror, room, mstore, POND, holder, next: () => ++seq, tick: () => ++at };
}

describe("Task cards in the Room mirror", () => {
  function runTask(t: ReturnType<typeof setup>, o: { ask?: boolean } = {}) {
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
    if (o.ask) {
      ws.apply({
        t: "request",
        session: SESSION,
        id: "r1",
        need: { kind: "question", requestId: "r1", text: "Which footer?", options: ["Mac", "Web"] },
        at: t.tick(),
      });
    }
  }
  function finish(t: ReturnType<typeof setup>, ask: boolean) {
    if (ask) t.ws.apply({ t: "request", session: SESSION, id: "r1", need: null, at: t.tick() });
    t.ws.apply({
      t: "turn.ended",
      session: SESSION,
      seq: t.next(),
      turnId: "u1",
      outcome: "done",
      reply: "Footer fixed. It no longer clips.",
      at: t.tick(),
    });
  }

  it("threads on: On it, then a thread with Needs you and the result, plus one Done line; all from the Duck, never edited", async () => {
    const t = setup({ threadsOn: true });
    runTask(t, { ask: true });
    await t.mirror.idle();
    finish(t, true);
    await t.mirror.idle();
    const texts = t.adapter.posts.map((p) => p.text);
    expect(texts[0]).toBe("On it: Fix the footer cutoff");
    expect(texts.some((x) => x.startsWith("Needs you: Which footer?") && x.includes("- Mac\n- Web"))).toBe(true);
    expect(texts.some((x) => x.includes("Footer fixed."))).toBe(true);
    expect(texts.at(-1)).toBe("Done: Fix the footer cutoff");
    // Every line is the Duck's own sender, with the picture drawn from its colourSeed (not the session id).
    for (const p of t.adapter.posts) {
      expect(p.sender).toEqual({
        kind: "duck",
        name: "Pip",
        colourSeed: "seed-pip",
        avatarUrl: duckImageUrl("seed-pip"),
      });
    }
    // Progress and the result sit in the thread under the first line; the first line and the Done line are in the channel.
    const first = t.adapter.posts[0]!;
    expect(first.threadUnder).toBeUndefined();
    const needs = t.adapter.posts.find((p) => p.text.startsWith("Needs you"))!;
    expect(needs.threadUnder).toBe("task:t1");
    expect(needs.thread).toEqual({ rootExternalId: "ext1", chatId: null });
    const result = t.adapter.posts.find((p) => p.text.includes("Footer fixed."))!;
    expect(result.thread?.rootExternalId).toBe("ext1");
    expect(t.adapter.posts.at(-1)!.thread).toBeUndefined();
    expect(t.adapter.edits).toHaveLength(0);
    expect(t.mstore.threadByRoot("cliq", t.POND, "task:t1")?.externalRootId).toBe("ext1");
  });

  it("threads off: plain channel lines for On it, a needs-you change and one result line; no Done line, no thread", async () => {
    const t = setup({ threadsOn: false });
    runTask(t, { ask: true });
    await t.mirror.idle();
    finish(t, true);
    await t.mirror.idle();
    const texts = t.adapter.posts.map((p) => p.text);
    expect(texts[0]).toBe("On it: Fix the footer cutoff");
    expect(texts.at(-1)).toContain("Footer fixed.");
    expect(texts.some((x) => x.startsWith("Done:"))).toBe(false);
    expect(t.adapter.posts.every((p) => !p.thread && !p.threadUnder)).toBe(true);
    // Working ticks add no lines: started, needs-you, result.
    expect(texts).toHaveLength(3);
    expect(t.adapter.edits).toHaveLength(0);
  });

  it("an adapter without threads gets plain lines even when the channel says threads are on", async () => {
    const adapter = new FakeAdapter();
    adapter.capabilities = { edit: false, customSender: true };
    const t = setup({ adapter, threadsOn: true });
    runTask(t);
    finish(t, false);
    await t.mirror.idle();
    expect(t.adapter.posts.map((p) => p.text)).toEqual([
      "On it: Fix the footer cutoff",
      expect.stringContaining("Footer fixed."),
    ]);
    expect(t.adapter.posts.every((p) => !p.threadUnder)).toBe(true);
  });

  it("each state goes out once, also after a restart (a new mirror on the same store)", async () => {
    const store = new MirrorStore(new Database(":memory:"));
    const adapter = new FakeAdapter();
    const t = setup({ store, adapter, threadsOn: false });
    runTask(t, { ask: true });
    await t.mirror.idle();
    const before = adapter.posts.length;
    // The same need is announced again, and a second mirror starts on the same store: nothing repeats.
    t.ws.apply({
      t: "request",
      session: SESSION,
      id: "r1",
      need: { kind: "question", requestId: "r1", text: "Which footer?", options: ["Mac", "Web"] },
      at: t.tick(),
    });
    await t.mirror.idle();
    expect(adapter.posts).toHaveLength(before);
    // A restart: a second mirror follows the same Room and store. Every state was already marked, so none is sent again.
    t.mirror.start();
    t.ws.apply({
      t: "request",
      session: SESSION,
      id: "r1",
      need: { kind: "question", requestId: "r1", text: "Which footer?", options: ["Mac", "Web"] },
      at: t.tick(),
    });
    await t.mirror.idle();
    expect(adapter.posts).toHaveLength(before);
    expect(store.markTaskState("cliq", t.POND, "t1", "started")).toBe(false);
  });

  it("a post that timed out after Cliq took it is found, not posted again: one message, the Done arrives as a Duck line", async () => {
    const t = setup({ threadsOn: false });
    t.adapter.timeoutNext = true;
    runTask(t);
    await t.mirror.idle();
    expect(t.adapter.posts.filter((p) => p.text === "On it: Fix the footer cutoff")).toHaveLength(1);
    expect(t.mstore.externalIdOf("cliq", t.POND, "task:t1")).toBe("ext1");
    finish(t, false);
    await t.mirror.idle();
    expect(t.adapter.channel.map((m) => m.text)).toEqual([
      "On it: Fix the footer cutoff",
      expect.stringContaining("Footer fixed."),
    ]);
    expect(t.adapter.channel.every((m) => m.sender === "Pip")).toBe(true);
    expect(t.adapter.edits).toHaveLength(0);
  });

  it("answer lost, read-back says it is not there: not posted, so it is retried and nothing is lost", async () => {
    const t = setup({ threadsOn: false });
    t.adapter.answerLostNext = true;
    runTask(t);
    await t.mirror.idle();
    // The first attempt posted nothing real (the fake counts it as a call); the retry posted it for real.
    expect(t.adapter.channel.filter((m) => m.text === "On it: Fix the footer cutoff")).toHaveLength(1);
    expect(t.mstore.externalIdOf("cliq", t.POND, "task:t1")).not.toBeNull();
    expect(t.mstore.outboxCount()).toBe(0);
  });

  it("answer lost, read-back finds it: adopted, never posted again", async () => {
    const t = setup({ threadsOn: false });
    t.adapter.answerLostNext = true;
    t.adapter.landed = true;
    runTask(t);
    await t.mirror.idle();
    expect(t.adapter.posts.filter((p) => p.text === "On it: Fix the footer cutoff")).toHaveLength(1);
    expect(t.mstore.externalIdOf("cliq", t.POND, "task:t1")).toBe("ext1");
  });

  it("answer lost and the read-back down too: taken as posted, no id, never posted again", async () => {
    const t = setup({ threadsOn: false });
    t.adapter.answerLostNext = true;
    t.adapter.lookupDown = true;
    runTask(t);
    await t.mirror.idle();
    expect(t.adapter.posts.filter((p) => p.text === "On it: Fix the footer cutoff")).toHaveLength(1);
    expect(t.mstore.kindOf("cliq", t.POND, "task:t1")).toBe("line");
    expect(t.mstore.externalIdOf("cliq", t.POND, "task:t1")).toBeNull();
    expect(t.mstore.outboxCount()).toBe(0);
  });

  it("a post that failed for real (not on the channel) is retried and posted once", async () => {
    const t = setup({ threadsOn: false });
    const real = t.adapter.post.bind(t.adapter);
    let failed = false;
    t.adapter.post = async (target, msg) => {
      if (!failed) {
        failed = true;
        throw new Error("network down");
      }
      return real(target, msg);
    };
    runTask(t);
    await t.mirror.idle();
    expect(t.adapter.posts.filter((p) => p.text === "On it: Fix the footer cutoff")).toHaveLength(1);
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

describe("Task rounds, hand-offs and the Task thread", () => {
  const start = (t: ReturnType<typeof setup>, turn: string): void => {
    t.ws.apply({ t: "task.made", pond: t.POND, task: "t1", spec: { text: "Fix it", title: "Fix it" }, at: t.tick() });
    t.ws.apply({
      t: "act",
      task: "t1",
      action: "go",
      by: { id: "owner", name: "Owner" },
      args: { to: { sessionId: SESSION, duckId: DUCK, title: "Pip", newThread: false } },
      at: t.tick(),
    });
    t.ws.apply({
      t: "turn.started",
      session: SESSION,
      seq: t.next(),
      turnId: turn,
      origin: { kind: "task", taskId: "t1" },
      text: "Fix it",
      at: t.tick(),
    });
  };
  const end = (t: ReturnType<typeof setup>, turn: string, outcome: "done" | "failed", reply: string): void => {
    t.ws.apply({ t: "turn.ended", session: SESSION, seq: t.next(), turnId: turn, outcome, reply, at: t.tick() });
  };

  it("a re-run announces its new Started and its new Done (each round once)", async () => {
    const t = setup({ threadsOn: true });
    start(t, "u1");
    end(t, "u1", "done", "Footer fixed.");
    await t.mirror.idle();
    // A second round on the same Task (a "changes" round): it starts, then finishes again with new words.
    t.ws.apply({ t: "act", task: "t1", action: "changes", by: { id: "owner", name: "Owner" }, at: t.tick() });
    t.ws.apply({
      t: "turn.started",
      session: SESSION,
      seq: t.next(),
      turnId: "u2",
      origin: { kind: "task", taskId: "t1" },
      text: "Change the colour",
      at: t.tick(),
    });
    await t.mirror.idle();
    end(t, "u2", "done", "Colour changed.");
    await t.mirror.idle();
    const texts = t.adapter.posts.map((p) => p.text);
    expect(texts.filter((x) => x === "On it: Fix the footer cutoff")).toHaveLength(1);
    expect(texts).toContain("On it again: Fix the footer cutoff");
    expect(texts.some((x) => x.includes("Footer fixed."))).toBe(true);
    expect(texts.some((x) => x.includes("Colour changed."))).toBe(true);
    expect(texts.filter((x) => x === "Done: Fix the footer cutoff")).toHaveLength(2);
    // The same states again (a card change with nothing new) repeat nothing.
    const before = t.adapter.posts.length;
    t.ws.apply({ t: "request", session: SESSION, id: "z", need: null, at: t.tick() });
    await t.mirror.idle();
    expect(t.adapter.posts).toHaveLength(before);
  });

  it("a Task that changes holder says 'Handed to <Duck>' once, in its thread", async () => {
    const t = setup({ threadsOn: true });
    start(t, "u1");
    await t.mirror.idle();
    t.holder.duckId = "duck-2";
    t.holder.name = "Bo";
    const ask = () =>
      t.ws.apply({
        t: "request",
        session: SESSION,
        id: "z",
        need: { kind: "question", requestId: "z", text: "Which?", options: ["a"] },
        at: t.tick(),
      });
    ask();
    await t.mirror.idle();
    t.ws.apply({ t: "request", session: SESSION, id: "z", need: null, at: t.tick() });
    ask();
    await t.mirror.idle();
    const hand = t.adapter.posts.filter((p) => p.text === "Handed to Bo");
    expect(hand).toHaveLength(1);
    expect(hand[0]!.threadUnder).toBe("task:t1");
  });

  it("a reply written on the Mac in the Task's thread goes under the same line the Duck's Task lines hang under", async () => {
    const t = setup({ threadsOn: true });
    start(t, "u1");
    await t.mirror.idle();
    expect(t.adapter.posts[0]!.text).toBe("On it: Fix the footer cutoff");
    const reply = t.store.addRoomPost({
      projectId: t.POND,
      authorKind: "person",
      authorId: "owner",
      authorName: "Sam",
      sessionId: null,
      kind: "message",
      level: "room",
      text: "also the header",
      toSessionId: null,
      threadOf: "p1",
      at: 5_000,
    });
    t.room.emit("post", reply);
    await t.mirror.idle();
    const sent = t.adapter.posts.find((p) => p.text === "also the header")!;
    expect(sent.thread?.rootExternalId).toBe("ext1");
  });
});
