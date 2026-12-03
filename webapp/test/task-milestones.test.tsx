// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { render } from "preact";
import { act } from "preact/test-utils";
import { readRoomTask, type RoomTask } from "../src/pond/room-format.js";
import { TaskMilestones } from "../src/views/task-milestones.js";

// 29.1: the web draws a Task's Milestones from the same fixture the Mac decodes (src/shared/fixtures/task-milestones.json).
const fixture: unknown = JSON.parse(
  readFileSync(join(process.cwd(), "src/shared/fixtures/task-milestones.json"), "utf8"),
);

const draw = (milestones: RoomTask["milestones"]) => {
  const root = document.createElement("div");
  render(<TaskMilestones milestones={milestones} />, root);
  return root;
};

describe("a Task card's Milestones", () => {
  it("reads the shared fixture and draws its four points, Next last, with Details folded", async () => {
    const task = readRoomTask(fixture)!;
    const root = draw(task.milestones);
    expect([...root.querySelectorAll("li")].map((e) => e.textContent)).toEqual([
      "Done: draw the icons",
      "Pull request #41 is merged",
      "Version 2.4.0 is released",
      "Next: update the website",
    ]);
    expect(root.querySelector(".rc-more")).toBeNull();
    await act(() => root.querySelector<HTMLElement>(".rc-details")!.click());
    expect(root.querySelector(".rc-more")?.textContent).toContain("Done: sketch the set");
  });

  it("draws nothing for a Task with no Milestones, and no Details when none were folded", () => {
    expect(readRoomTask({ ...(fixture as object), milestoneCard: undefined })!.milestones).toBeNull();
    expect(draw(null).innerHTML).toBe("");
    const root = draw({ points: ["Pull request #4 is merged"], details: null });
    expect(root.querySelectorAll("li")).toHaveLength(1);
    expect(root.querySelector(".rc-details")).toBeNull();
  });
});
