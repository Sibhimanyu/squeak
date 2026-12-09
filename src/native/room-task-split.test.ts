// The one-shot split (spec 30, part B): a plan-first Task made from the Room may be cut once into 2-5 sub-Tasks that each
// route through the Board; the person can undo it. Temp dirs, an in-memory store and a fake model only.
import { reconcile } from "./work-test-support.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { PondBoard } from "./pond-board.js";
import { Room } from "./room.js";
import { RoomTasks, TaskError, type RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";
import { type SplitInput, type SplitPart, type TaskSplitPort } from "./task-split.js";
import type { SessionRow } from "./types.js";

beforeEach(() => {
  process.env.SQUEAK_PLAN_FIRST = "on";
});
afterEach(() => {
  delete process.env.SQUEAK_PLAN_FIRST;
});

const FILES = ["macos/Room/Badge.swift", "macos/Settings/General.swift", "src/api/billing.ts"];
const BIG = "migrate the billing module to the new api and refactor the room badge and the general settings screen";

const THREE: SplitPart[] = [
  { text: "Fix the badge colours", paths: ["macos/Room/Badge.swift"] },
  { text: "Tidy the general settings screen", paths: ["macos/Settings/General.swift"] },
  { text: "Move the billing calls to the new api", paths: ["src/api/billing.ts"] },
];

function rig(model: TaskSplitPort | null, over: { askBeforeStarting?: boolean } = {}) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "task-split-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam" });
  const files = { list: async () => FILES, cached: () => FILES };
  const board = new PondBoard({ store, room, workingTaskId: () => null, files });
  const asked: SplitInput[] = [];
  const port: TaskSplitPort | undefined = model
    ? {
        split: (input, signal) => {
          asked.push(input);
          return model.split(input, signal);
        },
      }
    : undefined;
  const tasks = new RoomTasks({
    store,
    room,
    send: async () => undefined,
    newThread: async (_p, _t, title) =>
      store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title }),
    settings: () => ({ askBeforeStarting: over.askBeforeStarting ?? true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    board,
    files,
    ...(port ? { splitter: port } : {}),
    splitTimeoutMs: 40,
  });
  const chat = (title: string): SessionRow => {
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
    const d = store.createDuck({ projectId: project.id, name: title });
    store.attachSessionToDuck(d.id, s.id);
    return s;
  };
  const say = (text: string) => room.personPost(project.id, text);
  const pid = project.id;
  /** Makes a Task from a message and waits until it and every sub-Task it made are routed. */
  const make = async (text: string, origin?: { memberId: string; name: string; canStart: boolean }) => {
    const t = tasks.fromMessage(pid, say(text).id, undefined, origin);
    await tasks.routed(t.id);
    const parent = tasks.get(t.id)!.task;
    const kids = children(parent);
    for (const k of kids) await tasks.routed(k.id);
    return { parent: tasks.get(t.id)!.task, kids: children(tasks.get(t.id)!.task) };
  };
  const children = (parent: RoomTask): RoomTask[] =>
    (parent.split?.children ?? []).map((id) => tasks.get(id)!.task).filter(Boolean);
  const allTasks = (): RoomTask[] => store.roomTaskRows(pid).map((r) => JSON.parse(r.data) as RoomTask);
  const log = new TimelineLog(rawDbForTests(store));
  /** Starts a sub-Task on a new Duck and runs its turn to a finish, the way the host's timeline does. */
  const finish = async (kidId: string): Promise<void> => {
    const started = await tasks.act(pid, kidId, { action: "new" });
    const sid = started.handedTo!.sessionId;
    const at = new Date().toISOString();
    log.append(sid, { type: "turn.started", turnId: "u1", promptMessageId: "m", text: started.text, at } as never);
    log.append(sid, { type: "reply.done", turnId: "u1", messageId: "r1", text: "Done.", at } as never);
    log.append(sid, { type: "turn.ended", turnId: "u1", outcome: "done", at } as never);
    reconcile(tasks, store, tasks.get(kidId)!.task);
  };
  return { store, tasks, board, chat, say, make, asked, pid, allTasks, children, finish };
}

