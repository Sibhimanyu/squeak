// Every surface is a projection of WorkState's views (L4c): a real WorkState folds literal facts, WorkCards, the Tasks
// lanes and the moments read it through their interfaces, and the card fields the Room mock draws come out of the view.
// In-memory store and Room, no host, no clock, no git.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { roomMoments } from "./room-moments.js";
import type { RoomTask, RoomTaskItem } from "./room-task-types.js";
import { RoomTasks } from "./room-tasks.js";
import { RoomView } from "./room-view.js";
import { type WorkCard } from "./room-work-card.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";
import { buildTasksView } from "./tasks-view.js";
import { WorkCards } from "./work-cards.js";
import { createWorkState, memoryWorkStore, type WorkFact } from "./work-state/index.js";
import type { SessionRow } from "./types.js";

const T0 = Date.parse("2026-12-05T10:00:00Z");
const S = "chat-1";
const DUCK = "duck-1";

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-projection-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const pond = project.id;
  const ws = createWorkState({ store: memoryWorkStore({ ducks: { [S]: { pond, duckId: DUCK } } }) });
  const room = new Room({ store, ownerName: () => "Sam" });
  const cards = new WorkCards({ store, room, now: () => T0, work: () => ws });
  const post = room.personPost(pond, "fix the footer cutoff please");
  let at = T0;
  let seq = 0;
  const f = {
    made: (id: string) =>
      ws.apply({ t: "task.made", pond, task: id, spec: { text: "fix it", title: "Fix the footer" }, at: ++at }),
    route: (id: string, over: Partial<Extract<WorkFact, { t: "routed" }>["route"]> = {}) =>
      ws.apply({
        t: "routed",
        task: id,
        route: {
          duck: "existing",
          duckId: DUCK,
          lastWorkedAt: T0 - 3 * 86_400_000,
          reason: "worked on the footer",
          by: "decider",
          ...over,
        },
        at: ++at,
      }),
    hand: (id: string) =>
      ws.apply({
        t: "act",
        task: id,
        action: "go",
        by: { id: "owner", name: "Sam" },
        args: { to: { sessionId: S, duckId: DUCK, title: "Pip", newThread: false } },
        at: ++at,
      }),
    start: (id: string, turnId = "u1") =>
      ws.apply({
        t: "turn.started",
        session: S,
        seq: ++seq,
        turnId,
        origin: { kind: "task", taskId: id },
        text: "go",
        at: ++at,
      }),
    end: (turnId = "u1", reply = "All fixed. More follows.") =>
      ws.apply({ t: "turn.ended", session: S, seq: ++seq, turnId, outcome: "done", reply, at: ++at }),
    step: (label: string, stepId = "s1", turnId = "u1") =>
      ws.apply({ t: "step", session: S, seq: ++seq, turnId, stepId, kind: "tool", label, status: "running", at: ++at }),
    ducklings: (items: { id: string; name: string; status: "running" | "done" | "failed" }[]) =>
      ws.apply({ t: "ducklings", session: S, items, at: ++at }),
    request: (need: Extract<WorkFact, { t: "request" }>["need"]) =>
      ws.apply({ t: "request", session: S, id: "rq1", need, at: ++at }),
  };
  const row = (id: string, over: Partial<RoomTask> = {}): RoomTask => {
    const t = {
      id,
      messageId: post.id,
      text: "fix the footer cutoff please",
      title: "Fix the footer",
      state: "working",
      discussion: [],
      createdAt: T0 - 60_000,
      updatedAt: T0,
      handedTo: { sessionId: S, duckId: DUCK, title: "Pip", newThread: false, turnId: `${S}:u1` },
      ...over,
    } as RoomTask;
    store.saveRoomTask({ id, projectId: pond, messageId: post.id, data: JSON.stringify(t), updatedAt: t.updatedAt });
    return t;
  };
  /** A Task running: made, routed, handed to the Duck, its turn open. */
  const running = (id = "t1", over: Partial<RoomTask> = {}): RoomTask => {
    f.made(id);
    f.route(id);
    f.hand(id);
    f.start(id);
    return row(id, over);
  };
  const card = (t: RoomTask): WorkCard => cards.project(t)!;
  return { store, pond, ws, room, cards, f, row, running, card };
}

