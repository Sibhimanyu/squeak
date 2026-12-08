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

const cardOf = (r: ReturnType<typeof rig>, t: RoomTask) => r.tasks.item(t).card!;

describe("RoomTasks.item card", () => {
  it("a working Task: steps counted once, newest running step, files first-touched with edited flag", () => {
    const r = rig();
    const t = r.save();
    r.start();
    r.step("Read A.swift");
    r.step("Edit B.swift");
    r.step("Edit A.swift");
    r.step("Run swift test", "running", "s-run");
    const c = cardOf(r, t);
    expect(c).toMatchObject({
      id: "t1",
      postId: t.messageId,
      status: "working",
      stepCount: 4,
      currentStep: "Running swift test",
      askedBy: { kind: "person", name: "Sam" },
      duck: { sessionId: r.session.id },
    });
    expect(c.files).toEqual([
      { path: "A.swift", edited: true },
      { path: "B.swift", edited: true },
    ]);
    // a step that finishes is still one step
    r.step("Run swift test", "done", "s-run");
    expect(cardOf(r, t)).toMatchObject({ stepCount: 4 });
    expect(cardOf(r, t).currentStep).toBeUndefined();
  });

  it("caps the files at eight, oldest touched first", () => {
    const r = rig();
    const t = r.save();
    r.start();
    for (let i = 0; i < 11; i++) r.step(`Edit f${i}.swift`);
    const files = cardOf(r, t).files;
    expect(files).toHaveLength(8);
    expect(files[0]!.path).toBe("f0.swift");
    expect(files[7]!.path).toBe("f7.swift");
  });

  it("asking a question, from the open request; answered requests drop out", () => {
    const r = rig();
    const t = r.save();
    r.start();
    r.step("Run swift test", "running", "s-run");
    const req = r.store.createRequest(r.session.id, "question", {
      input: { questions: [{ question: "Merge now or wait?", options: [{ label: "Merge now" }, { label: "Wait" }] }] },
    });
    const c = cardOf(r, t);
    expect(c.status).toBe("asking");
    expect(c.currentStep).toBeUndefined();
    expect(c.moment).toEqual({
      kind: "question",
      requestId: req.id,
      text: "Merge now or wait?",
      options: ["Merge now", "Wait"],
      freeText: true,
    });
    r.store.resolveRequest(req.id, { decision: "allow" } as any);
    expect(cardOf(r, t).status).toBe("working");
  });

  it("asking approval, with the command", () => {
    const r = rig();
    const t = r.save();
    const req = r.store.createRequest(r.session.id, "tool", {
      toolName: "Bash",
      input: { command: "scripts/notarise.sh 0.2.55", description: "Notarise 0.2.55" },
    });
    expect(cardOf(r, t).moment).toEqual({
      kind: "approval",
      requestId: req.id,
      text: "Notarise 0.2.55",
      command: "scripts/notarise.sh 0.2.55",
    });
  });

  it("done with a merged PR from the milestones settles; a PR from the git cache shows open", () => {
    const r = rig();
    const t = r.save({ state: "done", milestones: ["Pull request #214 is merged"], summary: "Fixed." });
    expect(cardOf(r, t)).toMatchObject({ status: "done", outcome: "PR #214 merged" });
    r.prRef.fn = () => ({ number: 9, url: "https://x/pull/9", state: "open" });
    const open = r.save({ id: "t2", state: "done" });
    expect(cardOf(r, open).moment).toMatchObject({ kind: "result", pr: { number: 9, state: "open" } });
    expect(cardOf(r, open).outcome).toBe("Done");
  });

  it("a Task nobody holds has no card; a dropped one is failed", () => {
    const r = rig();
    const bare: RoomTask = { ...r.save(), handedTo: undefined } as unknown as RoomTask;
    delete bare.handedTo;
    expect(r.tasks.item(bare).card).toBeUndefined();
    const dropped = r.save({ id: "t3", state: "dropped" });
    expect(cardOf(r, dropped)).toMatchObject({ status: "failed", outcome: "Dropped" });
  });

  it("the version only grows when the card changes", () => {
    const r = rig();
    const t = r.save();
    r.start();
    const v1 = cardOf(r, t).version;
    expect(cardOf(r, t).version).toBe(v1);
    r.step("Edit A.swift");
    expect(cardOf(r, t).version).toBe(v1 + 1);
  });
});

describe("ambient progress", () => {
  it("50 steps in a burst: a few task events, the last has the final count, no Room post", () => {
    const r = rig();
    r.save();
    r.start();
    const seen: RoomTaskItem[] = [];
    r.tasks.on("task", (f) => seen.push(f.task));
    const before = r.posts();
    for (let i = 0; i < 50; i++) r.step(`Edit f${i}.swift`);
    vi.advanceTimersByTime(1000);
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.length).toBeLessThanOrEqual(3);
    expect(seen.at(-1)!.card!.stepCount).toBe(50);
    expect(r.posts()).toBe(before);
    vi.advanceTimersByTime(5000);
    expect(seen.length).toBeLessThanOrEqual(3);
  });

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

  it("a Task that is not working gets no ambient event", () => {
    const r = rig();
    r.save({ state: "done" });
    r.start();
    const seen: unknown[] = [];
    r.tasks.on("task", (f) => seen.push(f));
    r.step("Edit a.swift");
    vi.advanceTimersByTime(2000);
    expect(seen).toEqual([]);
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

describe("captions on the Room page and the sessions rows", () => {
  it("threads carry the caption: now, idle", () => {
    const r = rig();
    r.save();
    r.start();
    r.step("Run swift test", "running", "s-run");
    r.store.setStatus(r.session.id, "working");
    const thread = r.room.threads(r.project.id).find((t) => t.sessionId === r.session.id)!;
    expect(thread.caption).toBe("now: Running swift test…");
    r.store.setStatus(r.session.id, "idle");
    expect(r.room.threads(r.project.id).find((t) => t.sessionId === r.session.id)!.caption).toMatch(/^Idle · |^Done/);
  });

  it("an idle chat whose newest Task is merged says so", () => {
    const r = rig();
    r.save({ state: "done", milestones: ["Pull request #214 is merged"] });
    r.store.setStatus(r.session.id, "idle");
    expect(r.room.threads(r.project.id).find((t) => t.sessionId === r.session.id)!.caption).toBe(
      "Done · PR #214 merged",
    );
  });
});
