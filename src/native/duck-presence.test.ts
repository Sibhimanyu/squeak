/* eslint-disable @typescript-eslint/no-explicit-any -- host events are hand-built in tests */
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import { composeForTest } from "../test-support/compose.js";
import { attachSqueakPosts, Room, RoomError } from "./room.js";
import { NativeStore } from "./store.js";
import type { SessionStatus } from "./types.js";

const later = () => new Promise((r) => setTimeout(r, 5));

function rig() {
  const store = new NativeStore(":memory:");
  const project = store.createProject({
    name: "app",
    rootPath: "/tmp/duck-presence",
    defaultBranch: "main",
    kind: "folder",
  });
  const room = new Room({ store, ownerName: () => "Sam", members: () => 1, deliver: async () => {} });
  const changes: string[] = [];
  room.on("thread", (e: any) => changes.push(e.thread.duckId ?? e.thread.id));
  const duck = (name: string, state: "open" | "closed" = "open") => {
    const s = store.createSession({
      cwd: "/tmp/duck-presence",
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: name,
    });
    const d = store.createDuck({ projectId: project.id, name, state });
    store.attachSessionToDuck(d.id, s.id);
    return { d, s };
  };
  return { store, room, presence: room.presence, duck, changes, project };
}

describe("DuckPresence", () => {
  it("opens and closes, telling listeners only on a change", () => {
    const { presence, duck, changes, store } = rig();
    const a = duck("Ada");
    expect(presence.isOpen(a.d.id)).toBe(true);
    expect(presence.set(a.d.id, true, "person")).toBe(true);
    expect(changes).toHaveLength(0);
    expect(presence.set(a.d.id, false, "person")).toBe(false);
    expect(changes).toHaveLength(1);
    expect(store.duckRow(a.d.id)!.state).toBe("closed");
    presence.set(a.d.id, false, "person");
    expect(changes).toHaveLength(1);
    presence.set(a.d.id, true, "person");
    expect(changes).toHaveLength(2);
    expect(() => presence.set("nope", true, "person")).toThrow(RoomError);
  });

  it("a wake reopens a Closed Duck and puts it last in the open order", async () => {
    const { presence, store, duck } = rig();
    const a = duck("Ada");
    const b = duck("Bo");
    presence.set(a.d.id, false, "person");
    await later();
    expect(presence.wake(a.s.id, "mention")).toBe(true);
    expect(presence.isOpen(a.d.id)).toBe(true);
    expect(store.duckRow(a.d.id)!.openedAt >= store.duckRow(b.d.id)!.openedAt).toBe(true);
    expect(store.duckRow(a.d.id)!.openedAt > store.duckRow(a.d.id)!.createdAt).toBe(true);
  });

  it("wake skips an archived chat, an Open Duck and a chat with no Duck, and never throws", () => {
    const { presence, store, duck, changes } = rig();
    const a = duck("Ada");
    expect(presence.wake(a.s.id, "request")).toBe(false); // already open
    presence.set(a.d.id, false, "person");
    store.setArchivedAt(a.s.id, new Date().toISOString());
    changes.length = 0;
    expect(presence.wake(a.s.id, "request")).toBe(false);
    expect(store.duckRow(a.d.id)!.state).toBe("closed");
    expect(presence.wake("missing", "request")).toBe(false);
    const warn = vi.spyOn(store, "getSession").mockImplementation(() => {
      throw new Error("boom");
    });
    expect(presence.wake(a.s.id, "request")).toBe(false);
    warn.mockRestore();
    expect(changes).toHaveLength(0);
  });

  describe("closeTab", () => {
    const closeWith = async (status: SessionStatus, stop?: boolean) => {
      const { presence, store, duck } = rig();
      const a = duck("Ada");
      store.setStatus(a.s.id, status);
      const standDown = vi.fn(async () => {});
      const open = await presence.closeTab(a.s.id, { stop }, standDown);
      return { open, standDown, closed: !presence.isOpen(a.d.id) };
    };

    it("stands the Duck down, then closes", async () => {
      const r = await closeWith("working");
      expect(r).toMatchObject({ open: false, closed: true });
      expect(r.standDown).toHaveBeenCalledWith({ stop: false });
    });

    it("leaves a waiting Duck's question open (no stand down) unless stop is true", async () => {
      const r = await closeWith("awaiting_answer");
      expect(r).toMatchObject({ open: false, closed: true });
      expect(r.standDown).not.toHaveBeenCalled();
      const s = await closeWith("awaiting_answer", true);
      expect(s.standDown).toHaveBeenCalledWith({ stop: true });
      expect(s.closed).toBe(true);
    });
  });
});

