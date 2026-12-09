// WorkUnits through its interface (`place`, `backfill`), over a real store on a temp dir.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { TaskBook } from "./room-task-book.js";
import { apply, newTask } from "./work-state/moves.js";
import type { RoomTask } from "./room-task-types.js";
import { NativeStore, type RoomPostRow } from "./store.js";
import { WorkUnits } from "./work-units.js";
import { DONE_MERGE_MS, DUCK_POST_TASK_PREFIX } from "./work-units-rules.js";

const T0 = Date.parse("2026-12-04T04:00:00Z");
const MIN = 60_000;
const H = 3_600_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

type Chat = { session: { id: string }; duck: { id: string; name: string | null } };

/** A task a Duck holds: working, or settled at `settledAt`. */
function taskOf(
  c: Chat,
  o: { id: string; createdAt: number; settledAt?: number; turnId?: string; title?: string },
): RoomTask {
  const t = newTask({
    id: o.id,
    messageId: `msg-${o.id}`,
    text: o.title ?? "Fix the thing",
    title: o.title ?? "Fix the thing",
    discussion: [],
    createdAt: o.createdAt,
    at: o.createdAt,
  });
  apply(t, {
    type: "hand",
    to: {
      sessionId: c.session.id,
      duckId: c.duck.id,
      title: c.duck.name ?? "Duck",
      newThread: false,
      ...(o.turnId ? { turnId: o.turnId } : {}),
    },
  });
  if (o.settledAt !== undefined) {
    apply(t, { type: "turn-ended", outcome: "finished", reply: "Done it.", taskPause: false, now: o.settledAt });
    t.updatedAt = o.settledAt;
  }
  return t;
}

/** Seeds a Task into a store the way an older install had it (a fixture, not a writer under test). */
function seedTask(store: NativeStore, projectId: string, t: RoomTask): void {
  store.saveRoomTask({
    id: t.id,
    projectId,
    messageId: t.messageId,
    data: JSON.stringify(t),
    updatedAt: t.updatedAt,
  });
}

