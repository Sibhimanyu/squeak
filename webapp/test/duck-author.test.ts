// 21.9b: the Duck page's author chip. A person is the name alone, a Duck or Squeak adds a small tag, no author draws none.
import { describe, expect, it } from "vitest";

import { conversationOf } from "../src/pond/derive.js";
import { readDuck, readDuckEvents } from "../src/pond/duck-format.js";

const duck = readDuck({
  id: "t1",
  title: "T",
  starter: "m1",
  starterName: "Sibhi",
  agent: "claude",
  state: "idle",
  private: false,
  updatedAt: 1,
})!;
const chipOf = (user: Record<string, unknown>) => {
  const events = readDuckEvents({ events: [{ seq: 1, at: 1, type: "user", text: "hi", ...user }] });
  const item = conversationOf(duck, events, "someone-else").items[0]!;
  return item.kind === "message" ? item.chip : "not a message";
};

describe("the author chip on a Duck page message", () => {
  it("a Duck author shows its name and a Duck tag", () => {
    expect(chipOf({ by: "d1", author: { id: "d1", name: "Maple", kind: "duck" } })).toEqual({
      name: "Maple",
      tag: "Duck",
    });
  });
  it("Squeak (the Room) shows a Squeak tag", () => {
    expect(chipOf({ by: "r", author: { id: "r", name: "Squeak", kind: "room" } })).toEqual({
      name: "Squeak",
      tag: "Squeak",
    });
  });
  it("a person shows the name only, also when the older document has just by/byName", () => {
    expect(chipOf({ by: "m2", author: { id: "m2", name: "Aarav", kind: "person" } })).toEqual({
      name: "Aarav",
      tag: null,
    });
    expect(chipOf({ by: "m2", byName: "Aarav" })).toEqual({ name: "Aarav", tag: null });
  });
  it("no author draws no chip, and a malformed one is ignored", () => {
    expect(chipOf({ by: "m2" })).toBeUndefined();
    expect(chipOf({ by: "m2", author: { id: "x" } })).toBeUndefined();
  });
});
