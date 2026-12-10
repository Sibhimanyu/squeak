import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Conversation,
  inThreadLine,
  routeRoomPost,
  routeWakes,
  type RouteCtx,
  type RoutePost,
} from "./conversation.js";
import { SessionHost } from "./host.js";
import { Room } from "./room.js";
import { RoomTasks } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

const post = (over: Partial<RoutePost>): RoutePost => ({
  authorKind: "person",
  kind: "message",
  level: "room",
  text: "thanks",
  sessionId: null,
  replyTo: null,
  ...over,
});

const duck = (id: string, name: string, over: Partial<RouteCtx["ducks"][number]> = {}) => ({
  id,
  name,
  state: "open" as const,
  currentSessionId: `s-${id}`,
  title: null,
  ...over,
});

const ctx = (over: Partial<RouteCtx> = {}): RouteCtx => ({
  ducks: [duck("pixel", "Pixel"), duck("pip", "Pip"), duck("pip-squeak", "Pip Squeak")],
  threadHolder: null,
  routedTo: () => false,
  isWorkLike: () => false,
  ...over,
});

const nobody = { to: null, why: "none" };

describe("routeRoomPost", () => {
  it("a person's reply to a plan card goes to the card's holder", async () => {
    const r = await routeRoomPost(post({ replyTo: "card1", text: "looks good" }), ctx({ threadHolder: "pixel" }));
    expect(r).toEqual({ to: "pixel", why: "thread" });
  });

  it("a reply to a card with no holder falls through to the other rules", async () => {
    const r = await routeRoomPost(post({ replyTo: "card1", text: "@Pixel look" }), ctx());
    expect(r).toEqual({ to: "pixel", why: "mention" });
  });

  it("thread beats mention", async () => {
    const r = await routeRoomPost(post({ replyTo: "c", text: "@Pip look" }), ctx({ threadHolder: "pixel" }));
    expect(r).toEqual({ to: "pixel", why: "thread" });
  });

  it("the longest name wins", async () => {
    expect(await routeRoomPost(post({ text: "@Pip Squeak look" }), ctx())).toEqual({
      to: "pip-squeak",
      why: "mention",
    });
  });

  it("a Duck never mentions its own chat", async () => {
    const r = await routeRoomPost(post({ authorKind: "agent", sessionId: "s-pixel", text: "@Pixel hi" }), ctx());
    expect(r).toEqual(nobody);
  });

  it("anyone's mention gives a closed Duck work and reopens it; Squeak's own lines never do", async () => {
    const closed = ctx({ ducks: [duck("pixel", "Pixel", { state: "closed" })] });
    expect(await routeRoomPost(post({ text: "@Pixel back?" }), closed)).toEqual({
      to: "pixel",
      why: "mention",
      reopen: true,
    });
    expect(await routeRoomPost(post({ authorKind: "agent", text: "@Pixel back?" }), closed)).toEqual({
      to: "pixel",
      why: "mention",
      reopen: true,
    });
    expect(await routeRoomPost(post({ authorKind: "squeak", text: "@Pixel back?" }), closed)).toEqual(nobody);
  });

  it("work-like text goes to the decider through the injected check", async () => {
    const asked: string[] = [];
    const c = ctx({
      isWorkLike: async (t) => {
        asked.push(t);
        return true;
      },
    });
    expect(await routeRoomPost(post({ text: "fix the timer drift" }), c)).toEqual({ to: "decider", why: "work" });
    expect(asked).toEqual(["fix the timer drift"]);
  });

  it("only a person's Room message can be work", async () => {
    const yes = ctx({ isWorkLike: () => true });
    const text = "fix the timer drift";
    expect(await routeRoomPost(post({ authorKind: "agent", text }), yes)).toEqual(nobody);
    expect(await routeRoomPost(post({ level: "agents", text }), yes)).toEqual(nobody);
    expect(await routeRoomPost(post({ kind: "plan", text }), yes)).toEqual(nobody);
  });
});

describe("routeWakes: everything a post delivers", () => {
  it("a thread comment and a mention of another Duck both deliver; the holder is not nudged twice", () => {
    const c = ctx({ threadHolder: "s-pixel" });
    expect(routeWakes(post({ replyTo: "c", text: "@Pixel and @Pip see this" }), c)).toEqual([
      { to: "s-pixel", why: "thread" },
      { to: "pip", why: "mention" },
    ]);
  });
});

describe("Conversation wake cap (16.6)", () => {
  it("allows 8 Duck-to-Duck wakes, says so once, and a person's post resets it", () => {
    const said: string[] = [];
    const conv = new Conversation((_p, text) => said.push(text));
    const c = ctx();
    const agent = post({ authorKind: "agent", sessionId: "s-other", text: "@Pixel hi" });
    const woken = Array.from({ length: 10 }, () => conv.wakes("p", agent, c).length);
    expect(woken).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 0, 0]);
    expect(said).toHaveLength(1);
    conv.personPosted("p");
    expect(conv.wakes("p", agent, c)).toHaveLength(1);
    // a person's mention never counts
    for (let i = 0; i < 20; i++) expect(conv.wakes("p", post({ text: "@Pixel hi" }), c)).toHaveLength(1);
  });
});

type Link = { postId: string };