/** A file-backed store (the migrations copy it first) with one pond, and ducks with chats. */
function rig(opts: { file?: string; store?: NativeStore; projectId?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-units-"));
  dirs.push(dir);
  const file = opts.file ?? path.join(dir, "native.db");
  const store = opts.store ?? new NativeStore(file);
  const project = opts.projectId
    ? store.getProject(opts.projectId)!
    : store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const chat = (name: string, title: string) => {
    const session = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
    const duck = store.createDuck({ projectId: project.id, name });
    store.attachSessionToDuck(duck.id, session.id);
    return { session, duck };
  };
  const post = (o: {
    at: number;
    sessionId: string | null;
    text?: string;
    id?: string;
    kind?: RoomPostRow["kind"];
    authorKind?: "agent" | "squeak" | "person";
    replyTo?: string;
    card?: string;
    summary?: string;
    fullBody?: string;
    toSessionId?: string;
  }) =>
    store.addRoomPost({
      ...(o.id ? { id: o.id } : {}),
      projectId: project.id,
      authorKind: o.authorKind ?? "agent",
      authorId: null,
      authorName: o.authorKind === "person" ? "Sam" : "Pip",
      sessionId: o.sessionId,
      kind: o.kind ?? "message",
      level: "room",
      text: o.text ?? "Pip says something.",
      toSessionId: o.toSessionId ?? null,
      ...(o.replyTo ? { replyTo: o.replyTo } : {}),
      ...(o.card ? { card: o.card } : {}),
      ...(o.summary ? { summary: o.summary } : {}),
      ...(o.fullBody ? { fullBody: o.fullBody } : {}),
      at: o.at,
    });
  const tasks = (): RoomTask[] => store.roomTaskRows(project.id).map((r) => JSON.parse(r.data) as RoomTask);
  const book = new TaskBook({ store }, () => T0);
  const units = () => new WorkUnits({ store, book });
  /** A Task a Duck holds, written the way the Room writes one. */
  const holdTask = (c: Chat, o: Parameters<typeof taskOf>[1]): RoomTask => {
    const t = taskOf(c, o);
    book.commit({ tasks: [{ projectId: project.id, task: t }] });
    return t;
  };
  return { dir, file, store, project, chat, post, tasks, book, units, holdTask };
}

describe("place: which Duck posts a card takes", () => {
  it("a post inside a Task's window (up to DONE_MERGE_MS after it settled) is absorbed into that Task", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const u = r.units();
    r.holdTask(pip, { id: "task-1", createdAt: T0, settledAt: T0 + 10 * MIN });
    const mk = (at: number) => r.post({ at, sessionId: pip.session.id });
    const before = mk(T0 - 1);
    const inside = mk(T0 + 5 * MIN);
    const late = mk(T0 + 10 * MIN + DONE_MERGE_MS);
    const tooLate = mk(T0 + 10 * MIN + DONE_MERGE_MS + 1);
    const got = u.place([before, inside, late, tooLate]);
    expect(got.map((p) => [p.postId, p.taskId, p.how])).toEqual([
      [before.id, `${DUCK_POST_TASK_PREFIX}${before.id}`, "created"],
      [inside.id, "task-1", "absorbed"],
      [late.id, "task-1", "absorbed"],
      [tooLate.id, `${DUCK_POST_TASK_PREFIX}${tooLate.id}`, "created"],
    ]);
  });

  it("an open Task covers every later post; another chat's Task covers nothing", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const quill = r.chat("Quill", "Search");
    const u = r.units();
    r.holdTask(pip, { id: "task-1", createdAt: T0 });
    const a = r.post({ at: T0 + 600 * MIN, sessionId: pip.session.id });
    const b = r.post({ at: T0 + 600 * MIN, sessionId: quill.session.id });
    expect(u.place([a, b]).map((p) => [p.postId, p.how])).toEqual([
      [a.id, "absorbed"],
      [b.id, "created"],
    ]);
  });

  it("with no Task, a Duck's posts within UNIT_GAP_MS are ONE card (id from the first post); one 7 hours on is a second", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const quill = r.chat("Quill", "Search");
    const first = r.post({ at: T0, sessionId: pip.session.id });
    const second = r.post({ at: T0 + 3 * MIN, sessionId: pip.session.id });
    const third = r.post({ at: T0 + 3 * MIN + 5 * H, sessionId: pip.session.id });
    const far = r.post({ at: T0 + 3 * MIN + 12 * H, sessionId: pip.session.id });
    const other = r.post({ at: T0 + 4 * MIN, sessionId: quill.session.id });
    expect(
      r
        .units()
        .place([first, second, third, far, other])
        .map((p) => [p.taskId, p.how]),
    ).toEqual([
      [`${DUCK_POST_TASK_PREFIX}${first.id}`, "created"],
      [`${DUCK_POST_TASK_PREFIX}${first.id}`, "grouped"],
      [`${DUCK_POST_TASK_PREFIX}${first.id}`, "grouped"],
      [`${DUCK_POST_TASK_PREFIX}${far.id}`, "created"],
      [`${DUCK_POST_TASK_PREFIX}${other.id}`, "created"],
    ]);
  });

  it("a reply, a post to another Duck and a post in a thread stay messages; so does a Task's own card post", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const quill = r.chat("Quill", "Search");
    const asked = r.post({ at: T0 - MIN, sessionId: null, authorKind: "person", text: "how is it going" });
    const reply = r.post({ at: T0, sessionId: pip.session.id, replyTo: asked.id });
    const toDuck = r.post({ at: T0 + MIN, sessionId: pip.session.id, toSessionId: quill.session.id });
    const inThread = r.store.addRoomPost({
      projectId: r.project.id,
      authorKind: "agent",
      authorId: null,
      authorName: "Pip",
      sessionId: pip.session.id,
      kind: "message",
      level: "room",
      text: "in a thread",
      toSessionId: null,
      threadOf: asked.id,
      at: T0 + 2 * MIN,
    });
    const cardPost = r.post({ at: T0 + 3 * MIN, sessionId: pip.session.id, text: "Handing this on." });
    seedTask(r.store, r.project.id, {
      ...taskOf(pip, { id: "t-root", createdAt: T0 - H, settledAt: T0 - H + 1 }),
      messageId: cardPost.id,
    });
    expect(
      r
        .units()
        .place([reply, toDuck, inThread, cardPost])
        .map((p) => [p.postId, p.how, p.why]),
    ).toEqual([
      [reply.id, "left", "reply"],
      [toDuck.id, "left", "reply"],
      [inThread.id, "left", "reply"],
      [cardPost.id, "left", "task-card"],
    ]);
    expect(r.store.absorbedPostIds([reply.id, toDuck.id, inThread.id, cardPost.id]).size).toBe(0);
  });

  it("a Duck or chat that is gone cannot hold a card: the post is left", () => {
    const r = rig();
    const orphan = r.post({ at: T0, sessionId: "no-such-chat" });
    expect(r.units().place([orphan])).toEqual([{ postId: orphan.id, taskId: null, how: "left", why: "gone" }]);
    expect(r.tasks()).toEqual([]);
    expect(r.store.absorbedPostIds([orphan.id]).size).toBe(0);
  });

  it("never throws to its caller: a failed write is logged and the post stays a post", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const u = r.units();
    const a = r.post({ at: T0, sessionId: pip.session.id });
    const spy = vi.spyOn(r.store, "absorbRoomPosts").mockImplementation(() => {
      throw new Error("disk full");
    });
    expect(u.place([a])).toEqual([]);
    spy.mockRestore();
    expect(r.tasks()).toEqual([]);
    expect(r.store.absorbedPostIds([a.id]).size).toBe(0);
  });
});

