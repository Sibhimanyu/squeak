import { describe, expect, it } from "vitest";

import { readCommand as daemonReadCommand, readThreadEvent as daemonReadEvent } from "../flotilla/types.js";
import * as flotilla from "../flotilla/types.js";
import {
  commandDoc,
  readCommand,
  readHold,
  readMemberAct,
  readRoomCard,
  readNeedsYouOrder,
  readThread,
  readThreadEvent,
  readThreadStatus,
  type CommandDoc,
} from "./pond-documents.js";

const wire = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

const cmd: CommandDoc = {
  id: "c1",
  kind: "answer",
  threadId: "t1",
  issuedAt: 1000,
  expiresAt: 2000,
  nonce: "nonce-12345",
  requestId: "r1",
  answer: "yes",
};

describe("pond documents: one definition the daemon and the web read", () => {
  it("flotilla/types re-exports the very same readers", () => {
    expect(flotilla.readCommand).toBe(readCommand);
    expect(flotilla.readThread).toBe(readThread);
    expect(flotilla.readThreadEvent).toBe(readThreadEvent);
    expect(flotilla.readHold).toBe(readHold);
    expect(flotilla.readMemberAct).toBe(readMemberAct);
  });

  it("a command written without a key reads back equal, on the daemon path", () => {
    const doc = commandDoc(cmd);
    expect(doc).not.toHaveProperty("key");
    expect(daemonReadCommand(wire(doc))).toEqual(cmd);
  });

  it("the queued-message commands round-trip, and a strict reader refuses them without their fields (21.12b)", () => {
    const base = { id: "c1", threadId: "t1", issuedAt: 1000, expiresAt: 2000, nonce: "nonce-12345" };
    for (const c of [
      { ...base, kind: "withdraw", queuedId: "q1" },
      { ...base, kind: "steer-queued", queuedId: "q1" },
      { ...base, kind: "edit-queued", queuedId: "q1", text: "new words" },
    ] as CommandDoc[]) {
      expect(readCommand(wire(commandDoc(c)))).toEqual(JSON.parse(JSON.stringify(c)));
    }
    for (const bad of [
      { ...base, kind: "withdraw" },
      { ...base, kind: "steer-queued", queuedId: "" },
      { ...base, kind: "edit-queued", queuedId: "q1" },
      { ...base, kind: "edit-queued", queuedId: "q1", text: "  " },
      { ...base, kind: "withdraw", queuedId: 7 },
    ]) {
      expect(readCommand(wire(bad))).toBeNull();
    }
  });

  it("a command written with a key reads back equal, and an odd key is dropped", () => {
    const keyed = { ...cmd, key: "key-1234:abc" };
    expect(daemonReadCommand(wire(commandDoc(keyed)))).toEqual(keyed);
    expect(commandDoc({ ...cmd, key: "short" })).not.toHaveProperty("key");
  });

  it("leaves out undefined fields", () => {
    expect(Object.keys(commandDoc({ ...cmd, text: undefined as unknown as string }))).not.toContain("text");
  });

  it("a thread reads back equal", () => {
    const thread = {
      id: "t1",
      title: "Fix it",
      starter: "m1",
      starterName: "Ana",
      nest: "Mac",
      agent: "claude",
      model: "opus",
      state: "waiting" as const,
      private: false,
      mode: "shared" as const,
      updatedAt: 42,
      waitingFor: "question" as const,
      participants: [{ memberId: "m1", name: "Ana", lastAt: "2026-01-01T00:00:00Z" }],
      requester: { memberId: "m2", requestId: "r9" },
    };
    expect(readThread(wire(thread))).toEqual(thread);
  });

  it("thread events read back equal", () => {
    const events = [
      { seq: 1, at: 10, type: "user", by: "m1", byName: "Ana", author: { id: "m1", name: "Ana" }, text: "hi" },
      { seq: 2, at: 11, type: "tool", label: "Read", state: "done", id: "x" },
      { seq: 3, at: 12, type: "question", requestId: "r", text: "ok?", options: ["a", "b"] },
      { seq: 4, at: 13, type: "state", state: "idle" },
      { seq: 5, at: 14, type: "changed", files: 1, added: 2, removed: 3, paths: ["a.ts"] },
    ];
    for (const ev of events) {
      expect(readThreadEvent(wire(ev))).toEqual(ev);
      expect(daemonReadEvent(wire(ev))).toEqual(ev);
    }
    const timeline = {
      seq: 6,
      at: 15,
      type: "timeline",
      ev: { seq: 3, type: "turn.ended", turnId: "t1", outcome: "done", at: "2026-01-01T00:00:00Z" },
    };
    expect(readThreadEvent(wire(timeline))).toEqual(timeline);
    expect(readThreadEvent({ ...timeline, ev: { seq: 0, type: "turn.ended" } })).toBeNull();
  });

  it("a hold reads back equal", () => {
    const hold = { requestId: "r1", by: "m1", byName: "Ana", until: 99 };
    expect(readHold(wire(hold))).toEqual(hold);
    expect(readHold({ requestId: "r1" })).toBeNull();
  });

  it("a member act reads back equal for each ask", () => {
    const acts = [
      { leave: true as const, key: "key-12345" },
      { removeDevice: "dev1" },
      { key: "key-12345", start: { requestId: "r1", text: "go", agent: "codex" as const, model: "m", title: "T" } },
    ];
    for (const act of acts) expect(readMemberAct(wire(act))).toEqual(act);
    expect(readMemberAct({ leave: false })).toBeNull();
  });

  it("reads a reaction, an edit and a delete strictly (19.1); a wrong one is null, so an older Mac drops it", () => {
    const acts = [
      { react: { postId: "p1", emoji: "👀", on: true } },
      { key: "key-12345", react: { postId: "p1", emoji: "✅", on: false } },
      { editPost: { postId: "p1", text: "fixed" } },
      { deletePost: { postId: "p1" } },
    ];
    for (const act of acts) expect(readMemberAct(wire(act))).toEqual(act);
    expect(readMemberAct({ react: { postId: "p1", emoji: "hi", on: true } })).toBeNull();
    expect(readMemberAct({ react: { postId: "p1", emoji: "👀" } })).toBeNull();
    expect(readMemberAct({ react: { postId: "a b", emoji: "👀", on: true } })).toBeNull();
    expect(readMemberAct({ react: { postId: "p1", emoji: "👀".repeat(9), on: true } })).toBeNull();
    expect(readMemberAct({ editPost: { postId: "p1", text: "  " } })).toBeNull();
    expect(readMemberAct({ editPost: { postId: "p1", text: "x".repeat(2001) } })).toBeNull();
    expect(readMemberAct({ deletePost: {} })).toBeNull();
  });

  it("reads an ask and a withdraw strictly; an ask without a key, or an unknown act, is null (an older Mac drops it)", () => {
    const ask = { action: "start-duck" as const, text: "go", agent: "claude" as const, model: "m", title: "T" };
    const acts = [
      { key: "key-12345", ask },
      { key: "key-12345", ask: { action: "message-duck" as const, text: "hi", threadId: "t1" } },
      { key: "key-67890", withdraw: { key: "key-12345" } },
    ];
    for (const act of acts) expect(readMemberAct(wire(act))).toEqual(act);
    expect(readMemberAct({ ask })).toBeNull();
    expect(readMemberAct({ key: "key-12345", ask: { ...ask, action: "stop" } })).toBeNull();
    expect(readMemberAct({ key: "key-12345", ask: { ...ask, model: undefined } })).toBeNull();
    expect(readMemberAct({ key: "key-12345", ask: { action: "message-duck", text: "hi" } })).toBeNull();
    expect(readMemberAct({ withdraw: { key: "x" } })).toBeNull();
    expect(readMemberAct({ answer: { key: "key-12345" } })).toBeNull();
  });

  it("reads an Owner's answer strictly: a key, one of three choices, a reason cut to 200 characters (13.2b)", () => {
    const answer = { key: "key-12345", choice: "decline" as const, reason: "Ask in the Room" };
    expect(readMemberAct(wire({ key: "key-99999", answer }))).toEqual({ key: "key-99999", answer });
    expect(readMemberAct(wire({ answer: { key: "key-12345", choice: "allow-once" } }))).toEqual({
      answer: { key: "key-12345", choice: "allow-once" },
    });
    expect(readMemberAct({ answer: { ...answer, reason: "x".repeat(500) } })?.answer?.reason).toHaveLength(200);
    expect(readMemberAct({ answer: { key: "key-12345", choice: "maybe" } })).toBeNull();
    expect(readMemberAct({ answer: { key: "x", choice: "allow-once" } })).toBeNull();
    expect(readMemberAct({ answer: { key: "key-12345", choice: "decline", reason: 5 } })).toBeNull();
  });
});

