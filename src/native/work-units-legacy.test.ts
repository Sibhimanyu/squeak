import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import { NativeStore, type RoomPostRow } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { startWorkUnits, WorkUnits } from "./work-units.js";
import { DUCK_UPDATES_TO_CARDS, DUCK_UPDATE_TASK_PREFIX, planDuckUpdateCards } from "./work-units-legacy.js";
import { DONE_MERGE_MS, UNIT_GAP_MS } from "./work-units-rules.js";

const T0 = Date.parse("2026-11-20T04:00:00Z");
const MIN = 60_000;
const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

let seq = 0;
/** A post row as the planner reads it (no store). */
function row(o: Partial<RoomPostRow> & Pick<RoomPostRow, "kind" | "at">): RoomPostRow {
  seq += 1;
  return {
    seq,
    id: `p${seq}`,
    projectId: "pond",
    authorKind: "agent",
    authorId: null,
    authorName: "Pip",
    sessionId: "chat-a",
    level: "room",
    text: `${o.kind} ${seq}`,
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
    ...o,
  };
}

describe("planDuckUpdateCards: which lines are one unit of work", () => {
  it("a unit is the working, plan and needs lines of one chat up to its done", () => {
    const posts = [
      row({ kind: "working", at: T0 }),
      row({ kind: "plan", at: T0 + MIN }),
      row({ kind: "needs", at: T0 + 2 * MIN }),
      row({ kind: "done", at: T0 + 20 * MIN }),
    ];
    const plan = planDuckUpdateCards(posts);
    expect(plan.units).toHaveLength(1);
    expect(plan.units[0]!.posts.map((p) => p.kind)).toEqual(["working", "plan", "needs", "done"]);
    expect(plan.left).toEqual({});
  });

  it("a second done right after the first belongs to the same unit; one later, or after a working line, starts another", () => {
    const posts = [
      row({ kind: "working", at: T0 }),
      row({ kind: "done", at: T0 + 5 * MIN }),
      row({ kind: "done", at: T0 + 5 * MIN + DONE_MERGE_MS }),
      row({ kind: "done", at: T0 + 5 * MIN + DONE_MERGE_MS + DONE_MERGE_MS + 1 }),
      row({ kind: "working", at: T0 + 60 * MIN }),
      row({ kind: "done", at: T0 + 61 * MIN }),
    ];
    const plan = planDuckUpdateCards(posts);
    expect(plan.units.map((u) => u.posts.length)).toEqual([3, 1, 2]);
  });

  it("lines of different chats, or ponds, never share a unit", () => {
    const posts = [
      row({ kind: "working", at: T0, sessionId: "chat-a" }),
      row({ kind: "working", at: T0 + 1, sessionId: "chat-b" }),
      row({ kind: "done", at: T0 + 2, sessionId: "chat-b" }),
      row({ kind: "done", at: T0 + 3, sessionId: "chat-a" }),
      row({ kind: "done", at: T0 + 4, sessionId: "chat-a", projectId: "other" }),
    ];
    const plan = planDuckUpdateCards(posts);
    expect(plan.units.map((u) => [u.sessionId, u.projectId, u.posts.length])).toEqual([
      ["chat-a", "pond", 2],
      ["chat-b", "pond", 2],
      ["chat-a", "other", 1],
    ]);
  });

  it("a working line far from the next line ends its run; a run with no done is left alone", () => {
    const posts = [
      row({ kind: "working", at: T0 }),
      row({ kind: "working", at: T0 + UNIT_GAP_MS + 1 }),
      row({ kind: "done", at: T0 + UNIT_GAP_MS + MIN }),
      row({ kind: "plan", at: T0 + UNIT_GAP_MS + 30 * MIN }),
      row({ kind: "working", at: T0 + 3 * UNIT_GAP_MS, authorKind: "squeak" }),
    ];
    const plan = planDuckUpdateCards(posts);
    expect(plan.units.map((u) => u.posts.map((p) => p.kind))).toEqual([["working", "done"]]);
    expect(plan.left).toEqual({ "working/agent": 1, "plan/agent": 1, "working/squeak": 1 });
  });

  it("an unanswered needs with no done after it is left", () => {
    const plan = planDuckUpdateCards([row({ kind: "working", at: T0 }), row({ kind: "needs", at: T0 + MIN })]);
    expect(plan.units).toEqual([]);
    expect(plan.left).toEqual({ "working/agent": 1, "needs/agent": 1 });
  });
});

