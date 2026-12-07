import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";

const KEY = "pond-move-streams-repair";
const MOVED_AT = "2026-11-25T11:07:09.477Z";

describe("repair of the Stream joins the retired ducks-to-pond migration wrote", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
  });

  function fixture(withMoveRow = true) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pond-repair-"));
    dirs.push(dir);
    const file = path.join(dir, "native.db");
    const store = new NativeStore(file);
    const db = rawDbForTests(store);
    const p = store.createProject({ name: "p", rootPath: "/p", defaultBranch: "main" });
    const ws = store.createWorkspace({ projectId: p.id, name: "a", path: "/w/a", branch: "bird" });
    const session = (workspaceId: string | null) =>
      store.createSession({ cwd: "/w", agent: "claude", model: "m", permissionMode: "default", workspaceId });
    const duck = (name: string, state: "open" | "closed", workspaceId: string | null = null) => {
      const d = store.createDuck({ projectId: p.id, name, currentSessionId: session(workspaceId).id });
      db.prepare("UPDATE ducks SET state=? WHERE id=?").run(state, d.id);
      db.prepare("DELETE FROM duck_streams WHERE duck_id=?").run(d.id);
      return d;
    };
    const row = (d: { id: string }, joinedAt: string, via = "open") =>
      db
        .prepare("INSERT INTO duck_streams (duck_id, workspace_id, joined_at, via) VALUES (?,?,?,?)")
        .run(d.id, ws.id, joinedAt, via);
    if (withMoveRow) db.prepare("INSERT INTO host_migrations (name, at) VALUES ('ducks-to-pond', ?)").run(MOVED_AT);
    const members = () =>
      (db.prepare("SELECT duck_id FROM duck_streams WHERE workspace_id=?").all(ws.id) as { duck_id: string }[])
        .map((r) => r.duck_id)
        .sort();
    return { store, file, ws, duck, row, members };
  }

  it("removes the open joins stamped by the pond move on Ducks that are not open, and keeps every other row", () => {
    const f = fixture();
    const badA = f.duck("A", "closed");
    const badB = f.duck("B", "closed");
    const working = f.duck("Working", "open"); // open: kept even when stamped in the window
    const placedNow = f.duck("Placed", "closed", f.ws.id); // its chat runs there now
    const choice = f.duck("Choice", "closed"); // an open_stream hours before the move
    const later = f.duck("Later", "closed"); // an open_stream after the move
    const place = f.duck("PlaceVia", "closed"); // via place is not the migration's stamp
    f.row(badA, "2026-11-25T11:07:03.545Z");
    f.row(badB, MOVED_AT);
    f.row(working, "2026-11-25T11:07:05.000Z");
    f.row(placedNow, "2026-11-25T11:07:05.000Z");
    f.row(choice, "2026-11-25T09:40:00.000Z");
    f.row(later, "2026-11-25T12:06:13.263Z");
    f.row(place, "2026-11-25T11:07:05.000Z", "place");

    expect(f.store.repairPondMoveStreams()).toBe(2);
    expect(f.members()).toEqual([working, placedNow, choice, later, place].map((d) => d.id).sort());
    expect(fs.existsSync(`${f.file}.backup-before-${KEY}`)).toBe(true);
    expect(f.store.migrationDone(KEY)).toBe(true);

    expect(f.store.repairPondMoveStreams()).toBe(0); // once
    f.store.close();
  });

  it("does nothing, and records itself, on a database that never ran ducks-to-pond", () => {
    const f = fixture(false);
    const d = f.duck("A", "closed");
    f.row(d, "2026-11-25T11:07:03.545Z");
    expect(f.store.repairPondMoveStreams()).toBe(0);
    expect(f.members()).toEqual([d.id]);
    expect(fs.existsSync(`${f.file}.backup-before-${KEY}`)).toBe(false);
    expect(f.store.migrationDone(KEY)).toBe(true);
    f.store.close();
  });

  it("runs from recordImpliedDuckStreams at start", () => {
    const f = fixture();
    const d = f.duck("A", "closed");
    f.row(d, "2026-11-25T11:07:03.545Z");
    f.store.recordImpliedDuckStreams();
    expect(f.members()).toEqual([]);
    f.store.close();
  });

  it("a chat-implied membership is via place, so it ends when the chat moves on", () => {
    const store = new NativeStore(":memory:");
    const db = rawDbForTests(store);
    const p = store.createProject({ name: "p", rootPath: "/p", defaultBranch: "main" });
    const ws = store.createWorkspace({ projectId: p.id, name: "a", path: "/w/a", branch: "bird" });
    const s = store.createSession({
      cwd: "/w",
      agent: "claude",
      model: "m",
      permissionMode: "default",
      workspaceId: ws.id,
    });
    const d = store.createDuck({ projectId: p.id, name: "Chat", currentSessionId: s.id });
    const col = store.createDuck({ projectId: p.id, name: "Col" });
    db.prepare("UPDATE ducks SET workspace_id=? WHERE id=?").run(ws.id, col.id);
    db.prepare("DELETE FROM duck_streams").run();
    store.recordImpliedDuckStreams();
    const via = (id: string) =>
      (db.prepare("SELECT via FROM duck_streams WHERE duck_id=?").get(id) as { via: string }).via;
    expect(via(d.id)).toBe("place");
    expect(via(col.id)).toBe("open");
    store.close();
  });
});