describe("openedAt order and Duckling wake", () => {
  it("openedAt is its creation, moves only on a Closed-to-Open change, and never on activity", async () => {
    const { store, room, project, duck } = rig();
    const a = duck("Ada");
    const b = duck("Bo");
    const first = room.listDucks(project.id);
    const openedA = first.find((d) => d.id === a.d.id)!.openedAt;
    expect(openedA).toBe(Date.parse(store.duckRow(a.d.id)!.createdAt));

    await later();
    store.setStatus(a.s.id, "working");
    expect(room.listDucks(project.id).find((d) => d.id === a.d.id)!.openedAt).toBe(openedA);

    room.setOpenById(a.d.id, false);
    await later();
    room.setOpenById(a.d.id, true);
    const reopened = room.listDucks(project.id);
    expect(reopened.find((d) => d.id === a.d.id)!.openedAt).toBeGreaterThan(
      reopened.find((d) => d.id === b.d.id)!.openedAt,
    );
  });

  it("opens when a running Duckling reports in, not for one already done or a first sighting", () => {
    const { store, room, duck } = rig();
    const host = new EventEmitter();
    attachSqueakPosts(host as any, store, room);
    const c = duck("Ada", "closed");
    const status = (status: string) => ({
      type: "status",
      sessionId: c.s.id,
      status: "idle",
      ducklings: { items: [{ id: "t1", status }] },
    });
    host.emit("event", status("done"));
    expect(store.duckRow(c.d.id)!.state).toBe("closed");
    host.emit("event", status("running"));
    expect(store.duckRow(c.d.id)!.state).toBe("closed");
    host.emit("event", status("done"));
    expect(store.duckRow(c.d.id)!.state).toBe("open");
  });
});

describe("archived chats and Delete Duck", () => {
  const open: (() => Promise<void>)[] = [];
  afterEach(async () => {
    while (open.length) await open.pop()!();
  });

  it("a Duck's older chat stays in its history; a chat Delete Duck archived stays gone", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "archived-closed-"));
    const root = path.join(dir, "root");
    fs.mkdirSync(root);
    const tokenPath = path.join(dir, "hook-token");
    const { store, host, server } = composeForTest({
      dir,
      tokenPath,
      routines: false,
      workspaces: { squeakRoot: path.join(dir, "ws") },
    });
    const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "folder" });
    open.push(async () => {
      await server.stop();
      await host.stop();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const chat = (title: string) =>
      store.createSession({ cwd: root, agent: "claude", model: "m", permissionMode: "default", title });
    const older = chat("older");
    const current = chat("current");
    const duck = store.duckForSession(older.id, project.id)!;
    store.attachSessionToDuck(duck.id, current.id);
    store.setArchivedAt(older.id, new Date().toISOString());

    const gone = chat("deleted");
    const goneDuck = store.duckForSession(gone.id, project.id)!;
    const port = await server.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const res = await fetch(`http://127.0.0.1:${port}/native/ducks/${goneDuck.id}`, {
      method: "DELETE",
      headers: { "x-squeak-token": token },
    });
    expect(res.status).toBe(200);

    host.start();
    expect(store.getSession(older.id)?.archivedAt).toBeTruthy();
    expect(store.getSession(gone.id)?.archivedAt).toBeTruthy();
    expect(store.duckBySession(gone.id)).toBeNull();
  });
});

describe("architecture guard", () => {
  it("only duck-presence.ts (and store.ts) writes a Duck's state through updateDuck", () => {
    const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const walk = (dir: string, out: string[] = []): string[] => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, out);
        else if (/\.ts$/.test(e.name) && !/\.test\.ts$/.test(e.name)) out.push(full);
      }
      return out;
    };
    const offenders = walk(src)
      .filter((f) => !["duck-presence.ts", "store.ts"].includes(path.basename(f)))
      .filter((f) => /updateDuck\(\s*[^,()]+,\s*\{[^}]*\bstate\s*:/.test(fs.readFileSync(f, "utf8")))
      .map((f) => path.relative(src, f));
    expect(offenders).toEqual([]);
  });
});
