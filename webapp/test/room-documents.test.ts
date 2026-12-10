// Round trip: the daemon's shared writers write each document and the web's mappers read it back equal; the web's lossy
// mappings and its deliberately lenient readers are asserted here, so a change to either side fails a test, not a person.
import { describe, expect, it } from "vitest";

import { readMemberAct } from "../../src/shared/pond-documents.js";
import { readInboxDoc, roomDocOf, taskDocOf } from "../../src/shared/room-documents.js";
import { readDuck } from "../src/pond/duck-format.js";
import {
  inboxDoc,
  readMemberPost,
  readRoomPost,
  readRoomTask,
  startDuckDoc,
  taskRequestDoc,
} from "../src/pond/room-format.js";

const wire = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

describe("Duck documents: shared in, web out", () => {
  const thread = {
    id: "t1",
    title: "Fix it",
    starter: "m1",
    starterName: "Ana",
    nest: "Mac",
    agent: "claude",
    model: "opus",
    state: "waiting",
    private: true,
    mode: "shared",
    updatedAt: 42,
    waitingFor: "approval",
    status: { needsYou: { reason: "plan" } },
    requester: { memberId: "m2", requestId: "r9" },
  };

  it("a thread reads back as the Duck the web draws", () => {
    expect(readDuck(wire(thread))).toEqual({
      id: "t1",
      title: "Fix it",
      starter: "m1",
      starterName: "Ana",
      agent: "claude",
      state: "waiting",
      private: true,
      waitingFor: "approval",
      sealed: true,
      needsYou: "plan",
      requestId: "r9",
      updatedAt: 42,
    });
  });
});

