// Every document the web writes for the Owner's Mac carries a fresh, valid idempotency key (21.6a). Nobody reads it yet.
import { describe, expect, it } from "vitest";

import { IDEMPOTENCY_KEY } from "../../src/shared/pond-wire.js";
import { commandDoc } from "../src/pond/duck-format.js";
import { inboxDoc, startDuckDoc, taskRequestDoc } from "../src/pond/room-format.js";

describe("web writers set an idempotency key", () => {
  it("commandDoc, for every kind,", () => {
    const docs = [
      commandDoc({ kind: "message", threadId: "t1", text: "hi" }, "c1", "nonce-12345678", 1),
      commandDoc({ kind: "answer", threadId: "t1", requestId: "r1", answer: "yes" }, "c2", "nonce-12345678", 1),
      commandDoc({ kind: "stop", threadId: "t1" }, "c3", "nonce-12345678", 1),
    ];
    for (const d of docs) {
      expect(d["key"]).toMatch(IDEMPOTENCY_KEY);
      expect(d).toMatchObject({ nonce: "nonce-12345678", issuedAt: 1 });
    }
    expect(new Set(docs.map((d) => d["key"])).size).toBe(3);
  });
  it("inboxDoc, taskRequestDoc and startDuckDoc", () => {
    const docs = [
      inboxDoc("p1", "hello", 5),
      taskRequestDoc("p2", "m1", 5),
      startDuckDoc("p3", 5, { requestId: "r1", text: "go", agent: "claude", model: "default" }),
    ];
    for (const d of docs) {
      expect(d["key"]).toMatch(IDEMPOTENCY_KEY);
      expect(d).toMatchObject({ v: 1, at: 5 });
    }
    expect(new Set(docs.map((d) => d["key"])).size).toBe(3);
    expect(inboxDoc("p1", "hello", 5)["key"]).not.toBe(inboxDoc("p1", "hello", 5)["key"]);
  });
});
