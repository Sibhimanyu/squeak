// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "preact";
import { readRoomTask } from "../src/pond/room-format.js";
import { TaskMilestones } from "../src/views/task-milestones.js";

// Room v3: the daemon adds an optional `card` to a Task item. The web ignores it: the Task still reads and draws as before.
const items = JSON.parse(
  readFileSync(join(process.cwd(), "macos/Tests/SqueakMacCoreTests/Fixtures/room-v3/work-cards.json"), "utf8"),
) as Array<Record<string, unknown>>;

describe("a Task item that carries the new work card", () => {
  it("reads like one without it, for every card status", () => {
    expect(items.length).toBeGreaterThanOrEqual(7);
    for (const item of items) {
      expect(item.card).toBeTruthy();
      const withCard = readRoomTask({ v: 1, ...item });
      const plain = { ...item };
      delete plain.card;
      const without = readRoomTask({ v: 1, ...plain });
      expect(withCard).not.toBeNull();
      expect(withCard).toEqual(without);
    }
  });

  it("still draws its Milestones", () => {
    const task = readRoomTask({
      v: 1,
      ...items[0],
      milestoneCard: { points: ["Pull request #214 is merged"] },
    })!;
    const root = document.createElement("div");
    render(<TaskMilestones milestones={task.milestones} />, root);
    expect([...root.querySelectorAll("li")].map((e) => e.textContent)).toEqual(["Pull request #214 is merged"]);
  });
});
