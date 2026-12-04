// Round trip: the daemon's shared writers write each document and the web's mappers read it back equal; the web's lossy
// mappings and its deliberately lenient readers are asserted here, so a change to either side fails a test, not a person.
import { describe, expect, it } from "vitest";

import {
  commandDoc as sharedCommandDoc,
  readCommand,
  readHold,
  readMemberAct,
  type ThreadEvent,
} from "../../src/shared/pond-documents.js";
import { readInboxDoc, roomDocOf, taskDocOf } from "../../src/shared/room-documents.js";
import { commandDoc, readDuck, readDuckEvent, readDuckEvents, threadOfEventDoc } from "../src/pond/duck-format.js";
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

  it("an unknown needsYou reason reads as question; no status is unsealed", () => {
    expect(readDuck({ ...thread, status: { needsYou: { reason: "later" } } })?.needsYou).toBe("question");
    expect(readDuck({ ...thread, status: {} })).toMatchObject({ sealed: true, needsYou: null });
    expect(readDuck({ ...thread, status: undefined })).toMatchObject({ sealed: false, needsYou: null });
  });

  it("the web stays more lenient than readThread: no nest, model, mode, boolean private; a requester with no member", () => {
    const lax = { id: "t2", title: "x", starter: "m1", starterName: "A", agent: "codex", state: "idle", updatedAt: 1 };
    expect(readDuck(lax)).toMatchObject({ id: "t2", private: false, waitingFor: null, requestId: null });
    expect(readDuck({ ...lax, private: "yes", requester: { requestId: "r1" } })).toMatchObject({
      private: false,
      requestId: "r1",
    });
    expect(readDuck({ ...lax, id: "" })).toBeNull();
    expect(readDuck({ ...lax, state: "asleep" })).toBeNull();
  });

  it("each shared event is read back by its web mapper; thinking and timeline are dropped, extras are not kept", () => {
    const events: ThreadEvent[] = [
      { seq: 1, at: 10, type: "user", by: "m1", byName: "Ana", author: { id: "m1", name: "Ana" }, text: "hi" },
      { seq: 2, at: 11, type: "user", by: "m1", text: "no name" },
      { seq: 3, at: 12, type: "agent", text: "ok" },
      { seq: 4, at: 13, type: "tool", label: "Read", state: "done", id: "x" },
      { seq: 5, at: 14, type: "tool", label: "Bash", state: "running" },
      { seq: 6, at: 15, type: "question", requestId: "r", text: "ok?", options: ["a", "b"] },
      { seq: 7, at: 16, type: "approval", requestId: "r2", label: "Edit" },
      { seq: 8, at: 17, type: "resolved", requestId: "r2" },
      {
        seq: 9,
        at: 18,
        type: "changed",
        files: 1,
        added: 2,
        removed: 3,
        paths: ["a.ts"],
        diff: { path: "a.ts", text: "d" },
      },
      { seq: 10, at: 19, type: "state", state: "idle" },
    ];
    expect(events.map((e) => readDuckEvent(wire(e)))).toEqual([
      { seq: 1, at: 10, type: "user", by: "m1", byName: "Ana", text: "hi" },
      { seq: 2, at: 11, type: "user", by: "m1", byName: null, text: "no name" },
      { seq: 3, at: 12, type: "agent", text: "ok" },
      { seq: 4, at: 13, type: "tool", label: "Read", id: "x", state: "done" },
      { seq: 5, at: 14, type: "tool", label: "Bash", id: null, state: "running" },
      { seq: 6, at: 15, type: "question", requestId: "r", text: "ok?", options: ["a", "b"] },
      { seq: 7, at: 16, type: "approval", requestId: "r2", label: "Edit" },
      { seq: 8, at: 17, type: "resolved", requestId: "r2" },
      { seq: 9, at: 18, type: "changed", files: 1, added: 2, removed: 3 },
      { seq: 10, at: 19, type: "state", state: "idle" },
    ]);
    const thinking = { seq: 11, at: 1, type: "thinking", text: "hm" };
    const timeline = {
      seq: 12,
      at: 1,
      type: "timeline",
      ev: { seq: 1, type: "turn.ended", turnId: "t", outcome: "done", at: "t" },
    };
    // 21.12b: the waiting-message events are read
    expect(
      readDuckEvent({
        seq: 13,
        at: 1,
        type: "timeline",
        ev: { seq: 1, type: "prompt.dequeued", queuedId: "q", at: "t" },
      }),
    ).toEqual({ seq: 13, at: 1, type: "dequeued", queuedId: "q" });
    expect(readDuckEvent(thinking)).toBeNull();
    expect(readDuckEvent(timeline)).toBeNull();
    expect(readDuckEvents({ events: [...events, thinking, timeline] })).toHaveLength(10);
    expect(readDuckEvents({ result: "x" })).toEqual([]);
  });

  it("the web accepts a changed event with no paths (the shared reader would not)", () => {
    expect(readDuckEvent({ seq: 1, at: 1, type: "changed", files: 1, added: 2, removed: 3 })).toMatchObject({
      files: 1,
    });
    expect(readDuckEvent({ seq: 1, at: 1, type: "changed", files: 1, added: 2 })).toBeNull();
  });

  it("an event batch id names its thread", () => {
    expect(threadOfEventDoc("t1-5")).toBe("t1");
    expect(threadOfEventDoc("nodash")).toBeNull();
  });

  it("the web's command is the shared writer's document, in the same field order as before", () => {
    for (const input of [
      { kind: "message", threadId: "t1", text: "hi" },
      { kind: "answer", threadId: "t1", requestId: "r1", answer: "yes" },
      { kind: "stop", threadId: "t1" },
    ] as const) {
      const doc = commandDoc(input, "c2", "nonce-abcdef", 5000);
      expect(Object.keys(doc).slice(0, 7)).toEqual(["id", "kind", "issuedAt", "expiresAt", "nonce", "key", "threadId"]);
      const read = readCommand(wire(doc));
      expect(read).toMatchObject({
        id: "c2",
        kind: input.kind,
        threadId: "t1",
        issuedAt: 5000,
        expiresAt: 5000 + 300_000,
      });
      expect(sharedCommandDoc(read!)).toEqual(doc);
    }
  });

  it("a hold is read by the shared reader only (the web draws none)", () => {
    expect(readHold({ requestId: "r", by: "m", byName: "A", until: 5 })).toMatchObject({ until: 5 });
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
