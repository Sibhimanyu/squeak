import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTasks } from "./room-tasks.js";
import type { RoomTask } from "./room-task-types.js";
import { NativeStore } from "./store.js";

// Spec 29: the Milestones of the Duck working a Task are lines on the Task's card.

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-milestones-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam" });
  const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Cleo" });
  const tasks = new RoomTasks({
    store,
    room,
    send: async () => undefined,
    newThread: async () => s,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  const put = (task: Partial<RoomTask>) => {
    const full = {
      id: "task:1",
      messageId: "m1",
      text: "Do it",
      title: "Do it",
      state: "working",
      discussion: [],
      createdAt: 1,
      updatedAt: 1,
      handedTo: { sessionId: s.id, title: "Cleo", newThread: false },
      ...task,
    } as RoomTask;
    store.saveRoomTask({
      id: full.id,
      projectId: project.id,
      messageId: full.messageId,
      data: JSON.stringify(full),
      updatedAt: 1,
    });
  };
  return { tasks, put, sessionId: s.id };
}

describe("RoomTasks.addMilestone", () => {
  it("adds the line to the working Task's card and tells readers the card changed", () => {
    const r = rig();
    r.put({});
    const seen: Array<{ milestones?: string[] }> = [];
    r.tasks.on("task", (e: { task: { milestones?: string[] } }) => seen.push(e.task));
    expect(r.tasks.addMilestone(r.sessionId, "Pull request #4 is merged")).toBe(true);
    expect(r.tasks.addMilestone(r.sessionId, "Version 2.0.0 is released")).toBe(true);
    expect(r.tasks.get("task:1")!.task.milestones).toEqual(["Pull request #4 is merged", "Version 2.0.0 is released"]);
    expect(seen.at(-1)?.milestones).toEqual(["Pull request #4 is merged", "Version 2.0.0 is released"]);
  });

  it("keeps the latest twenty", () => {
    const r = rig();
    r.put({});
    for (let i = 1; i <= 25; i++) r.tasks.addMilestone(r.sessionId, `Step ${i} is done`);
    const lines = r.tasks.get("task:1")!.task.milestones!;
    expect(lines).toHaveLength(20);
    expect(lines.at(-1)).toBe("Step 25 is done");
  });

  it("is false when the chat holds no working Task", () => {
    const r = rig();
    r.put({ state: "done" });
    expect(r.tasks.addMilestone(r.sessionId, "Anything")).toBe(false);
  });
});

describe("Task card Milestones (spec 29, 29.1)", () => {
  it("serves the card's points: newest last, at most 4, older ones in Details, Next last while a step is open", () => {
    const r = rig();
    r.put({});
    for (const line of ["Done: a", "Done: b", "Done: c", "Done: d", "Done: e"]) r.tasks.addMilestone(r.sessionId, line);
    expect(r.tasks.item(r.tasks.get("task:1")!.task).milestoneCard).toEqual({
      points: ["Done: b", "Done: c", "Done: d", "Done: e"],
      details: "Done: a\nDone: b\nDone: c\nDone: d\nDone: e",
    });
    r.tasks.setNextStep(r.sessionId, "Next: f");
    expect(r.tasks.item(r.tasks.get("task:1")!.task).milestoneCard).toEqual({
      points: ["Done: c", "Done: d", "Done: e", "Next: f"],
      details: "Done: a\nDone: b\nDone: c\nDone: d\nDone: e",
    });
  });

  it("has no card without Milestones, and drops Next once the Task is done", () => {
    const r = rig();
    r.put({});
    expect(r.tasks.item(r.tasks.get("task:1")!.task).milestoneCard).toBeUndefined();
    r.tasks.addMilestone(r.sessionId, "Pull request #4 is merged");
    r.tasks.setNextStep(r.sessionId, "Next: ship");
    const task = r.tasks.get("task:1")!.task;
    expect(r.tasks.item(task).milestoneCard?.points).toEqual(["Pull request #4 is merged", "Next: ship"]);
    expect(r.tasks.item({ ...task, state: "done" }).milestoneCard).toEqual({ points: ["Pull request #4 is merged"] });
    expect(r.tasks.setNextStep(r.sessionId, null)).toBe(true);
    expect(r.tasks.item(r.tasks.get("task:1")!.task).milestoneCard).toEqual({ points: ["Pull request #4 is merged"] });
  });
});