describe("the card's status is the view's", () => {
  it("a Task is done only after the last Duckling: the card stays working while one runs, then settles", () => {
    const r = rig();
    const t = r.running();
    r.f.ducklings([
      { id: "d1", name: "Scout", status: "done" },
      { id: "d2", name: "Mapper", status: "running" },
    ]);
    r.f.end();
    const during = r.card(t);
    expect(during).toMatchObject({ status: "working", settled: false, ducklingsDone: 1, ducklingsTotal: 2 });
    expect(during.ducklings).toEqual([
      { name: "Scout", state: "done" },
      { name: "Mapper", state: "running" },
    ]);
    expect(during.outcomeView).toBeUndefined();
    r.f.ducklings([
      { id: "d1", name: "Scout", status: "done" },
      { id: "d2", name: "Mapper", status: "done" },
    ]);
    const after = r.card({ ...t, state: "done" });
    expect(after).toMatchObject({ status: "done", settled: true });
    expect(after.outcomeView?.sentence).toBe("All fixed.");
    expect(after.ducklings).toBeUndefined();
  });

  it("settled is the status: done, failed and dropped are over; working, queued and needsYou are not", () => {
    const r = rig();
    r.running("w");
    expect(r.card(r.row("w")).settled).toBe(false);
    r.f.made("q");
    r.f.route("q");
    r.f.hand("q");
    r.f.start("q", "u2");
    r.f.request({ kind: "question", requestId: "rq1", text: "A or B?", options: ["A", "B"] });
    expect(r.ws.task("q")!.status.k).toBe("needsYou");
    expect(r.card(r.row("q")).settled).toBe(false);
  });
});

describe("the card's needs, from the view", () => {
  it("a question Need shows its text, options and recommended index", () => {
    const r = rig();
    const t = r.running();
    r.f.request({
      kind: "question",
      requestId: "rq1",
      text: "Merge now or wait for #214?",
      options: ["Merge now", "Wait for #214"],
      recommended: 1,
    });
    const c = r.card(t);
    expect(c.status).toBe("asking");
    expect(c.need).toEqual({
      kind: "question",
      requestId: "rq1",
      text: "Merge now or wait for #214?",
      options: ["Merge now", "Wait for #214"],
      recommended: 1,
    });
    expect(c.moment).toMatchObject({ kind: "question", options: ["Merge now", "Wait for #214"] });
    // The Tasks lanes read the same Need: the recommended option comes from the index, not from words in its label.
    const item: RoomTaskItem = { ...t, card: c, work: r.ws.task("t1")! };
    const view = buildTasksView({ items: [item], ducks: [], now: T0 });
    expect(view.lanes.needsYou[0]!.ask).toEqual({
      taskId: "t1",
      requestId: "rq1",
      kind: "question",
      options: [
        { key: "A", label: "Merge now" },
        { key: "B", label: "Wait for #214", recommended: true },
      ],
    });
  });

  it("an approval shows its command and why", () => {
    const r = rig();
    const t = r.running();
    r.f.request({
      kind: "approval",
      requestId: "rq1",
      command: "scripts/notarise.sh 0.2.55",
      why: "Notarise the build",
    });
    const c = r.card(t);
    expect(c.status).toBe("asking");
    expect(c.need).toEqual({
      kind: "approval",
      requestId: "rq1",
      command: "scripts/notarise.sh 0.2.55",
      why: "Notarise the build",
    });
    expect(c.moment).toMatchObject({
      kind: "approval",
      command: "scripts/notarise.sh 0.2.55",
      text: "Notarise the build",
    });
  });

  it("an answered card keeps what was chosen on its routing line", () => {
    const r = rig();
    const t = r.running();
    r.f.request({ kind: "question", requestId: "rq1", text: "A or B?", options: ["A", "B"] });
    r.f.request(null);
    const answered = r.card({
      ...t,
      asked: {
        kind: "question",
        requestId: "rq1",
        text: "A or B?",
        options: ["A", "B"],
        answered: { kind: "answer", choice: "B", by: { id: "owner", name: "Sam" }, at: T0 },
      },
    } as RoomTask);
    expect(answered.status).toBe("working");
    expect(answered.routing).toEqual({
      duck: "existing",
      lastWorkedAt: T0 - 3 * 86_400_000,
      reason: "worked on the footer",
      chose: "B",
    });
    expect(answered.need).toBeUndefined();
  });
});

describe("the card's other fields", () => {
  it("routing line, Duck colour, asker and startedAt come with the card", () => {
    const r = rig();
    r.store.createSession({ cwd: os.tmpdir(), agent: "claude", model: "m", permissionMode: "default" });
    const t = r.running();
    const c = r.card(t);
    expect(c.askedBy).toMatchObject({ kind: "person", name: "Sam" });
    expect(c.routing).toMatchObject({ duck: "existing", reason: "worked on the footer" });
    expect(c.duck).toMatchObject({ duckId: DUCK, id: DUCK, name: "Pip" });
    expect(c.startedAt).toBeGreaterThan(0);
  });
});

