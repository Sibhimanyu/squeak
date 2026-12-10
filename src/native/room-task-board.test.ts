/* eslint-disable @typescript-eslint/no-explicit-any -- timeline events are written loosely in tests */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { PondBoard } from "./pond-board.js";
import { Room } from "./room.js";
import { RoomTasks, type RoomTask } from "./room-tasks.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import { TimelineLog } from "./timeline-log.js";
import type { SessionRow } from "./types.js";

const FILES = ["macos/Room/Badge.swift", "macos/Room/RoomView.swift", "macos/Settings/General.swift"];
const iso = (minAgo: number): string => new Date(Date.now() - minAgo * 60_000).toISOString();

/** Routing with the Board wired in: temp folder, in-memory store, a fake file list and a fake send (no live host). */
function rig(kind: "folder" | "git" = "folder") {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "board-route-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind });
  const room = new Room({ store, ownerName: () => "Sam" });
  const log = new TimelineLog(rawDbForTests(store));
  const files = { list: async () => FILES, cached: () => FILES };
  const board = new PondBoard({ store, room, workingTaskId: () => null, files });
  const tasks = new RoomTasks({
    store,
    room,
    send: async () => undefined,
    newThread: async (_p, _t, title) =>
      store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title }),
    settings: () => ({ askBeforeStarting: true, maxWorkingDucks: 4 }),
    call: async () => '{"task":false,"title":"","text":"","carries":[]}',
    board,
    files,
  });
  const chat = (title: string, over: { workspaceId?: string; cwd?: string } = {}): SessionRow => {
    const s = store.createSession({
      cwd: over.cwd ?? dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title,
      ...(over.workspaceId ? { workspaceId: over.workspaceId } : {}),
    });
    const d = store.createDuck({ projectId: project.id, name: title });
    store.attachSessionToDuck(d.id, s.id);
    return s;
  };
  const turn = (s: SessionRow, turnId: string, text: string, reply: string) => {
    log.append(s.id, { type: "turn.started", turnId, promptMessageId: "m", text, at: iso(30) } as any);
    log.append(s.id, { type: "reply.done", turnId, messageId: `r-${turnId}`, text: reply, at: iso(10) });
    log.append(s.id, { type: "turn.ended", turnId, outcome: "done", at: iso(10) } as any);
  };
  const edit = (s: SessionRow, file: string) =>
    log.append(s.id, {
      type: "step.added",
      turnId: "t1",
      stepId: `e-${file}`,
      kind: "tool",
      label: `Edit ${file}`,
      status: "done",
      at: iso(20),
    } as any);
  const settled = async (t: RoomTask): Promise<RoomTask> => {
    await tasks.routed(t.id);
    return tasks.get(t.id)!.task;
  };
  const say = (text: string) => room.personPost(project.id, text);
  return { store, dir, project, room, board, tasks, chat, turn, edit, settled, say, pid: project.id };
}

describe("routing reads the Board and the discussion (spec 30)", () => {
  it("warns on the card and in both briefings when the Task overlaps another working Duck in the same Stream", async () => {
    const r = rig();
    const pixel = r.chat("Pixel");
    r.store.setStatus(pixel.id, "working");
    r.board.setScope(pixel, "Room panel", ["macos/Room/"]);
    const cleo = r.chat("Cleo");
    r.turn(cleo, "t1", "adjust the badge spacing", "Spacing adjusted.");
    r.edit(cleo, "Badge.swift");
    const t = await r.settled(r.tasks.fromMessage(r.pid, r.say("fix the badge spacing in macos/Room/Badge.swift").id));
    expect(t.routing).toMatchObject({ kind: "duck", name: "Cleo" });
    expect(t.overlaps).toMatchObject([{ name: "Pixel", path: "macos/Room/", line: "Overlaps Pixel in macos/Room/" }]);
    // It warns; it does not block or reroute.
    expect(t.suggestion).toMatchObject({ name: "Cleo" });
    const cleoRow = r.store.duckBySession(cleo.id)!;
    expect(r.tasks.briefingOf(r.pid, t, cleoRow)).toContain("Overlaps Pixel in macos/Room/");
    expect(r.board.briefing(r.pid, r.store.duckBySession(pixel.id)!.id)).toContain(
      "Cleo took a task that touches macos/Room/",
    );
  });
});
