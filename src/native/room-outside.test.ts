/* eslint-disable @typescript-eslint/no-explicit-any -- events and rows are built loosely in tests */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createCanvas } from "./canvases.js";
import { Room } from "./room.js";
import { RoomTrace } from "./room-trace.js";
import { OUTSIDE_POST_PREFIX, RoomTasks, type RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";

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
    call: async () => '{"job":false,"text":""}',
    ...(isPrivate ? { isPrivate: (sid: string) => isPrivate(sid) } : {}),
  });
  const host = new EventEmitter();
  tasks.attach(host as any);
  let n = 0;
  const turn = (text: string, extra: Record<string, unknown> = {}): string => {
    const turnId = `u${++n}`;
    vi.advanceTimersByTime(5);
    host.emit("event", {
      type: "timeline",
      sessionId: session.id,
      event: { type: "turn.started", turnId, promptMessageId: "m", text, at: new Date().toISOString(), ...extra },
    });
    return turnId;
  };
  const taskRows = (): RoomTask[] => store.roomTaskRows(project.id).map((r) => JSON.parse(r.data) as RoomTask);
  const posts = () => store.roomPosts(project.id, { limit: 1000 });
  const settle = (t: RoomTask, state: "done" | "dropped" = "done"): void => {
    vi.advanceTimersByTime(5);
    const next = { ...t, state, updatedAt: Date.now() };
    store.saveRoomTask({
      id: t.id,
      projectId: project.id,
      messageId: t.messageId,
      data: JSON.stringify(next),
      updatedAt: next.updatedAt,
    });
  };
  return { store, dir, project, session, duck, room, tasks, host, turn, taskRows, posts, settle };
}

