/* eslint-disable @typescript-eslint/no-explicit-any -- host events and timeline rows are built loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { HandoverNote } from "./handover-note.js";
import { Room } from "./room.js";
import { check } from "./room-voice.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import { rawDbForTests } from "./store-test-support.js";

const isoAgo = (minAgo: number): string => new Date(Date.now() - minAgo * 60_000).toISOString();
const ENV = ["SQUEAK_HANDOVER_NOTE", "SQUEAK_ROOM_POST_THREADS"] as const;
const saved: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const k of ENV) saved[k] = process.env[k];
  process.env.SQUEAK_HANDOVER_NOTE = "on";
  process.env.SQUEAK_ROOM_POST_THREADS = "on";
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function rig(opts: { thread?: boolean } = {}) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "handover-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sibhi", members: () => 2 });
  const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Pixel" });
  room.setDuck(s.id, { name: "Pixel" });
  const card = room.post({
    projectId: project.id,
    author: { kind: "person", id: "me", name: "Sibhi" },
    kind: "message",
    text: "Fix the login page",
  });
  const log = new TimelineLog(rawDbForTests(store));
  const turn = (reply: string) => {
    log.append(s.id, { type: "turn.started", turnId: "t1", promptMessageId: "m", text: "go", at: isoAgo(5) } as any);
    log.append(s.id, { type: "reply.done", turnId: "t1", messageId: "r1", text: reply, at: isoAgo(1) });
    log.append(s.id, { type: "turn.ended", turnId: "t1", outcome: "done", at: isoAgo(0) } as any);
  };
  const note = new HandoverNote({
    store,
    room,
    threadOf: () => (opts.thread === false ? null : card.id),
  });
  const listeners: Array<(e: { sessionId: string }) => void> = [];
  note.attach({ on: (_n: string, l: any) => void listeners.push(l), off: () => undefined } as any);
  const announce = () => listeners.forEach((l) => l({ sessionId: s.id }));
  const thread = () => store.roomPosts(project.id, { limit: 50 }).filter((p) => p.threadOf === card.id);
  const agentPosts = () => store.roomPosts(project.id, { limit: 50 }).filter((p) => p.authorKind === "agent");
  return { store, room, s, card, turn, note, announce, thread, agentPosts };
}

describe("HandoverNote (21.16)", () => {
  it("flag on: a Duck about to compact posts exactly one note in the Task thread", () => {
    const r = rig();
    r.turn("We chose the green button for the login page. Next I will check how it looks on a phone.");
    r.store.createRequest(r.s.id, "question", {
      input: { questions: [{ question: "Should the button say Sign in or Log in?", options: [] }] },
    });
    r.announce();
    r.announce();
    const posts = r.thread();
    expect(posts).toHaveLength(1);
    const p = posts[0]!;
    expect(p).toMatchObject({ authorKind: "agent", sessionId: r.s.id, kind: "message" });
    expect(p.text).toContain("green button");
    expect(p.text).toContain("Sign in or Log in");
    expect(check(p.text).ok).toBe(true);
  });

  it("flag off: nothing is posted", () => {
    process.env.SQUEAK_HANDOVER_NOTE = "off";
    const r = rig();
    r.turn("We chose the green button for the login page.");
    r.announce();
    expect(r.agentPosts()).toEqual([]);
  });

  it("no Task thread, or threads off: nothing is posted, and never a main Room line", () => {
    const none = rig({ thread: false });
    none.turn("We chose the green button for the login page.");
    none.announce();
    expect(none.agentPosts()).toEqual([]);
    process.env.SQUEAK_ROOM_POST_THREADS = "off";
    const off = rig();
    off.turn("We chose the green button for the login page.");
    off.announce();
    expect(off.agentPosts()).toEqual([]);
  });

  it("a hand-off writes the note too (reason: handoff)", () => {
    const r = rig();
    r.turn("We chose the green button for the login page.");
    expect(r.note.write(r.s.id, "handoff")?.text).toMatch(/pass/i);
    expect(r.thread()).toHaveLength(1);
  });

  it("detail that reads like code is dropped so the note still passes RoomVoice", () => {
    const r = rig();
    r.turn("Changed src/ui/LoginPage.tsx and fixed commit 831a4d9.");
    r.store.createRequest(r.s.id, "question", {
      input: { questions: [{ question: "Is the green button fine for everyone?", options: [] }] },
    });
    r.announce();
    const [p] = r.thread();
    expect(p!.text).toContain("green button");
    expect(p!.text).not.toContain("LoginPage.tsx");
    expect(check(p!.text).ok).toBe(true);
  });

  it("nothing to say, nothing posted", () => {
    const r = rig();
    r.announce();
    expect(r.thread()).toEqual([]);
  });
});