describe("one working indicator per Duck", () => {
  it("the card, the Duck's view, the Tasks lanes and the Ducks strip agree while a Duckling runs after the turn", () => {
    const r = rig();
    const t = r.running();
    r.f.ducklings([{ id: "d1", name: "Scout", status: "running" }]);
    r.f.end();
    const view = r.ws.task("t1")!;
    const c = r.card(t);
    expect(c.status).toBe("working");
    expect(r.ws.duck(DUCK)!.working).toBe(true);
    const item: RoomTaskItem = { ...t, card: c, work: view };
    const tv = buildTasksView({
      items: [item],
      ducks: [{ sessionId: S, name: "Pip", status: "idle", activeAt: T0, working: r.ws.duck(DUCK)!.working }],
      now: T0,
    });
    expect(tv.lanes.working.map((x) => x.taskId)).toEqual(["t1"]);
    expect(tv.ducks[0]).toMatchObject({ name: "Pip", state: "working" });
    // The Duckling ends: all four go quiet together.
    r.f.ducklings([{ id: "d1", name: "Scout", status: "done" }]);
    const done = r.ws.task("t1")!;
    const c2 = r.card({ ...t, state: "done" });
    expect(c2.status).toBe("done");
    expect(r.ws.duck(DUCK)!.working).toBe(false);
    const tv2 = buildTasksView({
      items: [{ ...t, state: "done", card: c2, work: done }],
      ducks: [{ sessionId: S, name: "Pip", status: "working", activeAt: T0, working: r.ws.duck(DUCK)!.working }],
      now: T0,
    });
    expect(tv2.lanes.working).toEqual([]);
    expect(tv2.ducks[0]!.state).toBe("idle");
  });
});

