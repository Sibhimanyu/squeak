import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { DONE_MERGE_MS } from "./room-duck-update-cards.js";
import {
  DUCK_POSTS_TO_CARDS,
  DUCK_POST_TASK_PREFIX,
  TRACES_TO_CARDS,
  TRACE_TASK_PREFIX,
  absorbDuckPost,
  groupTraces,
  migrateDuckPostsToCards,
  migrateTracesToCards,
  milestonesOfTraceCard,
  planDuckPostCards,
  type CoverTask,
  type DuckPostContext,
} from "./room-duck-post-cards.js";
import { Room } from "./room.js";
import { apply, newTask } from "./room-task-lifecycle.js";
import type { RoomTask } from "./room-task-types.js";
import { NativeStore, type RoomPostRow } from "./store.js";

const T0 = Date.parse("2026-12-04T04:00:00Z");
const MIN = 60_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

let seq = 0;
/** A post row as the planner reads it (no store). */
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
    at: T0,
    ...o,
  };
}

const ctx = (o: Partial<DuckPostContext> = {}): DuckPostContext => ({
  now: T0 + 24 * 60 * MIN,
  tasks: [],
  repliedTo: new Set(),
  taskMessages: new Set(),
  canHold: () => true,
  ...o,
});
const cover = (o: Partial<CoverTask>): CoverTask => ({
  id: "task-1",
  sessionId: "chat-a",
  createdAt: T0,
  settledAt: T0 + 10 * MIN,
  ...o,
});

describe("planDuckPostCards: which Duck posts a card takes", () => {
  it("a post inside a Task's window (up to DONE_MERGE_MS after it settled) is absorbed into that Task", () => {
    const before = row({ at: T0 - 1 });
    const inside = row({ at: T0 + 5 * MIN });
    const late = row({ at: T0 + 10 * MIN + DONE_MERGE_MS });
    const tooLate = row({ at: T0 + 10 * MIN + DONE_MERGE_MS + 1 });
    const plan = planDuckPostCards([before, inside, late, tooLate], ctx({ tasks: [cover({})] }));
    expect(plan.steps.map((s) => [s.post.id, s.taskId, s.create])).toEqual([
      [before.id, `${DUCK_POST_TASK_PREFIX}${before.id}`, true],
      [inside.id, "task-1", false],
      [late.id, "task-1", false],
      [tooLate.id, `${DUCK_POST_TASK_PREFIX}${tooLate.id}`, true],
    ]);
  });

  it("an open Task covers every later post; another chat's Task covers nothing", () => {
    const a = row({ at: T0 + 600 * MIN });
    const b = row({ at: T0 + 600 * MIN, sessionId: "chat-b" });
    const plan = planDuckPostCards([a, b], ctx({ tasks: [cover({ settledAt: null })] }));
    expect(plan.steps.map((s) => [s.post.sessionId, s.create])).toEqual([
      ["chat-a", false],
      ["chat-b", true],
    ]);
  });

  it("with no Task, a Duck's posts within UNIT_GAP_MS are ONE card (id from the first post); one 7 hours on is a second", () => {
    const first = row({ at: T0 });
    const second = row({ at: T0 + 3 * MIN });
    const third = row({ at: T0 + 3 * MIN + 5 * 3_600_000 });
    const far = row({ at: T0 + 3 * MIN + 5 * 3_600_000 + 7 * 3_600_000 });
    const other = row({ at: T0 + 4 * MIN, sessionId: "chat-b" });
    const plan = planDuckPostCards([first, second, third, far, other], ctx());
    expect(plan.steps.map((s) => [s.taskId, s.create])).toEqual([
      [`${DUCK_POST_TASK_PREFIX}${first.id}`, true],
      [`${DUCK_POST_TASK_PREFIX}${first.id}`, false],
      [`${DUCK_POST_TASK_PREFIX}${first.id}`, false],
      [`${DUCK_POST_TASK_PREFIX}${far.id}`, true],
      [`${DUCK_POST_TASK_PREFIX}${other.id}`, true],
    ]);
  });

  it("a unit ends where a Task of that Duck starts", () => {
    const a = row({ at: T0 });
    const b = row({ at: T0 + 2 * 3_600_000 });
    const plan = planDuckPostCards(
      [a, b],
      ctx({ tasks: [cover({ createdAt: T0 + 3_600_000, settledAt: T0 + 1.5 * 3_600_000 })] }),
    );
    expect(plan.steps.map((s) => [s.taskId, s.create])).toEqual([
      [`${DUCK_POST_TASK_PREFIX}${a.id}`, true],
      [`${DUCK_POST_TASK_PREFIX}${b.id}`, true],
    ]);
  });

  it("a reply, a post to another Duck and a post in a thread stay messages; so does a post people replied to", () => {
    const posts = [
      row({ at: T0, replyTo: "person-post" }),
      row({ at: T0 + MIN, toSessionId: "chat-b" }),
      row({ at: T0 + 2 * MIN, threadOf: "root" }),
      row({ at: T0 + 3 * MIN, id: "asked-about" }),
      row({ at: T0 + 4 * MIN, id: "the-card-post" }),
    ];
    const plan = planDuckPostCards(
      posts,
      ctx({ repliedTo: new Set(["asked-about"]), taskMessages: new Set(["the-card-post"]) }),
    );
    expect(plan.steps).toEqual([]);
    expect(plan.left).toEqual({ reply: 3, "replied-to": 1, "task-card": 1 });
  });

  it("a Duck or chat that is gone cannot hold a card: the post is left", () => {
    const plan = planDuckPostCards([row({ at: T0 })], ctx({ canHold: () => false }));
    expect(plan.steps).toEqual([]);
    expect(plan.left).toEqual({ gone: 1 });
  });

  it("people, Squeak, other kinds, the agents level, trace cards and posts with a card of their own are not candidates", () => {
    const plan = planDuckPostCards(
      [
        row({ at: T0, authorKind: "person" }),
        row({ at: T0, authorKind: "squeak" }),
        row({ at: T0, kind: "done" }),
        row({ at: T0, level: "agents" }),
        row({ at: T0, id: "fb:trace:chat-a:t1" }),
        row({ at: T0, card: '{"v":1}' }),
        row({ at: T0, sessionId: null }),
      ],
      ctx(),
    );
    expect(plan.steps).toEqual([]);
    expect(plan.left).toEqual({});
  });
});