describe("RoomCard reader (17.1)", () => {
  const card = {
    headline: "Greenroom 1.11.0 is out",
    status: "Ready to try",
    points: ["Full-screen editor", "Recordings survive a crash"],
    forYou: "Update from the app.",
    details: "Longer write-up.",
  };

  it("reads a whole card and a bare one, trimming", () => {
    expect(readRoomCard(wire(card))).toEqual(card);
    expect(readRoomCard({ headline: " Done ", status: "Done", points: [], forYou: "  ", details: "" })).toEqual({
      headline: "Done",
      status: "Done",
      points: [],
    });
  });

  it("refuses what is not a card", () => {
    for (const bad of [
      null,
      "text",
      { ...card, status: "Shipped" },
      { ...card, status: undefined },
      { ...card, headline: "" },
      { ...card, headline: "x".repeat(81) },
      { ...card, headline: 5 },
      { ...card, points: undefined },
      { ...card, points: ["a", "b", "c", "d", "e"] },
      { ...card, points: [""] },
      { ...card, points: ["x".repeat(91)] },
      { ...card, points: [3] },
      { ...card, forYou: "x".repeat(121) },
      { ...card, forYou: 1 },
      { ...card, details: "x".repeat(2001) },
    ]) {
      expect(readRoomCard(wire(bad))).toBeNull();
    }
  });
});

