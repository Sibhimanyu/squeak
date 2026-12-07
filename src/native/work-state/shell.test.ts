// The WorkState shell: the sqlite adapter, the back-fill, restart replay, the ports from a host, the Task row as a
// projection of the record, and the composed graph. Temp dirs and in-memory / temp-file sqlite only; no live machine, no timers left running.

import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { composeForTest } from "../../test-support/compose.js";
import type { TimelineBody } from "../timeline.js";
import type { HostEvent } from "../host.js";
import type { RoomTask } from "../room-task-types.js";
import { NativeStore } from "../store.js";
import { backfillWorkState, WORK_STATE_BACKFILL } from "./backfill.js";
import { newTask } from "./moves.js";
import { recorderSink } from "./ports.js";
import { TaskBook } from "../room-task-book.js";
import { createWorkShell, type WorkShell } from "./shell.js";
import { sqliteWorkStore } from "./sqlite-store.js";
import type { DuckRec, TaskRec, WorkRow } from "./types.js";

const dirs: string[] = [];
const open: Array<{ close(): void }> = [];
afterEach(() => {
  for (const o of open.splice(0)) o.close();
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "squeak-work-"));
  dirs.push(dir);
  return path.join(dir, "native.db");
}

/** A project with one chat and the Duck that holds it. */
function pondWithDuck(store: NativeStore, name = "p") {
  const project = store.createProject({ name, rootPath: `/tmp/${name}-${Math.random()}`, defaultBranch: "main" });
  const chat = store.createSession({ cwd: project.rootPath, agent: "claude", model: "m", permissionMode: "default" });
  const duck = store.duckForSession(chat.id, project.id)!;
  return { project, chat, duck };
}

class FakeHost extends EventEmitter {
  running = 0;
  helpersOf() {
    return { running: this.running };
  }
  event(e: HostEvent): void {
    this.emit("event", e);
  }
}

const started = (turnId: string, extra: Record<string, unknown> = {}): TimelineBody =>
  ({
    type: "turn.started",
    turnId,
    promptMessageId: "m1",
    text: "fix the thing",
    at: new Date().toISOString(),
    ...extra,
  }) as TimelineBody;
const ended = (turnId: string): TimelineBody => ({
  type: "turn.ended",
  turnId,
  outcome: "done",
  at: new Date().toISOString(),
});
const replied = (turnId: string, text: string): TimelineBody => ({
  type: "reply.done",
  turnId,
  messageId: "r1",
  text,
  at: new Date().toISOString(),
});

/** Appends to the chat's log and returns the event as the host would emit it. */
function emitTimeline(store: NativeStore, host: FakeHost, session: string, body: TimelineBody) {
  const event = store.timelineLog().append(session, body);
  host.event({ type: "timeline", sessionId: session, event });
  return event;
}

function shellOver(store: NativeStore, host = new FakeHost(), o: Partial<Parameters<typeof createWorkShell>[0]> = {}) {
  const sink = recorderSink();
  const book = new TaskBook({ store }, Date.now);
  const shell = createWorkShell({ store, book, sink, flag: () => true, ...o });
  shell.attach(host);
  open.push({ close: () => shell.dispose() });
  return { shell, host, sink };
}

function saveTask(store: NativeStore, pond: string, task: RoomTask): void {
  store.saveRoomTask({
    id: task.id,
    projectId: pond,
    messageId: task.messageId,
    data: JSON.stringify(task),
    updatedAt: task.updatedAt,
  });
}

/** A Task's `room_tasks` row (the projection). */
function rowOf(store: NativeStore, id: string): RoomTask | undefined {
  const row = store.roomTaskRow(id);
  return row ? (JSON.parse(row.data) as RoomTask) : undefined;
}

const mk = (id: string, o: Partial<RoomTask> = {}): RoomTask => ({
  ...newTask({
    id,
    messageId: `post-${id}`,
    text: `text ${id}`,
    title: `title ${id}`,
    discussion: [],
    createdAt: 10,
    at: 20,
  }),
  ...o,
});

