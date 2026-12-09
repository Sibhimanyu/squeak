import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { memoryDocOf, readMemoryDoc } from "./memory-document.js";
import {
  memberCardOf,
  readShelfDoc,
  shelfDocOf,
  type WorkCardDoc,
  readInboxDoc,
  readRoomDoc,
  readRoomTaskDoc,
  roomDocOf,
  taskDocOf,
  type RoomTaskSource,
} from "./room-documents.js";

const wire = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

const task: RoomTaskSource = {
  id: "task-1",
  messageId: "m1",
  text: "Fix the bug",
  title: "Fix the bug",
  state: "working",
  parentTaskId: "task-0",
  result: "Fixed.",
  approval: { name: "Asha" },
  createdAt: 1000,
  updatedAt: 2000,
};

describe("room documents: one definition the daemon and the web read", () => {
  it("a Room post written by roomDocOf reads back equal", () => {
    const doc = roomDocOf(
      {
        seq: 3,
        id: "p1",
        authorKind: "person",
        authorId: "u1",
        authorName: "Asha",
        kind: "message",
        level: "room",
        text: "hello",
        at: 5000,
        detail: "more",
        replyTo: "p0",
        canvases: JSON.stringify([{ id: "c1", title: "Board", kind: "design", artboards: 2, folder: "/x" }]),
      },
      undefined,
      { standing: () => "left" },
    );
    expect(doc).not.toBeNull();
    expect(doc!.canvases).toEqual([{ id: "c1", title: "Board", artboards: 2 }]);
    expect(readRoomDoc(wire(doc))).toEqual(doc);
  });

  it("an inbox post reads back equal", () => {
    const post = { v: 1, id: "r1", text: "hi", at: 10, replyTo: "p1", key: "k".repeat(22) };
    const read = readInboxDoc(wire(post));
    expect(read).toMatchObject({ id: "r1", text: "hi", replyTo: "p1" });
    expect(readInboxDoc(wire(read))).toEqual(read);
    const mk = readInboxDoc({ v: 1, id: "r2", text: "", at: 10, task: { messageId: "m1" } });
    expect(mk).toEqual({ v: 1, id: "r2", text: "", at: 10, task: { messageId: "m1" } });
  });

  it("a Member's card allow, deny or answer without a requestId is not read (it would be the claim's allow)", () => {
    const doc = (card: Record<string, unknown>) => readInboxDoc({ v: 1, id: "r3", text: "", at: 10, card });
    for (const action of ["allow", "deny", "answer"]) {
      expect(doc({ taskId: "task:1", action, ...(action === "answer" ? { choice: "x" } : {}) })).toBeNull();
      expect(doc({ taskId: "task:1", action, requestId: "" })).toBeNull();
      expect(doc({ taskId: "task:1", action, requestId: "q1", choice: "x" })).not.toBeNull();
    }
    expect(doc({ taskId: "task:1", action: "ship" })).not.toBeNull();
  });

  it("a Task written by taskDocOf reads back equal, and a dropped Task survives", () => {
    for (const state of ["waiting", "working", "blocked", "done", "dropped"] as const) {
      const doc = taskDocOf({ ...task, state });
      expect(doc).not.toBeNull();
      expect(readRoomTaskDoc(wire(doc))).toEqual(doc);
    }
    expect(readRoomTaskDoc(wire(taskDocOf({ ...task, state: "dropped" })))?.state).toBe("dropped");
    expect(taskDocOf({ ...task, proposed: true })).toBeNull();
  });

  describe("19.18: the Task's pause, failures, needs-you, files and plan fields", () => {
    const full: RoomTaskSource = {
      ...task,
      paused: { at: 3000 },
      failures: 2,
      needsYou: { reason: "Failed three times", at: 3500 },
      files: [{ name: "notes.md", bytes: 120, by: "Mo" }],
      plan: { state: "proposed" },
      planMode: { first: true, by: "decider", reason: "Touches many files" },
    };

    it("every field round-trips, in the writer's key order", () => {
      const doc = taskDocOf(full)!;
      expect(doc).toMatchObject({
        paused: { at: 3000 },
        failures: 2,
        needsYou: { reason: "Failed three times", at: 3500 },
        files: [{ name: "notes.md", bytes: 120, by: "Mo" }],
        plan: { state: "proposed" },
        planMode: { first: true, by: "decider", reason: "Touches many files" },
      });
      expect(readRoomTaskDoc(wire(doc))).toEqual(doc);
      // room-sync compares serialized docs, so a read-back must serialize identically (no republish loop).
      expect(JSON.stringify(readRoomTaskDoc(wire(doc)))).toBe(JSON.stringify(doc));
    });
  });
});

