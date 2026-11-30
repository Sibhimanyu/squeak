import { describe, expect, it } from "vitest";

import * as roomSync from "../flotilla/room-sync.js";
import {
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
    expect(doc!.canvases).toEqual([{ id: "c1", title: "Board", kind: "design", artboards: 2 }]);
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

  it("a Task written by taskDocOf reads back equal, and a dropped Task survives", () => {
    for (const state of ["waiting", "working", "blocked", "done", "dropped"] as const) {
      const doc = taskDocOf({ ...task, state });
      expect(doc).not.toBeNull();
      expect(readRoomTaskDoc(wire(doc))).toEqual(doc);
    }
    expect(readRoomTaskDoc(wire(taskDocOf({ ...task, state: "dropped" })))?.state).toBe("dropped");
    expect(taskDocOf({ ...task, proposed: true })).toBeNull();
  });

  it("room-sync re-exports the very same functions", () => {
    expect(roomSync.readRoomDoc).toBe(readRoomDoc);
    expect(roomSync.readInboxDoc).toBe(readInboxDoc);
    expect(roomSync.readRoomTaskDoc).toBe(readRoomTaskDoc);
    expect(roomSync.roomDocOf).toBe(roomDocOf);
    expect(roomSync.taskDocOf).toBe(taskDocOf);
  });
});
