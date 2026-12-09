import { describe, expect, it } from "vitest";
import { IDEMPOTENCY_KEY } from "../../src/shared/pond-wire.js";
import { createActionKeys } from "../src/pond/action-keys.js";
import { answerDoc, startDuckDoc, taskRequestDoc, withdrawDoc } from "../src/pond/room-format.js";
import { commandDoc } from "../src/pond/duck-format.js";
// Room actions carry one idempotency key until a write lands (21.7c).

const counter = () => {
  let n = 0;
  return createActionKeys(() => {
    n += 1;
    return { key: `key-${String(n).padStart(8, "0")}`, docId: `doc-${n}`, at: n };
  });
};

describe("action keys", () => {
  it("the same action sent twice after an uncertain failure carries the same key", () => {
    const keys = counter();
    const first = keys.begin("task:m1");
    expect(keys.begin("task:m1")).toEqual(first);
  });
  it("a landed write clears the key: the next tap is a new action", () => {
    const keys = counter();
    const first = keys.begin("task:m1");
    keys.settle("task:m1");
    expect(keys.begin("task:m1").key).not.toBe(first.key);
  });
  it("the documents carry the given key, and a fresh valid one when none is given", () => {
    const k = "abcdefgh-1234";
    const docs = [
      taskRequestDoc("d", "m1", 1, k),
      startDuckDoc("d", 1, { requestId: "r", text: "go", agent: "claude", model: "default" }, k),
      withdrawDoc("d", 1, "t", k),
      answerDoc("d", 1, "t", "allow-once" as never, undefined, k),
    ];
    for (const d of docs) expect(d["key"]).toBe(k);
    expect(taskRequestDoc("d", "m1", 1)["key"]).toMatch(IDEMPOTENCY_KEY);
  });
});

describe("writers set an idempotency key", () => {
  // Every document the web writes for the Owner's Mac carries a fresh, valid idempotency key (21.6a). Nobody reads it yet.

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
  });
});
