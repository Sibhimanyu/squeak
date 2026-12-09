// WorkState is the only writer of a Task: a person's action produces exactly one send, tell or interrupt (never a second
// from a row write), a turn ending applies done once, and a restart replays no effect it already ran.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "single-writer-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const session = store.createSession({
    cwd: dir,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    title: "Pip",
  });
  const duck = store.duckForSession(session.id, project.id)!;
  const room = new Room({ store, ownerName: () => "Sam" });
  const sent: string[] = [];
  const interrupted: string[] = [];
  const reacted: string[] = [];
  const titled: string[] = [];
  const tasks = new RoomTasks({
    store,
    room,
    send: async (_id, text) => void sent.push(text),
    newThread: async () => session,
    interrupt: async (id) => void interrupted.push(id),
    onTaskDone: (id) => void titled.push(id),
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  room.react = (_m: string, _w: string, emoji: string) => (reacted.push(emoji), true);
  const rows = (): RoomTask[] => store.roomTaskRows(project.id).map((r) => JSON.parse(r.data) as RoomTask);
  return { store, project, session, duck, room, tasks, sent, interrupted, reacted, titled, rows };
}

const acts = async (r: ReturnType<typeof rig>) => {
  const post = r.room.personPost(r.project.id, "fix the layout builder spacing");
  const task = r.tasks.fromMessage(r.project.id, post.id);
  await r.tasks.routed(task.id);
  return task;
};

describe("a person's action reaches the Duck once", () => {
  it("go sends once; drop of a working Task tells once; pause interrupts once; resume and continue send once", async () => {
    const r = rig();
    const task = await acts(r);
    await r.tasks.act(r.project.id, task.id, { action: "go", sessionId: r.session.id });
    expect(r.sent).toHaveLength(1);
    r.sent.length = 0;

    process.env.SQUEAK_TASK_PAUSE = "on";
    await r.tasks.act(r.project.id, task.id, { action: "pause" });
    expect(r.interrupted).toEqual([r.session.id]);
    await r.tasks.act(r.project.id, task.id, { action: "resume" });
    expect(r.sent).toHaveLength(1);
    expect(r.interrupted).toHaveLength(1);
    delete process.env.SQUEAK_TASK_PAUSE;
    r.sent.length = 0;

    r.tasks.noteStopped(r.session.id, "Sam");
    await r.tasks.act(r.project.id, task.id, { action: "continue" });
    expect(r.sent).toHaveLength(1);
    r.sent.length = 0;

    await r.tasks.act(r.project.id, task.id, { action: "drop" });
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]).toContain("was dropped");
    expect(r.rows()[0]!.state).toBe("dropped");
  });
});
