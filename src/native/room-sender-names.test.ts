import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { withSender } from "./thread-context.js";
import { authorKindOf, type Runner, type RunnerHooks, type SessionRow } from "./types.js";

import { NEUTRAL_DUCK_NAME, Room } from "./room.js";
import { roomMoments } from "./room-moments.js";
import { RoomTasks } from "./room-tasks.js";
import { RoomView } from "./room-view.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "senders-"));
  const project = store.createProject({ name: "Shop", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam" });
  const chat = (title: string) =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  return { store, room, project, chat };
}

describe("room sender names", () => {
  it("a row with no stored name reads as the Duck's name when the feed is served", () => {
    const { store, room, project, chat } = rig();
    const s = chat("Rebuild and Improve Website Content");
    store.updateDuck(store.duckForSession(s.id, project.id)!.id, { name: "Quill" });
    // A row with no stored name is resolved from the Duck.
    store.addRoomPost({
      id: "old1",
      projectId: project.id,
      authorKind: "agent",
      authorId: s.id,
      authorName: "",
      sessionId: s.id,
      kind: "done",
      level: "room",
      text: "finished",
      at: 1,
    } as never);
    const [post] = room.toPosts(project.id, store.roomPosts(project.id, { limit: 10 }));
    expect(post!.author.name).toBe("Quill");
  });

  it("a post keeps the name its Duck wore when it posted, after a rename", () => {
    const { store, room, project, chat } = rig();
    const s = chat("Friendly Greeting");
    const duck = store.duckForSession(s.id, project.id)!;
    store.updateDuck(duck.id, { name: "Dot" });
    const row = room.agentPost(s, { kind: "message", text: "hello" });
    store.updateDuck(duck.id, { name: "Tara" });
    const [post] = room.toPosts(project.id, [row!]);
    expect(post!.author.name).toBe("Dot");
  });

  it("with no Duck identity the sender is a neutral 'A Duck', never the chat title", () => {
    const { store, room, project, chat } = rig();
    const s = chat("Pending Changes Request");
    rawDbForTests(store).prepare("DELETE FROM duck_sessions WHERE session_id=?").run(s.id);
    const row = room.agentPost(s, { kind: "message", text: "hello" });
    const [post] = room.toPosts(project.id, [row!]);
    expect(post!.author.name).toBe(NEUTRAL_DUCK_NAME);
    expect(post!.author.name).not.toBe("Pending Changes Request");
    expect(store.getSession(s.id)).toBeTruthy();
  });

  it("a receiving Duck without identity is not named by its chat title either", () => {
    const { store, room, project, chat } = rig();
    const from = chat("Sender chat");
    const to = chat("Pending Changes Request");
    rawDbForTests(store).prepare("DELETE FROM duck_sessions WHERE session_id=?").run(to.id);
    const row = room.agentPost(from, { kind: "handoff", text: "take this", toSessionId: to.id } as never);
    const [post] = room.toPosts(project.id, [row!]);
    expect(post!.toName).toBe(NEUTRAL_DUCK_NAME);
  });

  it("moments name the Duck, not the chat", () => {
    const { store, room, project, chat } = rig();
    const s = chat("Rebuild and Improve Website Content");
    store.updateDuck(store.duckForSession(s.id, project.id)!.id, { name: "Quill 2" });
    room.post({
      projectId: project.id,
      author: { kind: "person", id: "ava", name: "Ava" },
      kind: "message",
      level: "room",
      text: "hello",
    });
    room.agentPost(s, { kind: "message", text: "@Ava Which database?" });
    const tasks = new RoomTasks({
      store,
      room,
      settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
      send: async () => undefined,
      newThread: async () => ({}) as SessionRow,
      call: async () => '{"task":false,"title":"","text":"","carries":[]}',
      enabled: () => false,
    });
    const view = new RoomView({ store, room, tasks });
    const m = roomMoments({ store, room, projectId: project.id, pondName: "Shop", since: 0, view });
    // A Duck name never shows a digit.
    expect(m.asks[0]!.duck).toBe("Quill");
  });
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

async function hosted(ownerName: string | null = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "authors-"));
  const store = new NativeStore(":memory:");
  const runners: FakeRunner[] = [];
  const host = new SessionHost({
    store,
    ownerName: () => ownerName,
    runnerFactory: (_s: SessionRow, hooks) => {
      const r = new FakeRunner(hooks);
      runners.push(r);
      return r;
    },
  });
  const project = store.createProject({ name: "Shop", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({
    store,
    ownerName: () => "Sam",
    members: () => 1,
    deliver: async (id, text, o) =>
      void (await host.send(id, text, {
        origin: { kind: "outside" },
        room: true,
        ...(o?.fromRoom ? { fromRoom: o.fromRoom } : {}),
        ...(o?.author ? { author: o.author } : {}),
      })),
  });
  const k = await host.create({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", text: "start" });
  store.updateDuck(store.duckForSession(k.id, project.id)!.id, { name: "Pixel" });
  runners[0]!.hooks.onTurnEnd("idle");
  await new Promise((r) => setTimeout(r, 10));
  return { store, host, room, project, runners, k };
}

describe("chat items carry their author (21.8)", () => {
  it("Asha's @mention is stored in the Duck's chat as Asha's, and the agent is told it is from her", async () => {
    const { store, room, project, runners, k } = await hosted();
    room.post({
      projectId: project.id,
      author: { kind: "person", id: "m1", name: "Asha" },
      kind: "message",
      text: "@Pixel what is the plan?",
    });
    await new Promise((r) => setTimeout(r, 20));
    const stored = store.messagesAfter(k.id, 0).find((m) => JSON.stringify(m.payload).includes("what is the plan?"))!;
    expect(stored.author).toEqual({ kind: "person", id: "m1", name: "Asha" });
    // she has now written in the chat, so it is a shared one: the agent's text names her (withSender)
    expect(runners[0]!.sent.at(-1)).toBe(
      "[from Asha · teammate]\n[Room] Asha mentioned you:\n@Pixel what is the plan?",
    );
  });

  it("the owner's own post carries no author (it reads as the owner); a Duck's mention is the Duck's", async () => {
    const { store, room, project, k } = await hosted();
    room.post({
      projectId: project.id,
      author: { kind: "person", id: "owner", name: "Sam" },
      kind: "message",
      text: "@Pixel hi",
    });
    await new Promise((r) => setTimeout(r, 20));
    const mine = store.messagesAfter(k.id, 0).find((m) => JSON.stringify(m.payload).includes("@Pixel hi"))!;
    expect(mine.author).toBeUndefined();
    expect(authorKindOf(mine)).toBe("owner");
  });

  it("an approval resolved by Sibhi records him as the approver; with none given it is the owner", async () => {
    const { store, host, runners, k } = await hosted("Sibhi");
    const answer = runners[0]!.hooks.onRequest("tool", { toolName: "Bash" });
    const [open] = store.openRequests(k.id);
    host.respond(open!.id, { decision: "allow", approver: { kind: "person", id: "m2", name: "Sibhi" } });
    await answer;
    expect(store.getRequest(open!.id)!.resolution!.approver).toEqual({ kind: "person", id: "m2", name: "Sibhi" });
    const second = runners[0]!.hooks.onRequest("tool", { toolName: "Bash" });
    const [next] = store.openRequests(k.id);
    host.respond(next!.id, { decision: "deny" });
    await second;
    expect(store.getRequest(next!.id)!.resolution!.approver).toEqual({ kind: "owner", id: "owner", name: "Sibhi" });
  });

  it("withSender still prefixes a teammate's text in a shared chat, and leaves a Duck's or the Room's alone", () => {
    const o = { shared: true, ownerName: "Sam" };
    expect(withSender("hi", { id: "m1", name: "Asha", kind: "person" }, o)).toBe("[from Asha · teammate]\nhi");
    expect(withSender("hi", { id: "d", name: "Pixel", kind: "duck" }, o)).toBe("hi");
    expect(withSender("hi", { id: "squeak", name: "Squeak", kind: "room" }, o)).toBe("hi");
  });
});