describe("trace lines reach Members (16.2b)", () => {
  const row = (id: string) => ({
    seq: 4,
    id,
    authorKind: "agent",
    authorId: "chat-1",
    authorName: "Upma",
    kind: "message" as const,
    level: "room",
    text: "Upma changed the login page for Sibhi",
    at: 5,
  });

  it("a trace line travels under a safe document id that reads back", () => {
    const id = `fb:trace:${"a1b2c3d4-0000-4000-8000-000000000000"}:turn-${"x".repeat(60)}`;
    const doc = roomDocOf(row(id));
    expect(doc?.id).toMatch(/^[A-Za-z0-9_-]{1,80}$/);
    expect(doc?.text).toBe("Upma changed the login page for Sibhi");
    expect(readRoomDoc(wire(doc))).toMatchObject({ id: doc?.id, level: "room" });
  });
});

describe("post threads, reactions, edit and delete (19.1)", () => {
  const base = {
    v: 1,
    seq: 3,
    id: "p3",
    author: { kind: "person", id: "m1", name: "Asha" },
    kind: "message",
    level: "room",
    text: "hello",
    at: 5,
  };
  const row = {
    seq: 3,
    id: "p3",
    authorKind: "person",
    authorId: "m1",
    authorName: "Asha",
    kind: "message",
    level: "room",
    text: "hello",
    at: 5,
  } as const;

  it("a post with threadOf, reactions, editedAt and deletedAt round-trips", () => {
    const doc = {
      ...base,
      replyTo: "p1",
      threadOf: "p0",
      reactions: { "👀": ["m1", "m2"], "✅": ["m2"] },
      editedAt: 9,
      deletedAt: 12,
    };
    expect(readRoomDoc(wire(doc))).toEqual(doc);
  });

  it("a deleted post is a tombstone: no text, detail or reactions, and it still writes with no text", () => {
    const gone = roomDocOf({ ...row, detail: "more", deletedAt: 20, editedAt: 9, threadOf: "p0" }, undefined, {
      threads: true,
      reactions: { "👀": ["m2"] },
    });
    expect(gone).toMatchObject({ text: "", deletedAt: 20, threadOf: "p0" });
    expect(gone).not.toHaveProperty("detail");
    expect(gone).not.toHaveProperty("reactions");
    expect(gone).not.toHaveProperty("editedAt");
    expect(readRoomDoc(wire(gone))).toEqual(gone);
    // flag off: a tombstoned row is not special, and an empty post still is not written
    expect(roomDocOf({ ...row, text: "", deletedAt: 20 })).toBeNull();
  });
});

describe("Task milestone card (spec 29.1)", () => {
  const fixtureUrl = new URL("./fixtures/task-milestones.json", import.meta.url);
  const fixture = JSON.parse(readFileSync(fixtureUrl, "utf8")) as Record<string, unknown>;

  it("the shared fixture reads as itself and taskDocOf writes it back", () => {
    const doc = readRoomTaskDoc(fixture)!;
    expect(doc.milestoneCard?.points).toHaveLength(4);
    expect(readRoomTaskDoc(wire(doc))).toEqual(doc);
    expect(taskDocOf(doc as RoomTaskSource)?.milestoneCard).toEqual(doc.milestoneCard);
  });

  it("the Mac's copy of the fixture is byte for byte the same", () => {
    const mac = new URL(
      "../../macos/Tests/SqueakMacCoreTests/Fixtures/room-cards/task-milestones.json",
      import.meta.url,
    );
    expect(readFileSync(mac, "utf8")).toBe(readFileSync(fixtureUrl, "utf8"));
  });
});

describe("the Memory document", () => {
  const wire = (v: unknown): unknown => JSON.parse(JSON.stringify(v));
  const entry = (n: number, over: Record<string, unknown> = {}) => ({
    id: `nb_${n}`,
    text: `lesson ${n}`,
    by: { kind: "duck", name: "Maple", taskTitle: "Footer" },
    createdAt: 1000 + n,
    lastUsedAt: 2000 + n,
    pinned: false,
    ...over,
  });

  describe("the Memory document (`memory`/memory)", () => {
    it("round-trips the daemon's Memory view as the 10.1 entry shape", () => {
      const view = {
        entries: [entry(1), entry(2, { by: { kind: "person", name: "" }, pinned: true })],
        maxEntries: 40,
        maxChars: 6000,
      } as Parameters<typeof memoryDocOf>[0];
      const doc = memoryDocOf(view);
      expect(doc).toEqual({ v: 1, ...view });
      expect(readMemoryDoc(wire(doc))).toEqual(doc);
    });
  });
});

