import { execFileSync } from "node:child_process";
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
    r.store.leaveDuckStream(pip.d.id, ws.id); // placing a chat joins the Stream (11.2a): an older Duck has no row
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

describe("Streams Git knows about", () => {
  const sh = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });

  function gitRig() {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-git-")));
    const root = path.join(base, "demo");
    fs.mkdirSync(root);
    sh(root, "init", "-q", "-b", "main");
    sh(root, "config", "user.email", "t@example.com");
    sh(root, "config", "user.name", "t");
    fs.writeFileSync(path.join(root, "a.txt"), "one\ntwo\n");
    sh(root, "add", ".");
    sh(root, "commit", "-q", "-m", "init");
    const store = new NativeStore(":memory:");
    const workspaces = new WorkspaceManager({ store, workspacesRoot: path.join(base, "ws") });
    const project = store.createProject({ name: "demo", rootPath: root, defaultBranch: "main" });
    const placement = new Placement({ store, workspaces });
    const calls: string[][] = [];
    const runGit = async (dir: string, args: string[]) => {
      calls.push(args);
      return execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    };
    const streams = new PondStreams({ store, placement, runGit });
    return { base, root, store, project, streams, calls };
  }

  it(
    "lists a working copy made outside Squeak with no Ducks, and joining it creates a workspace row",
    {
      timeout: 60_000,
    },
    async () => {
      const r = gitRig();
      const outside = path.join(r.base, "x");
      sh(r.root, "worktree", "add", outside, "-b", "x");
      await r.streams.refresh(r.project.id);

      const before = r.streams.streamsOf(r.project.id).find((v) => v.branch === "x")!;
      expect(before.ducks).toEqual([]);
      expect(before.hasRow).toBe(false);
      expect(before.path).toBe(outside);
      expect(r.store.listWorkspaces(r.project.id)).toEqual([]);

      const s = r.store.createSession({
        cwd: outside,
        agent: "claude",
        model: "m",
        permissionMode: "default",
        title: "Pip",
      });
      const duck = r.store.duckForSession(s.id, r.project.id)!;
      const opened = await r.streams.join(duck.id, before);

      const rows = r.store.listWorkspaces(r.project.id);
      expect(rows.map((w) => [w.branch, w.path])).toEqual([["x", outside]]);
      expect(opened.stream.id).toBe(rows[0]!.id);
      expect(opened.created).toBe(false);
      // The chat already running in that folder is placed there, and the copy is listed once, now with its Duck.
      expect(r.store.getSession(s.id)!.workspaceId).toBe(rows[0]!.id);
      const after = r.streams.streamsOf(r.project.id).filter((v) => v.branch === "x");
      expect(after).toHaveLength(1);
      expect(after[0]!.hasRow).toBe(true);
      expect(after[0]!.ducks.map((d) => d.id)).toEqual([duck.id]);
    },
  );

  it("shows +/- counts from the cache, and streamsOf itself never runs git", { timeout: 60_000 }, async () => {
    const r = gitRig();
    const outside = path.join(r.base, "y");
    sh(r.root, "worktree", "add", outside, "-b", "y");
    fs.writeFileSync(path.join(outside, "a.txt"), "one\nTWO\nthree\n");
    expect(r.streams.streamsOf(r.project.id).map((v) => v.branch)).toEqual(["main"]); // nothing cached yet
    await r.streams.refresh(r.project.id);
    r.calls.length = 0;
    const view = r.streams.streamsOf(r.project.id).find((v) => v.branch === "y")!;
    expect([view.added, view.removed]).toEqual([2, 1]);
    expect(r.calls).toEqual([]);
  });

  it("skips detached copies and ones a live row already covers", { timeout: 60_000 }, async () => {
    const r = gitRig();
    sh(r.root, "worktree", "add", "--detach", path.join(r.base, "d"));
    const mine = path.join(r.base, "mine");
    sh(r.root, "worktree", "add", mine, "-b", "mine");
    r.store.createWorkspace({ projectId: r.project.id, name: "mine", path: mine, branch: "mine" });
    await r.streams.refresh(r.project.id);
    const views = r.streams.streamsOf(r.project.id);
    expect(views.map((v) => v.branch).sort()).toEqual(["main", "mine"]);
  });
});