describe("work started outside the Room gets a card (fromOutside)", () => {
  it("a Duck chat turn with no Task makes a Task the Duck holds and exactly one Room post", () => {
    const r = rig();
    const events: any[] = [];
    r.tasks.on("task", (e) => events.push(e));
    const turnId = r.turn("Fix the footer cutoff on narrow windows.");
    const posts = r.posts();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      id: `${OUTSIDE_POST_PREFIX}${r.session.id}:${turnId}`,
      authorKind: "person",
      authorName: "Sam",
      kind: "message",
    });
    const [task] = r.taskRows();
    expect(task).toMatchObject({
      messageId: posts[0]!.id,
      state: "working",
      title: "Fix the footer cutoff on narrow windows",
      handedTo: { sessionId: r.session.id, duckId: r.duck.id, turnId: `${r.session.id}:${turnId}` },
    });
    const item = r.tasks.item(task!);
    expect(item.card).toMatchObject({
      postId: posts[0]!.id,
      status: "working",
      askedBy: { kind: "person", name: "Sam" },
      duck: { duckId: r.duck.id, sessionId: r.session.id },
    });
    expect(events.at(-1)!.task.card.postId).toBe(posts[0]!.id);
  });

  it("the post is not read as a request: no second Task, no model check", async () => {
    const r = rig();
    r.turn("Please make a task of fixing the footer and add a test for it");
    await r.tasks.idle();
    expect(r.taskRows()).toHaveLength(1);
    expect(r.posts()).toHaveLength(1);
  });

  it("a second turn on the same unsettled work adds no post and no Task", () => {
    const r = rig();
    r.turn("Fix the footer cutoff");
    r.turn("Also check the header");
    r.turn("And the sidebar");
    expect(r.posts()).toHaveLength(1);
    expect(r.taskRows()).toHaveLength(1);
  });

  it("once the Task is settled, the next turn is new work: a new card and its one post", () => {
    const r = rig();
    r.turn("Fix the footer cutoff");
    r.settle(r.taskRows()[0]!);
    r.turn("Now the header spacing");
    expect(r.posts()).toHaveLength(2);
    const tasks = r.taskRows();
    expect(tasks).toHaveLength(2);
    expect(tasks.map((t) => t.state).sort()).toEqual(["done", "working"]);
    expect(new Set(tasks.map((t) => t.messageId)).size).toBe(2);
    // a dropped Task settles too
    r.settle(tasks.find((t) => t.state === "working")!, "dropped");
    r.turn("Third piece of work");
    expect(r.posts()).toHaveLength(3);
  });

  it("with roomCards off nothing is posted and no Task is made", () => {
    process.env.SQUEAK_ROOM_CARDS = "off";
    const r = rig();
    r.turn("Fix the footer cutoff");
    expect(r.posts()).toHaveLength(0);
    expect(r.taskRows()).toHaveLength(0);
  });

  it("a Room turn (mention, Task start), a thread link, the agent's own turn and a Duck's message leave nothing", () => {
    const r = rig();
    r.turn("Fix the footer", { room: true });
    r.turn("Fix the footer", { room: true, fromRoom: { postId: "p1" } });
    r.turn("Fix the footer", { fromRoom: { postId: "p1" } });
    r.turn("A helper reported in", { auto: true });
    r.turn("From another Duck", { author: { id: "d2", name: "Kiwi", initial: "K", kind: "duck" } });
    expect(r.posts()).toHaveLength(0);
    expect(r.taskRows()).toHaveLength(0);
  });

  it("a mention-made Task holding the chat is not doubled by a plain turn on it", () => {
    const r = rig();
    const post = r.room.personPost(r.project.id, "@Pip fix the footer cutoff");
    const made = r.taskRows()[0] ?? r.tasks.fromMessage(r.project.id, post.id);
    const t = made;
    const held = {
      ...t,
      state: "working" as const,
      handedTo: { sessionId: r.session.id, duckId: r.duck.id, title: "Pip", newThread: false },
    };
    r.store.saveRoomTask({
      id: t.id,
      projectId: r.project.id,
      messageId: t.messageId,
      data: JSON.stringify(held),
      updatedAt: Date.now(),
    });
    const before = r.posts().length;
    r.turn("one more thing about it");
    expect(r.posts()).toHaveLength(before);
    expect(r.taskRows()).toHaveLength(1);
  });

  it("a chat that is no Duck, or a replayed turn id, makes nothing twice", () => {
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
      event: { type: "turn.started", turnId: "x", promptMessageId: "m", text: "hello there", at: "" },
    });
    expect(r.posts()).toHaveLength(0);
    const turnId = r.turn("Fix the footer");
    r.host.emit("event", {
      type: "timeline",
      sessionId: r.session.id,
      event: { type: "turn.started", turnId, promptMessageId: "m", text: "Fix the footer", at: "" },
    });
    expect(r.posts()).toHaveLength(1);
  });

  it("the chat's own auto-title names the card when it has one, and a Member's name is credited", () => {
    const r = rig();
    r.store.setAutoTitle(r.session.id, "Footer cutoff");
    r.turn("Fix the footer cutoff on narrow windows please", { author: { id: "m1", name: "Asha", initial: "A" } });
    expect(r.taskRows()[0]).toMatchObject({ title: "Footer cutoff" });
    expect(r.posts()[0]).toMatchObject({ authorName: "Asha", authorId: "m1" });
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
    expect(r.posts()).toHaveLength(1);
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

describe("a settled outside-turn card never ages out of the Room page", () => {
  it("a card 3 days old is listed for a window that holds it; the live list leaves it out", () => {
    const r = rig();
    r.turn("Fix the footer cutoff on narrow windows.");
    r.settle(r.taskRows()[0]!);
    vi.advanceTimersByTime(3 * 86_400_000);
    expect(r.tasks.list(r.project.id)).toEqual([]);
    const [item] = r.tasks.list(r.project.id, { from: 0, to: Infinity });
    expect(item!.card).toMatchObject({ status: "done", outcome: "Done", postId: r.taskRows()[0]!.messageId });
    expect(r.tasks.list(r.project.id, { from: Date.now(), to: Infinity })).toEqual([]);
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
    expect(r.posts()).toHaveLength(1);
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