/** A file-backed store (the migrations copy it first) with one pond, and ducks with chats. */
function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duck-post-cards-"));
  dirs.push(dir);
  const file = path.join(dir, "native.db");
  const store = new NativeStore(file);
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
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
  /** A Task a Duck holds: working, or settled at `settledAt`. */
  const holdTask = (
    c: { session: { id: string }; duck: { id: string; name: string | null } },
    o: { id: string; createdAt: number; settledAt?: number; turnId?: string; title?: string },
  ): RoomTask => {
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
    store.saveRoomTask({
      id: t.id,
      projectId: project.id,
      messageId: t.messageId,
      data: JSON.stringify(t),
      updatedAt: t.updatedAt,
    });
    return t;
  };
  return { dir, file, store, project, chat, post, tasks, holdTask };
}

const backup = (file: string, key: string): string => `${file}.backup-before-${key}`;

describe("migrateDuckPostsToCards", () => {
  it("absorbs a post into the Task covering it, makes a settled card for one with none, leaves replies", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const quill = r.chat("Quill", "Search ranking cleanup");
    r.holdTask(pip, { id: "task-pip", createdAt: T0, settledAt: T0 + 20 * MIN });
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

    const report = migrateDuckPostsToCards(r.store, T0 + 600 * MIN)!;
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
    expect(fs.existsSync(backup(r.file, DUCK_POSTS_TO_CARDS))).toBe(false);
    expect(migrateDuckPostsToCards(r.store, T0 + 600 * MIN)).toMatchObject({ created: 1 });
    expect(fs.existsSync(backup(r.file, DUCK_POSTS_TO_CARDS))).toBe(true);
    expect(r.store.migrationDone(DUCK_POSTS_TO_CARDS)).toBe(true);
    const before = JSON.stringify(r.tasks());
    expect(migrateDuckPostsToCards(r.store, T0 + 600 * MIN)).toBeNull();
    expect(JSON.stringify(r.tasks())).toBe(before);
    // A second pass over the same posts would be a no-op anyway: they are absorbed, so they are no longer candidates.
    expect(r.store.duckMessagePosts()).toEqual([]);
  });

  it("three posts within 6 hours make ONE card (outcome the latest post's, details every post); one 7 hours later makes a second", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race and webhook cleanup");
    const H = 3_600_000;
    const a = r.post({ at: T0, sessionId: pip.session.id, text: "Looking into the receipts." });
    const b = r.post({ at: T0 + 2 * H, sessionId: pip.session.id, text: "Found it: a race in the webhook." });
    const c = r.post({
      at: T0 + 4 * H,
      sessionId: pip.session.id,
      text: "Fix is merged and live.",
      summary: "Receipts fix merged",
    });
    const d = r.post({ at: T0 + 4 * H + 7 * H, sessionId: pip.session.id, text: "Started on the webhook cleanup." });
    const report = migrateDuckPostsToCards(r.store, T0 + 100 * H)!;
    expect(report).toMatchObject({ created: 2, grouped: 4, absorbed: 0 });
    const tasks = r.tasks().sort((x, y) => x.createdAt - y.createdAt);
    expect(tasks.map((t) => t.id)).toEqual([`${DUCK_POST_TASK_PREFIX}${a.id}`, `${DUCK_POST_TASK_PREFIX}${d.id}`]);
    expect(tasks[0]).toMatchObject({ state: "done", result: "Receipts fix merged", updatedAt: T0 + 4 * H });
    expect(tasks[0]!.summary).toBe(
      "Looking into the receipts.\n\nFound it: a race in the webhook.\n\nFix is merged and live.",
    );
    expect(tasks[1]!.result).toBe("Started on the webhook cleanup.");
    expect(r.store.absorbedPostIds([a.id, b.id, c.id, d.id]).size).toBe(4);
    // A rerun is a no-op.
    const before = JSON.stringify(r.tasks());
    expect(migrateDuckPostsToCards(r.store, T0 + 100 * H)).toBeNull();
    expect(JSON.stringify(r.tasks())).toBe(before);
  });

  it("a post with replies under it, and one that is a Task's own card post, stay posts", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    const asked = r.post({ at: T0, sessionId: pip.session.id, text: "Shall I ship?" });
    r.post({ at: T0 + MIN, sessionId: null, authorKind: "person", text: "yes", replyTo: asked.id });
    const rootOfTask = r.post({ at: T0 + 2 * MIN, sessionId: pip.session.id, text: "Handing this on." });
    r.store.saveRoomTask({
      id: "t-root",
      projectId: r.project.id,
      messageId: rootOfTask.id,
      data: JSON.stringify({ id: "t-root", messageId: rootOfTask.id, state: "waiting", createdAt: T0, updatedAt: T0 }),
      updatedAt: T0,
    });
    const report = migrateDuckPostsToCards(r.store, T0 + 600 * MIN)!;
    expect(report).toMatchObject({ created: 0, absorbed: 0, left: { "replied-to": 1, "task-card": 1 } });
    expect(r.store.absorbedPostIds([asked.id, rootOfTask.id]).size).toBe(0);
  });
});

