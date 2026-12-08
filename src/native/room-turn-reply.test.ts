import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import { FINISH_ID_PREFIX, type FinishWriterPort } from "./room-finish.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";

/**
 * What a person writes in the Room reaches the Duck as a Room turn and is answered there: the owner picked "To Pickle" and
 * typed a question; it appeared only in Pickle's own chat (no Room post, no mention) and nothing came back to the Room.
 */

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

const open: (() => Promise<void>)[] = [];
afterEach(async () => {
  while (open.length) await open.pop()!();
});
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

async function rig(
  writer: FinishWriterPort = { write: async () => "I am not finished. Two fixes remain." },
  askBeforeStarting = true,
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-turn-reply-"));
  const runners: FakeRunner[] = [];
  const graphHost = () => host;
  const tokenPath = path.join(dir, "hook-token");
  const {
    store,
    host,
    room,
    tasks,
    server: srv,
  } = composeForTest({
    dir,
    tokenPath,
    workspaces: { squeakRoot: path.join(dir, "ws") },
    host: {
      runnerFactory: (_s: SessionRow, hooks) => {
        const r = new FakeRunner(hooks);
        runners.push(r);
        return r;
      },
    },
    room: {
      ownerName: () => "Sam",
      members: () => 1,
      // A message to a working Duck waits in its queue (the graph's own delivery steers it instead).
      deliver: async (id, text, o) =>
        void (await graphHost().send(id, text, {
          origin: o?.fromRoom ? { kind: "mention", postId: o.fromRoom.postId } : { kind: "outside" },
          room: true,
          ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
        })),
    },
    tasks: {
      newThread: async () => {
        throw new Error("unused");
      },
      settings: () => ({ askBeforeStarting, maxWorkingDucks: 4 }),
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
      finishWriters: [writer],
    },
  });
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  tasks.attach(host);
  const port = await srv.start();
  open.push(async () => {
    await srv.stop();
    await host.stop();
  });
  const token = fs.readFileSync(tokenPath, "utf8").trim();
  const call = (method: string, url: string, body?: unknown) =>
    fetch(`http://127.0.0.1:${port}${url}`, {
      method,
      headers: { "x-squeak-token": token, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const k = await host.create({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", text: "start" });
  const duck = store.duckForSession(k.id, project.id)!;
  store.updateDuck(duck.id, { name: "Pickle" });
  // the first turn ends: the Duck is idle and ready for the person
  runners[0]!.hooks.onTurnEnd("idle");
  await tick(10);
  const answer = async (text: string, own?: () => void) => {
    runners[0]!.hooks.onMessage("agent", "assistant", {
      type: "assistant",
      message: { id: `m${Math.random()}`, content: [{ type: "text", text }] },
    });
    own?.();
    runners[0]!.hooks.onTurnEnd("idle");
    await tick(20);
    await tasks.idle();
  };
  const turns = () =>
    host
      .timelinePage(k.id, { since: 0 })
      .events.filter((e) => e.type === "turn.started")
      .map((e) => ({ text: (e as { text: string }).text, room: (e as { room?: true }).room }));
  const roomPosts = () => store.roomPosts(project.id, { limit: 50 });
  return { store, host, runners, room, tasks, project, k, duck, call, answer, turns, roomPosts };
}

describe("a message to a Duck from the Room", () => {
  it("is the person's own Room message with the mention, wakes the Duck as a Room turn, and Squeak writes no answer for it", async () => {
    const r = await rig();
    const res = await r.call("POST", `/native/projects/${r.project.id}/room`, {
      text: "@Pickle are finished with the work given to you?",
    });
    expect(res.status).toBe(201);
    await tick(10);
    // (1) in the Room, the person's own message, the mention first
    const posts = r.roomPosts().filter((p) => p.kind === "message");
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({ authorKind: "person", text: "@Pickle are finished with the work given to you?" });
    // (2) woke Pickle, and the turn is the Room's
    expect(r.runners[0]!.sent.at(-1)).toContain("@Pickle are finished with the work given to you?");
    expect(r.turns().at(-1)).toMatchObject({ room: true });
    // (3) the reply stays in the Duck's chat: Squeak writes nothing into the Room on its behalf
    await r.answer("Not finished. Two fixes remain.\n\nDetails in my chat.");
    expect(r.roomPosts().filter((p) => p.authorKind === "agent")).toHaveLength(0);
    expect(r.roomPosts().some((p) => p.id.startsWith(FINISH_ID_PREFIX))).toBe(false);
    // the Duck's own chat still holds the whole turn
    expect(JSON.stringify(r.store.messagesBefore(r.k.id, null, 50))).toContain("Details in my chat.");
  });

  it("the same holds for an @mention typed in Room - everyone", async () => {
    const r = await rig();
    await r.call("POST", `/native/projects/${r.project.id}/room`, { text: "hello team, @Pickle what is left?" });
    await tick(10);
    expect(r.turns().at(-1)).toMatchObject({ room: true });
    await r.answer("One fix left.");
    expect(r.roomPosts().filter((p) => p.id.startsWith(FINISH_ID_PREFIX))).toHaveLength(0);
    expect(r.roomPosts().filter((p) => p.authorKind === "agent")).toHaveLength(0);
  });

  it("writes nothing more when the Duck posted to the Room itself during the turn", async () => {
    const asked: string[] = [];
    const r = await rig({ write: async () => (asked.push("w"), "Squeak wrote this.") });
    await r.call("POST", `/native/projects/${r.project.id}/room`, { text: "@Pickle are you done?" });
    await tick(10);
    const askedBefore = asked.length;
    await r.answer("Done.", () => {
      r.store.addRoomPost({
        projectId: r.project.id,
        authorKind: "agent",
        authorId: r.duck.id,
        authorName: "Pickle",
        sessionId: r.k.id,
        kind: "message",
        level: "room",
        text: "Yes, all finished.",
        toSessionId: null,
        at: Date.now(),
      } as never);
    });
    // a mention's reply is no Task outcome: the writer is not asked for it
    expect(asked.length).toBe(askedBefore);
    expect(r.roomPosts().filter((p) => p.id.startsWith(FINISH_ID_PREFIX))).toHaveLength(0);
    expect(r.roomPosts().filter((p) => p.authorKind === "agent" && p.kind === "message")).toHaveLength(1);
  });
});

describe("an @mention that asks for work", () => {
  it("is a Task and Squeak writes no Room answer for it", async () => {
    const r = await rig(undefined, false);
    await r.call("POST", `/native/projects/${r.project.id}/room`, { text: "@Pickle fix the spacing in the bar" });
    await tick(30);
    expect(r.turns().at(-1)).toMatchObject({ room: true });
    await r.answer("Spacing fixed.");
    expect(r.roomPosts().some((p) => p.id.startsWith(FINISH_ID_PREFIX))).toBe(false);
    expect(r.roomPosts().filter((p) => p.authorKind === "agent")).toHaveLength(0);
  });
});

// With `roomCards` on, work typed in a Duck's chat gets a card (room-outside.test.ts); these cases are the switch off.
describe("a message typed in the Duck's own chat (roomCards off)", () => {
  beforeEach(() => void (process.env.SQUEAK_ROOM_CARDS = "off"));
  afterEach(() => void delete process.env.SQUEAK_ROOM_CARDS);
  it("stays private: no Room post, no Room turn, nothing posted back", async () => {
    const r = await rig();
    const res = await r.call("POST", `/native/sessions/${r.k.id}/messages`, { text: "are you finished?" });
    expect(res.status).toBe(200);
    await tick(10);
    expect(r.turns().at(-1)).toEqual({ text: "are you finished?", room: undefined });
    await r.answer("Not yet.");
    expect(r.roomPosts().filter((p) => p.kind === "message")).toHaveLength(0);
  });

  it("never makes a Task, even when it reads like a request for one", async () => {
    const r = await rig(undefined, false);
    await r.call("POST", `/native/sessions/${r.k.id}/messages`, {
      text: "please make a task to fix the spacing in the bar",
    });
    await tick(10);
    await r.answer("On it.");
    expect(r.tasks.list(r.project.id)).toHaveLength(0);
    expect(r.roomPosts().filter((p) => p.kind === "message")).toHaveLength(0);
  });
});

describe("a mention carries a fromRoom link into the Duck's chat (16.1b)", () => {
  const started = (r: Awaited<ReturnType<typeof rig>>) =>
    r.host.timelinePage(r.k.id, { since: 0 }).events.filter((e) => e.type === "turn.started");

  it("delivers one message whose turn.started names the post, and no Squeak-written reply is posted", async () => {
    const r = await rig();
    const res = await r.call("POST", `/native/projects/${r.project.id}/room`, {
      text: "@Pickle what does the clock say?",
    });
    expect(res.status).toBe(201);
    await tick(10);
    const post = r.roomPosts().find((p) => p.kind === "message")!;
    expect(r.runners[0]!.sent.filter((t) => t.includes("what does the clock say?"))).toHaveLength(1);
    const linked = started(r).filter((e) => (e as { fromRoom?: unknown }).fromRoom);
    expect(linked).toHaveLength(1);
    expect((linked[0] as { fromRoom?: { postId: string } }).fromRoom).toEqual({ postId: post.id });
    // the same link is on the chat item the route serves
    const served = (await (await r.call("GET", `/native/sessions/${r.k.id}/timeline?since=0`)).json()) as {
      events: { type: string; fromRoom?: { postId: string } }[];
    };
    expect(served.events.find((e) => e.type === "turn.started" && e.fromRoom)?.fromRoom).toEqual({ postId: post.id });
    await r.answer("It is noon.");
    expect(r.roomPosts().some((p) => p.id.startsWith(FINISH_ID_PREFIX))).toBe(false);
  });

  it("a mention that waits in the queue keeps its link when the turn starts", async () => {
    const r = await rig();
    r.runners[0]!.hooks.onStatus("working");
    r.room.post({
      projectId: r.project.id,
      author: { kind: "person", name: "Sam" },
      kind: "message",
      text: "@Pickle what does the clock say?",
    });
    await tick(10);
    r.runners[0]!.hooks.onTurnEnd("idle");
    await tick(30);
    const post = r.roomPosts().find((p) => p.kind === "message")!;
    const linked = started(r).filter((e) => (e as { fromRoom?: unknown }).fromRoom);
    expect(linked.map((e) => (e as { fromRoom: { postId: string } }).fromRoom.postId)).toEqual([post.id]);
  });
});
