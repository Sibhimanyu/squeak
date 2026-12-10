/* eslint-disable @typescript-eslint/no-explicit-any -- events and rows are built loosely in tests */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { RoomTasks, type RoomTask, type RoomTaskItem } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-04T10:00:00Z") }));
afterEach(() => vi.useRealTimers());

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "card-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const session = store.createSession({
    cwd: dir,
    agent: "claude",
    model: "m",
    permissionMode: "default",
    title: "Pip",
  });
  const room = new Room({ store, ownerName: () => "Sam" });
  const prRef: { fn: (() => { number: number; url: string; state: "open" | "merged" | "closed" } | null) | null } = {
    fn: null,
  };
  const tasks = new RoomTasks({
    pullRequest: () => prRef.fn?.() ?? null,
    store,
    room,
    send: async () => undefined,
    newThread: async () => session,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  const host = new EventEmitter();
  tasks.attach(host as any);
  const log = new TimelineLog(rawDbForTests(store));
  const post = room.personPost(project.id, "fix the footer cutoff please");
  const save = (over: Partial<RoomTask> = {}): RoomTask => {
    const t: RoomTask = {
      id: "t1",
      messageId: post.id,
      text: "fix the footer cutoff please",
      title: "Fix the footer cutoff",
      state: "working",
      discussion: [],
      createdAt: Date.now() - 60_000,
      updatedAt: Date.now() - 60_000,
      handedTo: { sessionId: session.id, title: "Pip", newThread: false, turnId: `${session.id}:u1` },
      ...over,
    };
    store.saveRoomTask({
      id: t.id,
      projectId: project.id,
      messageId: t.messageId,
      data: JSON.stringify(t),
      updatedAt: t.updatedAt,
    });
    return t;
  };
  const at = (): string => new Date().toISOString();
  const start = (): void =>
    void log.append(session.id, {
      type: "turn.started",
      turnId: "u1",
      promptMessageId: "m",
      text: "go",
      at: at(),
    } as any);
  let n = 0;
  const step = (label: string, status: "running" | "done" | "failed" = "done", stepId = `s${++n}`): void => {
    const body = { type: "step.added", turnId: "u1", stepId, kind: "tool", label, status, at: at() } as any;
    const ev = log.append(session.id, body);
    host.emit("event", { type: "timeline", sessionId: session.id, event: ev });
  };
  const posts = (): number => store.roomPosts(project.id, { limit: 1000 }).length;
  return { store, project, session, room, tasks, prRef, host, log, save, start, step, posts, post };
}

describe("ambient progress", () => {
  it("is throttled to one event a second per chat and sends nothing when the card did not change", () => {
    const r = rig();
    r.save();
    r.start();
    const seen: RoomTaskItem[] = [];
    r.tasks.on("task", (f) => seen.push(f.task));
    r.step("Edit a.swift");
    expect(seen).toHaveLength(1); // the first goes out at once
    vi.advanceTimersByTime(400);
    r.step("Edit b.swift");
    vi.advanceTimersByTime(400);
    r.step("Edit c.swift");
    expect(seen).toHaveLength(1); // held inside the second
    vi.advanceTimersByTime(300);
    expect(seen).toHaveLength(2); // one trailing event with everything
    expect(seen[1]!.card!.stepCount).toBe(3);
    // an event for a step that changes nothing on the card (same step, same status) sends nothing
    vi.advanceTimersByTime(2000);
    host_noop(r);
    vi.advanceTimersByTime(1000);
    expect(seen).toHaveLength(2);
  });
});

/** A timeline step event whose content is already on the card. */
function host_noop(r: ReturnType<typeof rig>): void {
  r.host.emit("event", {
    type: "timeline",
    sessionId: r.session.id,
    event: {
      type: "step.updated",
      turnId: "u1",
      stepId: "s1",
      kind: "tool",
      label: "Edit a.swift",
      status: "done",
      at: "x",
      seq: 999,
    },
  });
}
