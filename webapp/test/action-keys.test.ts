// Room actions carry one idempotency key until a write lands (21.7c).
import { describe, expect, it } from "vitest";

import { IDEMPOTENCY_KEY } from "../../src/shared/pond-wire.js";
import { createActionKeys, MAX_PENDING_ACTIONS } from "../src/pond/action-keys.js";
import { answerDoc, startDuckDoc, taskRequestDoc, withdrawDoc } from "../src/pond/room-format.js";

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
  it("a different action gets a different key", () => {
    const keys = counter();
    expect(keys.begin("task:m1").key).not.toBe(keys.begin("task:m2").key);
  });
  it("a landed write clears the key: the next tap is a new action", () => {
    const keys = counter();
    const first = keys.begin("task:m1");
    keys.settle("task:m1");
    expect(keys.begin("task:m1").key).not.toBe(first.key);
  });
  it("the oldest pending action goes first when too many wait", () => {
    const keys = counter();
    const first = keys.begin("a0");
    for (let i = 1; i <= MAX_PENDING_ACTIONS; i += 1) keys.begin(`a${i}`);
    expect(keys.begin("a0").key).not.toBe(first.key);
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