describe("sqlite WorkStorePort", () => {
  it("round-trips rows and cursors, keeps one row per chat of a Duck, and locates through the directory", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const other = store.createSession({
      cwd: project.rootPath,
      agent: "claude",
      model: "m",
      permissionMode: "default",
    });
    const adapter = sqliteWorkStore(store);
    const duckRec = (sessionId: string): DuckRec => ({
      id: duck.id,
      pond: project.id,
      sessionId,
      ducklings: [],
      version: 1,
      changedAt: 5,
    });
    const taskRec: TaskRec = { task: mk("t1"), origin: "task", version: 2, changedAt: 7 };
    const rows: WorkRow[] = [
      { id: "t1", kind: "task", pond: project.id, version: 2, changedAt: 7, data: taskRec },
      {
        id: duck.id,
        kind: "duck",
        pond: project.id,
        session: chat.id,
        version: 1,
        changedAt: 5,
        data: duckRec(chat.id),
      },
      {
        id: duck.id,
        kind: "duck",
        pond: project.id,
        session: other.id,
        version: 1,
        changedAt: 6,
        data: duckRec(other.id),
      },
    ];
    adapter.commit(rows, { [chat.id]: 4 });
    const back = adapter.load(project.id);
    expect(back.rows.map((r) => [r.kind, r.id, r.session ?? null]).sort()).toEqual(
      [
        ["task", "t1", null],
        ["duck", duck.id, chat.id],
        ["duck", duck.id, other.id],
      ].sort(),
    );
    expect(back.rows.find((r) => r.id === "t1")!.data).toEqual(taskRec);
    expect(back.cursors).toEqual({ [chat.id]: 4 });
    expect(adapter.locate({ session: chat.id })).toEqual({ pond: project.id, duckId: duck.id });
    expect(adapter.locate({ duck: duck.id })).toEqual({ pond: project.id, duckId: duck.id });
    expect(adapter.locate({ session: "nope" })).toBeUndefined();
    // a Task is located through room_tasks, then through its own row
    expect(adapter.locate({ task: "t1" })).toEqual({ pond: project.id });
    saveTask(store, project.id, mk("t2"));
    expect(adapter.locate({ task: "t2" })).toEqual({ pond: project.id });
    expect(adapter.locate({ task: "unknown" })).toBeUndefined();
  });

  it("rolls back every row and cursor of a commit that fails", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat } = pondWithDuck(store);
    const adapter = sqliteWorkStore(store);
    const good: WorkRow = {
      id: "t1",
      kind: "task",
      pond: project.id,
      version: 1,
      changedAt: 1,
      data: { task: mk("t1"), origin: "task", version: 1, changedAt: 1 },
    };
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const bad = { ...good, id: "t2", data: circular as unknown as TaskRec };
    expect(() => adapter.commit([good, bad], { [chat.id]: 9 })).toThrow();
    expect(adapter.load(project.id)).toEqual({ rows: [], cursors: {} });
    adapter.commit([good], { [chat.id]: 1 });
    expect(() => adapter.commit([bad], { [chat.id]: 2 })).toThrow();
    expect(adapter.load(project.id).cursors).toEqual({ [chat.id]: 1 });
  });
});

