import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { AgentTools } from "./agent-tools.js";
import { Room } from "./room.js";
import { type SummaryWriterPort } from "./room-handoff-summary.js";
import { RoomTasks } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import type { SessionRow } from "./types.js";

/** Duck-to-Duck messages in the Room: a summary line, the whole message kept, never a numbered name. */

function rig(writers: SummaryWriterPort[] = []) {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "duck-summary-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam", summaryWriters: writers });
  const duck = (name: string) => {
    const s: SessionRow = store.createSession({
      cwd: dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: name,
    });
    const d = store.createDuck({ projectId: project.id, name });
    store.attachSessionToDuck(d.id, s.id);
    return { s, d: store.duckRow(d.id)! };
  };
  const tasks = new RoomTasks({
    store,
    room,
    settings: () => ({ askBeforeStarting: false, maxWorkingDucks: 4 }),
    send: async () => {},
    newThread: async () => {
      throw new Error("unused");
    },
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
  });
  const tools = new AgentTools({
    store,
    room,
    tasks,
    send: async () => ({ queued: false }),
    create: async () => {
      throw new Error("unused");
    },
    post: () => {},
  } as never);
  const wire = () => room.page(project.id, { all: true }).posts;
  return { store, room, tools, duck, pid: project.id, wire };
}

describe("Duck-to-Duck posts carry a summary and the whole message", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("hand_off stores its summary and body and points at the receiving chat", async () => {
    const r = rig();
    const quill = r.duck("Quill");
    const dot = r.duck("Dot");
    await r.tools.call(quill.s.id, "hand_off", {
      text: "write the settings tests",
      toDuck: "Dot",
      summary: "Asked Dot to write the settings tests.",
    });
    const post = r.wire().find((p) => p.text.startsWith("@Dot"))!;
    expect(post).toMatchObject({
      summary: "Asked Dot to write the settings tests.",
      fullBody: "write the settings tests",
      toSessionId: dot.s.id,
    });
  });
});
