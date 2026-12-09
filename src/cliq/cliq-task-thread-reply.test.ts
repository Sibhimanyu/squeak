// A person's reply inside the Cliq thread under a Task's "On it:" line reaches the Duck holding that Task as a thread
// turn (the Room's task-thread route), never the decider, and never makes a new Task or Suggestion.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MirrorStore } from "../mirror/mirror-store.js";
import type { MirrorAdapter, MirrorMessage } from "../mirror/mirror-types.js";
import type { WorkCard } from "../native/room-work-card.js";
import { inThreadLine } from "../native/conversation.js";
import { SessionHost } from "../native/host.js";
import { Room } from "../native/room.js";
import { RoomTasks } from "../native/room-tasks.js";
import { NativeStore } from "../native/store.js";
import type { Runner, RunnerHooks, SessionRow } from "../native/types.js";
import { startCliqMirror } from "./cliq-mirror.js";
import { cliqTarget } from "./cliq-mirror-adapter.js";

const OWNER = "9001";
const WEBHOOK = "https://cliq.zoho.in/api/v2/bots/squeakbot/message?zapikey=KEY123";
const SECRET = "s".repeat(64);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const dirs: string[] = [];

afterEach(() => {
  delete process.env.SQUEAK_ROOM_POST_THREADS;
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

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

async function rig() {
  process.env.SQUEAK_ROOM_POST_THREADS = "on";
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cliq-task-thread-"));
  dirs.push(dir);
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
  const send = async (id: string, text: string, o?: { fromRoom?: { postId: string; threadId?: string } }) =>
    void (await host.send(id, text, {
      origin: { kind: "outside" },
      room: true,
      ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
    }));
  const room = new Room({ store, ownerName: () => "Sib", members: () => 1, deliver: send });
  let decided = 0;
  const tasks = new RoomTasks({
    store,
    room,
    send,
    newThread: async () => {
      throw new Error("unused");
    },
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => {
      decided++;
      return '{"task":false,"title":"","text":"","carries":[]}';
    },
  });
  tasks.attach(host);
  const s = await host.create({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", text: "start" });
  const duck = store.duckForSession(s.id, project.id)!;
  store.updateDuck(duck.id, { name: "Pixel" });
  runners.get(s.id)!.hooks.onTurnEnd("idle");
  await tick(10);
  const post = room.personPost(project.id, "fix the clock drift in the timer");
  const task = tasks.fromMessage(project.id, post.id);
  await tasks.act(project.id, task.id, { action: "go", duckId: duck.id });
  await tick(10);
  runners.get(s.id)!.hooks.onTurnEnd("idle");
  await tick(10);
  const decidedBefore = decided;

  // The mirror, with the Task's card as the Duck's "On it:" line.
  const mstore = new MirrorStore(new Database(":memory:"));
  mstore.setBinding({ pondId: project.id, platform: "cliq", target: cliqTarget("squeakpond", "CT_1"), enabled: true });
  const posts: MirrorMessage[] = [];
  let n = 0;
  const adapter: MirrorAdapter = {
    platform: "cliq",
    capabilities: { edit: true, customSender: true, threads: true },
    post: async (_t, m) => (posts.push(m), `${1000 + ++n}_1`),
    edit: async () => true,
  };
  let watcher: ((c: { kind: string; pond: string; id: string }) => void) | null = null;
  const card = {
    id: task.id,
    postId: post.id,
    title: "Fix the clock drift in the timer",
    status: "working",
    duck: { duckId: duck.id, name: "Pixel", sessionId: s.id },
  } as unknown as WorkCard;
  const running = startCliqMirror({
    env: { webhookUrl: WEBHOOK, secret: SECRET, ownerId: OWNER },
    store: mstore,
    room,
    feed: { store, turnsOf: () => [] },
    postById: (id) => store.roomPostById(id),
    adapter,
    taskCards: {
      watch: (fn: never) => {
        watcher = fn;
        return () => {};
      },
      card: (id: string) => (id === task.id ? card : null),
    } as never,
  })!;
  watcher!({ kind: "task", pond: project.id, id: task.id });
  await tick(30);
  expect(posts[0]!.text).toBe("On it: Fix the clock drift in the timer");
  const sentTo = () => runners.get(s.id)!.sent;
  const inbound = async (over: Record<string, unknown>) =>
    await running.service.receive({
      chatId: "CT_1-T-9",
      messageId: "2001_1",
      orgId: "org1",
      userId: OWNER,
      name: "Sib",
      text: "use the shared clock",
      thread: { parentChatId: "CT_1", title: "On it: Fix the clock drift in the timer" },
      ...over,
    } as never);
  const idle = async () => (runners.get(s.id)!.hooks.onTurnEnd("idle"), tick(10));
  return { idle, store, mstore, project, tasks, task, post, sentTo, inbound, decided: () => decided - decidedBefore };
}

describe("a reply in Cliq under a Task's On-it line", () => {
  it("a first message of a new thread, matched by title, reaches the holding Duck as a thread turn", async () => {
    const r = await rig();
    const before = r.sentTo().length;
    const out = await r.inbound({});
    expect(out).toMatchObject({ ok: true });
    await tick(30);
    expect(r.sentTo().slice(before)).toEqual([inThreadLine("Sib", "use the shared clock")]);
    // It sits in the Task's thread, not the main Room, and is no new Task.
    expect(r.store.roomThreadPosts(r.project.id, r.post.id).map((p) => p.text)).toContain("use the shared clock");
    expect(r.tasks.list(r.project.id)).toHaveLength(1);
    expect(r.decided()).toBe(0);
    // The thread's chat is kept; a later message of it needs no title (sent once the Duck's turn has ended).
    await r.idle();
    await r.inbound({ messageId: "2001_2", text: "and the timer too", thread: { parentChatId: "CT_1", title: "" } });
    await tick(30);
    expect(r.sentTo().at(-1)).toBe(inThreadLine("Sib", "and the timer too"));
    expect(r.tasks.list(r.project.id)).toHaveLength(1);
  });

  it("a quote of a Task update, Suggested card or ask lands in that Task's thread", async () => {
    const r = await rig();
    const cards = [`task:${r.task.id}#working`, `suggest:${r.task.id}:v1`, `ask:${r.task.id}:question-1`];
    for (const [i, postId] of cards.entries()) {
      const cardId = `3000_${i + 1}`;
      const words = `follow up on card ${i + 1}`;
      r.mstore.setMessage("cliq", r.project.id, postId, cardId, "card");
      expect(
        await r.inbound({
          chatId: "CT_1",
          thread: undefined,
          replyToId: cardId,
          messageId: `4000_${i + 1}`,
          text: words,
        }),
      ).toMatchObject({ ok: true });
      await vi.waitFor(() => expect(r.sentTo().at(-1)).toBe(inThreadLine("Sib", words)));
      await r.idle();
    }
    expect(r.store.roomThreadPosts(r.project.id, r.post.id).map((p) => p.text)).toEqual(
      expect.arrayContaining(cards.map((_, i) => `follow up on card ${i + 1}`)),
    );
    expect(r.tasks.list(r.project.id)).toHaveLength(1);
  });

  it("a thread chat already known reaches the Duck too", async () => {
    const r = await rig();
    r.mstore.setThread("cliq", r.project.id, `task:${r.task.id}`, "1001_1", "CT_1-T-9");
    const before = r.sentTo().length;
    await r.inbound({ thread: { parentChatId: "CT_1", title: "" } });
    await tick(30);
    expect(r.sentTo().slice(before)).toEqual([inThreadLine("Sib", "use the shared clock")]);
    expect(r.tasks.list(r.project.id)).toHaveLength(1);
    expect(r.decided()).toBe(0);
  });
});