describe("live: the rule for a Duck post made now (Room posting -> WorkUnits)", () => {
  function live() {
    const r = rig();
    const room = new Room({ store: r.store, ownerName: () => "Sam" });
    const u = r.units();
    u.attach(room);
    const heard: Array<{ projectId: string; task: RoomTask }> = [];
    r.book.subscribe((e) => heard.push(e));
    const duckSays = (sessionId: string, text: string, extra: Record<string, unknown> = {}) =>
      room.post({
        projectId: r.project.id,
        author: { kind: "agent", id: sessionId, name: "Pip" },
        sessionId,
        kind: "message",
        text,
        ...extra,
      });
    const feed = () => room.page(r.project.id, {}).posts;
    return { ...r, room, u, heard, duckSays, feed };
  }

  it("a Duck post with no Task makes a settled card, stays stored, is not served, and subscribers hear of it exactly once", () => {
    const r = live();
    const pip = r.chat("Pip", "Receipts race");
    const row = r.duckSays(pip.session.id, "Receipts fix is live. WhatsApp replies no longer stick.");
    expect(row).toMatchObject({ text: "Receipts fix is live. WhatsApp replies no longer stick.", kind: "message" });
    expect(r.store.roomPostById(row.id)).not.toBeNull();
    expect(r.feed().map((p) => p.id)).not.toContain(row.id);
    const [task] = r.tasks();
    expect(task).toMatchObject({
      id: `${DUCK_POST_TASK_PREFIX}${row.id}`,
      state: "done",
      title: "Receipts race",
      result: "Receipts fix is live.",
      handedTo: { sessionId: pip.session.id },
    });
    expect(r.store.absorbedPostIds([row.id]).has(row.id)).toBe(true);
    expect(r.heard.map((e) => e.task.id)).toEqual([task!.id]);
  });

  it("a later post of the same unit joins the Duck's latest card (outcome moves on); after 6 hours it makes a new card", () => {
    const r = live();
    const pip = r.chat("Pip", "Receipts race and webhook cleanup");
    const now = Date.now();
    const post = (text: string, at: number) => r.duckSays(pip.session.id, text, { at });
    const first = post("Looking into the receipts.", now - 20 * H);
    const second = post("Fix is live. Receipts are right.", now - 18 * H);
    expect(r.tasks()).toHaveLength(1);
    expect(r.tasks()[0]).toMatchObject({
      id: `${DUCK_POST_TASK_PREFIX}${first.id}`,
      result: "Fix is live.",
      updatedAt: now - 18 * H,
    });
    expect(r.tasks()[0]!.summary).toContain("Looking into the receipts.");
    expect(r.tasks()[0]!.summary).toContain("Fix is live. Receipts are right.");
    expect(r.store.absorbedPostIds([first.id, second.id]).size).toBe(2);
    const third = post("Started on the webhook cleanup.", now - 10 * H);
    expect(r.tasks()).toHaveLength(2);
    expect(r.store.absorbedPostIds([third.id]).has(third.id)).toBe(true);
    // A Task of the Duck starting ends the unit: the next post makes its own card.
    r.holdTask(pip, { id: "task-new", createdAt: now - 9 * H, settledAt: now - 9 * H + 1 });
    const fourth = post("Wrote the cleanup notes.", now - 8 * H + 20 * MIN);
    expect(r.store.absorbedPostIds([fourth.id]).has(fourth.id)).toBe(true);
    expect(r.tasks().find((t) => t.id === `${DUCK_POST_TASK_PREFIX}${third.id}`)!.summary).not.toContain("notes");
  });

  it("a Duck post while it holds a working Task is absorbed into that Task's summary; its outcome is left to the Task", () => {
    const r = live();
    const pip = r.chat("Pip", "Receipts race");
    r.holdTask(pip, { id: "task-pip", createdAt: Date.now() - 5 * MIN });
    r.heard.length = 0;
    const row = r.duckSays(pip.session.id, "Halfway there: the webhook is fixed.");
    const [task, ...more] = r.tasks();
    expect(more).toEqual([]);
    expect(task).toMatchObject({ id: "task-pip", state: "working" });
    expect(task!.summary).toBe("Halfway there: the webhook is fixed.");
    expect(task!.result).toBeUndefined();
    expect(r.feed().map((p) => p.id)).not.toContain(row.id);
    expect(r.heard).toHaveLength(1);
  });

  it("a reply, a post to another Duck, a post in a thread and a post with its own card are served as before", () => {
    const r = live();
    const pip = r.chat("Pip", "Receipts race");
    const quill = r.chat("Quill", "Search index");
    const person = r.room.post({
      projectId: r.project.id,
      author: { kind: "person", name: "Sam" },
      kind: "message",
      text: "how is it going",
    });
    const reply = r.store.addRoomPost({
      projectId: r.project.id,
      authorKind: "agent",
      authorId: null,
      authorName: "Pip",
      sessionId: pip.session.id,
      kind: "message",
      level: "room",
      text: "Going well.",
      toSessionId: null,
      replyTo: person.id,
      at: Date.now(),
    });
    expect(r.u.place([reply])).toEqual([{ postId: reply.id, taskId: null, how: "left", why: "reply" }]);
    const toDuck = r.duckSays(pip.session.id, "@Quill take a look", { toSessionId: quill.session.id, noWake: true });
    const card = r.duckSays(pip.session.id, "Shipped", {
      card: { headline: "Shipped", status: "Done", points: [] },
    });
    expect(r.tasks()).toEqual([]);
    const served = r.feed().map((p) => p.id);
    for (const p of [toDuck, card]) expect(served).toContain(p.id);
    expect(r.store.absorbedPostIds([reply.id, toDuck.id, card.id]).size).toBe(0);
    expect(r.heard).toEqual([]);
  });
});

describe("the single writer: every Task write notifies TaskBook subscribers", () => {
  it("a commit that fails notifies no one and writes nothing", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const heard: string[] = [];
    r.book.subscribe((e) => heard.push(e.task.id));
    const spy = vi.spyOn(r.store, "absorbRoomPosts").mockImplementation(() => {
      throw new Error("disk full");
    });
    const t = taskOf(pip, { id: "t1", createdAt: T0, settledAt: T0 + 1 });
    expect(() =>
      r.book.commit({ tasks: [{ projectId: r.project.id, task: t }], link: [{ taskId: "t1", postIds: ["p"] }] }),
    ).toThrow("disk full");
    spy.mockRestore();
    expect(heard).toEqual([]);
    expect(r.tasks()).toEqual([]);
  });
});
