import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { PondStreams } from "./pond-streams.js";
import { Placement } from "./placement.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

function rig() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-streams-")));
  const store = new NativeStore(":memory:");
  const workspaces = new WorkspaceManager({ store, workspacesRoot: path.join(base, "ws") });
  const project = store.createProject({ name: "demo", rootPath: path.join(base, "demo"), defaultBranch: "main" });
  const placement = new Placement({ store, workspaces });
  const streams = new PondStreams({ store, placement });
  const stream = (name: string) =>
    store.createWorkspace({ projectId: project.id, name, path: path.join(base, "ws", name), branch: `sq/${name}` });
  const duck = (title: string, workspaceId: string | null = null) => {
    const s = store.createSession({
      cwd: path.join(base, "demo"),
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title,
      workspaceId,
    });
    const d = store.duckForSession(s.id, project.id)!;
    store.updateDuck(d.id, { name: title });
    return { s, d };
  };
  return { store, project, streams, stream, duck };
}

describe("streamsOf", () => {
  it("lists a Duck whose chat runs in a Stream but has no duck_streams row under Main", () => {
    const r = rig();
    const ws = r.stream("ws");
    const pip = r.duck("Pip", ws.id); // chat runs in ws; no duck_streams row
    const views = r.streams.streamsOf(r.project.id);
    expect(views.map((v) => v.id)).toEqual(["main", ws.id]);
    expect(views[0]!.main).toBe(true);
    expect(views[0]!.ducks.map((d) => d.id)).toEqual([pip.d.id]);
    expect(views[1]!.main).toBe(false);
    expect(views[1]!.ducks).toEqual([]);
    expect(views[1]!.branch).toBe("sq/ws");
  });

  it("lists a Duck in two Streams under both, and no longer under Main", () => {
    const r = rig();
    const a = r.stream("a");
    const b = r.stream("b");
    const moss = r.duck("Moss");
    r.store.joinDuckStream(moss.d.id, a.id);
    r.store.joinDuckStream(moss.d.id, b.id);
    const views = r.streams.streamsOf(r.project.id);
    expect(views.find((v) => v.id === a.id)!.ducks.map((d) => d.id)).toEqual([moss.d.id]);
    expect(views.find((v) => v.id === b.id)!.ducks.map((d) => d.id)).toEqual([moss.d.id]);
    expect(views[0]!.ducks).toEqual([]);
  });

  it("puts Main first, then Streams newest activity first, skipping archived ones", () => {
    const r = rig();
    const old = r.stream("old");
    const fresh = r.stream("fresh");
    const gone = r.stream("gone");
    r.store.setWorkspaceState(gone.id, "archived");
    const quiet = r.duck("Quiet");
    const busy = r.duck("Busy");
    r.store.joinDuckStream(quiet.d.id, old.id);
    r.store.joinDuckStream(busy.d.id, fresh.id);
    r.store.setStatus(busy.s.id, "working");
    // Pin the clocks: both chats can change inside one millisecond.
    const setAt = (id: string, at: string) =>
      r.store.db.prepare("UPDATE sessions SET updated_at=? WHERE id=?").run(at, id);
    setAt(quiet.s.id, "2026-12-01T00:00:00.000Z");
    setAt(busy.s.id, "2026-12-01T00:05:00.000Z");
    const views = r.streams.streamsOf(r.project.id);
    expect(views.map((v) => v.id)).toEqual(["main", fresh.id, old.id]);
    expect(views[1]!.status.activity).toBe("working");
    expect(views[1]!.status.working).toBe(1);
    expect(views[2]!.status.activity).toBe("idle");
    expect(views[1]!.lastActiveAt).toBeGreaterThanOrEqual(views[2]!.lastActiveAt);
    expect(views[1]).toMatchObject({ added: 0, removed: 0 });
  });
});

describe("join and leave", () => {
  it("wrap Placement: join an existing Stream by name, leave it again", async () => {
    const r = rig();
    const ws = r.stream("feature");
    const pip = r.duck("Pip");
    const opened = await r.streams.join(pip.d.id, { name: "feature" });
    expect(opened.stream.id).toBe(ws.id);
    expect(opened.joined).toBe(true);
    const inFeature = () =>
      r.streams
        .streamsOf(r.project.id)
        .find((v) => v.id === ws.id)!
        .ducks.map((d) => d.id);
    expect(inFeature()).toEqual([pip.d.id]);
    r.streams.leave(pip.d.id, "feature");
    expect(inFeature()).toEqual([]);
    expect(r.streams.streamsOf(r.project.id)[0]!.ducks.map((d) => d.id)).toEqual([pip.d.id]);
  });
});
