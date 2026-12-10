// 19.17 (flag `taskPause`): three failed turns in a row make a Task needs-you; Pause and Resume hold and release it.
// Flag off changes nothing. Temp in-memory store and a temp dir only; no live host, no network.
import { reconcile as reconcileTask } from "./work-test-support.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import { rawDbForTests } from "./store-test-support.js";
import type { SessionRow } from "./types.js";

beforeEach(() => {
  process.env.SQUEAK_TASK_PAUSE = "on";
});
afterEach(() => {
  delete process.env.SQUEAK_TASK_PAUSE;
});

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-failures-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const chat = (title: string): SessionRow =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const room = new Room({ store, ownerName: () => "Sam" });
  const sent: Array<{ id: string; text: string }> = [];
  const interrupted: string[] = [];
  const made: SessionRow[] = [];
  // A manual clock: an act's `updatedAt` must come after the turn before it, as it does minutes apart for real.
  const clock = { at: Date.now() };
  const rules = { askBeforeStarting: true, maxWorkingDucks: 4 };
  const tasks = new RoomTasks({
    now: () => clock.at,
    store,
    room,
    send: async (id, text) => void sent.push({ id, text }),
    newThread: async (_p, _text, title) => {
      const s = chat(title);
      made.push(s);
      return s;
    },
    interrupt: async (id) => void interrupted.push(id),
    settings: () => rules,
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  const log = new TimelineLog(rawDbForTests(store));
  let n = 0;
  /** One turn on the chat that ends with `outcome` (the timeline's words: done, failed, stopped), a minute after the last. */
  const turn = (s: SessionRow, outcome: "done" | "failed" | "stopped") => {
    const turnId = `u${++n}`;
    clock.at += 60_000;
    const at = new Date(clock.at).toISOString();
    log.append(s.id, {
      type: "turn.started",
      turnId,
      promptMessageId: "m",
      text: "fix the layout builder spacing",
      at,
    } as never);
    log.append(s.id, { type: "turn.ended", turnId, outcome, at } as never);
    clock.at += 60_000;
  };
  const reconcile = (id: string): RoomTask => reconcileTask(tasks, store, tasks.get(id)!.task);
  const say = (text: string) => room.personPost(project.id, text);
  return { rules, store, project, chat, room, tasks, sent, interrupted, made, turn, reconcile, say, pid: project.id };
}

/** A Task handed to a Duck's chat, working. */
async function working(r: ReturnType<typeof rig>) {
  r.tasks.attach(r.room as never);
  const s = r.chat("Layout builder");
  const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
  await r.tasks.act(r.pid, t.id, { action: "go" });
  r.sent.length = 0;
  return { s, id: t.id };
}

describe("a Task that fails three times in a row (19.17)", () => {
  it("two failed turns do not make it needs-you; the third does, with the reason in plain words", async () => {
    const r = rig();
    const { s, id } = await working(r);
    r.turn(s, "failed");
    expect(r.reconcile(id)).toMatchObject({ state: "blocked", failures: 1 });
    await r.tasks.act(r.pid, id, { action: "resume" });
    r.turn(s, "failed");
    const two = r.reconcile(id);
    expect(two).toMatchObject({ state: "blocked", failures: 2 });
    expect(two.needsYou).toBeUndefined();
    await r.tasks.act(r.pid, id, { action: "resume" });
    r.turn(s, "failed");
    const three = r.reconcile(id);
    const name = r.tasks.get(id)!.task.handedTo!.title;
    expect(three.failures).toBe(3);
    expect(three.needsYou?.reason).toBe(`${name} failed 3 times on this Task`);
    expect(r.tasks.list(r.pid)[0]!.needsYou?.reason).toBe(`${name} failed 3 times on this Task`);
  });
});

describe("Pause and Resume (19.17)", () => {
  it("pause interrupts the Duck's turn and holds the Task; resume tells the Duck to carry on", async () => {
    const r = rig();
    const { s, id } = await working(r);
    const paused = await r.tasks.act(r.pid, id, { action: "pause" });
    expect(paused.paused).toBeDefined();
    expect(paused.state).toBe("working");
    expect(r.interrupted).toEqual([s.id]);
    // the interrupted turn ends as a stop nobody named: a paused Task is held, not blocked
    r.turn(s, "stopped");
    expect(r.reconcile(id)).toMatchObject({ state: "working" });
    expect(r.tasks.list(r.pid)[0]!.paused).toBeDefined();
    await expect(r.tasks.act(r.pid, id, { action: "pause" })).rejects.toThrow(/already paused/);

    const back = await r.tasks.act(r.pid, id, { action: "resume" });
    expect(back.paused).toBeUndefined();
    expect(back.state).toBe("working");
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.id).toBe(s.id);
    await expect(r.tasks.act(r.pid, id, { action: "resume" })).rejects.toThrow(/not paused/);
    // the next turn is followed as the Task's, and finishing it completes the Task
    r.turn(s, "done");
    expect(r.reconcile(id).state).toBe("done");
  });
});