describe("Room posts through the Conversation (21.1b)", () => {
  // Written before Task threads: a link is just the post, so threads are pinned off here (21.2 is in conversation-threads.test.ts).
  beforeEach(() => void vi.stubEnv("SQUEAK_ROOM_POST_THREADS", "off"));
  afterEach(() => vi.unstubAllEnvs());
  function rig(call: () => Promise<string>) {
    const store = new NativeStore(":memory:");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "conv-"));
    const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
    const delivered: Array<{ id: string; text: string; fromRoom?: Link }> = [];
    const sent: Array<{ id: string; text: string; fromRoom?: Link }> = [];
    const room = new Room({
      store,
      ownerName: () => "Sam",
      members: () => 1,
      deliver: async (id, text, o) =>
        void delivered.push({ id, text, ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}) }),
    });
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Pixel" });
    const d = store.createDuck({ projectId: project.id, name: "Pixel" });
    store.attachSessionToDuck(d.id, s.id);
    const started: Array<{ fromRoom?: Link }> = [];
    const tasks = new RoomTasks({
      store,
      room,
      settings: () => ({ askBeforeStarting: false, maxWorkingDucks: 4 }),
      start: async (spec) => {
        started.push({ ...(spec.fromRoom ? { fromRoom: spec.fromRoom } : {}) });
        return store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "n" });
      },
      send: async (id, text, o) => void sent.push({ id, text, ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}) }),
      newThread: async () => {
        throw new Error("unused");
      },
      call,
    });
    tasks.attach(room as never);
    return { room, tasks, store, started, delivered, sent, pid: project.id, session: s };
  }

  it("a mention with a work-like phrase is exactly one delivery and no Task-suggest call", async () => {
    let asked = 0;
    const r = rig(async () => {
      asked += 1;
      return '{"task":true,"title":"Fix timer drift","text":"fix the drift in the timer","carries":[1]}';
    });
    r.room.personPost(r.pid, "@Pixel the timer drifts a lot, could you look into it when free?");
    await r.tasks.idle();
    expect(asked).toBe(0);
    expect(r.delivered.map((x) => x.id)).toEqual([r.session.id]);
    expect(r.sent).toHaveLength(0);
    expect(r.tasks.list(r.pid)).toHaveLength(0);
  });

  it("a verb-first mention is a Task hand-off whose first turn names the post", async () => {
    const r = rig(async () => '{"task":false,"title":"","text":"","carries":[]}');
    const row = r.room.personPost(r.pid, "@Pixel check the clock");
    await r.tasks.idle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.delivered).toHaveLength(0);
    expect(r.sent).toHaveLength(1);
    expect(r.sent[0]!.id).toBe(r.session.id);
    expect(r.sent[0]!.fromRoom).toEqual({ postId: row.id });
  });

  it("a verb-first mention of a Duck with no live chat starts a fresh chat whose spec names the post", async () => {
    const r = rig(async () => '{"task":false,"title":"","text":"","carries":[]}');
    r.store.setArchivedAt(r.session.id, new Date().toISOString());
    const row = r.room.personPost(r.pid, "@Pixel check the clock");
    await r.tasks.idle();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(r.sent).toHaveLength(0);
    expect(r.started).toHaveLength(1);
    expect(r.started[0]!.fromRoom).toEqual({ postId: row.id });
  });
});

describe("thread replies (21.2)", () => {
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

  const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

  async function threadRig() {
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
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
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
    const task = async (holder: { duck: { id: string } }) => {
      const card = room.personPost(project.id, "fix the clock drift in the timer");
      const t = tasks.fromMessage(project.id, card.id);
      await tasks.act(project.id, t.id, { action: "go", duckId: holder.duck.id });
      return { card, t };
    };
    return { store, host, room, tasks, project, pixel, pip, sentTo, task, runners };
  }

  const reply = (r: Awaited<ReturnType<typeof threadRig>>, cardId: string, text: string) =>
    r.room.personPost(r.project.id, text, "room", undefined, cardId);

  it("reaches the Duck holding the Task, prefixed with who wrote it", async () => {
    const r = await threadRig();
    const { card } = await r.task(r.pixel);
    await tick(10);
    r.runners.get(r.pixel.s.id)!.hooks.onTurnEnd("idle");
    await tick(10);
    reply(r, card.id, "please use the shared clock");
    await tick(20);
    expect(r.sentTo(r.pixel).at(-1)).toBe(inThreadLine("Sam", "please use the shared clock"));
    expect(r.sentTo(r.pip).filter((t) => t.includes("shared clock"))).toHaveLength(0);
  });

  it("goes to the new holder after a hand-off", async () => {
    const r = await threadRig();
    const { card, t } = await r.task(r.pixel);
    await tick(10);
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
    const r = await threadRig();
    const card = r.room.personPost(r.project.id, "fix the clock drift in the timer");
    r.tasks.fromMessage(r.project.id, card.id);
    reply(r, card.id, "can someone look at this please soon");
    await tick(20);
    expect(r.sentTo(r.pixel).some((x) => x.includes("someone look"))).toBe(false);
    expect(r.sentTo(r.pip).some((x) => x.includes("someone look"))).toBe(false);
    expect(r.store.roomTaskRows(r.project.id)).toHaveLength(1);
  });
});