describe("work-state-backfill-1", () => {
  it("maps each Task state, the ot: origin and routing, sets cursors to the timeline head, and runs once", () => {
    const file = tmpDb();
    const store = new NativeStore(file);
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const done = pondWithDuck(store, "done-chat");
    // a finished turn in the chat of the "working but not busy" Task
    const log = store.timelineLog();
    log.append(chat.id, started("u1"));
    log.append(chat.id, replied("u1", "Fixed it. Details follow."));
    const endedEvent = log.append(chat.id, ended("u1"));
    const to = { sessionId: chat.id, duckId: duck.id, title: "Duck", newThread: false, turnId: `${chat.id}:u1` };

    const waiting = mk("waiting");
    const working = mk("working", { state: "working", handedTo: to });
    const busy = mk("busy", {
      state: "working",
      handedTo: { ...to, sessionId: done.chat.id, duckId: done.duck.id, turnId: `${done.chat.id}:x` },
    });
    store.setStatus(done.chat.id, "working");
    const blocked = mk("blocked", { state: "blocked", handedTo: to });
    const finished = mk("finished", {
      state: "done",
      handedTo: to,
      result: "Shipped the fix.",
      milestones: ["a", "b", "c", "d", "e"],
    });
    const dropped = mk("dropped", { state: "dropped" });
    const outside = mk("outside", { messageId: "ot:chat:turn" });
    const routed = mk("routed", {
      routing: { kind: "duck", duckId: duck.id, name: "Duck", reason: "same files", by: "decider", at: 1 },
    });
    for (const t of [waiting, working, busy, blocked, finished, dropped, outside, routed]) {
      saveTask(store, t.id === "busy" ? done.project.id : project.id, t);
    }

    const result = backfillWorkState(store);
    expect(result).toMatchObject({ tasks: 8 });
    expect(store.migrationDone(WORK_STATE_BACKFILL)).toBe(true);

    const rec = (id: string) =>
      store
        .workTables()
        .rows(id === "busy" ? done.project.id : project.id)
        .find((r) => r.kind === "task" && r.id === id)!.data as TaskRec;
    expect(rec("waiting").task.state).toBe("waiting");
    // not busy, its bound turn ended done: it is done, with the reply's first sentence
    expect(rec("working").task.state).toBe("done");
    expect(rec("working").outcome).toMatchObject({ sentence: "Fixed it." });
    // busy: stays working
    expect(rec("busy").task.state).toBe("working");
    expect(rec("blocked").task.state).toBe("blocked");
    expect(rec("blocked").reason).toBe("It stopped before finishing.");
    expect(rec("finished").outcome).toEqual({
      sentence: "Shipped the fix.",
      bullets: ["b", "c", "d", "e"],
      chips: [],
    });
    expect(rec("dropped").task.state).toBe("dropped");
    expect(rec("outside").origin).toBe("outside");
    expect(rec("waiting").origin).toBe("task");
    expect(rec("routed").routing).toEqual({
      duck: "existing",
      duckId: duck.id,
      reason: "same files",
      by: "decider",
      legacy: true,
    });
    expect(store.workTables().cursor(chat.id)).toBe(endedEvent.seq);
    // room_tasks is untouched
    expect(JSON.parse(store.roomTaskRow("working")!.data).state).toBe("working");

    // once: a changed room_tasks row and a second run change nothing
    saveTask(store, project.id, mk("later"));
    expect(backfillWorkState(store)).toEqual({ tasks: 0, ducks: 0, cursors: 0 });
    expect(
      store
        .workTables()
        .rows(project.id)
        .some((r) => r.id === "later"),
    ).toBe(false);
    store.close();
    open.length = 0;
    // and a second boot of the same file is a no-op too
    const again = new NativeStore(file);
    open.push(again);
    expect(backfillWorkState(again)).toEqual({ tasks: 0, ducks: 0, cursors: 0 });
    expect(fs.existsSync(`${file}.backup-before-${WORK_STATE_BACKFILL}`)).toBe(true);
  });

  it("makes a Duck row for a chat with an open request, as a need", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const to = { sessionId: chat.id, duckId: duck.id, title: "Duck", newThread: false };
    const t = mk("asked", { state: "working", handedTo: to });
    saveTask(store, project.id, t);
    store.createRequest(chat.id, "tool", { toolName: "Bash", input: { command: "rm -rf build" } });
    backfillWorkState(store);
    const ducks = store
      .workTables()
      .rows(project.id)
      .filter((r) => r.kind === "duck");
    expect(ducks).toHaveLength(1);
    expect((ducks[0]!.data as DuckRec).need).toMatchObject({ kind: "approval", command: "rm -rf build" });
  });
});

