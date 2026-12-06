// WorkUnits through its interface (`place`, `backfill`), over a real store on a temp dir.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { TaskBook } from "./room-task-book.js";
import { apply, newTask } from "./room-task-lifecycle.js";
import type { RoomTask } from "./room-task-types.js";
import { NativeStore, type RoomPostRow } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { DUCK_POSTS_TO_CARDS, WorkUnits } from "./work-units.js";
import {
  DUCK_UPDATES_TO_CARDS,
  DUCK_UPDATE_TASK_PREFIX,
  TRACES_TO_CARDS,
  TRACE_TASK_PREFIX,
  groupTraces,
  milestonesOfTraceCard,
} from "./work-units-legacy.js";
import { DONE_MERGE_MS, DUCK_POST_TASK_PREFIX } from "./work-units-rules.js";

const T0 = Date.parse("2026-12-04T04:00:00Z");
const MIN = 60_000;
const H = 3_600_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

let seq = 0;
/** A post row with no store behind it (for the pure trace helpers). */
function row(o: Partial<RoomPostRow> = {}): RoomPostRow {
  seq += 1;
  return {
    seq,
    id: `p${seq}`,
    projectId: "pond",
    authorKind: "agent",
    authorId: null,
    authorName: "Pip",
    sessionId: "chat-a",
    kind: "message",
    level: "room",
    text: `post ${seq}`,
    toSessionId: null,
    detail: null,
    replyTo: null,
    canvases: null,
    summary: null,
    fullBody: null,
    card: null,
    threadOf: null,
    editedAt: null,
    deletedAt: null,
    streamRef: null,
    context: null,
    at: T0,
    ...o,
  };
}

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

