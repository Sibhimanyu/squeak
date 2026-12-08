/* eslint-disable @typescript-eslint/no-explicit-any -- events and rows are built loosely in tests */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCanvas } from "./canvases.js";
import { Room } from "./room.js";
import { RoomTrace } from "./room-trace.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { startWorkUnits } from "./work-units.js";

beforeEach(() => vi.useFakeTimers({ now: new Date("2026-12-04T10:00:00Z") }));
afterEach(() => {
  vi.useRealTimers();
  delete process.env.SQUEAK_ROOM_CARDS;
});

function rig(isPrivate?: (sessionId: string) => boolean) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "outside-"));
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
    ...(isPrivate ? { isPrivate: (sid: string) => isPrivate(sid) } : {}),
  });
  const host = new EventEmitter();
  tasks.attach(host as any);
  tasks.workShell.attach(host as any);
  startWorkUnits({ store, room, tasks });
  let n = 0;
  let seq = 0;
  const turn = (text: string, extra: Record<string, unknown> = {}): string => {
    const turnId = `u${++n}`;
    vi.advanceTimersByTime(5);
    host.emit("event", {
      type: "timeline",
      sessionId: session.id,
      event: {
        type: "turn.started",
        seq: ++seq,
        turnId,
        promptMessageId: "m",
        text,
        at: new Date().toISOString(),
        origin: { kind: "outside" },
        ...extra,
      },
    });
    return turnId;
  };
  const end = (): void => {
    vi.advanceTimersByTime(5);
    host.emit("event", {
      type: "timeline",
      sessionId: session.id,
      event: { type: "turn.ended", seq: ++seq, turnId: `u${n}`, outcome: "done", at: new Date().toISOString() },
    });
  };
  const taskRows = (): RoomTask[] => store.roomTaskRows(project.id).map((r) => JSON.parse(r.data) as RoomTask);
  const posts = () => store.roomPosts(project.id, { limit: 1000 });
  /** The turn ends (done), or the Task is dropped by a person. */
  const settle = (t: RoomTask, state: "done" | "dropped" = "done"): void => {
    if (state === "done") end();
    else tasks.workShell.apply({ t: "move", task: t.id, event: { type: "drop" }, at: Date.now() });
  };
  return { store, dir, project, session, duck, room, tasks, host, turn, taskRows, posts, settle };
}