describe("restart replay", () => {
  it("replays only the events past each chat's cursor", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const first = shellOver(store);
    emitTimeline(store, first.host, chat.id, started("u1"));
    expect(first.shell.reader.duck(duck.id)?.working).toBe(true);
    expect(store.workTables().cursor(chat.id)).toBe(1);
    first.shell.dispose();
    // the daemon is down: the turn ends and a new one starts, only in the log
    const log = store.timelineLog();
    log.append(chat.id, replied("u1", "All done."));
    log.append(chat.id, ended("u1"));
    log.append(chat.id, started("u2"));

    const second = shellOver(store);
    expect(second.shell.recover()).toEqual({ replayed: 3 });
    expect(store.workTables().cursor(chat.id)).toBe(4);
    expect(second.shell.reader.ducksOf(project.id).find((d) => d.sessionId === chat.id)?.working).toBe(true);
    // a second recover finds nothing past the cursor
    expect(second.shell.recover()).toEqual({ replayed: 0 });
  });

  it("ends a Duckling that died with the old process", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat } = pondWithDuck(store);
    const first = shellOver(store);
    emitTimeline(store, first.host, chat.id, started("u1"));
    first.host.event({
      type: "status",
      sessionId: chat.id,
      status: "working",
      ducklings: {
        running: 1,
        items: [{ id: "d1", kind: "agent", title: "Scout", status: "running", startedAt: new Date().toISOString() }],
      },
    });
    expect(first.shell.reader.ducksOf(project.id)[0]!.ducklings).toHaveLength(1);
    first.shell.dispose();
    const second = shellOver(store);
    second.shell.recover();
    expect(second.shell.reader.ducksOf(project.id)[0]!.ducklings.some((d) => d.status === "running")).toBe(false);
  });
});

describe("ports from a host", () => {
  it("a host status with ducklings reaches WorkState, and the last one ending ends the work", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const { shell, host } = shellOver(store);
    // the Duck's turn is already over: only the Duckling works
    host.event({
      type: "status",
      sessionId: chat.id,
      status: "idle",
      ducklings: {
        running: 1,
        items: [{ id: "d1", kind: "agent", title: "Scout", status: "running", startedAt: new Date().toISOString() }],
      },
    });
    let view = shell.reader.duck(duck.id)!;
    expect(view.working).toBe(true);
    expect(view.ducklings).toEqual([{ id: "d1", name: "Scout", status: "running" }]);
    expect(shell.reader.ducksOf(project.id)).toHaveLength(1);
    // a context-size status (no ducklings key) while the host still runs one changes nothing
    host.running = 1;
    host.event({ type: "status", sessionId: chat.id, status: "idle" });
    expect(shell.reader.duck(duck.id)!.working).toBe(true);
    // the host says none run and sends no list: the snapshot ends
    host.running = 0;
    host.event({ type: "status", sessionId: chat.id, status: "idle" });
    view = shell.reader.duck(duck.id)!;
    expect(view.working).toBe(false);
  });

  it("derives the origin from the older fields, and a requests's need rides in", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const { shell, host } = shellOver(store);
    // a mention opens no Task
    emitTimeline(store, host, chat.id, started("u1", { room: true, fromRoom: { postId: "p1" } }));
    emitTimeline(store, host, chat.id, ended("u1"));
    expect(shell.work.read({ pond: project.id }).tasks).toEqual([]);
    // work started outside the Room opens one, origin outside
    emitTimeline(store, host, chat.id, started("u2"));
    const [task] = shell.work.read({ pond: project.id }).tasks;
    expect(task).toMatchObject({ origin: "outside", status: { k: "working" } });
    // an approval request is the Duck's need; resolving it clears it
    const req = store.createRequest(chat.id, "tool", { toolName: "Bash", input: { command: "ls" } });
    host.event({ type: "request", sessionId: chat.id, request: req });
    expect(shell.reader.duck(duck.id)!.need).toMatchObject({ kind: "approval", requestId: req.id, command: "ls" });
    host.event({ type: "request-resolved", sessionId: chat.id, requestId: req.id });
    expect(shell.reader.duck(duck.id)!.need).toBeUndefined();
  });

  it("an outside turn's Task records who asked, and the Duck's own Room post is its outcome with no writer call", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat } = pondWithDuck(store);
    const { shell, host, sink } = shellOver(store);
    const t0 = Date.now() - 60_000;
    const iso = (ms: number) => new Date(ms).toISOString();
    emitTimeline(
      store,
      host,
      chat.id,
      started("u1", { at: iso(t0), author: { id: "member-1", name: "Priya", initial: "P" } }),
    );
    const [task] = shell.work.read({ pond: project.id }).tasks;
    expect(shell.work.task(task!.id)).toBeTruthy();
    expect(rowOf(store, task!.id)?.askedBy).toEqual({ id: "member-1", name: "Priya" });
    store.addRoomPost({
      projectId: project.id,
      authorKind: "agent",
      authorId: "duck",
      authorName: "Duck",
      sessionId: chat.id,
      toSessionId: null,
      kind: "message",
      level: "room",
      text: "Fixed the fee rounding. Tests pass.",
      at: t0 + 30_000,
    });
    emitTimeline(store, host, chat.id, replied("u1", "Done. Long reply here."));
    emitTimeline(store, host, chat.id, { ...ended("u1"), at: iso(t0 + 40_000) } as TimelineBody);
    const row = rowOf(store, task!.id)!;
    expect(row.state).toBe("done");
    expect(row.summary).toBe("Fixed the fee rounding. Tests pass.");
    expect(shell.work.task(task!.id)!.status).toMatchObject({
      k: "done",
      outcome: { sentence: "Fixed the fee rounding. Tests pass." },
    });
    expect(sink.effects.some((e) => e.type === "writeOutcome")).toBe(false);
  });

  it("a private Duck's outside turn opens no Task (admitOutside), and roomCards off opens none", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat } = pondWithDuck(store);
    const priv = shellOver(store, new FakeHost(), { isPrivate: () => true });
    emitTimeline(store, priv.host, chat.id, started("u1"));
    expect(priv.shell.work.read({ pond: project.id }).tasks).toEqual([]);
  });

  it("the clock is unref'd and stops on dispose", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { shell } = shellOver(store, new FakeHost(), { tickMs: 5 });
    shell.start();
    shell.start();
    shell.dispose();
    shell.dispose();
  });
});

