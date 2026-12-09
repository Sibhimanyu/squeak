import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { type Runner, type RunnerHooks, type SessionRow } from "./types.js";

import { Room } from "./room.js";
import { NativeStore } from "./store.js";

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
});
