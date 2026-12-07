import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { inThreadLine } from "./conversation.js";
import { SessionHost } from "./host.js";
import { Room } from "./room.js";
import { RoomTasks } from "./room-tasks.js";
import { RoomView } from "./room-view.js";
import { TRACE_ID_PREFIX } from "./room-trace.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

/** 21.2: a person's reply in a Task's thread reaches the Duck holding the Task, and what the Duck says goes back. */

class FakeRunner implements Runner {
  sent: string[] = [];
  readonly canSteer = false;
  constructor(readonly hooks: RunnerHooks) {}
  async send(text: string) {
    this.sent.push(text);
    this.hooks.onStatus("working");
  }
  async steer() {
    return false;
  }
  async interrupt() {}
  async setPermissionMode() {}
  async setModel() {}
  async close() {}
}

afterEach(() => {
  delete process.env.SQUEAK_ROOM_POST_THREADS;
  delete process.env.SQUEAK_ROOM_CARDS;
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function rig(flagOn = true) {
  process.env.SQUEAK_ROOM_POST_THREADS = flagOn ? "on" : "off";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conv-threads-"));
  const store = new NativeStore(":memory:");
  const runners = new Map<string, FakeRunner>();
  const host = new SessionHost({
    store,
    runnerFactory: (s: SessionRow, hooks) => {
      const r = new FakeRunner(hooks);
      runners.set(s.id, r);
      return r;
    },
  });
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({
    store,
    ownerName: () => "Sam",
    members: () => 1,
    deliver: async (id, text, o) =>
      void (await host.send(id, text, {
        origin: { kind: "outside" },
        room: true,
        ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
      })),
  });
  const tasks = new RoomTasks({
    store,
    room,
    send: async (id, text, o) =>
      void (await host.send(id, text, {
        origin: { kind: "outside" },
        room: true,
        ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
      })),
    newThread: async () => {
      throw new Error("unused");
    },
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"job":false,"text":""}',
  });
  tasks.attach(host);
  const mk = async (name: string) => {
    const s = await host.create({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", text: "start" });
    const duck = store.duckForSession(s.id, project.id)!;
    store.updateDuck(duck.id, { name });
    runners.get(s.id)!.hooks.onTurnEnd("idle");
    return { s, duck };
  };
  const pixel = await mk("Pixel");
  const pip = await mk("Pip");
  await tick(10);
  const sentTo = (d: { s: SessionRow }) => runners.get(d.s.id)!.sent;
  /** A Task card made from a person's message, held by `holder`. */
  const task = async (holder: { duck: { id: string } }) => {
    const card = room.personPost(project.id, "fix the clock drift in the timer");
    const t = tasks.fromMessage(project.id, card.id);
    await tasks.act(project.id, t.id, { action: "go", duckId: holder.duck.id });
    return { card, t };
  };
  const view = new RoomView({ store, room, tasks });
  return { store, host, room, tasks, view, project, pixel, pip, sentTo, task, runners };
}

const reply = (r: Awaited<ReturnType<typeof rig>>, cardId: string, text: string) =>
  r.room.personPost(r.project.id, text, "room", undefined, cardId);

describe("thread replies (21.2)", () => {
  it("reaches the Duck holding the Task, prefixed with who wrote it", async () => {
    const r = await rig();
    const { card } = await r.task(r.pixel);
    await tick(10);
    r.runners.get(r.pixel.s.id)!.hooks.onTurnEnd("idle");
    await tick(10);
    reply(r, card.id, "please use the shared clock");
    await tick(20);
    expect(r.sentTo(r.pixel).at(-1)).toBe(inThreadLine("Sam", "please use the shared clock"));
    expect(r.sentTo(r.pixel).at(-1)).toBe("Sam (in the thread): please use the shared clock");
    expect(r.sentTo(r.pip).filter((t) => t.includes("shared clock"))).toHaveLength(0);
  });

  it("goes to the new holder after a hand-off", async () => {
    const r = await rig();
    const { card, t } = await r.task(r.pixel);
    await tick(10);
    // What RoomTasks does when the Task moves to another Duck: `handedTo` is rewritten (see `handTo`).
    const row = r.store.roomTaskRowByMessage(card.id)!;
    const task = JSON.parse(row.data) as { handedTo: unknown };
    task.handedTo = { sessionId: r.pip.s.id, duckId: r.pip.duck.id, title: "Pip", newThread: false };
    r.store.saveRoomTask({
      id: t.id,
      projectId: r.project.id,
      messageId: card.id,
      data: JSON.stringify(task),
      updatedAt: Date.now(),
    });
    r.runners.get(r.pip.s.id)!.hooks.onTurnEnd("idle");
    await tick(10);
    reply(r, card.id, "over to you, Pip");
    await tick(20);
    expect(r.sentTo(r.pip).at(-1)).toBe("Sam (in the thread): over to you, Pip");
    expect(r.sentTo(r.pixel).some((x) => x.includes("over to you, Pip"))).toBe(false);
  });

  it("a reply to a Task with no holder wakes no Duck and makes no new Task", async () => {
    const r = await rig();
    const card = r.room.personPost(r.project.id, "fix the clock drift in the timer");
    r.tasks.fromMessage(r.project.id, card.id);
    reply(r, card.id, "can someone look at this please soon");
    await tick(20);
    expect(r.sentTo(r.pixel).some((x) => x.includes("someone look"))).toBe(false);
    expect(r.sentTo(r.pip).some((x) => x.includes("someone look"))).toBe(false);
    expect(r.store.roomTaskRows(r.project.id)).toHaveLength(1);
  });

  it("a plain people message wakes no Duck", async () => {
    const r = await rig();
    await r.task(r.pixel);
    const before = r.sentTo(r.pixel).length;
    r.room.personPost(r.project.id, "thanks everyone, lunch at noon");
    await tick(20);
    expect(r.sentTo(r.pixel)).toHaveLength(before);
    expect(r.sentTo(r.pip).some((x) => x.includes("lunch"))).toBe(false);
  });

  it("the Duck's turn carries threadId on its chat item, and its question lands in the thread", async () => {
    const r = await rig();
    const { card } = await r.task(r.pixel);
    await tick(10);
    r.runners.get(r.pixel.s.id)!.hooks.onTurnEnd("idle");
    await tick(10);
    reply(r, card.id, "use the shared clock");
    await tick(20);
    const started = r.host
      .timelinePage(r.pixel.s.id, { since: 0 })
      .events.filter((e) => e.type === "turn.started" && (e as { fromRoom?: unknown }).fromRoom);
    expect(started.at(-1)).toMatchObject({ fromRoom: { threadId: card.id } });
    // the Duck asks a question: it joins the thread, not the main Room
    const q = r.room.agentPost(r.pixel.s, { kind: "needs", text: "Which clock?", threadOf: card.id })!;
    expect(q.threadOf).toBe(card.id);
    expect(r.view.read(r.project.id, { page: {} }).rows.map((x) => x.id)).not.toContain(q.id);
  });

  it("an answer to a thread reply goes back into the thread", async () => {
    const r = await rig();
    const { card } = await r.task(r.pixel);
    await tick(10);
    r.runners.get(r.pixel.s.id)!.hooks.onTurnEnd("idle");
    await tick(10);
    reply(r, card.id, "use the shared clock");
    await tick(20);
    expect(r.room.activeThreadOf(r.pixel.s.id)).toBe(card.id);
    r.runners.get(r.pixel.s.id)!.hooks.onTurnEnd("idle");
    await tick(10);
    expect(r.room.activeThreadOf(r.pixel.s.id)).toBeUndefined();
  });

  it("a direct message to the Duck on a Task shows in the thread, credited to its sender (21.3)", async () => {
    const r = await rig();
    const { card } = await r.task(r.pixel);
    await tick(10);
    await r.host.send(r.pixel.s.id, "also cover the leap second", {
      origin: { kind: "outside" },
      author: { id: "u-asha", name: "Asha", kind: "person" },
    });
    await tick(20);
    const posts = r.store.roomThreadPosts(r.project.id, card.id).filter((p) => p.text.includes("leap second"));
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ authorKind: "person", authorName: "Asha", threadOf: card.id });
    // the Duck already has it: the thread copy wakes nobody a second time
    expect(r.sentTo(r.pixel).some((t) => t.includes("(in the thread)"))).toBe(false);
    expect(r.room.activeThreadOf(r.pixel.s.id)).toBe(card.id);
  });

  it("a direct message to a Duck with no Task is not mirrored anywhere (21.3, roomCards off)", async () => {
    process.env.SQUEAK_ROOM_CARDS = "off";

    const r = await rig();
    await r.host.send(r.pip.s.id, "tidy the readme", {
      origin: { kind: "outside" },
      author: { id: "u-asha", name: "Asha", kind: "person" },
    });
    await tick(20);
    expect(r.store.roomPosts(r.project.id, { limit: 50 }).some((p) => p.text.includes("tidy the readme"))).toBe(false);
  });

  it("a reply on an untasked Duck's trace line goes to that Duck (21.3)", async () => {
    const r = await rig();
    const line = r.room.post({
      id: `${TRACE_ID_PREFIX}${r.pip.s.id}:t1`,
      projectId: r.project.id,
      author: { kind: "agent", id: r.pip.s.id, name: "Pip" },
      sessionId: r.pip.s.id,
      kind: "message",
      text: "Pip changed the readme for Sam",
      noWake: true,
    });
    r.runners.get(r.pip.s.id)!.hooks.onTurnEnd("idle");
    await tick(10);
    r.room.personPost(r.project.id, "can you also fix the title", "room", undefined, undefined, undefined, line.id);
    await tick(20);
    expect(r.sentTo(r.pip).at(-1)).toBe("Sam (in the thread): can you also fix the title");
    expect(r.sentTo(r.pixel).some((x) => x.includes("fix the title"))).toBe(false);
  });

  it("flag off: unchanged (a reply to a Task card is refused, no thread link)", async () => {
    const r = await rig(false);
    const { card } = await r.task(r.pixel);
    expect(() => reply(r, card.id, "use the shared clock")).toThrow();
    expect(r.room.taskThreadOf({ replyTo: card.id, threadOf: null })).toBeNull();
  });
});
