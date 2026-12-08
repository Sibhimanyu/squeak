import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { Room } from "./room.js";
import { RoomTasks } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { TimelineLog } from "./timeline-log.js";
import type { SessionRow } from "./types.js";
import { rawDbForTests } from "./store-test-support.js";

/**
 * The wake rule, one test per path. A Duck wakes only on (1) an @mention, (2) the decider's pick, (3) a change to its own
 * Task (a comment on its plan card counts). Nothing else: a person's post with no mention wakes nobody.
 * `deliver` is the Room's wake channel (@mention and plan-card comment); a Task reaches its Duck through `send`/`start`.
 */

function rig(opts: { askBeforeStarting?: boolean; call?: () => Promise<string> } = {}) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wake-rule-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const delivered: Array<{ id: string; text: string }> = [];
  const sent: string[] = [];
  const room = new Room({
    store,
    ownerName: () => "Sam",
    members: () => 1,
    deliver: async (id, text) => void delivered.push({ id, text }),
  });
  const chat = (title: string): SessionRow =>
    store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
  const duck = (name: string) => {
    const s = chat(name);
    const d = store.createDuck({ projectId: project.id, name });
    store.attachSessionToDuck(d.id, s.id);
    return { s, d: store.duckRow(d.id)! };
  };
  const tasks = new RoomTasks({
    store,
    room,
    settings: () => ({ askBeforeStarting: opts.askBeforeStarting ?? true, maxWorkingDucks: 4 }),
    send: async (id) => void sent.push(id),
    newThread: async (_p, _t, title) => {
      const s = chat(title);
      sent.push(s.id);
      return s;
    },
    call: opts.call ?? (async () => '{"task":false,"title":"","text":"","carries":[]}'),
  });
  tasks.attach(room as never);
  return { store, project, room, tasks, duck, delivered, sent, pid: project.id };
}

describe("the wake rule", () => {
  it("an @mention wakes the Duck it names, and only that one", () => {
    const r = rig();
    r.duck("Pip");
    const sage = r.duck("Sage");
    r.room.personPost(r.pid, "@Sage can you look at the build?");
    expect(r.delivered.map((d) => d.id)).toEqual([sage.s.id]);
  });

  it("a person's post with no mention wakes nobody (deliver is never called, no Duck is sent anything)", async () => {
    const r = rig();
    r.duck("Pip");
    r.duck("Sage");
    r.room.personPost(r.pid, "morning everyone, anyone seen the build?");
    r.room.personPost(r.pid, "thanks all, that looks right");
    await r.tasks.idle();
    expect(r.delivered).toHaveLength(0);
    expect(r.sent).toHaveLength(0);
  });

  it("the decider's pick starts that Duck's Task, and wakes nobody through the Room", async () => {
    const r = rig({
      askBeforeStarting: false,
      call: async () =>
        '{"task":true,"title":"Layout spacing","text":"make the layout builder spacing consistent","carries":[1]}',
    });
    const layout = r.duck("Layout builder");
    r.duck("Other");
    const log = new TimelineLog(rawDbForTests(r.store));
    const iso = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    log.append(layout.s.id, {
      type: "turn.started",
      turnId: "t1",
      promptMessageId: "m",
      text: "refactor the layout builder grid",
      at: iso(30),
    } as never);
    log.append(layout.s.id, {
      type: "reply.done",
      turnId: "t1",
      messageId: "r1",
      text: "Grid refactored.",
      at: iso(10),
    });
    log.append(layout.s.id, { type: "turn.ended", turnId: "t1", outcome: "done", at: iso(10) } as never);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    const post = r.room.personPost(r.pid, "the layout builder spacing needs to be consistent, can someone do it");
    await vi.advanceTimersByTimeAsync(25_000);
    await r.tasks.idle();
    vi.useRealTimers();
    const task = r.tasks.list(r.pid).find((t) => t.messageId === post.id)!;
    await r.tasks.routed(task.id);
    await r.tasks.idle();
    const routed = r.tasks.get(task.id)!.task;
    expect(routed.routing).toMatchObject({ by: "decider" });
    expect(r.delivered).toHaveLength(0);
    expect(r.sent.length).toBeLessThanOrEqual(1);
  });

  it("a comment on a Duck's own plan card wakes that Duck, and not the others", () => {
    const r = rig();
    const pip = r.duck("Pip");
    r.duck("Sage");
    const card = r.room.agentPost(pip.s, { kind: "plan", text: "Plan: fix the bar", detail: "Steps" })!;
    r.room.personPost(r.pid, "please keep the old header", "room", undefined, card.id);
    expect(r.delivered.map((d) => d.id)).toEqual([pip.s.id]);
    expect(r.delivered[0]!.text).toContain("commented on your plan");
  });

  it("only a person's comment wakes a card's Duck; a Squeak line naming a Duck wakes nobody", () => {
    const r = rig();
    const pip = r.duck("Pip");
    const sage = r.duck("Sage");
    const card = r.room.agentPost(pip.s, { kind: "plan", text: "Plan: fix the bar", detail: "Steps" })!;
    expect(() =>
      r.room.post({
        projectId: r.pid,
        author: { kind: "agent", id: sage.s.id, name: "Sage" },
        sessionId: sage.s.id,
        kind: "message",
        replyTo: card.id,
        text: "looks fine",
      }),
    ).toThrow(/person/);
    r.room.post({
      projectId: r.pid,
      author: { kind: "squeak", name: "Pip" },
      sessionId: pip.s.id,
      kind: "message",
      level: "room",
      text: "Pip joined, with @Sage",
    });
    expect(r.delivered).toHaveLength(0);
  });

  describe("the wake cap (16.6)", () => {
    const PAUSED = "Ducks paused, waiting for a person";
    const pauseLines = (r: ReturnType<typeof rig>) =>
      r.store.roomPosts(r.pid, { limit: 500 }).filter((p) => p.text === PAUSED && p.authorKind === "squeak");

    it("the 9th Duck-to-Duck wake is not delivered and posts the pause line once; a person's post resets it", () => {
      const r = rig();
      const pip = r.duck("Pip");
      const sage = r.duck("Sage");
      const say = (n: number) =>
        r.room.agentPost(pip.s, { kind: "message", text: `@Sage ping ${n}`, toSessionId: sage.s.id });
      for (let i = 1; i <= 8; i++) say(i);
      expect(r.delivered).toHaveLength(8);
      say(9);
      say(10);
      expect(r.delivered).toHaveLength(8);
      expect(pauseLines(r)).toHaveLength(1);
      r.room.personPost(r.pid, "carry on");
      say(11);
      expect(r.delivered).toHaveLength(9);
      expect(pauseLines(r)).toHaveLength(1);
    });

    it("a person's mentions never count", () => {
      const r = rig();
      r.duck("Pip");
      r.duck("Sage");
      for (let i = 0; i < 12; i++) r.room.personPost(r.pid, `@Sage look ${i}`);
      expect(r.delivered).toHaveLength(12);
      expect(pauseLines(r)).toHaveLength(0);
    });

    it("hand-offs count as wakes: the 9th is refused", () => {
      const r = rig();
      const pip = r.duck("Pip");
      const sage = r.duck("Sage");
      const hand = (n: number) =>
        r.room.agentPost(pip.s, { kind: "message", text: `@Sage task ${n}`, toSessionId: sage.s.id, noWake: true });
      for (let i = 1; i <= 8; i++) hand(i);
      expect(() => hand(9)).toThrow(/paused/);
      expect(pauseLines(r)).toHaveLength(1);
    });
  });
});