const answer = (parts: SplitPart[] | null | (() => never) | "hang"): TaskSplitPort => ({
  split: () => {
    if (parts === "hang") return new Promise(() => undefined);
    if (typeof parts === "function") throw new Error("model down");
    return Promise.resolve(parts);
  },
});

describe("the one-shot split", () => {
  it("cuts a plan-first Task into 3 child Tasks, each routed to the Duck its paths overlap", async () => {
    const r = rig(answer(THREE));
    const cleo = r.chat("Cleo");
    r.store.setStatus(cleo.id, "working");
    r.board.setScope(cleo, "Badge work", ["macos/Room/Badge.swift"]);
    const pixel = r.chat("Pixel");
    r.store.setStatus(pixel.id, "working");
    r.board.setScope(pixel, "Settings work", ["macos/Settings/General.swift"]);

    const { parent, kids } = await r.make(BIG);
    expect(r.asked).toHaveLength(1);
    expect(parent.split).toMatchObject({ children: kids.map((k) => k.id) });
    expect(parent.split?.undone).toBeUndefined();
    expect(kids).toHaveLength(3);
    expect(kids.map((k) => k.text)).toEqual(THREE.map((p) => p.text));
    for (const k of kids) {
      expect(k).toMatchObject({ parentTaskId: parent.id, state: "waiting", messageId: parent.messageId });
    }
    // The Board path overlap picks the right Duck; the third has no Duck on those paths.
    expect(kids[0]!.routing).toMatchObject({ kind: "duck", name: "Cleo", reason: "works in macos/Room/Badge.swift" });
    expect(kids[1]!.routing).toMatchObject({ kind: "duck", name: "Pixel" });
    expect(kids[2]!.routing).toMatchObject({ kind: "hatch" });
    // The parent stays as the parent: waiting, not routed, never started.
    expect(parent).toMatchObject({ state: "waiting" });
    expect(parent.routing).toBeUndefined();
    expect(parent.inLine).toBeUndefined();
    // The card shows the split.
    expect(r.tasks.item(parent).splitCard).toMatchObject([
      { title: THREE[0]!.text, state: "waiting", started: false },
      { state: "waiting", started: false },
      { state: "waiting", started: false },
    ]);
    // The paths the model named steer routing but are not the Task's words, and never reach a Duck.
    const cleoRow = r.store.duckBySession(cleo.id)!;
    expect(r.tasks.briefingOf(r.pid, kids[2]!, cleoRow)).not.toContain("src/api/billing.ts");
    // The parent is not offered to a Duck and cannot be sent as one while it is split.
    expect(r.tasks.openFor(r.pid, cleo).map((o) => o.task.id)).not.toContain(parent.id);
    await expect(r.tasks.act(r.pid, parent.id, { action: "go" })).rejects.toThrow(/split into sub-tasks/);
    await expect(r.tasks.act(r.pid, parent.id, { action: "reroute" })).rejects.toThrow(TaskError);
  });

  it("a sub-Task is never split again, and a suggestion nobody took up is not split", async () => {
    const r = rig(answer(THREE));
    const { kids } = await r.make(BIG);
    for (const k of kids) expect(k.split).toBeUndefined();
    expect(r.asked).toHaveLength(1);
  });

  it("undo: waiting children are dropped, the parent routes again as one Task and is not split twice", async () => {
    const r = rig(answer(THREE));
    const { parent, kids } = await r.make(BIG);
    const back = await r.tasks.act(r.pid, parent.id, { action: "unsplit" });
    expect(back.split).toMatchObject({ undone: true, children: [], note: "3 sub-tasks dropped" });
    await r.tasks.routed(parent.id);
    const one = r.tasks.get(parent.id)!.task;
    expect(one).toMatchObject({ state: "waiting", routing: { by: "decider" } });
    expect(one.planMode).toMatchObject({ first: true });
    for (const k of kids) expect(r.tasks.get(k.id)!.task.state).toBe("dropped");
    expect(r.asked).toHaveLength(1);
    expect(r.tasks.item(one).splitCard).toBeUndefined();
    // It can be sent as one Task again.
    await expect(r.tasks.act(r.pid, parent.id, { action: "unsplit" })).rejects.toThrow(/not split/);
    const went = await r.tasks.act(r.pid, parent.id, { action: "new" });
    expect(went.state).toBe("working");
  });

  it("a Member's Task without the start permission: the children carry the approval gate, the parent never starts", async () => {
    const r = rig(answer(THREE), { askBeforeStarting: false });
    const { parent, kids } = await r.make(BIG, { memberId: "m-aarav", name: "Aarav", canStart: false });
    expect(parent.approval).toMatchObject({ by: "m-aarav", name: "Aarav" });
    expect(kids).toHaveLength(3);
    for (const k of kids) {
      expect(k.approval).toMatchObject({ by: "m-aarav", name: "Aarav" });
      expect(k.inLine).toBeUndefined();
    }
    await r.tasks.idle();
    r.tasks.startWaiting(r.pid);
    await r.tasks.idle();
    expect(r.allTasks().every((t) => t.state === "waiting")).toBe(true);
    // The Owner approves a child: it goes ahead like the Owner's own.
    const approved = await r.tasks.act(r.pid, kids[0]!.id, { action: "approve" });
    expect(approved.approval).toBeUndefined();
  });
  it("a model that throws or never answers is no split, and the Task still routes", async () => {
    for (const model of [answer(() => undefined as never), answer("hang")]) {
      const r = rig(model);
      const { parent, kids } = await r.make(BIG);
      expect(kids).toEqual([]);
      expect(parent.split).toBeUndefined();
      expect(parent.routing).toMatchObject({ by: "decider" });
      expect(r.allTasks()).toHaveLength(1);
    }
  });
});