describe("work started outside the Room: WorkState opens the Task from the turn", () => {
  it("an outside turn opens exactly one Task row, anchored to its turn, and writes no Room post", () => {
    const r = rig();
    const events: any[] = [];
    r.tasks.on("task", (e) => events.push(e));
    const turnId = r.turn("Fix the footer cutoff on narrow windows.");
    expect(r.posts()).toHaveLength(0);
    const rows = r.taskRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: `task:outside:${r.session.id}:${turnId}`,
      state: "working",
      title: "Fix the footer cutoff on narrow windows",
      handedTo: { sessionId: r.session.id, duckId: r.duck.id, turnId: `${r.session.id}:${turnId}` },
    });
    expect(r.tasks.workShell.work.task(rows[0]!.id)).toMatchObject({ origin: "outside", status: { k: "working" } });
    const item = r.tasks.item(rows[0]!);
    expect(item.card).toMatchObject({ status: "working", duck: { duckId: r.duck.id, sessionId: r.session.id } });
    expect(events.at(-1)!.task.id).toBe(rows[0]!.id);
    // the same turn heard again (a replay) opens nothing more
    r.host.emit("event", {
      type: "timeline",
      sessionId: r.session.id,
      event: {
        type: "turn.started",
        seq: 1,
        turnId,
        promptMessageId: "m",
        text: "x",
        at: "",
        origin: { kind: "outside" },
      },
    });
    expect(r.taskRows()).toHaveLength(1);
  });

  it("a second turn on the same unsettled work opens no Task", () => {
    const r = rig();
    r.turn("Fix the footer cutoff");
    r.turn("Also check the header");
    r.turn("And the sidebar");
    expect(r.taskRows()).toHaveLength(1);
    expect(r.posts()).toHaveLength(0);
  });

  it("once the Task is settled, the next turn is new work: a new row", () => {
    const r = rig();
    r.turn("Fix the footer cutoff");
    r.settle(r.taskRows()[0]!);
    r.turn("Now the header spacing");
    const tasks = r.taskRows();
    expect(tasks).toHaveLength(2);
    expect(tasks.map((t) => t.state).sort()).toEqual(["done", "working"]);
    // a dropped Task settles too
    r.settle(tasks.find((t) => t.state === "working")!, "dropped");
    r.turn("Third piece of work");
    expect(r.taskRows()).toHaveLength(3);
  });

  it("with roomCards off no Task is made", () => {
    process.env.SQUEAK_ROOM_CARDS = "off";
    const r = rig();
    r.turn("Fix the footer cutoff");
    expect(r.taskRows()).toHaveLength(0);
  });

  it("a mention, the Hi thread turn, the agent's own turn and a task that does not exist leave no row", () => {
    const r = rig();
    r.turn("Fix the footer", { origin: { kind: "task", taskId: "task:missing" } });
    r.turn("Fix the footer", { origin: { kind: "mention", postId: "p1" } });
    r.turn("Hi", { origin: { kind: "thread", duckId: r.duck.id, postId: "p1" } });
    r.turn("A helper reported in", { origin: { kind: "auto", by: "agent" } });
    expect(r.taskRows()).toHaveLength(0);
    expect(r.posts()).toHaveLength(0);
  });

  it("a Task a Duck already holds carries a plain turn on its chat: no second row", () => {
    const r = rig();
    const post = r.room.personPost(r.project.id, "@Pip fix the footer cutoff");
    const made = r.taskRows()[0] ?? r.tasks.fromMessage(r.project.id, post.id);
    r.tasks.workShell.apply({
      t: "move",
      task: made.id,
      event: { type: "hand", to: { sessionId: r.session.id, duckId: r.duck.id, title: "Pip", newThread: false } },
      at: Date.now(),
    });
    r.turn("one more thing about it");
    expect(r.taskRows()).toHaveLength(1);
  });

  it("a chat that is no Duck opens nothing", () => {
    const r = rig();
    const plain = r.store.createSession({
      cwd: r.dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "",
    });
    r.host.emit("event", {
      type: "timeline",
      sessionId: plain.id,
      event: { type: "turn.started", seq: 1, turnId: "x", promptMessageId: "m", text: "hello there", at: "" },
    });
    expect(r.taskRows()).toHaveLength(0);
  });

  it("the chat's own auto-title names the card when it has one", () => {
    const r = rig();
    r.store.setAutoTitle(r.session.id, "Footer cutoff");
    r.turn("Fix the footer cutoff on narrow windows please");
    expect(r.tasks.item(r.taskRows()[0]!).card!.title).toBe("Footer cutoff");
  });
});

describe("artifacts on the result card and the Shelf from the real Tasks", () => {
  it("a done Task's card lists the canvases and screenshots its turns showed; the Shelf links them to the card", () => {
    const r = rig();
    r.turn("Make the footer options");
    const t = r.taskRows()[0]!;
    const canvas = createCanvas(r.dir, "Footer options");
    const shot = path.join(r.dir, "footer-640.png");
    fs.writeFileSync(shot, "png");
    vi.advanceTimersByTime(10);
    r.store.recordShownArtifact({
      projectId: r.project.id,
      path: canvas.path,
      sessionId: r.session.id,
      at: Date.now(),
    });
    vi.advanceTimersByTime(10);
    r.store.recordShownArtifact({ projectId: r.project.id, path: shot, sessionId: r.session.id, at: Date.now() });
    // still working: no result yet, so no artifacts
    expect(r.tasks.item(t).card!.moment).toBeUndefined();
    r.settle(t);
    const card = r.tasks.item(r.taskRows()[0]!).card!;
    expect(card.moment).toMatchObject({
      kind: "result",
      artifacts: [
        { kind: "screenshot", title: "footer-640", openPath: shot },
        { kind: "canvas", title: "Footer options", openPath: canvas.path },
      ],
    });
    const shelf = r.tasks.shelf(r.project.id);
    expect(shelf.map((i) => [i.kind, i.cardId])).toEqual([
      ["screenshot", t.id],
      ["canvas", t.id],
    ]);
  });

  it("a later Task's files belong to it, not the earlier Task", () => {
    const r = rig();
    r.turn("First");
    const first = r.taskRows()[0]!;
    const shotA = path.join(r.dir, "a.png");
    fs.writeFileSync(shotA, "x");
    vi.advanceTimersByTime(10);
    r.store.recordShownArtifact({ projectId: r.project.id, path: shotA, sessionId: r.session.id, at: Date.now() });
    r.settle(first);
    r.turn("Second");
    const second = r.taskRows().find((t) => t.id !== first.id)!;
    const shotB = path.join(r.dir, "b.png");
    fs.writeFileSync(shotB, "x");
    vi.advanceTimersByTime(10);
    r.store.recordShownArtifact({ projectId: r.project.id, path: shotB, sessionId: r.session.id, at: Date.now() });
    r.settle(second);
    const art = (id: string) =>
      (r.tasks.item(r.tasks.get(id)!.task).card!.moment as any).artifacts.map((a: any) => a.title);
    expect(art(first.id)).toEqual(["a"]);
    expect(art(second.id)).toEqual(["b"]);
  });
});

