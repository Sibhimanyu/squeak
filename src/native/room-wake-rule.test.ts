import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTasks } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";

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
  });
});