describe("typed asks on a mirrored document (13.7c)", () => {
  const old = { seq: 3, at: 12, type: "question", requestId: "r", text: "ok?", options: ["a", "b (recommended)"] };

  it("a question event carries format, urgency and a recommended index, in the daemon and the web reader alike", () => {
    const ev = { ...old, format: "choices", urgency: "whenever", recommended: 1 };
    expect(readThreadEvent(wire(ev))).toEqual(ev);
    expect(daemonReadEvent(wire(ev))).toEqual(ev);
  });

  it("an older question event still reads, with none of the new fields", () => {
    const read = readThreadEvent(wire(old))!;
    expect(read).toEqual(old);
    expect(read).not.toHaveProperty("format");
    expect(read).not.toHaveProperty("recommended");
  });

  it("leaves out an unknown format, urgency or a recommended index outside the options, and still reads the event", () => {
    const read = readThreadEvent(wire({ ...old, format: "poll", urgency: "soon", recommended: 5 }))!;
    expect(read).toEqual(old);
    expect(readThreadEvent(wire({ ...old, recommended: -1 }))).toEqual(old);
    expect(readThreadEvent(wire({ ...old, recommended: 0.5 }))).toEqual(old);
  });

  it("the thread status reads its urgency; an unknown reason is a question and an unknown urgency is left out", () => {
    expect(readThreadStatus({ needsYou: { reason: "question", urgency: "whenever" } })).toEqual({
      needsYou: { reason: "question", urgency: "whenever" },
    });
    expect(readThreadStatus({ needsYou: { reason: "approval" } })).toEqual({ needsYou: { reason: "approval" } });
    expect(readThreadStatus({ needsYou: { reason: "novel", urgency: "soon" } })).toEqual({
      needsYou: { reason: "question" },
    });
    expect(readThreadStatus(undefined)).toBeNull();
    expect(readThreadStatus({})).toBeNull();
  });

  it("the Needs-you order keeps ids in order, once each, and reads anything else as none", () => {
    expect(readNeedsYouOrder(["b", "a", "b", "access:k1"])).toEqual(["b", "a", "access:k1"]);
    expect(readNeedsYouOrder(["a", 3, "", null])).toEqual(["a"]);
    expect(readNeedsYouOrder("a")).toEqual([]);
    expect(readNeedsYouOrder(undefined)).toEqual([]);
  });
});
