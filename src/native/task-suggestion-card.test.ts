import { describe, expect, it } from "vitest";
import type { RoomTask } from "./room-task-types.js";
import { suggestionCardOf } from "./task-suggestion-card.js";

const base = (over: Partial<RoomTask> = {}): RoomTask =>
  ({
    id: "t1",
    messageId: "m1",
    text: "x",
    title: "Fix the login",
    state: "waiting",
    proposed: true,
    discussion: [
      { id: "m1", author: "Sibhi", authorKind: "person", byOwner: true, text: "a", at: 1 },
      { id: "m2", author: "Ravi", authorKind: "person", text: "b", at: 2 },
    ],
    createdAt: 1,
    updatedAt: 1,
    ...over,
  }) as RoomTask;

describe("suggestionCardOf", () => {
  it("names the Duck by its name, not the chat title, and offers Go, New Duck and Drop", () => {
    const card = suggestionCardOf(
      base({
        suggestionVersion: 3,
        suggestion: {
          duckId: "d1",
          name: "Pixel",
          sessionId: "s1",
          title: "icon chat",
          reason: "",
          pitch: "",
          state: "idle",
        },
      }),
    );
    expect(card).toEqual({
      version: 3,
      title: "Fix the login",
      carries: {
        count: 2,
        from: [
          { name: "Sibhi", kind: "owner" },
          { name: "Ravi", kind: "person" },
        ],
      },
      goesTo: "Pixel",
      buttons: ["go", "newDuck", "drop"],
    });
  });

  it("goes to a new Duck with only Go and Drop when no Duck is suggested", () => {
    const card = suggestionCardOf(base());
    expect(card?.goesTo).toBeNull();
    expect(card?.buttons).toEqual(["go", "drop"]);
    expect(card?.version).toBe(1);
  });

  it("is absent once the Task is taken up, dropped or a sub-Task", () => {
    expect(suggestionCardOf(base({ proposed: false }))).toBeNull();
    expect(suggestionCardOf(base({ state: "dropped" }))).toBeNull();
    expect(suggestionCardOf(base({ parentTaskId: "p" }))).toBeNull();
  });
});
