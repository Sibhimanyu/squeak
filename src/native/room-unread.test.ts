import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import { Room } from "./room.js";
import { createAttention, sqliteMarkers } from "./attention.js";
import { storeReads } from "./attention-ports.js";
import { pondUnread } from "./room-unread.js";
import { NativeStore } from "./store.js";
import { createWorkState, memoryWorkStore } from "./work-state/index.js";

// 19.7: a person's unread count and mention notice come from their own `readUpTo` / `notifiedUpTo` (behind `roomPostThreads`).

const had = process.env.SQUEAK_ROOM_POST_THREADS;
beforeEach(() => void (process.env.SQUEAK_ROOM_POST_THREADS = "on"));
afterEach(() => {
  if (had === undefined) delete process.env.SQUEAK_ROOM_POST_THREADS;
  else process.env.SQUEAK_ROOM_POST_THREADS = had;
});

function rig() {
  const store = new NativeStore(":memory:");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-unread-"));
  const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "folder" });
  const room = new Room({ store, ownerName: () => "Sam", members: () => 2 });
  const say = (text: string, id = "u-asha") =>
    room.post({
      projectId: project.id,
      author: { kind: "person", id, name: id === "owner" ? "Sam" : "Asha" },
      kind: "message",
      text,
    });
  const attention = createAttention({
    markers: sqliteMarkers(store),
    work: createWorkState({ store: memoryWorkStore() }),
    ...storeReads(store, () => "Sam"),
  });
  return { store, room, attention, project, say };
}

describe("pondUnread", () => {
  it("counts others' messages after readUpTo and never your own", () => {
    const { store, attention, project, say } = rig();
    const a = say("one");
    say("two");
    say("mine", "owner");
    store.advanceRoomMarker(project.id, "read", a.seq);
    const u = pondUnread(attention, project.id);
    expect(u).toMatchObject({ readUpTo: a.seq, unread: 1, mentions: 0, mention: null });
  });

  it("a pond with no marker has nothing new, so first use never floods", () => {
    const { store, attention, project, say } = rig();
    say("hi @Sam");
    expect(pondUnread(attention, project.id)).toMatchObject({ unread: 0, mentions: 0, mention: null });
  });

  it("marks a mention after the marker once; notified moves it off", () => {
    const { store, attention, project, say } = rig();
    const first = say("start");
    store.advanceRoomMarker(project.id, "read", first.seq);
    const m = say("hey @sam look");
    const u = pondUnread(attention, project.id);
    expect(u).toMatchObject({ unread: 1, mentions: 1, mention: { seq: m.seq, author: "Asha" } });
    store.advanceRoomMarker(project.id, "notified", m.seq);
    expect(pondUnread(attention, project.id).mention).toBeNull();
    expect(pondUnread(attention, project.id).mentions).toBe(1);
  });

  it("a mention you already read does not notify", () => {
    const { store, attention, project, say } = rig();
    say("start");
    store.advanceRoomMarker(project.id, "read", 0);
    const m = say("@Sam now");
    store.advanceRoomMarker(project.id, "read", m.seq);
    expect(pondUnread(attention, project.id)).toMatchObject({ unread: 0, mentions: 0, mention: null });
  });

  it("markers only move forward", () => {
    const { store, attention, project, say } = rig();
    const a = say("a");
    expect(store.advanceRoomMarker(project.id, "read", a.seq)).toBe(a.seq);
    expect(store.advanceRoomMarker(project.id, "read", 0)).toBe(a.seq);
    expect(store.roomMarker(project.id, "read")).toBe(a.seq);
  });
});

describe("the unread routes", () => {
  async function serve() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "room-unread-srv-"));
    const tokenPath = path.join(dir, "hook-token");
    const {
      store,
      host,
      room,
      server: srv,
    } = composeForTest({
      dir,
      tokenPath,
      workspaces: { workspacesRoot: path.join(dir, "ws") },
    });
    const port = await srv.start();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "room-unread-pond-"));
    const project = store.createProject({ name: "Shop", rootPath: root, defaultBranch: "main", kind: "folder" });
    const call = async (
      method: string,
      p: string,
      body?: unknown,
    ): Promise<{ status: number; json: Record<string, unknown> }> => {
      const r = await fetch(`http://127.0.0.1:${port}${p}`, {
        method,
        headers: { "x-squeak-token": fs.readFileSync(tokenPath, "utf8").trim(), "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: r.status, json: (await r.json().catch(() => ({}))) as Record<string, unknown> };
    };
    return { srv, host, room, store, project, call, stop: async () => (await srv.stop(), await host.stop()) };
  }

  it("round-trips the read marker, clamps it to the feed and is 404 with the flag off", async () => {
    const s = await serve();
    try {
      const a = s.room.post({
        projectId: s.project.id,
        author: { kind: "person", id: "u", name: "Asha" },
        kind: "message",
        text: "x",
      });
      const put = await s.call("PUT", `/native/projects/${s.project.id}/room/read`, { readUpTo: 999 });
      expect(put).toMatchObject({ status: 200, json: { readUpTo: a.seq } });
      const all = await s.call("GET", "/native/room/unread");
      expect((all.json.ponds as unknown[])[0]).toMatchObject({ projectId: s.project.id, readUpTo: a.seq, unread: 0 });
      expect((await s.call("PUT", `/native/projects/${s.project.id}/room/read`, { readUpTo: 1, x: 1 })).status).toBe(
        400,
      );
      expect((await s.call("PUT", `/native/projects/${s.project.id}/room/read`, { readUpTo: -1 })).status).toBe(400);
      process.env.SQUEAK_ROOM_POST_THREADS = "off";
      expect((await s.call("GET", "/native/room/unread")).status).toBe(404);
    } finally {
      await s.stop();
    }
  });
});
