/* eslint-disable @typescript-eslint/no-explicit-any -- host events and rows are built loosely in tests */
// RoomView through its interface only: `read` and `shows`, over the real in-memory store, Room and RoomTasks.
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { ownerAway } from "./room-away.js";
import { roomMoments } from "./room-moments.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import { RoomView } from "./room-view.js";
import { NativeStore } from "./store.js";
import { startWorkUnits } from "./work-units.js";

const DAY = 86_400_000;

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-04T10:00:00Z") }));
afterEach(() => vi.useRealTimers());

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-view-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const session = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
  const duck = store.createDuck({ projectId: project.id, name: "Pip" });
  store.attachSessionToDuck(duck.id, session.id);
  const room = new Room({ store, ownerName: () => "Sam" });
  const tasks = new RoomTasks({
    store,
    room,
    send: async () => undefined,
    newThread: async () => session,
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  const host = new EventEmitter();
  tasks.attach(host as any);
  tasks.workShell.attach(host as any);
  startWorkUnits({ store, room, tasks });
  const view = new RoomView({ store, room, tasks });
  const pid = project.id;
  let n = 0;
  let seq = 0;
  /** A chat turn started outside the Room: WorkState opens a Task for it, and its card. */
  const outsideTurn = (text: string): RoomTask => {
    vi.advanceTimersByTime(5);
    host.emit("event", {
      type: "timeline",
      sessionId: session.id,
      event: {
        type: "turn.started",
        seq: ++seq,
        turnId: `u${++n}`,
        promptMessageId: "m",
        text,
        origin: { kind: "outside" },
        at: new Date().toISOString(),
      },
    });
    return store.roomTaskRows(pid).map((r) => JSON.parse(r.data) as RoomTask)[0]!;
  };
  /** The turn ends: the Task is done. */
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the call sites name the Task they settle
  const settle = (_t: RoomTask): void => {
    vi.advanceTimersByTime(5);
    host.emit("event", {
      type: "timeline",
      sessionId: session.id,
      event: { type: "turn.ended", seq: ++seq, turnId: `u${n}`, outcome: "done", at: new Date().toISOString() },
    });
  };
  const person = (text: string) => room.personPost(pid, text);
  return { store, project, pid, session, room, tasks, view, outsideTurn, settle, person };
}

describe("a settled card 3 days old is in the Room for every reader", () => {
  function threeDaysOld() {
    const r = rig();
    const task = r.outsideTurn("Fix the footer cutoff on narrow windows.");
    r.settle(task);
    vi.advanceTimersByTime(3 * DAY);
    return { r, task };
  }

  it("the Owner's page, when the page's window covers it", () => {
    const { r, task } = threeDaysOld();
    const page = r.view.read(r.pid, { page: {} });
    expect(page.tasks.map((t) => t.id)).toEqual([task.id]);
    expect(page.tasks[0]!.card).toMatchObject({ status: "done", outcome: "Done", postId: task.messageId });
  });

  it("the Owner's page leaves it to the older page when the window starts after it", () => {
    const { r, task } = threeDaysOld();
    vi.advanceTimersByTime(10);
    const newer = r.person("hello again");
    const page = r.view.read(r.pid, { page: { since: newer.seq } });
    expect(page.window.from).toBeGreaterThan(task.createdAt);
    expect(page.tasks).toEqual([]);
    expect(r.view.read(r.pid, { page: {} }).tasks.map((t) => t.id)).toEqual([task.id]);
  });

  it("moments, which read the whole Room", () => {
    const { r, task } = threeDaysOld();
    expect(r.view.read(r.pid).tasks.map((t) => t.id)).toEqual([task.id]);
    // roomMoments takes the view itself and still answers (a settled card is no moment).
    expect(
      roomMoments({ store: r.store, room: r.room, projectId: r.pid, pondName: "app", since: 0, view: r.view }),
    ).toMatchObject({
      blocked: [],
      approvals: [],
    });
  });

  it("away: it landed after the person last read the Room", () => {
    const { r, task } = threeDaysOld();
    const away = ownerAway({ store: r.store, view: r.view }, r.pid, task.createdAt - 1);
    expect(away.items).toContainEqual(expect.objectContaining({ kind: "landed", cardId: task.id }));
  });
});

describe("absorbed posts are no message for anyone", () => {
  function absorbed() {
    const r = rig();
    const keep = r.person("a plain message");
    vi.advanceTimersByTime(5);
    const gone = r.person("replaced by a card");
    r.store.absorbRoomPosts("t-card", [gone.id]);
    return { r, keep, gone };
  }

  it("the page and the whole-Room read", () => {
    const { r, keep, gone } = absorbed();
    expect(r.view.read(r.pid, { page: {} }).rows.map((x) => x.id)).toEqual([keep.id]);
    expect(r.view.read(r.pid).rows.map((x) => x.id)).toEqual([keep.id]);
    // storage keeps it
    expect(r.store.roomPostById(gone.id)).toBeTruthy();
  });

  it("the live push", () => {
    const { r, keep, gone } = absorbed();
    expect(r.view.shows(keep)).toBe(true);
    expect(r.view.shows(gone)).toBe(false);
    // not even as a thread reply, which the push otherwise sends
    expect(r.view.shows({ ...gone, threadOf: "some-card" })).toBe(false);
  });

  it("away: no 'posted a message' line for an absorbed post", () => {
    const r = rig();
    r.store.addRoomPost({
      projectId: r.pid,
      id: "dev-1",
      authorKind: "person",
      authorId: "dev",
      authorName: "Dev",
      kind: "message",
      level: "room",
      text: "absorbed",
      sessionId: null,
      toSessionId: null,
      at: 5000,
    });
    r.store.absorbRoomPosts("t-card", ["dev-1"]);
    expect(ownerAway({ store: r.store, view: r.view }, r.pid, 1000).items).toEqual([]);
  });

  it("moments: a Duck's @Person ask is still announced when its post was absorbed into a card (ADR-0011)", () => {
    const r = rig();
    r.person("hi");
    const post = r.room.agentPost(r.store.getSession(r.session.id)!, { kind: "message", text: "@Sam can you check?" })!;
    // cards are on: the Duck's work post is absorbed into its card, so it is no message in any read ...
    expect(r.store.absorbedPostIds([post.id]).has(post.id)).toBe(true);
    expect(r.view.read(r.pid).rows.map((x) => x.id)).not.toContain(post.id);
    expect(r.view.read(r.pid, { page: {} }).rows.map((x) => x.id)).not.toContain(post.id);
    // ... but the ask still goes out
    const m = roomMoments({ store: r.store, room: r.room, projectId: r.pid, pondName: "app", since: 0, view: r.view });
    expect(m.asks).toMatchObject([{ id: post.id, to: "Sam" }]);
  });
});

describe("the rest of the feed rule", () => {
  it("Squeak's own lines are in no result, for any caller", () => {
    const r = rig();
    const line = r.room.post({
      projectId: r.pid,
      author: { kind: "squeak", name: "Squeak" },
      id: "sq:start:abc",
      kind: "working",
      text: "a Squeak line",
    });
    expect(r.view.read(r.pid).rows).toEqual([]);
    expect(r.view.read(r.pid, { page: {} }).rows).toEqual([]);
    expect(r.view.shows(line)).toBe(false);
  });

  it("the reader's cuts (a 'took it' line) apply to the page only; the whole-Room read keeps the record", () => {
    const r = rig();
    const duck = r.store.getSession(r.session.id)!;
    const working = r.room.agentPost(duck, { kind: "working", text: "Starting the header" })!;
    expect(r.view.read(r.pid).rows.map((x) => x.id)).toContain(working.id);
    expect(r.view.read(r.pid, { page: {} }).rows.map((x) => x.id)).not.toContain(working.id);
    expect(r.view.shows(working)).toBe(false);
  });

  it("the page window: the newest `limit`, oldest first, and whether older exist", () => {
    const r = rig();
    const [a, b, c] = ["one", "two", "three"].map((t) => {
      vi.advanceTimersByTime(5);
      return r.person(t);
    });
    const newest = r.view.read(r.pid, { page: { limit: 2 } });
    expect(newest.rows.map((x) => x.id)).toEqual([b!.id, c!.id]);
    expect(newest.hasOlder).toBe(true);
    expect(newest.latestSeq).toBe(c!.seq);
    const older = r.view.read(r.pid, { page: { before: b!.seq } });
    expect(older.rows.map((x) => x.id)).toEqual([a!.id]);
    expect(older.hasOlder).toBe(false);
    expect(r.view.read(r.pid).hasOlder).toBe(false);
  });

  it("an unknown project reads empty", () => {
    const r = rig();
    expect(r.view.read("nope")).toMatchObject({ rows: [], tasks: [], latestSeq: 0 });
  });
});
