/* eslint-disable @typescript-eslint/no-explicit-any -- events and rows are built loosely in tests */
// Spec 30 + Room v3: a split Task has ONE work card (the parent's); its sub-Tasks have none of their own and make no Room
// posts. Temp in-memory store, fake timers and a fake host only.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import {} from "./room-work-card.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-04T10:00:00Z") }));
afterEach(() => vi.useRealTimers());

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "split-card-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam" });
  const responded: Array<{ requestId: string; input: Record<string, unknown> }> = [];
  const tasks = new RoomTasks({
    decisionPorts: () => ({
      respond: (requestId, input) => {
        responded.push({ requestId, input: input as Record<string, unknown> });
        store.resolveRequest(requestId, input as never);
        return null;
      },
      merge: async () => ({ pr: { number: 214 } }),
    }),
    store,
    room,
    send: async () => undefined,
    newThread: async () => {
      throw new Error("no new thread");
    },
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  const host = new EventEmitter();
  tasks.attach(host as any);
  const log = new TimelineLog(rawDbForTests(store));
  const post = room.personPost(project.id, "move billing to the new api and tidy the badge and settings");
  const put = (t: RoomTask): RoomTask => {
    store.saveRoomTask({
      id: t.id,
      projectId: project.id,
      messageId: t.messageId,
      data: JSON.stringify(t),
      updatedAt: t.updatedAt,
    });
    return t;
  };
  const base = (id: string, title: string, over: Partial<RoomTask> = {}): RoomTask => ({
    id,
    messageId: post.id,
    text: title,
    title,
    state: "working",
    discussion: [],
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now() - 60_000,
    ...over,
  });
  const titles = ["Fix the badge", "Tidy settings", "Move billing"];
  const ducks = titles.map((title, i) => {
    const s = store.createSession({
      cwd: dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: `Duck${i}`,
    });
    const d = store.createDuck({ projectId: project.id, name: `Duck${i}` });
    store.attachSessionToDuck(d.id, s.id);
    return { s, d, title };
  });
  const kids = ducks.map(({ s, d, title }, i) =>
    put(
      base(`k${i}`, title, {
        parentTaskId: "p",
        createdAt: Date.now() - 50_000 + i,
        handedTo: { sessionId: s.id, duckId: d.id, title: `Duck${i}`, newThread: false, turnId: `${s.id}:u1` },
      }),
    ),
  );
  const parent = put(
    base("p", "Billing, badge and settings", {
      state: "waiting",
      split: { children: kids.map((k) => k.id), at: Date.now() - 55_000 },
    }),
  );
  const at = (): string => new Date().toISOString();
  let n = 0;
  const start = (i: number): void =>
    void log.append(ducks[i]!.s.id, {
      type: "turn.started",
      turnId: "u1",
      promptMessageId: "m",
      text: "go",
      at: at(),
    } as any);
  const step = (i: number, label: string, status: "running" | "done" = "done", stepId = `s${++n}`): void => {
    const ev = log.append(ducks[i]!.s.id, {
      type: "step.added",
      turnId: "u1",
      stepId,
      kind: "tool",
      label,
      status,
      at: at(),
    } as any);
    host.emit("event", { type: "timeline", sessionId: ducks[i]!.s.id, event: ev });
  };
  const patch = (id: string, over: Partial<RoomTask>): RoomTask => {
    const t = { ...(JSON.parse(store.roomTaskRow(id)!.data) as RoomTask), updatedAt: Date.now(), ...over };
    return put(t);
  };
  const card = () => tasks.item(tasks.get("p")!.task).card!;
  const posts = (): number => store.roomPosts(project.id, { limit: 1000 }).length;
  return { store, project, tasks, host, ducks, kids, parent, start, step, patch, card, posts, responded, post };
}

describe("a split parent's work card", () => {
  it("a sub-Task asking makes the parent asking, and the moment's taskId sends the action to that sub-Task", async () => {
    const r = rig();
    for (let i = 0; i < 3; i++) r.start(i);
    r.step(0, "Edit Badge.swift");
    const req = r.store.createRequest(r.ducks[1]!.s.id, "tool", { toolName: "Bash", input: { command: "swift test" } });
    const c = r.card();
    expect(c.status).toBe("asking");
    expect(c.moment).toMatchObject({ kind: "approval", taskId: "k1", requestId: req.id, command: "swift test" });
    expect(c.children![1]!.status).toBe("asking");
    await r.tasks.act(r.project.id, c.moment!.taskId!, { action: "allow", requestId: req.id });
    expect(r.responded).toEqual([expect.objectContaining({ requestId: req.id })]);
    expect(r.card().status).toBe("working");
  });

  it("all settled: the outcome counts the parts and names the one PR, and the card is done with a result moment", () => {
    const r = rig();
    for (let i = 0; i < 3; i++) {
      r.start(i);
      r.patch(`k${i}`, { state: "done", milestones: i === 2 ? ["Pull request #214 is merged"] : [] });
    }
    const c = r.card();
    expect(c).toMatchObject({ status: "done", outcome: "3 parts done · PR #214 merged" });
    expect(c.moment).toMatchObject({ kind: "result", taskId: "k2", pr: { number: 214, state: "merged" } });
    expect(c.endedAt).toBeDefined();
  });
});