const backup = (file: string, key: string): string => `${file}.backup-before-${key}`;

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

  it("a unit ends where a Task of that Duck starts", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const u = r.units();
    r.holdTask(pip, { id: "task-1", createdAt: T0 + H, settledAt: T0 + 1.5 * H });
    const a = r.post({ at: T0, sessionId: pip.session.id });
    const b = r.post({ at: T0 + 2 * H, sessionId: pip.session.id });
    expect(u.place([a, b]).map((p) => [p.taskId, p.how])).toEqual([
      [`${DUCK_POST_TASK_PREFIX}${a.id}`, "created"],
      [`${DUCK_POST_TASK_PREFIX}${b.id}`, "created"],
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

  it("people, Squeak, other kinds, trace cards and posts with a card of their own are not candidates", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const posts = [
      r.post({ at: T0, sessionId: pip.session.id, authorKind: "person" }),
      r.post({ at: T0, sessionId: pip.session.id, authorKind: "squeak" }),
      r.post({ at: T0, sessionId: pip.session.id, kind: "done" }),
      r.post({ at: T0, sessionId: pip.session.id, id: "fb:trace:chat-a:t1" }),
      r.post({ at: T0, sessionId: pip.session.id, card: '{"v":1}' }),
      r.post({ at: T0, sessionId: null }),
    ];
    expect(r.units().place(posts)).toEqual([]);
    expect(r.tasks()).toEqual([]);
  });

  it("a post already linked to a card is left alone: placing twice changes nothing (idempotent)", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const u = r.units();
    const a = r.post({ at: T0, sessionId: pip.session.id, text: "Looking into the receipts." });
    const b = r.post({ at: T0 + MIN, sessionId: pip.session.id, text: "Fix is live." });
    expect(u.place([a, b])).toHaveLength(2);
    const once = JSON.stringify(r.tasks());
    expect(u.place([a, b])).toEqual([]);
    expect(u.place([a])).toEqual([]);
    expect(JSON.stringify(r.tasks())).toBe(once);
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

describe("backfill: duck-posts-to-cards", () => {
  it("absorbs a post into the Task covering it, makes a settled card for one with none, leaves replies", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const quill = r.chat("Quill", "Search ranking cleanup");
    seedTask(r.store, r.project.id, taskOf(pip, { id: "task-pip", createdAt: T0, settledAt: T0 + 20 * MIN }));
    const covered = r.post({
      at: T0 + 25 * MIN,
      sessionId: pip.session.id,
      text: "Receipts fix is live.",
      fullBody: "Receipts fix is live. The race was in the webhook.",
    });
    const alone = r.post({
      at: T0 + 60 * MIN,
      sessionId: quill.session.id,
      text: "Search index rebuilt. It now takes two minutes.",
      summary: "Search index rebuilt in two minutes",
    });
    const person = r.post({ at: T0 - MIN, sessionId: null, authorKind: "person", text: "how is it going" });
    const reply = r.post({ at: T0 + 30 * MIN, sessionId: pip.session.id, text: "Going well.", replyTo: person.id });
    const handedOn = r.post({
      at: T0 + 31 * MIN,
      sessionId: pip.session.id,
      text: "@Quill look at search",
      toSessionId: quill.session.id,
    });

    const report = r.units().backfill().posts!;
    expect(report).toMatchObject({
      absorbed: 1,
      grouped: 1,
      created: 1,
      titles: ["Search ranking cleanup"],
      left: { reply: 2 },
    });

    const tasks = r.tasks();
    expect(tasks).toHaveLength(2);
    const into = tasks.find((t) => t.id === "task-pip")!;
    expect(into.summary).toContain("The race was in the webhook.");
    expect(into.state).toBe("done");
    const made = tasks.find((t) => t.id === `${DUCK_POST_TASK_PREFIX}${alone.id}`)!;
    expect(made).toMatchObject({
      state: "done",
      title: "Search ranking cleanup",
      result: "Search index rebuilt in two minutes",
      createdAt: T0 + 60 * MIN,
      updatedAt: T0 + 60 * MIN,
      handedTo: { sessionId: quill.session.id, duckId: quill.duck.id, title: "Quill" },
    });
    expect(made.summary).toBe("Search index rebuilt. It now takes two minutes.");

    // Linked, stored, and out of the feed; the person's message and the replies stay.
    expect(r.store.absorbedPostIds([covered.id, alone.id, person.id, reply.id, handedOn.id])).toEqual(
      new Set([covered.id, alone.id]),
    );
    expect(r.store.roomPosts(r.project.id, { limit: 100 })).toHaveLength(5);
    const served = new Room({ store: r.store, ownerName: () => "Sam" }).page(r.project.id, {}).posts.map((p) => p.id);
    expect(served).toEqual(expect.arrayContaining([person.id, handedOn.id]));
    expect(served).not.toContain(covered.id);
    expect(served).not.toContain(alone.id);
  });

  it("writes a backup first, runs once, and a rerun changes nothing", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    r.post({ at: T0, sessionId: pip.session.id, text: "Receipts fix is live." });
    const u = r.units();
    expect(fs.existsSync(backup(r.file, DUCK_POSTS_TO_CARDS))).toBe(false);
    expect(u.backfill().posts).toMatchObject({ created: 1 });
    expect(fs.existsSync(backup(r.file, DUCK_POSTS_TO_CARDS))).toBe(true);
    expect(r.store.migrationDone(DUCK_POSTS_TO_CARDS)).toBe(true);
    const before = JSON.stringify(r.tasks());
    expect(u.backfill().posts).toBeNull();
    expect(JSON.stringify(r.tasks())).toBe(before);
    expect(r.store.duckMessagePosts()).toEqual([]);
  });

  it("three posts within 6 hours make ONE card (outcome the latest post's, details every post); one 7 hours later makes a second", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race and webhook cleanup");
    const a = r.post({ at: T0, sessionId: pip.session.id, text: "Looking into the receipts." });
    const b = r.post({ at: T0 + 2 * H, sessionId: pip.session.id, text: "Found it: a race in the webhook." });
    const c = r.post({
      at: T0 + 4 * H,
      sessionId: pip.session.id,
      text: "Fix is merged and live.",
      summary: "Receipts fix merged",
    });
    const d = r.post({ at: T0 + 4 * H + 7 * H, sessionId: pip.session.id, text: "Started on the webhook cleanup." });
    expect(r.units().backfill().posts).toMatchObject({ created: 2, grouped: 4, absorbed: 0 });
    const tasks = r.tasks().sort((x, y) => x.createdAt - y.createdAt);
    expect(tasks.map((t) => t.id)).toEqual([`${DUCK_POST_TASK_PREFIX}${a.id}`, `${DUCK_POST_TASK_PREFIX}${d.id}`]);
    expect(tasks[0]).toMatchObject({ state: "done", result: "Receipts fix merged", updatedAt: T0 + 4 * H });
    expect(tasks[0]!.summary).toBe(
      "Looking into the receipts.\n\nFound it: a race in the webhook.\n\nFix is merged and live.",
    );
    expect(tasks[1]!.result).toBe("Started on the webhook cleanup.");
    expect(r.store.absorbedPostIds([a.id, b.id, c.id, d.id]).size).toBe(4);
  });

  it("a post with replies under it stays a post", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const asked = r.post({ at: T0, sessionId: pip.session.id, text: "Shall I ship?" });
    r.post({ at: T0 + MIN, sessionId: null, authorKind: "person", text: "yes", replyTo: asked.id });
    expect(r.units().backfill().posts).toMatchObject({ created: 0, absorbed: 0, left: { "replied-to": 1 } });
    expect(r.store.absorbedPostIds([asked.id]).size).toBe(0);
  });
});

