// The production sink's wake: a Duckling's report opens a Closed Duck through the Room's presence (reason "duckling").

import { describe, expect, it } from "vitest";
import { productionSink } from "./sink.js";

describe("productionSink wake", () => {
  const deps = (wake: (s: string, r: "duckling") => void) => ({
    taskOf: () => null,
    startWaiting: () => {},
    startSoon: () => {},
    tell: async () => {},
    react: () => {},
    wake,
    apply: () => {},
    now: () => 0,
  });

  it("calls the Room's presence wake with the chat and reason duckling", () => {
    const calls: Array<[string, string]> = [];
    productionSink(deps((s, r) => calls.push([s, r]))).run([{ type: "wake", reason: "duckling", session: "chat-1" }]);
    expect(calls).toEqual([["chat-1", "duckling"]]);
  });

  it("a needsYou wake wakes no Duck", () => {
    const calls: string[] = [];
    productionSink(deps((s) => calls.push(s))).run([{ type: "wake", reason: "needsYou", session: "chat-1" }]);
    expect(calls).toEqual([]);
  });
});
