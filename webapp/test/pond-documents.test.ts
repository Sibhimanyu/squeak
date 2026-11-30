// The web's Duck documents and the shared readers (03.2a) agree: what the web writes, the daemon's reader (the same
// function `flotilla/types` re-exports) reads; what the daemon reads from the wire, the web's reader reads too.
import { describe, expect, it } from "vitest";

import { commandDoc, readCommand, readThread, readThreadEvent } from "../../src/shared/pond-documents.js";
import { commandDoc as webCommandDoc, readDuck, readDuckEvent } from "../src/pond/duck-format.js";

const wire = <T>(v: T): unknown => JSON.parse(JSON.stringify(v));

describe("web documents and shared pond documents", () => {
  it("the web's command is read by the shared reader, key included, and written back the same", () => {
    for (const input of [
      { kind: "message", threadId: "t1", text: "hi" },
      { kind: "answer", threadId: "t1", requestId: "r1", answer: "yes" },
      { kind: "stop", threadId: "t1" },
    ] as const) {
      const doc = webCommandDoc(input, "c2", "nonce-abcdef", 5000);
      const read = readCommand(wire(doc));
      expect(read).toMatchObject({ id: "c2", kind: input.kind, threadId: "t1", issuedAt: 5000 });
      expect(read?.key).toBe(doc["key"]);
      expect(commandDoc(read!)).toEqual(doc);
    }
  });

  it("a thread is read by both", () => {
    const thread = {
      id: "t1",
      title: "Fix it",
      starter: "m1",
      starterName: "Ana",
      nest: "Mac",
      agent: "claude",
      model: "opus",
      state: "waiting",
      private: false,
      mode: "shared",
      updatedAt: 42,
      waitingFor: "question",
      requester: { memberId: "m2", requestId: "r9" },
    };
    expect(readThread(wire(thread))).toMatchObject({ id: "t1", state: "waiting", waitingFor: "question" });
    expect(readDuck(wire(thread))).toMatchObject({
      id: "t1",
      state: "waiting",
      waitingFor: "question",
      requestId: "r9",
    });
  });

  it("the plain events are read by both", () => {
    const events = [
      { seq: 1, at: 10, type: "user", by: "m1", byName: "Ana", text: "hi" },
      { seq: 2, at: 11, type: "tool", label: "Read", state: "done", id: "x" },
      { seq: 3, at: 12, type: "question", requestId: "r", text: "ok?", options: ["a", "b"] },
      { seq: 4, at: 13, type: "state", state: "idle" },
      { seq: 5, at: 14, type: "changed", files: 1, added: 2, removed: 3, paths: ["a.ts"] },
    ];
    for (const ev of events) {
      expect(readThreadEvent(wire(ev))).toMatchObject({ seq: ev.seq, type: ev.type });
      expect(readDuckEvent(wire(ev))).toMatchObject({ seq: ev.seq, type: ev.type });
    }
  });
});