describe("backfill: traces-to-cards", () => {
  const traceCard = (o: { status?: string; points?: string[]; details?: string } = {}) =>
    JSON.stringify({
      headline: "A",
      status: o.status ?? "Done",
      points: o.points ?? ["Pull request #153 is merged"],
      ...(o.details ? { details: o.details } : {}),
    });

  it("the Mithu case: an idle Duck with no Task, one trace card and its finish line become one settled card, both posts absorbed", () => {
    const r = rig();
    const mithu = r.chat("Mithu", "Standardize Interfaces");
    const traceId = `fb:trace:${mithu.session.id}:t417938`;
    const trace = r.post({
      id: traceId,
      at: T0,
      sessionId: mithu.session.id,
      text: "A\nDone\n- Pull request #153 is merged",
      card: traceCard(),
    });
    const finish = r.post({
      id: `${traceId}:done`,
      at: T0 + 1_000,
      sessionId: mithu.session.id,
      text: "Mithu finished: A",
      replyTo: trace.id,
    });
    expect(r.tasks()).toEqual([]);

    const u = r.units();
    const report = u.backfill().traces!;
    expect(report).toMatchObject({ created: 1, joined: 0, absorbed: 2, titles: ["Standardize Interfaces"] });

    const [task, ...more] = r.tasks();
    expect(more).toEqual([]);
    expect(task).toMatchObject({
      id: `${TRACE_TASK_PREFIX}${mithu.session.id}:t417938`,
      state: "done",
      title: "Standardize Interfaces",
      milestones: ["Pull request #153 is merged"],
      result: "Pull request #153 is merged",
      handedTo: {
        sessionId: mithu.session.id,
        duckId: mithu.duck.id,
        title: "Mithu",
        turnId: `${mithu.session.id}:t417938`,
      },
    });
    expect(r.store.absorbedPostIds([trace.id, finish.id])).toEqual(new Set([trace.id, finish.id]));
    expect(fs.existsSync(backup(r.file, TRACES_TO_CARDS))).toBe(true);

    const served = new Room({ store: r.store, ownerName: () => "Sam" }).page(r.project.id, {}).posts.map((p) => p.id);
    expect(served).not.toContain(trace.id);
    expect(served).not.toContain(finish.id);
    // The same backfill ran the Duck-posts step: it found nothing of these to do.
    expect(r.store.migrationDone(DUCK_POSTS_TO_CARDS)).toBe(true);
    expect(r.tasks()).toHaveLength(1);
    expect(u.backfill().traces).toBeNull();
  });

  it("when an outside Task already exists for that turn, the posts join it and its milestones grow", () => {
    const r = rig();
    const mithu = r.chat("Mithu", "Standardize Interfaces");
    const turnId = `${mithu.session.id}:t9`;
    seedTask(
      r.store,
      r.project.id,
      taskOf(mithu, {
        id: "task-outside",
        createdAt: T0 - MIN,
        settledAt: T0 + MIN,
        turnId,
        title: "Standardize Interfaces",
      }),
    );
    const trace = r.post({
      id: `fb:trace:${mithu.session.id}:t9`,
      at: T0,
      sessionId: mithu.session.id,
      card: traceCard({ points: ["Pull request #7 is merged", "Next: wait for the build"] }),
    });
    expect(r.units().backfill().traces).toMatchObject({ created: 0, joined: 1, absorbed: 1, titles: [] });
    const tasks = r.tasks();
    expect(tasks).toHaveLength(1);
    expect(tasks[0]!.milestones).toEqual(["Pull request #7 is merged"]);
    expect(r.store.absorbedPostIds([trace.id]).size).toBe(1);
  });

  it("groups cards and finish lines by chat and turn; a second plan's card and its finish line join the same turn", () => {
    const mk = (id: string, at: number) => row({ id, at, projectId: "pond" });
    const groups = groupTraces([
      mk("fb:trace:chat-a:t1", 1),
      mk("fb:trace:chat-a:t1:done", 2),
      mk("fb:trace:chat-a:t1:2", 3),
      mk("fb:trace:chat-a:t1:2:done", 4),
      mk("fb:trace:chat-a:at170000", 5),
      mk("fb:trace:chat-b:t1", 6),
      mk("fb:trace:chat-c:t5:done", 7),
    ]);
    expect(groups.map((g) => [g.turnId, g.cards.length, g.finishes.length])).toEqual([
      ["chat-a:t1", 2, 2],
      ["chat-a:at170000", 1, 0],
      ["chat-b:t1", 1, 0],
    ]);
  });

  it("a card's milestones are its Details then its points, without the open step", () => {
    const post = row({
      card: traceCard({ details: "Done: One\nDone: Two", points: ["Done: Three", "Next: Four"] }),
    });
    expect(milestonesOfTraceCard(post)).toEqual(["Done: One", "Done: Two", "Done: Three"]);
    expect(milestonesOfTraceCard(row({ card: null }))).toEqual([]);
    expect(milestonesOfTraceCard(row({ card: "not json" }))).toEqual([]);
  });

  it("a Blocked card with no finish line becomes a blocked card, and a chat that is gone leaves its posts", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    r.post({
      id: `fb:trace:${pip.session.id}:t1`,
      at: T0,
      sessionId: pip.session.id,
      card: traceCard({ status: "Blocked" }),
    });
    r.post({ id: "fb:trace:no-such-chat:t1", at: T0 + MIN, sessionId: "no-such-chat", card: traceCard() });
    expect(r.units().backfill().traces).toMatchObject({ created: 1, left: { gone: 1 } });
    expect(r.tasks()[0]!.state).toBe("blocked");
    expect(r.store.tracePosts().map((p) => p.id)).toEqual(["fb:trace:no-such-chat:t1"]);
  });
});

