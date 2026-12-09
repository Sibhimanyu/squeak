import { describe, expect, it } from "vitest";

import { readCommand as daemonReadCommand, readThreadEvent as daemonReadEvent } from "../flotilla/types.js";
import {
  commandDoc,
  readCommand,
  readMemberAct,
  readRoomCard,
  readThread,
  readThreadEvent,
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
});

describe("typed asks on a mirrored document (13.7c)", () => {
  const old = { seq: 3, at: 12, type: "question", requestId: "r", text: "ok?", options: ["a", "b (recommended)"] };

  it("a question event carries format, urgency and a recommended index, in the daemon and the web reader alike", () => {
    const ev = { ...old, format: "choices", urgency: "whenever", recommended: 1 };
    expect(readThreadEvent(wire(ev))).toEqual(ev);
    expect(daemonReadEvent(wire(ev))).toEqual(ev);
  });
});