describe("traces-to-cards", () => {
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
    // The real chat id is a uuid: give the session that id so the post ids read as the live ones do.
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

    const report = migrateTracesToCards(r.store)!;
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

    // Neither post is served; the Duck-posts migration finds nothing left to do for them.
    const served = new Room({ store: r.store, ownerName: () => "Sam" }).page(r.project.id, {}).posts.map((p) => p.id);
    expect(served).not.toContain(trace.id);
    expect(served).not.toContain(finish.id);
    // (opening the Room above already ran the Duck-posts step: it found nothing of these to do)
    expect(r.store.migrationDone(DUCK_POSTS_TO_CARDS)).toBe(true);
    expect(r.tasks()).toHaveLength(1);
    // And a rerun is a no-op.
    expect(migrateTracesToCards(r.store)).toBeNull();
  });

  it("when an outside Task already exists for that turn, the posts join it and its milestones grow", () => {
    const r = rig();
    const mithu = r.chat("Mithu", "Standardize Interfaces");
    const turnId = `${mithu.session.id}:t9`;
    r.holdTask(mithu, {
      id: "task-outside",
      createdAt: T0 - MIN,
      settledAt: T0 + MIN,
      turnId,
      title: "Standardize Interfaces",
    });
    const trace = r.post({
      id: `fb:trace:${mithu.session.id}:t9`,
      at: T0,
      sessionId: mithu.session.id,
      card: traceCard({ points: ["Pull request #7 is merged", "Next: wait for the build"] }),
    });
    const report = migrateTracesToCards(r.store)!;
    expect(report).toMatchObject({ created: 0, joined: 1, absorbed: 1, titles: [] });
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
    const report = migrateTracesToCards(r.store)!;
    expect(report).toMatchObject({ created: 1, left: { gone: 1 } });
    expect(r.tasks()[0]!.state).toBe("blocked");
    expect(r.store.tracePosts().map((p) => p.id)).toEqual(["fb:trace:no-such-chat:t1"]);
  });
});