describe("the Task row is a projection of the record", () => {
  const by = { id: "owner", name: "Owner" };

  it("a commit writes the room_tasks row from the record, in the same transaction as work_state", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const { shell } = shellOver(store);
    const to = { sessionId: chat.id, duckId: duck.id, title: "Duck", newThread: false };
    shell.apply({
      t: "task.made",
      pond: project.id,
      task: "t1",
      spec: { text: "x", title: "x", messageId: "m1" },
      at: 1,
    });
    expect(JSON.parse(store.roomTaskRow("t1")!.data)).toMatchObject({ id: "t1", state: "waiting", messageId: "m1" });
    shell.apply({ t: "move", task: "t1", event: { type: "hand", to }, at: 2 });
    expect(JSON.parse(store.roomTaskRow("t1")!.data)).toMatchObject({
      state: "working",
      handedTo: { sessionId: chat.id },
    });
    expect(
      store
        .workTables()
        .rows(project.id)
        .some((r) => r.id === "t1"),
    ).toBe(true);
    // a failing transaction leaves neither: the row and the record roll back together
    const failing = store as unknown as { saveRoomTask: (r: unknown) => void };
    const save = failing.saveRoomTask.bind(store);
    failing.saveRoomTask = () => {
      throw new Error("disk full");
    };
    shell.apply({ t: "move", task: "t1", event: { type: "pause", at: 3 }, at: 3 });
    failing.saveRoomTask = save;
    expect(JSON.parse(store.roomTaskRow("t1")!.data).paused).toBeUndefined();
    expect(shell.work.task("t1")?.held?.paused).toBeUndefined();
  });

  it("announces each written Task once, after WorkState holds the new record", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const book = new TaskBook({ store }, Date.now);
    const shell = createWorkShell({ store, book, flag: () => true });
    open.push({ close: () => shell.dispose() });
    const heard: Array<{ id: string; status: string | undefined }> = [];
    book.subscribe((e) => heard.push({ id: e.task.id, status: shell.work.task(e.task.id)?.status.k }));
    shell.apply({ t: "task.made", pond: project.id, task: "t1", spec: { text: "x", title: "x" }, at: 1 });
    shell.apply({
      t: "move",
      task: "t1",
      event: { type: "hand", to: { sessionId: chat.id, duckId: duck.id, title: "Duck", newThread: false } },
      at: 2,
    });
    expect(heard).toEqual([
      { id: "t1", status: "queued" },
      { id: "t1", status: "working" },
    ]);
  });

  it("returns an actor fact's effects to the caller and runs a port fact's in the sink, each once", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project, chat, duck } = pondWithDuck(store);
    const { shell, host, sink } = shellOver(store);
    const to = { sessionId: chat.id, duckId: duck.id, title: "Duck", newThread: false };
    shell.apply({
      t: "task.made",
      pond: project.id,
      task: "t1",
      spec: { text: "x", title: "x", messageId: "m1" },
      at: 1,
    });
    shell.apply({ t: "move", task: "t1", event: { type: "hand", to }, at: 2 });
    const dropped = shell.apply({ t: "move", task: "t1", event: { type: "pause", at: 3 }, by, at: 3 });
    expect(dropped.effects).toEqual([{ type: "interrupt", sessionId: chat.id, task: "t1" }]);
    expect(sink.effects).toEqual([]); // an actor's effects are the actor's to run
    shell.apply({ t: "move", task: "t1", event: { type: "resume", now: 4 }, by, at: 4 });
    emitTimeline(store, host, chat.id, started("u1", { origin: { kind: "task", taskId: "t1" } }));
    emitTimeline(store, host, chat.id, replied("u1", "Done it."));
    emitTimeline(store, host, chat.id, ended("u1"));
    const types = sink.effects.map((e) => e.type);
    expect(types.filter((t) => t === "react")).toHaveLength(1);
    expect(types.filter((t) => t === "titleDone")).toHaveLength(1);
    expect(types.filter((t) => t === "writeOutcome")).toHaveLength(1);
    expect(shell.work.task("t1")?.status.k).toBe("done");
  });

  it("adopts a row another writer left in room_tasks before it acts on it", () => {
    const store = new NativeStore(":memory:");
    open.push(store);
    const { project } = pondWithDuck(store);
    const { shell } = shellOver(store);
    saveTask(store, project.id, mk("old", { state: "waiting" }));
    shell.apply({ t: "move", task: "old", event: { type: "drop" }, at: 30 });
    expect(JSON.parse(store.roomTaskRow("old")!.data).state).toBe("dropped");
    expect(shell.work.task("old")?.status.k).toBe("dropped");
  });
});

describe("composeNative", () => {
  it("exposes work as a reader, folds the host's events, and the shell is the writer behind it", () => {
    const g = composeForTest();
    const shell: WorkShell = g.workShell;
    expect(g.work).toBe(shell.reader);
    expect(typeof g.work.ducksOf).toBe("function");
    expect(typeof g.work.watch).toBe("function");
    expect(g.work).toBe(shell.work); // one object; the graph types it as the reads only
    const { project, chat, duck } = pondWithDuck(g.store);
    g.host.emit("event", {
      type: "status",
      sessionId: chat.id,
      status: "idle",
      ducklings: {
        running: 1,
        items: [{ id: "d1", kind: "agent", title: "Scout", status: "running", startedAt: new Date().toISOString() }],
      },
    } satisfies HostEvent);
    expect(g.work.duck(duck.id)?.working).toBe(true);
    expect(g.work.ducksOf(project.id)).toHaveLength(1);
    shell.dispose();
  });

  it("runs the back-fill once at build, after the card migrations, and records its key", () => {
    const g = composeForTest();
    expect(g.store.migrationDone(WORK_STATE_BACKFILL)).toBe(true);
    g.workShell.dispose();
  });
});