describe("backfill: keys already recorded do not run again", () => {
  /** One owed candidate for each of the three migrations. */
  function owed() {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    r.post({ kind: "working", at: T0, sessionId: pip.session.id, text: "Fixing receipts" });
    r.post({ kind: "done", at: T0 + MIN, sessionId: pip.session.id, text: "Receipts fixed." });
    r.post({
      id: `fb:trace:${pip.session.id}:t1`,
      at: T0 + 2 * H,
      sessionId: pip.session.id,
      card: JSON.stringify({ headline: "A", status: "Done", points: ["Merged"] }),
    });
    r.post({ at: T0 + 20 * H, sessionId: pip.session.id, text: "Later note." });
    return { ...r, pip };
  }

  it("with every key recorded, backfill touches nothing: no Task, no link, no backup", () => {
    const r = owed();
    for (const k of [DUCK_UPDATES_TO_CARDS, TRACES_TO_CARDS, DUCK_POSTS_TO_CARDS]) r.store.recordMigration(k);
    expect(r.units().backfill()).toEqual({ updates: null, traces: null, posts: null });
    expect(r.tasks()).toEqual([]);
    for (const k of [DUCK_UPDATES_TO_CARDS, TRACES_TO_CARDS, DUCK_POSTS_TO_CARDS]) {
      expect(fs.existsSync(backup(r.file, k))).toBe(false);
    }
    expect(r.store.absorbedPostIds(r.store.roomPosts(r.project.id, { limit: 100 }).map((p) => p.id)).size).toBe(0);
  });

  it("a key recorded alone is skipped while the others still run, each under its own backup name", () => {
    const r = owed();
    r.store.recordMigration(TRACES_TO_CARDS);
    const report = r.units().backfill();
    expect(report.traces).toBeNull();
    expect(report.updates).toMatchObject({ cards: 1 });
    expect(report.posts).not.toBeNull();
    expect(fs.existsSync(backup(r.file, DUCK_UPDATES_TO_CARDS))).toBe(true);
    expect(fs.existsSync(backup(r.file, DUCK_POSTS_TO_CARDS))).toBe(true);
    expect(fs.existsSync(backup(r.file, TRACES_TO_CARDS))).toBe(false);
    expect(
      r
        .tasks()
        .map((t) => t.id.split(":").slice(0, 2).join(":"))
        .sort(),
    ).toEqual(["task:duck-post", DUCK_UPDATE_TASK_PREFIX.slice(0, -1)]);
  });

  it("opening a Room no longer migrates: nothing runs until WorkUnits.backfill is called, and then each key once", () => {
    const r = owed();
    new Room({ store: r.store, ownerName: () => "Sam" });
    for (const k of [DUCK_UPDATES_TO_CARDS, TRACES_TO_CARDS, DUCK_POSTS_TO_CARDS]) {
      expect(r.store.migrationDone(k)).toBe(false);
    }
    expect(r.tasks()).toEqual([]);
    const u = r.units();
    const first = u.backfill();
    expect(first.updates).not.toBeNull();
    expect(first.traces).not.toBeNull();
    expect(first.posts).not.toBeNull();
    const done = JSON.stringify(r.tasks());
    expect(u.backfill()).toEqual({ updates: null, traces: null, posts: null });
    expect(JSON.stringify(r.tasks())).toBe(done);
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

  it("the post is still told to listeners (Telegram and Cliq read it from the post event)", () => {
    const r = live();
    const pip = r.chat("Pip", "Receipts race");
    const heard: string[] = [];
    r.room.on("post", (p: RoomPostRow) => heard.push(p.text));
    r.duckSays(pip.session.id, "Receipts fix is live.");
    expect(heard).toEqual(["Receipts fix is live."]);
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

  it("a post a Task is about to be made from (a hand-off) stays a post", () => {
    const r = live();
    const pip = r.chat("Pip", "Receipts race");
    const row = r.duckSays(pip.session.id, "Translate the onboarding strings.", { taskSource: true });
    expect(r.tasks()).toEqual([]);
    expect(r.feed().map((p) => p.id)).toContain(row.id);
  });

  it("a person's message is never absorbed, and a chat with no Duck leaves its post as it is", () => {
    const r = live();
    const pip = r.chat("Pip", "Receipts race");
    const person = r.room.post({
      projectId: r.project.id,
      author: { kind: "person", name: "Sam" },
      kind: "message",
      text: "please ship it",
    });
    expect(r.feed().map((p) => p.id)).toContain(person.id);
    const stray = r.store.addRoomPost({
      projectId: r.project.id,
      authorKind: "agent",
      authorId: null,
      authorName: "Ghost",
      sessionId: "no-such-chat",
      kind: "message",
      level: "room",
      text: "Anyone there?",
      toSessionId: null,
      at: Date.now(),
    });
    expect(r.u.place([stray])).toEqual([{ postId: stray.id, taskId: null, how: "left", why: "gone" }]);
    expect(r.feed().map((p) => p.id)).toContain(stray.id);
    expect(pip.duck.id).toBeTruthy();
  });

  it("flag off: the Duck's post is served as a post, as before", () => {
    const before = process.env.SQUEAK_ROOM_CARDS;
    process.env.SQUEAK_ROOM_CARDS = "off";
    try {
      const r = live();
      const pip = r.chat("Pip", "Receipts race");
      const row = r.duckSays(pip.session.id, "Receipts fix is live.");
      expect(r.tasks()).toEqual([]);
      expect(r.feed().map((p) => p.id)).toContain(row.id);
    } finally {
      if (before === undefined) delete process.env.SQUEAK_ROOM_CARDS;
      else process.env.SQUEAK_ROOM_CARDS = before;
    }
  });
});

describe("the single writer: every Task write notifies TaskBook subscribers", () => {
  it("backfill's three migrations, which used to write behind the book's back, notify once per Task they write", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const quill = r.chat("Quill", "Search");
    r.post({ kind: "working", at: T0, sessionId: pip.session.id, text: "Fixing receipts" });
    r.post({ kind: "done", at: T0 + MIN, sessionId: pip.session.id, text: "Receipts fixed." });
    r.post({
      id: `fb:trace:${quill.session.id}:t1`,
      at: T0 + 2 * H,
      sessionId: quill.session.id,
      card: JSON.stringify({ headline: "A", status: "Done", points: ["Merged"] }),
    });
    r.post({ at: T0 + 30 * H, sessionId: pip.session.id, text: "Later note." });
    const heard: string[] = [];
    r.book.subscribe((e) => heard.push(e.task.id));
    r.units().backfill();
    expect(heard.map((id) => id.split(":").slice(0, 2).join(":")).sort()).toEqual([
      "task:duck-post",
      "task:duck-update",
      "task:trace",
    ]);
    expect(new Set(heard).size).toBe(heard.length);
  });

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

describe("live and batch place the same stream the same way (seeded loop)", () => {
  /** A small deterministic generator (no dependency): the same seed gives the same stream. */
  function rng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** One pond with 3 Ducks (and a chat with no Duck), some Tasks, and a stream of posts, written to a file store. */
  function scenario(seed: number) {
    const rand = rng(seed);
    const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
    const r = rig();
    const chats = [r.chat("Pip", "One"), r.chat("Quill", "Two"), r.chat("Mithu", "Three")];
    const noDuck = r.store.createSession({
      cwd: r.dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Bare chat",
    });
    for (let i = 0; i < Math.floor(rand() * 4); i++) {
      const c = pick(chats);
      const createdAt = T0 + Math.floor(rand() * 40) * H;
      const open = rand() < 0.3;
      seedTask(
        r.store,
        r.project.id,
        taskOf(c, {
          id: `task-${seed}-${i}`,
          createdAt,
          ...(open ? {} : { settledAt: createdAt + Math.floor(rand() * 90) * MIN }),
        }),
      );
    }
    const gaps = [MIN, 4 * MIN, 10 * MIN, 11 * MIN, H, 3 * H, 7 * H];
    let at = T0;
    const posts: RoomPostRow[] = [];
    const person = r.post({ at: T0 - MIN, sessionId: null, authorKind: "person", text: "hello" });
    for (let i = 0; i < 30; i++) {
      at += pick(gaps);
      const kind = rand();
      const sessionId = kind < 0.06 ? noDuck.id : pick(chats).session.id;
      posts.push(
        r.post({
          at,
          sessionId,
          text: `Post ${i} about the work.`,
          ...(kind > 0.9 ? { replyTo: person.id } : {}),
          ...(kind > 0.85 && kind <= 0.9 ? { toSessionId: pick(chats).session.id } : {}),
          ...(rand() < 0.2 ? { summary: `Summary ${i}` } : {}),
        }),
      );
    }
    return { ...r, posts };
  }

  /** What a store holds about cards: every Task row and every post-to-card link. */
  function snapshot(store: NativeStore, projectId: string) {
    const links = rawDbForTests(store)
      .prepare("SELECT post_id AS p, task_id AS t FROM room_post_absorbed ORDER BY post_id")
      .all();
    return {
      tasks: store.roomTaskRows(projectId).sort((a, b) => a.id.localeCompare(b.id)),
      links,
    };
  }

  /** A placement that wrote something (a post left as a message writes nothing and is told again). */
  const written = (p: { how: string }): boolean => p.how !== "left";

  for (let seed = 1; seed <= 25; seed++) {
    it(`seed ${seed}: one post at a time equals one batch (rows, links, placements); a second pass changes nothing`, () => {
      const live = scenario(seed);
      // The batch side starts from an exact copy of the same store.
      live.store.backupBeforeMigration("copy-for-batch");
      const copyFile = `${live.file}.copy-for-batch`;
      const batchStore = new NativeStore(copyFile);
      const batchBook = new TaskBook({ store: batchStore }, () => T0);

      const liveUnits = live.units();
      const batchUnits = new WorkUnits({ store: batchStore, book: batchBook });
      const batchPosts = batchStore
        .roomPosts(live.project.id, { limit: 1000 })
        .filter((p) => live.posts.some((q) => q.id === p.id));

      const livePlaced = live.posts.flatMap((p) => liveUnits.place([p]));
      const batchPlaced = batchUnits.place(batchPosts);
      expect(batchPlaced).toEqual(livePlaced);
      const a = snapshot(live.store, live.project.id);
      const b = snapshot(batchStore, live.project.id);
      expect(b).toEqual(a);

      // Idempotent: placing everything again, one by one or all at once, writes nothing.
      expect(live.posts.flatMap((p) => liveUnits.place([p])).filter(written)).toEqual([]);
      expect(batchUnits.place(batchPosts).filter(written)).toEqual([]);
      expect(snapshot(live.store, live.project.id)).toEqual(a);
      expect(snapshot(batchStore, live.project.id)).toEqual(b);
      batchStore.close();
    });
  }

  it("the seeded streams are not trivial: across seeds they make cards, join Tasks, and leave messages", () => {
    const how = new Set<string>();
    for (let seed = 1; seed <= 25; seed++) {
      const s = scenario(seed);
      for (const p of s.units().place(s.posts)) how.add(`${p.how}${p.why ? `:${p.why}` : ""}`);
    }
    expect([...how].sort()).toEqual(
      expect.arrayContaining(["absorbed", "created", "grouped", "left:gone", "left:reply"]),
    );
  });

  it("a live post after boot reads no Task table: no scan, no per-Task parse (one row by id at most, to fold into)", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    // Plenty of Tasks that must not be read per post.
    for (let i = 0; i < 100; i++) {
      seedTask(
        r.store,
        r.project.id,
        taskOf(pip, { id: `old-${i}`, createdAt: T0 - (200 - i) * H, settledAt: T0 - (200 - i) * H + MIN }),
      );
    }
    const u = r.units();
    const scans = vi.spyOn(r.store, "roomTaskRows");
    const byMessage = vi.spyOn(r.store, "roomTaskRowByMessage");
    const byId = vi.spyOn(r.store, "roomTaskRow");
    const replied = vi.spyOn(r.store, "repliedToPostIds");
    const posts = Array.from({ length: 40 }, (_, i) =>
      r.post({ at: T0 + i * 5 * MIN, sessionId: pip.session.id, text: `Step ${i} done.` }),
    );
    for (const p of posts) u.place([p]);
    expect(scans).not.toHaveBeenCalled();
    expect(byMessage).not.toHaveBeenCalled();
    expect(replied).not.toHaveBeenCalled();
    // The first post makes the card in memory; each later one reads that one card by id.
    expect(byId.mock.calls.length).toBeLessThanOrEqual(posts.length - 1);
    expect(r.tasks().filter((t) => t.id.startsWith(DUCK_POST_TASK_PREFIX))).toHaveLength(1);
  });
});

describe("guards on where Task rows are written and who imports what", () => {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const sources = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return e.name === "node_modules" ? [] : sources(p);
      return e.name.endsWith(".ts") && !e.name.endsWith(".test.ts") ? [p] : [];
    });
  const rel = (p: string): string => path.relative(root, p);
  const callers = (needle: string): string[] =>
    [...sources(path.join(root, "src")), ...sources(path.join(root, "addons"))]
      .filter((p) => fs.readFileSync(p, "utf8").includes(needle))
      .map(rel)
      .sort();

  it("`saveRoomTask(` appears only in the store and the TaskBook", () => {
    expect(callers("saveRoomTask(")).toEqual(["src/native/room-task-book.ts", "src/native/store.ts"]);
  });

  it("`absorbRoomPosts(` (the card link) appears only in the store and the TaskBook", () => {
    expect(callers("absorbRoomPosts(")).toEqual(["src/native/room-task-book.ts", "src/native/store.ts"]);
  });

  it("room.ts imports no Task, Duck-card or WorkUnits module", () => {
    const text = fs.readFileSync(path.join(root, "src/native/room.ts"), "utf8");
    const imports = [...text.matchAll(/from\s+"(\.\/[^"]+)"/g)].map((m) => m[1]!);
    expect(imports.length).toBeGreaterThan(10);
    expect(
      imports.filter((i) => /room-tasks?(-|\.js)|room-duck-[^/]*-cards|work-units|room-work-card/.test(i)),
    ).toEqual([]);
  });
});