describe("Room documents: shared writers in, web readers out", () => {
  const row = {
    seq: 7,
    id: "post-1",
    authorKind: "agent",
    authorId: "chat-1",
    authorName: "Duck",
    kind: "done" as const,
    level: "room",
    text: "Shipped",
    at: 1000,
    detail: "More",
    replyTo: "post-0",
    canvases: JSON.stringify([{ id: "cv1", title: "Board", kind: "design", artboards: 3, folder: "/x" }]),
  };

  it("a Room post from roomDocOf reads back, ordered by the cloud's seq, minus the fields the web does not draw", () => {
    const doc = roomDocOf(row)!;
    expect(readRoomPost(wire(doc), 99)).toEqual({
      id: "post-1",
      seq: 99,
      // A Duck's id stays on the Owner's Mac: roomDocOf leaves it out.
      author: { kind: "agent", id: null, name: "Duck" },
      kind: "done",
      text: "Shipped",
      detail: "More",
      card: null,
      canvases: [{ id: "cv1", title: "Board" }],
      replyTo: "post-0",
      threadOf: null,
      reactions: {},
      editedAt: null,
      deletedAt: null,
      blobs: [],
      turnId: null,
      onBehalf: false,
      toName: null,
      summary: null,
      fullBody: null,
      at: 1000,
    });
    const person = roomDocOf(
      { ...row, authorKind: "person", authorId: "m1", kind: "message", detail: null, canvases: null, replyTo: null },
      "own",
    );
    expect(readRoomPost(wire(person), 3)).toMatchObject({
      author: { kind: "person", id: "m1" },
      detail: null,
      card: null,
      canvases: [],
      replyTo: null,
      blobs: [],
    });
  });

  it("an inbox message from a Member's browser is read by the shared reader and by the web as a post", () => {
    const doc = inboxDoc("id-1", "hello", 500, "post-1");
    expect(readInboxDoc(wire(doc))).toMatchObject({
      id: "id-1",
      text: "hello",
      at: 500,
      replyTo: "post-1",
      key: doc["key"],
    });
    expect(readMemberPost(wire(doc), 4, { id: "m1", name: "Ana" })).toEqual({
      id: "id-1",
      seq: 4,
      author: { kind: "person", id: "m1", name: "Ana" },
      kind: "message",
      text: "hello",
      detail: null,
      card: null,
      canvases: [],
      replyTo: "post-1",
      threadOf: null,
      reactions: {},
      editedAt: null,
      deletedAt: null,
      blobs: [],
      turnId: null,
      onBehalf: false,
      toName: null,
      summary: null,
      fullBody: null,
      at: 500,
    });
  });

  it("Make task and start-a-Duck asks are read by the shared reader and are not Room posts", () => {
    const from = { id: "m", name: "A" };
    const ask = taskRequestDoc("id-2", "post-1", 600);
    expect(readInboxDoc(wire(ask))).toMatchObject({ id: "id-2", text: "", task: { messageId: "post-1" } });
    expect(readMemberPost(wire(ask), 1, from)).toBeNull();
    const start = startDuckDoc("id-3", 700, { requestId: "req-1", text: "do it", agent: "claude", model: "default" });
    expect(readInboxDoc(wire(start))).toMatchObject({ act: { start: { requestId: "req-1", agent: "claude" } } });
    expect(readMemberAct(wire(start))).toMatchObject({ start: { model: "default" }, key: start["key"] });
    expect(readMemberPost(wire(start), 1, from)).toBeNull();
    for (const act of [{ leave: true }, { removeDevice: "dev1" }]) {
      const doc = { v: 1, id: "id-4", text: "", at: 1, ...act };
      expect(readMemberAct(doc)).not.toBeNull();
      expect(readMemberPost(doc, 1, from)).toBeNull();
    }
  });

  it("a Task from taskDocOf reads back as the web's Task", () => {
    const doc = taskDocOf({
      id: "task-1",
      messageId: "post-1",
      text: "Fix",
      title: "Fix it",
      state: "waiting",
      approval: { name: "Asha" },
      result: "Done.",
      createdAt: 1,
      updatedAt: 2,
    })!;
    expect(readRoomTask(wire(doc))).toEqual({
      id: "task-1",
      messageId: "post-1",
      title: "Fix it",
      state: "waiting",
      approver: "Asha",
      stoppedBy: null,
      result: "Done.",
      updatedAt: 2,
      replyCount: 0,
      lastReply: null,
      paused: false,
      failures: 0,
      needsYou: null,
      files: [],
      planState: null,
      milestones: null,
    });
    const plain = taskDocOf({
      id: "t",
      messageId: "m",
      text: "",
      title: "T",
      state: "done",
      createdAt: 1,
      updatedAt: 2,
    });
    expect(readRoomTask(wire(plain))).toMatchObject({ approver: null, stoppedBy: null, result: null });
    const held = taskDocOf({
      id: "t",
      messageId: "m",
      text: "",
      title: "T",
      state: "working",
      stopped: { by: "Sibhi", at: 3 },
      createdAt: 1,
      updatedAt: 2,
    });
    expect(readRoomTask(wire(held))).toMatchObject({ stoppedBy: "Sibhi" });
  });

  it("the web's Room readers are the shared strict ones: what a viewer no longer sees", () => {
    const long = "x".repeat(2001);
    const from = { id: "m", name: "A" };
    const ok = {
      v: 1,
      seq: 1,
      id: "p1",
      text: "hi",
      at: 1,
      kind: "message",
      level: "room",
      author: { kind: "person", name: "A" },
    };
    expect(readRoomPost(ok, 5)).toMatchObject({ id: "p1", seq: 5 });
    // No v, seq or level: refused.
    for (const k of ["v", "seq", "level"]) expect(readRoomPost({ ...ok, [k]: undefined }, 5)).toBeNull();
    // Text past 2000 characters, or an id off the URL-safe shape: refused.
    expect(readRoomPost({ ...ok, text: long }, 5)).toBeNull();
    expect(readRoomPost({ ...ok, id: "has space" }, 5)).toBeNull();
    // A bad replyTo drops only itself; an over-long author id refuses the post.
    expect(readRoomPost({ ...ok, replyTo: "bad id" }, 5)?.replyTo).toBeNull();
    expect(readRoomPost({ ...ok, author: { kind: "person", name: "A", id: "x".repeat(81) } }, 5)).toBeNull();
    // A canvas without `artboards` is dropped.
    expect(readRoomPost({ ...ok, canvases: [{ id: "c", title: "T", kind: "k" }] }, 1)?.canvases).toEqual([]);
    expect(
      readRoomPost({ ...ok, canvases: [{ id: "c", title: "T", kind: "k", artboards: 2 }] }, 1)?.canvases,
    ).toHaveLength(1);
    // A Member's message: text past 2000, a bad id or no `v` is refused, like the Owner's Mac refuses it.
    expect(readMemberPost({ v: 1, id: "has space", text: "hi", at: 1 }, 1, from)).toBeNull();
    expect(readMemberPost({ v: 1, id: "m1", text: long, at: 1 }, 1, from)).toBeNull();
    expect(readMemberPost({ id: "m1", text: "hi", at: 1 }, 1, from)).toBeNull();
    expect(readMemberPost({ v: 1, id: "m1", text: "hi", at: 1 }, 1, from)).not.toBeNull();
    // A Task without `v`, `text` or `createdAt` is refused; a bad `result` refuses it too.
    const task = { v: 1, id: "t", messageId: "m", title: "T", text: "", state: "done", createdAt: 1, updatedAt: 1 };
    expect(readRoomTask(task)).not.toBeNull();
    for (const k of ["v", "text", "createdAt"]) expect(readRoomTask({ ...task, [k]: undefined })).toBeNull();
    expect(readRoomTask({ ...task, result: 5 })).toBeNull();
  });
});
