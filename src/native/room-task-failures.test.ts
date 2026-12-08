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

  it("a successful turn resets the count, and Resume clears the needs-you marker", async () => {
    const r = rig();
    const { s, id } = await working(r);
    for (let i = 0; i < 3; i++) {
      r.turn(s, "failed");
      r.reconcile(id);
      if (i < 2) await r.tasks.act(r.pid, id, { action: "resume" });
    }
    expect(r.tasks.get(id)!.task.needsYou).toBeDefined();
    const back = await r.tasks.act(r.pid, id, { action: "resume" });
    expect(back).toMatchObject({ state: "working" });
    expect(back.needsYou).toBeUndefined();
    r.turn(s, "done");
    const done = r.reconcile(id);
    expect(done.state).toBe("done");
    expect(done.failures).toBeUndefined();
    expect(done.needsYou).toBeUndefined();
  });

  it("a success between failures starts the count again", async () => {
    const r = rig();
    const { s, id } = await working(r);
    r.turn(s, "failed");
    r.reconcile(id);
    await r.tasks.act(r.pid, id, { action: "resume" });
    r.turn(s, "done");
    expect(r.reconcile(id).failures).toBeUndefined();
  });

  it("Continue on a stopped Task resets the count", async () => {
    const r = rig();
    const { s, id } = await working(r);
    r.turn(s, "failed");
    r.reconcile(id);
    await r.tasks.act(r.pid, id, { action: "resume" });
    r.tasks.noteStopped(s.id, "Sam");
    r.turn(s, "stopped");
    expect(r.reconcile(id)).toMatchObject({ state: "working", failures: 1 });
    const resumed = await r.tasks.act(r.pid, id, { action: "continue" });
    expect(resumed.failures).toBeUndefined();
  });

  it("flag off: a failed turn blocks the Task as before and carries no failure fields", async () => {
    process.env.SQUEAK_TASK_PAUSE = "off";
    const r = rig();
    const { s, id } = await working(r);
    r.turn(s, "failed");
    const blocked = r.reconcile(id);
    expect(blocked.state).toBe("blocked");
    expect(blocked.failures).toBeUndefined();
    expect(blocked.needsYou).toBeUndefined();
    await expect(r.tasks.act(r.pid, id, { action: "resume" })).rejects.toThrow(/action must be/);
    await expect(r.tasks.act(r.pid, id, { action: "pause" })).rejects.toThrow(/action must be/);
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

  it("a Task that is done or dropped cannot be paused", async () => {
    const r = rig();
    const { id } = await working(r);
    await r.tasks.act(r.pid, id, { action: "drop" });
    await expect(r.tasks.act(r.pid, id, { action: "pause" })).rejects.toThrow(/cannot be paused/);
  });

  it("a paused waiting Task is not auto-started until it is resumed", async () => {
    const r = rig();
    r.tasks.attach(r.room as never);
    const t = r.tasks.fromMessage(r.pid, r.say("fix the layout builder spacing").id);
    await r.tasks.routed(t.id);
    r.tasks.workShell.apply({
      t: "routed",
      task: t.id,
      route: { duck: "new", duckId: "", reason: "new", by: "person" },
      patch: { routing: { kind: "hatch", reason: "new", by: "person", at: 1 }, inLine: true },
      at: Date.now(),
    });
    const paused = await r.tasks.act(r.pid, t.id, { action: "pause" });
    expect(paused.state).toBe("waiting");
    expect(r.interrupted).toEqual([]);
    // the Pond now starts waiting Tasks itself; this one is paused, so it stays put
    r.rules.askBeforeStarting = false;
    r.tasks.startWaiting(r.pid);
    await r.tasks.idle();
    expect(r.made).toHaveLength(0);
    expect(r.tasks.get(t.id)!.task.state).toBe("waiting");

    await r.tasks.act(r.pid, t.id, { action: "resume" });
    await r.tasks.idle();
    expect(r.made).toHaveLength(1);
    expect(r.tasks.get(t.id)!.task.state).toBe("working");
  });
});