describe("a split parent ends when its sub-Tasks have", () => {
  const stateOf = (r: ReturnType<typeof rig>, id: string) => r.tasks.get(id)!.task.state;

  it("all done: the parent is done, its card keeps the split list, undo is refused", async () => {
    const r = rig(answer(THREE));
    const { parent, kids } = await r.make(BIG);
    for (const k of kids) await r.finish(k.id);
    expect(kids.map((k) => stateOf(r, k.id))).toEqual(["done", "done", "done"]);
    const end = r.tasks.get(parent.id)!.task;
    expect(end).toMatchObject({ state: "done", result: "3 of 3 sub-tasks done" });
    expect(end.handedTo).toBeUndefined();
    expect(r.tasks.item(end).splitCard).toHaveLength(3);
    await expect(r.tasks.act(r.pid, parent.id, { action: "unsplit" })).rejects.toThrow(/All sub-tasks ended/);
  });

  it("one still running or waiting: the parent stays waiting", async () => {
    const r = rig(answer(THREE));
    const { parent, kids } = await r.make(BIG);
    await r.finish(kids[0]!.id);
    await r.tasks.act(r.pid, kids[1]!.id, { action: "drop" });
    expect(stateOf(r, parent.id)).toBe("waiting");
    await r.tasks.act(r.pid, kids[2]!.id, { action: "new" });
    expect(stateOf(r, kids[2]!.id)).toBe("working");
    expect(stateOf(r, parent.id)).toBe("waiting");
  });

  it("undo then the started child: the parent is one Task again and is not settled", async () => {
    const r = rig(answer(THREE));
    const { parent, kids } = await r.make(BIG);
    const started = await r.tasks.act(r.pid, kids[0]!.id, { action: "new" });
    await r.tasks.act(r.pid, parent.id, { action: "unsplit" });
    await r.tasks.routed(parent.id);
    expect(stateOf(r, started.id)).toBe("working");
    expect(stateOf(r, parent.id)).toBe("waiting");
  });
});