/** A file-backed store (the migration copies it first) with one pond, and ducks with chats. */
function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duck-cards-"));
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
    kind: RoomPostRow["kind"];
    at: number;
    sessionId: string | null;
    authorKind?: "agent" | "squeak" | "person";
    text?: string;
    level?: "room" | "agents";
    id?: string;
    replyTo?: string;
    card?: string;
    fullBody?: string;
    toSessionId?: string;
  }) =>
    store.addRoomPost({
      ...(o.id ? { id: o.id } : {}),
      projectId: project.id,
      authorKind: o.authorKind ?? "agent",
      authorId: null,
      authorName: o.authorKind === "squeak" ? "Squeak" : o.authorKind === "person" ? "Sam" : "Pip",
      sessionId: o.sessionId,
      kind: o.kind,
      level: o.level ?? "room",
      text: o.text ?? `${o.kind} line`,
      toSessionId: o.toSessionId ?? null,
      ...(o.replyTo ? { replyTo: o.replyTo } : {}),
      ...(o.card ? { card: o.card } : {}),
      ...(o.fullBody ? { fullBody: o.fullBody } : {}),
      at: o.at,
    });
  const tasks = (): RoomTask[] => store.roomTaskRows(project.id).map((r) => JSON.parse(r.data) as RoomTask);
  const make = () => {
    const room = new Room({ store, ownerName: () => "Sam" });
    const list = new RoomTasks({
      store,
      room,
      send: async () => undefined,
      newThread: async () => {
        throw new Error("not used");
      },
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    });
    // Opening the Room: the legacy migrations owed run (what the Room's constructor used to do).
    startWorkUnits({ store, room, tasks: list });
    return { room, list };
  };
  /** WorkUnits over its own book, to run `backfill()` again without a Room. */
  const units = () =>
    new WorkUnits({
      store,
      book: new RoomTasks({
        store,
        room: new Room({ store }),
        send: async () => undefined,
        newThread: async () => {
          throw new Error("not used");
        },
        call: async () => '{"task":false,"title":"","text":"","carries":[]}',
      }).taskBook,
    });
  return { dir, file, store, project, chat, post, tasks, make, units };
}