describe("absorbDuckPost: the rule for a Duck post made now", () => {
  function live() {
    const r = rig();
    const room = new Room({ store: r.store, ownerName: () => "Sam" });
    const events: Array<{ projectId: string; task: RoomTask }> = [];
    room.on("duck-card", (e) => events.push(e));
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
    return { ...r, room, events, duckSays, feed };
  }

  it("a Duck post with no Task makes a settled card, stays stored, and is not served; post()'s return is the stored row", () => {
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
    expect(r.events.map((e) => e.task.id)).toEqual([task!.id]);
  });

  it("a later post of the same unit joins the Duck's latest card (outcome moves on); after 6 hours it makes a new card", () => {
    const r = live();
    const pip = r.chat("Pip", "Receipts race and webhook cleanup");
    const H = 3_600_000;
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
    const fourth = post("Wrote the cleanup notes.", now - 8 * H + 20 * 60_000);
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
    const row = r.duckSays(pip.session.id, "Halfway there: the webhook is fixed.");
    const [task, ...more] = r.tasks();
    expect(more).toEqual([]);
    expect(task).toMatchObject({ id: "task-pip", state: "working" });
    expect(task!.summary).toBe("Halfway there: the webhook is fixed.");
    expect(task!.result).toBeUndefined();
    expect(r.feed().map((p) => p.id)).not.toContain(row.id);
    expect(r.events).toHaveLength(1);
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
    expect(absorbDuckPost(r.store, reply, Date.now())).toBeNull();
    const toDuck = r.duckSays(pip.session.id, "@Quill take a look", { toSessionId: quill.session.id, noWake: true });
    const card = r.duckSays(pip.session.id, "Shipped", {
      card: { headline: "Shipped", status: "Done", points: [] },
    });
    expect(r.tasks()).toEqual([]);
    const served = r.feed().map((p) => p.id);
    for (const p of [toDuck, card]) expect(served).toContain(p.id);
    expect(r.store.absorbedPostIds([reply.id, toDuck.id, card.id]).size).toBe(0);
    expect(r.events).toEqual([]);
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
    expect(absorbDuckPost(r.store, stray, Date.now())).toBeNull();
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

  it("opening the Room runs both migrations once", () => {
    const r = rig();
    const pip = r.chat("Pip", "Receipts race");
    r.post({ at: T0, sessionId: pip.session.id, text: "Receipts fix is live." });
    const room = new Room({ store: r.store, ownerName: () => "Sam" });
    expect(r.store.migrationDone(DUCK_POSTS_TO_CARDS)).toBe(true);
    expect(r.store.migrationDone(TRACES_TO_CARDS)).toBe(true);
    expect(r.tasks()).toHaveLength(1);
    new Room({ store: r.store, ownerName: () => "Sam" });
    expect(r.tasks()).toHaveLength(1);
    expect(room.page(r.project.id, {}).turns).toEqual([]);
  });
});
