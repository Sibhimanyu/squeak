import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import * as roomSync from "../flotilla/room-sync.js";
import {
  ROOM_REACTION_ACTORS_MAX,
  ROOM_REACTION_EMOJI_MAX,
  readReactions,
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

    it("the chat's internal priorMode is never published", () => {
      const doc = taskDocOf({ ...full, plan: { state: "approved", priorMode: "acceptEdits" } })!;
      expect(doc.plan).toEqual({ state: "approved" });
      expect(JSON.stringify(doc)).not.toContain("priorMode");
    });

    it("a Task with none of them yields exactly today's document", () => {
      const doc = taskDocOf(task)!;
      for (const k of ["paused", "failures", "needsYou", "files", "plan", "planMode"])
        expect(doc).not.toHaveProperty(k);
      expect(taskDocOf({ ...task, failures: 0, files: [] })).toEqual(doc);
    });

    it("caps files at 30 entries and names at 60 characters", () => {
      const files = Array.from({ length: 35 }, (_, i) => ({ name: `f${i}`.padEnd(70, "x"), bytes: i, by: "Mo" }));
      const doc = taskDocOf({ ...task, files })!;
      expect(doc.files).toHaveLength(30);
      expect(doc.files![0]!.name).toHaveLength(60);
      // A hand-written document with over-long names loses those entries on read.
      expect(readRoomTaskDoc({ ...(wire(doc) as object), files: wire(files) })!.files).toBeUndefined();
    });

    it("each wrong field drops only itself", () => {
      const good = wire(taskDocOf(full)) as Record<string, unknown>;
      const bad: Record<string, unknown> = {
        paused: { at: "x" },
        failures: 1.5,
        needsYou: { reason: 5, at: 1 },
        files: "nope",
        plan: { state: "weird" },
        planMode: { first: "yes", by: "decider", reason: "r" },
      };
      for (const [k, v] of Object.entries(bad)) {
        const read = readRoomTaskDoc({ ...good, [k]: v });
        expect(read, k).not.toBeNull();
        expect(read, k).not.toHaveProperty(k);
        for (const other of Object.keys(bad)) if (other !== k) expect(read, other).toHaveProperty(other);
      }
      expect(readRoomTaskDoc({ ...good, planMode: { first: false, by: "robot", reason: "r" } })).not.toHaveProperty(
        "planMode",
      );
      const mixed = [
        { name: "ok", bytes: 1, by: "Mo" },
        { name: "", bytes: 1, by: "Mo" },
        { name: "x", bytes: -1, by: "Mo" },
        7,
      ];
      expect(readRoomTaskDoc({ ...good, files: mixed })!.files).toEqual([{ name: "ok", bytes: 1, by: "Mo" }]);
      expect(readRoomTaskDoc({ ...good, failures: 0 })).not.toHaveProperty("failures");
    });
  });

  it("room-sync re-exports the very same functions", () => {
    expect(roomSync.readRoomDoc).toBe(readRoomDoc);
    expect(roomSync.readInboxDoc).toBe(readInboxDoc);
    expect(roomSync.readRoomTaskDoc).toBe(readRoomTaskDoc);
    expect(roomSync.roomDocOf).toBe(roomDocOf);
    expect(roomSync.taskDocOf).toBe(taskDocOf);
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

  it("a trace line, a turn and a Duck-to-Duck post carry their fields; a wrong type drops only itself (16.5b)", () => {
    const id = `fb:trace:chat-1:turn-1`;
    const trace = roomDocOf(row(id), undefined, { extra: { turnId: "turn-1" } })!;
    expect(trace).toMatchObject({ onBehalf: true, turnId: "turn-1", level: "room" });
    const d2d = roomDocOf(
      {
        ...row("p9"),
        summary: "Asks Pixel to check the build",
        fullBody: "Pixel, please check the build.",
        kind: "handoff" as const,
      },
      undefined,
      { extra: { toName: "Pixel" } },
    )!;
    expect(d2d).toMatchObject({
      toName: "Pixel",
      summary: "Asks Pixel to check the build",
      fullBody: "Pixel, please check the build.",
    });
    expect(d2d.onBehalf).toBeUndefined();
    expect(readRoomDoc(wire(d2d))).toEqual(d2d);
    expect(readRoomDoc(wire(trace))).toEqual(trace);
    const bad = readRoomDoc({
      ...(wire(d2d) as object),
      toName: 7,
      summary: ["x"],
      fullBody: {},
      turnId: 3,
      onBehalf: "yes",
    });
    expect(bad).toMatchObject({ id: "p9", text: row("p9").text });
    for (const k of ["toName", "summary", "fullBody", "turnId", "onBehalf"]) expect(bad).not.toHaveProperty(k);
    expect(roomDocOf(row("p10"))).not.toHaveProperty("toName");
  });

  it("another fb: line (a Task's finish line) still stays on the Owner's Mac", () => {
    expect(roomDocOf(row("fb:task-1"))).toBeNull();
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

  it("an old post reads unchanged, with none of the new fields", () => {
    expect(readRoomDoc(wire(base))).toEqual(base);
  });

  it("a wrong value drops only itself", () => {
    expect(readRoomDoc({ ...base, threadOf: "no good!", reactions: "x", editedAt: -1, deletedAt: "now" })).toEqual(
      base,
    );
    expect(readRoomDoc({ ...base, threadOf: 4, editedAt: 1.5 })).toEqual(base);
  });

  it("reactions are bounded and strict", () => {
    const r = readReactions({
      "👍": ["a", "a", "", 3, "b"],
      x: ["a"],
      "🙂🙂🙂🙂🙂🙂🙂🙂🙂": ["a"],
      "❤️": [],
      "🎉": "a",
    });
    expect(r).toEqual({ "👍": ["a", "b"] });
    const many: Record<string, string[]> = {};
    for (const e of ["😀", "😃", "😄", "😁", "😆", "😅", "🤣", "😂", "🙂", "😉", "😊", "😇", "🥰", "😍"])
      many[e] = ["a"];
    expect(Object.keys(readReactions(many))).toHaveLength(ROOM_REACTION_EMOJI_MAX);
    const crowd = readReactions({ "👍": Array.from({ length: 80 }, (_, i) => `m${i}`) });
    expect(crowd["👍"]).toHaveLength(ROOM_REACTION_ACTORS_MAX);
    expect(readReactions(JSON.parse('{"__proto__":["a"]}'))).toEqual({});
    expect(readReactions(null)).toEqual({});
  });

  it("roomDocOf writes the new fields only with the flag's option", () => {
    const full = { ...row, threadOf: "p0", editedAt: 9, deletedAt: null };
    expect(roomDocOf(full, undefined, { reactions: { "👀": ["m2"] } })).toEqual(roomDocOf(row));
    const on = roomDocOf(full, undefined, { threads: true, reactions: { "👀": ["m2"] } });
    expect(on).toMatchObject({ threadOf: "p0", editedAt: 9, reactions: { "👀": ["m2"] } });
    expect(on).not.toHaveProperty("deletedAt");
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

  it("a malformed card drops only itself", () => {
    for (const bad of [{ points: [] }, { points: ["a", "b", "c", "d", "e"] }, { points: [""] }, { points: [1] }]) {
      const doc = readRoomTaskDoc({ ...fixture, milestoneCard: bad })!;
      expect(doc.id).toBe("task:ms-1");
      expect(doc.milestoneCard).toBeUndefined();
    }
  });
});
