/* eslint-disable @typescript-eslint/no-explicit-any -- events and rows are built loosely in tests */
// Spec 30 + Room v3: a split Task has ONE work card (the parent's); its sub-Tasks have none of their own and make no Room
// posts. Temp in-memory store, fake timers and a fake host only.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { RoomTasks, type RoomTask, type RoomTaskItem } from "./room-tasks.js";
import {
  buildSplitCard,
  buildWorkCard,
  taskViewOfRow,
  type OpenRequestFact,
  type WorkCard,
  type WorkCardInput,
} from "./room-work-card.js";
import type { TaskView } from "./work-state/types.js";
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

/** A card input as the tests write it: the open request (if any) and a view made from the Task row, unless one is given. */
type CardIn = Omit<WorkCardInput, "view"> & { view?: TaskView; request?: OpenRequestFact | null };
const build = (i: CardIn): WorkCard => {
  const { request, view, ...rest } = i;
  return buildWorkCard({ ...rest, view: view ?? taskViewOfRow(i.task, "pond", request) });
};

describe("a split parent's work card", () => {
  it("shows one compact line per sub-Task in creation order; sub-Tasks have no card of their own", () => {
    const r = rig();
    for (let i = 0; i < 3; i++) r.start(i);
    r.step(0, "Edit Badge.swift");
    r.step(1, "Run swift test", "running", "run");
    r.step(1, "Edit General.swift");
    const c = r.card();
    expect(c).toMatchObject({ id: "p", status: "working", postId: r.post.id, stepCount: 3 });
    expect(c.children).toHaveLength(3);
    expect(c.children!.map((k) => k.taskId)).toEqual(["k0", "k1", "k2"]);
    expect(c.children![0]).toMatchObject({
      title: "Fix the badge",
      status: "working",
      stepCount: 1,
      duck: { sessionId: r.ducks[0]!.s.id },
    });
    expect(c.children![1]).toMatchObject({ stepCount: 2, currentStep: "Running swift test" });
    expect(c.files.map((f) => f.path)).toEqual(["Badge.swift", "General.swift"]);
    for (const k of r.kids) expect(r.tasks.item(r.tasks.get(k.id)!.task).card).toBeUndefined();
  });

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

  it("settled without a PR, or with a failure, says so", () => {
    const r = rig();
    for (let i = 0; i < 3; i++) r.patch(`k${i}`, { state: "done" });
    expect(r.card()).toMatchObject({ status: "done", outcome: "3 parts done" });
    r.patch("k1", { state: "dropped" });
    const c = r.card();
    expect(c).toMatchObject({ status: "failed", outcome: "2 done, 1 failed" });
    expect(c.moment).toMatchObject({ kind: "failure", taskId: "k1" });
  });

  it("sub-Tasks make no Room posts", () => {
    const r = rig();
    const before = r.posts();
    for (let i = 0; i < 3; i++) r.start(i);
    r.step(0, "Edit a.swift");
    r.card();
    vi.advanceTimersByTime(3000);
    expect(r.posts()).toBe(before);
  });

  it("coalesces per parent: three Ducks' steps in a burst re-emit the parent card about once a second, skipping equal versions", () => {
    const r = rig();
    for (let i = 0; i < 3; i++) r.start(i);
    const seen: RoomTaskItem[] = [];
    r.tasks.on("task", (f) => {
      if (f.task.id === "p") seen.push(f.task);
    });
    for (let i = 0; i < 30; i++) r.step(i % 3, `Edit f${i}.swift`);
    vi.advanceTimersByTime(1000);
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.length).toBeLessThanOrEqual(3);
    expect(seen.at(-1)!.card!.stepCount).toBe(30);
    const n = seen.length;
    vi.advanceTimersByTime(5000);
    expect(seen).toHaveLength(n);
    // nothing changed: a repeated step of the same shape sends nothing more
    expect(new Set(seen.map((s) => s.card!.version)).size).toBe(seen.length);
  });
});

describe("buildSplitCard", () => {
  it("is asking before working before waiting before failed before done", () => {
    const t = (id: string): RoomTask => ({
      id,
      messageId: "m",
      text: id,
      title: id,
      state: "working",
      discussion: [],
      createdAt: 1,
      updatedAt: 1,
    });
    const card = (task: RoomTask, over: Partial<CardIn> = {}) =>
      build({
        task,
        askedBy: { kind: "person", id: "owner", name: "Sam" },
        duck: { duckId: "d", name: "D", sessionId: "s" },
        steps: { stepCount: 0, files: [] },
        version: 0,
        ...over,
      });
    const a = t("a");
    const b = { ...t("b"), state: "waiting" as const };
    const parent = { ...t("p"), state: "waiting" as const };
    const askedBy = { kind: "person" as const, id: "owner", name: "Sam" };
    const status = (children: Array<{ task: RoomTask; card: ReturnType<typeof card> | undefined }>) =>
      buildSplitCard({ task: parent, askedBy, children, version: 1 }).status;
    expect(
      status([
        { task: a, card: card(a) },
        { task: b, card: undefined },
      ]),
    ).toBe("working");
    expect(status([{ task: b, card: undefined }])).toBe("waiting");
    expect(
      status([
        { task: a, card: card(a, { request: { kind: "question", requestId: "r", text: "q?" } }) },
        { task: a, card: card(a) },
      ]),
    ).toBe("asking");
  });
});