describe("the moments read Needs and failures from the view", () => {
  function momentsRig() {
    const store = new NativeStore(":memory:");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-moments-"));
    const project = store.createProject({ name: "Shop", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const pond = project.id;
    const ws = createWorkState({ store: memoryWorkStore({ ducks: { [S]: { pond, duckId: DUCK } } }) });
    const room = new Room({ store, ownerName: () => "Sam" });
    const tasks = new RoomTasks({
      store,
      room,
      work: () => ws,
      settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
      send: async () => undefined,
      newThread: async () => ({}) as SessionRow,
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
      enabled: () => false,
    });
    return { store, dir, pond, ws, room, view: new RoomView({ store, room, tasks }) };
  }

  it("a post of kind needs asks no one; a real question Need does", () => {
    const m = momentsRig();
    const duck = m.store.createSession({ cwd: m.dir, agent: "claude", model: "m", permissionMode: "default" });
    m.store.updateDuck(m.store.duckForSession(duck.id, m.pond)!.id, { name: "Maple" });
    m.room.agentPost(duck, { kind: "needs", text: "Which one should I pick?" });
    const quiet = roomMoments({
      store: m.store,
      room: m.room,
      projectId: m.pond,
      pondName: "Shop",
      since: 0,
      view: m.view,
    });
    expect(quiet.asks).toEqual([]);
    expect(quiet.needs).toEqual([]);
    const post = m.room.personPost(m.pond, "fix it");
    const t = {
      id: "t1",
      messageId: post.id,
      text: "fix it",
      title: "Fix it",
      state: "working",
      discussion: [],
      createdAt: 1,
      updatedAt: 2,
      handedTo: { sessionId: S, duckId: DUCK, title: "Maple", newThread: false },
    } as RoomTask;
    m.store.saveRoomTask({ id: "t1", projectId: m.pond, messageId: post.id, data: JSON.stringify(t), updatedAt: 2 });
    m.ws.apply({ t: "task.made", pond: m.pond, task: "t1", spec: { text: "fix it", title: "Fix it" }, at: 1 });
    m.ws.apply({
      t: "act",
      task: "t1",
      action: "go",
      by: { id: "owner", name: "Sam" },
      args: { to: { sessionId: S, duckId: DUCK, title: "Maple", newThread: false } },
      at: 2,
    });
    m.ws.apply({
      t: "turn.started",
      session: S,
      seq: 1,
      turnId: "u1",
      origin: { kind: "task", taskId: "t1" },
      text: "go",
      at: 3,
    });
    m.ws.apply({
      t: "request",
      session: S,
      id: "rq1",
      need: { kind: "question", requestId: "rq1", text: "Squash or merge?", options: ["Squash", "Merge"] },
      at: 4,
    });
    const asked = roomMoments({
      store: m.store,
      room: m.room,
      projectId: m.pond,
      pondName: "Shop",
      since: 0,
      view: m.view,
    });
    expect(asked.needs).toEqual([
      expect.objectContaining({
        id: "t1",
        requestId: "rq1",
        kind: "question",
        text: "Squash or merge?",
        duck: "Maple",
      }),
    ]);
    expect(asked.blocked).toEqual([]);
  });
});

type PR = { number: number; url: string; state: "open" | "merged" | "closed" };

function cardsRig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "work-cards-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const session = (title: string) =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const room = new Room({ store, ownerName: () => "Sam" });
  const log = new TimelineLog(rawDbForTests(store));
  const clock = { at: T0 };
  const pr: { fn: (sessionId: string) => PR | null } = { fn: () => null };
  const cards = new WorkCards({ store, room, now: () => clock.at, pullRequest: (s) => pr.fn(s) });
  const post = room.personPost(project.id, "fix the footer cutoff please");
  let n = 0;
  const save = (over: Partial<RoomTask> & { id: string }, sessionId: string): RoomTask => {
    const t: RoomTask = {
      messageId: post.id,
      text: "fix the footer cutoff please",
      title: "Fix the footer cutoff",
      state: "working",
      discussion: [],
      createdAt: T0 - 60_000 + ++n,
      updatedAt: T0 - 60_000,
      handedTo: { sessionId, title: "Pip", newThread: false, turnId: `${sessionId}:u1` },
      ...over,
    } as RoomTask;
    store.saveRoomTask({
      id: t.id,
      projectId: project.id,
      messageId: t.messageId,
      data: JSON.stringify(t),
      updatedAt: t.updatedAt,
    });
    return t;
  };
  const step = (sessionId: string, label: string, stepId: string): void => {
    log.append(sessionId, {
      type: "turn.started",
      turnId: "u1",
      promptMessageId: "m",
      text: "go",
      at: new Date(T0).toISOString(),
    } as never);
    log.append(sessionId, {
      type: "step.added",
      turnId: "u1",
      stepId,
      kind: "tool",
      label,
      status: "done",
      at: new Date(T0).toISOString(),
    } as never);
  };
  return { store, project, session, room, cards, clock, pr, save, step, pid: project.id };
}

describe("WorkCards.project", () => {
  it("a split parent has one card made of its sub-Tasks", () => {
    const r = cardsRig();
    const s = r.session("Pip");
    r.save({ id: "kid1", parentTaskId: "mom", state: "done", title: "One" }, s.id);
    r.save({ id: "kid2", parentTaskId: "mom", state: "working", title: "Two" }, s.id);
    const mom = r.save({ id: "mom", state: "waiting", split: { children: ["kid1", "kid2"], at: T0 } } as never, s.id);
    delete (mom as Partial<RoomTask>).handedTo;
    const card = r.cards.project(mom)!;
    expect(card.children?.map((c) => [c.taskId, c.status])).toEqual([
      ["kid1", "done"],
      ["kid2", "working"],
    ]);
    expect(card.status).toBe("working");
    expect(card.settled).toBe(false);
  });

  it("the version moves only when what the card shows changes", () => {
    const r = cardsRig();
    const s = r.session("Pip");
    r.step(s.id, "Read A.swift", "s1");
    const t = r.save({ id: "t1" }, s.id);
    const first = r.cards.project(t)!;
    expect(first.version).toBe(T0);
    // Nothing visible changed: the clock, the row's updatedAt, a re-read.
    r.clock.at += 5_000;
    expect(r.cards.project({ ...t, updatedAt: t.updatedAt + 1 })!.version).toBe(first.version);
    expect(r.cards.project(t)!.version).toBe(first.version);
    // A new step changes the card.
    r.step(s.id, "Edit B.swift", "s2");
    const second = r.cards.project(t)!;
    expect(second.stepCount).toBe(first.stepCount + 1);
    expect(second.version).toBe(first.version + 1);
    // So does its title and its state.
    expect(r.cards.project({ ...t, title: "Fix the footer" })!.version).toBe(second.version + 1);
    const done = r.cards.project({ ...t, title: "Fix the footer", state: "done", summary: "Fixed." })!;
    expect(done.status).toBe("done");
    expect(done.version).toBe(second.version + 2);
  });
});
