/* eslint-disable @typescript-eslint/no-explicit-any -- host events are hand-built in tests */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import { Room, RoomError } from "./room.js";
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

  it("setForSession throws 'No such chat.' for a missing chat", () => {
    const { presence, duck } = rig();
    const a = duck("Ada");
    expect(presence.setForSession(a.s.id, false)).toBe(false);
    expect(() => presence.setForSession("missing", true)).toThrow("No such chat.");
  });

  for (const why of ["mention", "request", "duckling", "task", "message"] as const) {
    it(`a ${why} wake reopens a Closed Duck and puts it last in the open order`, async () => {
      const { presence, store, duck } = rig();
      const a = duck("Ada");
      const b = duck("Bo");
      presence.set(a.d.id, false, "person");
      await later();
      expect(presence.wake(a.s.id, why)).toBe(true);
      expect(presence.isOpen(a.d.id)).toBe(true);
      expect(store.duckRow(a.d.id)!.openedAt >= store.duckRow(b.d.id)!.openedAt).toBe(true);
      expect(store.duckRow(a.d.id)!.openedAt > store.duckRow(a.d.id)!.createdAt).toBe(true);
    });
  }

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

  it("reopenForMessage is true only when the Duck was Closed", () => {
    const { presence, duck } = rig();
    const a = duck("Ada", "closed");
    expect(presence.reopenForMessage(a.s.id)).toBe(true);
    expect(presence.isOpen(a.d.id)).toBe(true);
    expect(presence.reopenForMessage(a.s.id)).toBe(false);
    expect(presence.reopenForMessage("missing")).toBe(false);
  });

  it("reopenForMessage on a chat with no Duck yet makes none", () => {
    const { presence, store } = rig();
    const s = store.createSession({
      cwd: "/tmp/duck-presence",
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "Loose",
    });
    expect(presence.reopenForMessage(s.id)).toBe(false);
    expect(store.duckBySession(s.id)).toBeNull();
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

  it("openTab reopens", () => {
    const { presence, duck } = rig();
    const a = duck("Ada", "closed");
    expect(presence.openTab(a.s.id)).toBe(true);
    expect(presence.isOpen(a.d.id)).toBe(true);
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