describe("a private Duck", () => {
  it("an outside turn posts nothing and makes no Task; the Shelf and the card carry nothing of it", () => {
    let priv = false;
    const r = rig(() => priv);
    // work made while it was shared, then the Duck goes private
    r.turn("Make the footer options");
    const t = r.taskRows()[0]!;
    const shot = path.join(r.dir, "private.png");
    fs.writeFileSync(shot, "png");
    vi.advanceTimersByTime(10);
    r.store.recordShownArtifact({ projectId: r.project.id, path: shot, sessionId: r.session.id, at: Date.now() });
    r.settle(t);
    expect(r.tasks.shelf(r.project.id)).toHaveLength(1);
    priv = true;
    expect(r.tasks.shelf(r.project.id)).toEqual([]);
    r.turn("Secret new work");
    expect(r.taskRows()).toHaveLength(1);
    expect(JSON.stringify(r.tasks.item(r.taskRows()[0]!).card)).not.toContain("private.png");
  });

  it("a card for a turn that is only an answer is named by the chat once the chat has its title", () => {
    const r = rig();
    r.turn("A");
    expect(r.tasks.item(r.taskRows()[0]!).card!.title).toBe("A");
    r.store.setAutoTitle(r.session.id, "Standardize Interfaces");
    r.settle(r.taskRows()[0]!);
    const card = r.tasks.item(r.taskRows()[0]!).card!;
    expect(card.title).toBe("Standardize Interfaces");
    expect(card.outcome).toBe("Done");
  });
});

describe("what a Duck posts or reaches while an outside turn's card is open lands on that card", () => {
  it("a Milestone goes on the card and no standalone `fb:trace:` post or finish line is made", async () => {
    const r = rig();
    const trace = new RoomTrace({
      store: r.store,
      room: r.room,
      task: {
        has: (sid) => r.tasks.workingTaskOf(sid) !== null,
        add: (sid, line) => r.tasks.addMilestone(sid, line),
      },
    });
    trace.attach(r.host as any);
    r.turn("Fix the footer cutoff on narrow windows.");
    const send = (e: any) => r.host.emit("event", e);
    send({
      type: "message",
      sessionId: r.session.id,
      seq: 1,
      role: "agent",
      kind: "assistant",
      createdAt: new Date().toISOString(),
      payload: {
        type: "assistant",
        message: {
          content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "gh pr merge 153 --squash" } }],
        },
      },
    });
    send({
      type: "message",
      sessionId: r.session.id,
      seq: 2,
      role: "agent",
      kind: "user",
      createdAt: new Date().toISOString(),
      payload: { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "tu1", is_error: false }] } },
    });
    await trace.idle();
    expect(r.taskRows()[0]!.milestones).toEqual(["Pull request #153 is merged"]);
    expect(r.posts().filter((p) => p.id.startsWith("fb:trace:"))).toEqual([]);
    expect(r.posts()).toHaveLength(0);
  });

  it("a Duck's room post joins the card, and the readers hear the card changed", () => {
    const r = rig();
    r.turn("Fix the footer cutoff on narrow windows.");
    const events: any[] = [];
    r.tasks.on("task", (e) => events.push(e));
    const said = r.room.post({
      projectId: r.project.id,
      author: { kind: "agent", id: r.session.id, name: "Pip" },
      sessionId: r.session.id,
      kind: "message",
      text: "Footer fixed. It no longer cuts off.",
    });
    expect(r.taskRows()).toHaveLength(1);
    expect(r.taskRows()[0]!.summary).toBe("Footer fixed. It no longer cuts off.");
    expect(r.store.absorbedPostIds([said.id]).has(said.id)).toBe(true);
    expect(events.at(-1)!.task.id).toBe(r.taskRows()[0]!.id);
  });
});