describe("a Member's work card and the Shelf", () => {
  const wire = (v: unknown): unknown => JSON.parse(JSON.stringify(v));

  const card = (over: Partial<WorkCardDoc> = {}): WorkCardDoc => ({
    id: "task:1",
    postId: "p1",
    title: "Notarise 0.2.55",
    askedBy: { kind: "person", id: "u1", name: "Asha" },
    duck: { duckId: "d1", name: "Pip", sessionId: "chat-secret" },
    status: "done",
    stepCount: 7,
    files: [
      { path: "a.ts", edited: true, added: 4, removed: 1 },
      { path: "b.ts", edited: false },
    ],
    startedAt: 1000,
    endedAt: 9000,
    decisions: [{ kind: "ship", choice: "Ship", by: { id: "u2", name: "Dev" }, at: 8000 }],
    outcome: "PR #214 merged",
    outcomeText: "Notarised and shipped.",
    durationMs: 8000,
    version: 12,
    settled: true,
    ...over,
  });

  const task = (over: Partial<RoomTaskSource> = {}): RoomTaskSource => ({
    id: "task:1",
    messageId: "p1",
    text: "Notarise",
    title: "Notarise",
    state: "done",
    createdAt: 1,
    updatedAt: 2,
    ...over,
  });

  describe("memberCardOf", () => {
    it("blanks the chat ids, drops openPath, and keeps a thumb only when it is a data: or https: picture", () => {
      const c = card({
        children: [
          {
            taskId: "t2",
            title: "Sub",
            duck: { duckId: "d2", name: "Cleo", sessionId: "chat-2" },
            status: "working",
            stepCount: 1,
          },
        ],
        moment: {
          kind: "result",
          summary: "Done",
          artifacts: [
            { id: "a", kind: "canvas", title: "A", thumb: "data:image/png;base64,AAAA", openPath: "/Users/x/a.canvas" },
            { id: "b", kind: "screenshot", title: "B", thumb: "/Users/x/b.png", openPath: "/Users/x/b.png" },
            { id: "c", kind: "design", title: "C", thumb: "https://cdn.example/c.png", openPath: "/Users/x/c.psd" },
            { id: "d", kind: "canvas", title: "D", thumb: "file:///Users/x/d.png" },
          ],
        },
      });
      const m = memberCardOf(c);
      expect(m.duck.sessionId).toBe("");
      expect(m.children![0]!.duck!.sessionId).toBe("");
      const arts = (m.moment as unknown as { artifacts: Array<Record<string, unknown>> }).artifacts;
      expect(arts.map((a) => a.openPath)).toEqual([undefined, undefined, undefined, undefined]);
      expect(arts.map((a) => a.thumb)).toEqual([
        "data:image/png;base64,AAAA",
        undefined,
        "https://cdn.example/c.png",
        undefined,
      ]);
      // the Owner's own card is not changed
      expect(c.duck.sessionId).toBe("chat-secret");
    });
  });

  describe("a Task document with a card", () => {
    it("round-trips the card with everything a settled card draws, and never carries the chat id", () => {
      const doc = taskDocOf(task({ card: card() }))!;
      expect(doc.card).toMatchObject({
        status: "done",
        settled: true,
        outcome: "PR #214 merged",
        outcomeText: "Notarised and shipped.",
        durationMs: 8000,
        stepCount: 7,
        version: 12,
        duck: { name: "Pip", sessionId: "" },
        files: [
          { path: "a.ts", edited: true, added: 4, removed: 1 },
          { path: "b.ts", edited: false },
        ],
        decisions: [{ kind: "ship", by: { id: "u2", name: "Dev" } }],
      });
      expect(JSON.stringify(doc)).not.toContain("chat-secret");
      const read = readRoomTaskDoc(wire(doc));
      expect(read).toEqual(doc);
      expect(JSON.stringify(read)).toBe(JSON.stringify(doc));
    });
  });

  describe("the Shelf document", () => {
    it("keeps url only when https and thumb only when data: or https:, caps at 40, and skips wrong items", () => {
      const items = Array.from({ length: 45 }, (_, i) => ({
        id: `i${i}`,
        kind: "canvas" as const,
        title: `T${i}`,
        cardId: "task:1",
        at: i + 1,
      }));
      const doc = shelfDocOf([
        { ...items[0]!, kind: "pr", url: "https://github.com/a/b/pull/1", thumb: "data:image/png;base64,AA" },
        { ...items[1]!, kind: "release", url: "http://insecure.example/x", thumb: "/Users/x/t.png" },
        ...items.slice(2),
      ]);
      expect(doc.items).toHaveLength(40);
      expect(doc.items[0]).toMatchObject({ url: "https://github.com/a/b/pull/1", thumb: "data:image/png;base64,AA" });
      expect(doc.items[1]).not.toHaveProperty("url");
      expect(doc.items[1]).not.toHaveProperty("thumb");
      expect(readShelfDoc(wire(doc))).toEqual(doc.items);
      expect(
        readShelfDoc({ v: 1, items: [{ id: "x", kind: "zip", title: "t", cardId: "c", at: 1 }, items[2]] }),
      ).toHaveLength(1);
      expect(readShelfDoc({ v: 2, items: [] })).toBeNull();
      // it is not a Task: the Task reader refuses it
      expect(readRoomTaskDoc(wire(doc))).toBeNull();
    });
  });
});
