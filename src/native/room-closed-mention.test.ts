import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { Room } from "./room.js";
import { RoomTasks } from "./room-tasks.js";
import { NativeStore } from "./store.js";

/** A Closed Duck keeps its name; its chat title and session id still name it, and an @mention wakes it. */

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closed-mention-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const delivered: Array<{ id: string; text: string; woke?: boolean }> = [];
  const room = new Room({
    store,
    ownerName: () => "Sam",
    members: () => 1,
    deliver: async (id, text, o) => void delivered.push({ id, text, ...(o?.woke ? { woke: true } : {}) }),
  });
  const offDuck = (title: string, name: string | null = null) => {
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title });
    const d = store.createDuck({ projectId: project.id, name: name ?? "Temp" });
    store.attachSessionToDuck(d.id, s.id);
    store.updateDuck(d.id, { state: "closed", ...(name === null ? { name: null } : {}) } as never);
    return { s, d: store.duckRow(d.id)! };
  };
  return { store, room, project, offDuck, delivered, dir };
}

describe("Closed Ducks by title", () => {
  it("an @mention of the title from a person wakes the Closed Duck", () => {
    const r = rig();
    const off = r.offDuck("Zoom Marketplace review fixes");
    r.room.personPost(r.project.id, "@Zoom Marketplace review fixes can you carry on?");
    expect(r.delivered).toHaveLength(1);
    expect(r.delivered[0]).toMatchObject({ id: off.s.id, woke: true });
    expect(r.store.duckRow(off.d.id)!.state).toBe("open");
  });

  it("an @mention of the title that asks for work is a Task for that Duck", () => {
    const r = rig();
    const off = r.offDuck("Zoom Marketplace review fixes");
    const tasks = new RoomTasks({
      store: r.store,
      room: r.room,
      send: async () => undefined,
      newThread: async () => r.store.getSession(off.s.id)!,
    });
    expect(tasks.mentionedDuck(r.project.id, "@Zoom Marketplace review fixes add dark mode")?.id).toBe(off.d.id);
  });
});