describe("migrateDuckUpdatesToCards", () => {
  it("turns a unit into one settled Task and card, keeps every line stored, and the feed stops serving them", () => {
    const r = rig();
    const { session, duck } = r.chat("Pip", "Live Chats receipts");
    r.chat("Quill", "Elsewhere");
    r.post({
      kind: "working",
      at: T0,
      sessionId: session.id,
      authorKind: "squeak",
      text: "Loading tools before starting",
    });
    r.post({ kind: "working", at: T0 + MIN, sessionId: session.id, text: "Fixing the receipts race in live chats" });
    r.post({
      kind: "done",
      at: T0 + 9 * MIN,
      sessionId: session.id,
      text: "Receipts fix is live (PR #72). WhatsApp replies no longer stick.",
      fullBody: "Receipts fix is live (PR #72). WhatsApp replies no longer stick.\n\nThe race was in the webhook.",
    });
    // What must be left alone.
    const person = r.post({
      kind: "message",
      at: T0 - MIN,
      sessionId: null,
      authorKind: "person",
      text: "please fix it",
    });
    const reply = r.post({
      kind: "message",
      at: T0 + 10 * MIN,
      sessionId: session.id,
      text: "Yes, on it.",
      replyTo: person.id,
    });
    const squeakNote = r.post({
      kind: "message",
      at: T0 + 2 * MIN,
      sessionId: session.id,
      authorKind: "squeak",
      text: "set up a separate place to work: receipts",
    });
    const cardPost = r.post({ kind: "done", at: T0 + 3 * MIN, sessionId: session.id, card: '{"v":1}' });
    const allBefore = r.store.roomPosts(r.project.id, { limit: 100 }).length;

    const { room, list } = r.make();
    const [task, ...more] = r.tasks();
    expect(more).toEqual([]);
    expect(task).toMatchObject({
      id: `${DUCK_UPDATE_TASK_PREFIX}${r.store.roomPosts(r.project.id, { limit: 100 }).find((p) => p.text === "Loading tools before starting")!.id}`,
      state: "done",
      title: "Live Chats receipts",
      createdAt: T0,
      updatedAt: T0 + 9 * MIN,
      result: "Receipts fix is live (PR #72).",
      handedTo: { sessionId: session.id, duckId: duck.id, title: "Pip" },
    });
    expect(task!.summary).toContain("The race was in the webhook.");

    // Stored posts are all still there; the card's posts are hidden from the feed, the rest is served.
    expect(r.store.roomPosts(r.project.id, { limit: 100 })).toHaveLength(allBefore);
    const served = room.page(r.project.id, {}).posts.map((p) => p.id);
    // (the agent's reply joins the person's thread, which the main feed never lists)
    expect(served).toContain(person.id);
    expect(r.store.absorbedPostIds([reply.id]).size).toBe(0);
    expect(served).not.toContain(squeakNote.id);
    for (const p of r.store
      .roomPosts(r.project.id, { limit: 100 })
      .filter((p) => ["working", "done"].includes(p.kind) && p.id !== cardPost.id)) {
      expect(served).not.toContain(p.id);
    }
    // `all` (an agent's read_room) still reads every stored row.
    expect(room.page(r.project.id, { all: true }).posts.map((p) => p.text)).toContain(
      "Fixing the receipts race in live chats",
    );

    // The Room page's tasks carry the settled card, whatever its age.
    const item = list.list(r.project.id, { from: 0, to: Infinity }).find((t) => t.id === task!.id)!;
    expect(item.card).toMatchObject({
      status: "done",
      outcome: "Done",
      title: "Live Chats receipts",
      duck: { duckId: duck.id, sessionId: session.id },
      postId: task!.messageId,
    });
    expect(item.card!.moment).toMatchObject({ kind: "result" });
    expect(item.open).toEqual({ sessionId: session.id });
  });

  it("a chat with several units is titled by the Duck's own words, not by the one chat title", () => {
    const r = rig();
    const { session } = r.chat("Pip", "Arattai setup");
    r.post({ kind: "working", at: T0, sessionId: session.id, text: "Fixing the Live Chats layout" });
    r.post({ kind: "done", at: T0 + MIN, sessionId: session.id, text: "Layout fix is live." });
    r.post({
      kind: "working",
      at: T0 + 2 * 3_600_000,
      sessionId: session.id,
      text: "Removing Cliq from notifications",
    });
    r.post({ kind: "done", at: T0 + 2 * 3_600_000 + MIN, sessionId: session.id, text: "Cliq is removed." });
    r.make();
    expect(r.tasks().map((t) => t.title)).toEqual(["Fixing the Live Chats layout", "Removing Cliq from notifications"]);
  });

  it("a unit of only Squeak's own lines takes its chat's title", () => {
    const r = rig();
    const { session } = r.chat("Pip", "Greeting Exchange");
    r.post({ kind: "working", at: T0, sessionId: session.id, authorKind: "squeak", text: "Reading the screenshot" });
    r.post({
      kind: "done",
      at: T0 + MIN,
      sessionId: session.id,
      authorKind: "squeak",
      text: "Greeting Exchange finished",
    });
    r.make();
    expect(r.tasks().map((t) => t.title)).toEqual(["Greeting Exchange"]);
  });

  it("backs up native.db first under the usual name, and records the step once", () => {
    const r = rig();
    const { session } = r.chat("Pip", "Chat");
    r.post({ kind: "done", at: T0, sessionId: session.id, text: "Done." });
    r.make();
    expect(fs.existsSync(`${r.file}.backup-before-${DUCK_UPDATES_TO_CARDS}`)).toBe(true);
    expect(r.store.migrationDone(DUCK_UPDATES_TO_CARDS)).toBe(true);
  });

  it("runs once: a second start changes nothing, even after a new Duck line", () => {
    const r = rig();
    const { session } = r.chat("Pip", "Chat");
    r.post({ kind: "working", at: T0, sessionId: session.id, text: "Working on the thing" });
    r.post({ kind: "done", at: T0 + MIN, sessionId: session.id, text: "Done." });
    r.make();
    const first = JSON.stringify(r.tasks());
    r.post({ kind: "working", at: T0 + 5 * MIN, sessionId: session.id, text: "More work" });
    r.post({ kind: "done", at: T0 + 6 * MIN, sessionId: session.id, text: "Done again." });
    r.make();
    expect(JSON.stringify(r.tasks())).toBe(first);
    expect(r.units().backfill().updates).toBeNull();
  });

  it("is one transaction: a failure part way leaves tasks, links and the key untouched, and the next start retries", () => {
    const r = rig();
    const a = r.chat("Pip", "One");
    const b = r.chat("Quill", "Two");
    r.post({ kind: "done", at: T0, sessionId: a.session.id, text: "First done." });
    r.post({ kind: "done", at: T0 + MIN, sessionId: b.session.id, text: "Second done." });
    const spy = vi.spyOn(r.store, "absorbRoomPosts");
    spy
      .mockImplementationOnce(() => undefined)
      .mockImplementationOnce(() => {
        throw new Error("disk full");
      });
    const units = r.units();
    expect(units.backfill().updates).toBeNull();
    expect(r.tasks()).toEqual([]);
    expect(r.store.migrationDone(DUCK_UPDATES_TO_CARDS)).toBe(false);
    expect(r.store.duckUpdatePosts()).toHaveLength(2);
    spy.mockRestore();
    expect(units.backfill().updates).toMatchObject({ cards: 2, absorbed: 2 });
    expect(r.tasks()).toHaveLength(2);
  });

  it("a failed backup changes nothing and is not recorded", () => {
    const r = rig();
    const { session } = r.chat("Pip", "Chat");
    r.post({ kind: "done", at: T0, sessionId: session.id, text: "Done." });
    vi.spyOn(r.store, "backupBeforeMigration").mockReturnValue(false);
    expect(r.units().backfill().updates).toBeNull();
    expect(r.tasks()).toEqual([]);
    expect(r.store.migrationDone(DUCK_UPDATES_TO_CARDS)).toBe(false);
  });

  it("leaves what is not a Duck update: people's messages, replies, Duck-to-Duck posts, card posts, an open ask, stale working lines", () => {
    const r = rig();
    const { session } = r.chat("Pip", "Chat");
    const other = r.chat("Quill", "Other");
    const kept = [
      r.post({ kind: "message", at: T0, sessionId: null, authorKind: "person", text: "hello" }),
      r.post({ kind: "message", at: T0 + 1, sessionId: session.id, text: "an answer", replyTo: "x" }),
      r.post({ kind: "message", at: T0 + 2, sessionId: session.id, text: "to Quill", toSessionId: other.session.id }),
      r.post({ kind: "done", at: T0 + 3, sessionId: session.id, card: '{"v":1}', text: "already a v3 card" }),
      r.post({ kind: "done", at: T0 + 4, sessionId: session.id, level: "agents", text: "duck to duck" }),
      r.post({ kind: "needs", at: T0 + 10 * 3_600_000, sessionId: session.id, text: "Ready to merge?" }),
    ];
    r.make();
    expect(r.tasks()).toEqual([]);
    expect(r.store.absorbedPostIds(kept.map((p) => p.id)).size).toBe(0);
  });

  it("leaves a unit whose chat is gone (a card could open nothing)", () => {
    const r = rig();
    r.post({ kind: "working", at: T0, sessionId: "deleted-chat", text: "Working on it" });
    r.post({ kind: "done", at: T0 + MIN, sessionId: "deleted-chat", text: "Done." });
    r.make();
    expect(r.tasks()).toEqual([]);
    expect(r.store.duckUpdatePosts()).toHaveLength(2);
    expect(r.store.migrationDone(DUCK_UPDATES_TO_CARDS)).toBe(true);
  });

  it("the migrated card is served even when it is older than the Room's listing window, apart from live Tasks", () => {
    const r = rig();
    const { session } = r.chat("Pip", "Chat");
    r.post({ kind: "done", at: T0, sessionId: session.id, text: "Long ago." });
    const { list } = r.make();
    const items = list.list(r.project.id, { from: 0, to: Infinity });
    expect(items.map((t) => t.id)).toEqual([expect.stringMatching(/^task:duck-update:/)]);
    expect(items[0]!.card?.status).toBe("done");
  });

  it("opens an existing install: the posts table is untouched and the link table is added on first use", () => {
    const r = rig();
    const { session } = r.chat("Pip", "Chat");
    r.post({ kind: "done", at: T0, sessionId: session.id, text: "Done." });
    r.make();
    const cols = (rawDbForTests(r.store).prepare("PRAGMA table_info(room_posts)").all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(cols).not.toContain("absorbed");
    expect(rawDbForTests(r.store).prepare("SELECT COUNT(*) AS n FROM room_post_absorbed").get()).toEqual({ n: 1 });
  });
});
