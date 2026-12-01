import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { PondStreams } from "./pond-streams.js";
import { Placement } from "./placement.js";
import { SetUpCopies } from "./set-up-copies.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";
import { rawDbForTests } from "./store-test-support.js";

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
      rawDbForTests(r.store).prepare("UPDATE sessions SET updated_at=? WHERE id=?").run(at, id);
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

describe("a working copy made outside Squeak sets itself up once (11.6b)", () => {
  const sh = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } });

  function outsideRig(supportDir?: string) {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-outside-")));
    const root = path.join(base, "demo");
    fs.mkdirSync(path.join(root, ".squeak"), { recursive: true });
    sh(root, "init", "-q", "-b", "main");
    sh(root, "config", "user.email", "t@example.com");
    sh(root, "config", "user.name", "t");
    fs.writeFileSync(path.join(root, "a.txt"), "one\n");
    fs.writeFileSync(
      path.join(root, ".squeak", "streams.json"),
      JSON.stringify({ copy: [".env", "notes.txt"], setup: ["echo ran >> setup.log"] }),
    );
    fs.writeFileSync(path.join(root, ".gitignore"), ".env\nnotes.txt\nsetup.log\n");
    fs.writeFileSync(path.join(root, ".env"), "SECRET=pond\n");
    fs.writeFileSync(path.join(root, "notes.txt"), "from the pond\n");
    sh(root, "add", ".");
    sh(root, "commit", "-q", "-m", "init");
    const store = new NativeStore(":memory:");
    const support = supportDir ?? path.join(base, "support");
    const workspaces = new WorkspaceManager({
      store,
      workspacesRoot: path.join(base, "ws"),
      setUpCopies: new SetUpCopies(support),
    });
    const asked: string[][] = [];
    workspaces.setSetupApprover(async (_ws, commands) => {
      asked.push(commands);
      return "allowed";
    });
    const project = store.createProject({ name: "demo", rootPath: root, defaultBranch: "main" });
    const placement = new Placement({ store, workspaces });
    const runGit = async (dir: string, args: string[]) => execFileSync("git", args, { cwd: dir, encoding: "utf8" });
    const streams = new PondStreams({ store, placement, runGit, workspaces });
    const outside = path.join(base, "x");
    sh(root, "worktree", "add", outside, "-b", "x");
    const join = async () => {
      await streams.refresh(project.id);
      const view = streams.streamsOf(project.id).find((v) => v.branch === "x")!;
      const s = store.createSession({ cwd: outside, agent: "claude", model: "m", permissionMode: "default" });
      const duck = store.duckForSession(s.id, project.id)!;
      return streams.join(duck.id, view);
    };
    const settled = () =>
      vi.waitFor(() => expect(store.listWorkspaces(project.id).map((w) => w.state)).toEqual(["ready"]), {
        timeout: 20_000,
      });
    return { base, root, outside, store, project, streams, asked, join, settled, workspaces, support };
  }

  it(
    "runs the copies and the setup on the first join, and joining again runs nothing",
    { timeout: 60_000 },
    async () => {
      const r = outsideRig();
      await r.join();
      await r.settled();
      expect(fs.readFileSync(path.join(r.outside, ".env"), "utf8")).toBe("SECRET=pond\n");
      expect(fs.readFileSync(path.join(r.outside, "setup.log"), "utf8")).toBe("ran\n");
      expect(r.asked).toEqual([["echo ran >> setup.log"]]);

      // Leave and join the same folder again: no second copy, no second setup, no second question.
      fs.rmSync(path.join(r.outside, ".env"));
      const row = r.store.listWorkspaces(r.project.id)[0]!;
      r.workspaces.setUpAdopted(row);
      r.store.setWorkspaceState(row.id, "archived");
      await r.join().catch(() => undefined);
      await new Promise((res) => setTimeout(res, 300));
      expect(r.store.getWorkspace(row.id)!.state).toBe("archived");
      expect(fs.existsSync(path.join(r.outside, ".env"))).toBe(false);
      expect(fs.readFileSync(path.join(r.outside, "setup.log"), "utf8")).toBe("ran\n");
      expect(r.asked).toHaveLength(1);
    },
  );

  it(
    "never overwrites a file the working copy already has, and still asks for the repo-file commands",
    { timeout: 60_000 },
    async () => {
      const r = outsideRig();
      fs.writeFileSync(path.join(r.outside, "notes.txt"), "set up by hand\n");
      await r.join();
      await r.settled();
      expect(fs.readFileSync(path.join(r.outside, "notes.txt"), "utf8")).toBe("set up by hand\n");
      expect(fs.readFileSync(path.join(r.outside, ".env"), "utf8")).toBe("SECRET=pond\n");
      expect(r.asked).toHaveLength(1);
    },
  );

  it(
    "a damaged record means not set up yet: it asks again and still never overwrites",
    { timeout: 60_000 },
    async () => {
      const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-support-")));
      fs.writeFileSync(path.join(base, "set-up-copies.json"), "{not json");
      const r = outsideRig(base);
      fs.writeFileSync(path.join(r.outside, ".env"), "MINE=1\n");
      await r.join();
      await r.settled();
      expect(fs.readFileSync(path.join(r.outside, ".env"), "utf8")).toBe("MINE=1\n");
      expect(r.asked).toHaveLength(1);
      expect(JSON.parse(fs.readFileSync(path.join(base, "set-up-copies.json"), "utf8"))).toEqual([r.outside]);
      expect((fs.statSync(path.join(base, "set-up-copies.json")).mode & 0o777).toString(8)).toBe("600");
    },
  );
});

describe("live Streams (11.3b)", () => {
  const made: string[] = [];
  afterEach(() => {
    for (const dir of made.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
  });

  const sh = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } })
      .toString()
      .trim();

  function liveRig(extra: Partial<ConstructorParameters<typeof PondStreams>[0]> = {}) {
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-live-")));
    made.push(base);
    const root = path.join(base, "demo");
    fs.mkdirSync(root);
    sh(root, "init", "-q", "-b", "main");
    sh(root, "config", "user.email", "t@example.com");
    sh(root, "config", "user.name", "t");
    fs.writeFileSync(path.join(root, "a.txt"), "one\n");
    sh(root, "add", ".");
    sh(root, "commit", "-q", "-m", "init");
    const store = new NativeStore(":memory:");
    const workspaces = new WorkspaceManager({ store, workspacesRoot: path.join(base, "ws") });
    const project = store.createProject({ name: "demo", rootPath: root, defaultBranch: "main" });
    const placement = new Placement({ store, workspaces });
    const streams = new PondStreams({ store, placement, ...extra });
    const changes: string[] = [];
    streams.onChange((pondId) => changes.push(pondId));
    /** A Stream with a real working copy, one commit on its branch, and one Duck in it. */
    const stream = (name: string, commit = true) => {
      const dir = path.join(base, "ws", name);
      sh(root, "worktree", "add", dir, "-b", `sq/${name}`);
      if (commit) {
        fs.writeFileSync(path.join(dir, `${name}.txt`), "work\n");
        sh(dir, "add", ".");
        sh(dir, "commit", "-q", "-m", name);
      }
      const ws = store.createWorkspace({ projectId: project.id, name, path: dir, branch: `sq/${name}` });
      const s = store.createSession({
        cwd: dir,
        agent: "claude",
        model: "m",
        permissionMode: "default",
        title: name,
        workspaceId: ws.id,
      });
      const duck = store.duckForSession(s.id, project.id)!;
      return { ws, dir, duck };
    };
    return { base, root, store, project, streams, changes, stream };
  }

  const ids = (r: ReturnType<typeof liveRig>) => r.streams.streamsOf(r.project.id).map((v) => v.id);

  it("onMergedOrRemoved drops the memberships and the Stream, and tells the snapshot", () => {
    const r = liveRig();
    const a = r.stream("a");
    r.store.joinDuckStream(a.duck.id, a.ws.id);
    expect(r.store.ducksInStream(a.ws.id)).toHaveLength(1);
    r.streams.onMergedOrRemoved(a.ws.id);
    expect(r.store.ducksInStream(a.ws.id)).toEqual([]);
    expect(ids(r)).toEqual(["main"]);
    // the Duck falls back to Main
    expect(r.streams.streamsOf(r.project.id)[0]!.ducks.map((d) => d.id)).toEqual([a.duck.id]);
    expect(r.changes).toEqual([r.project.id]);
  });

  it(
    "a Stream whose branch merged into main is dropped, one with work not yet merged stays",
    { timeout: 60_000 },
    async () => {
      const r = liveRig();
      const merged = r.stream("merged");
      const open = r.stream("open");
      const fresh = r.stream("fresh", false); // a new branch is an ancestor of main too: it is not "merged"
      sh(r.root, "merge", "--no-edit", "sq/merged");
      await r.streams.checkLanded(r.project.id);
      expect(r.store.ducksInStream(merged.ws.id)).toEqual([]);
      expect(ids(r)).toEqual(expect.arrayContaining(["main", open.ws.id, fresh.ws.id]));
      expect(ids(r)).not.toContain(merged.ws.id);
      expect(r.store.ducksInStream(open.ws.id).map((d) => d.id)).toEqual([open.duck.id]);
      // the merged copy is still on disk, but the Git-only listing does not bring it back
      await r.streams.refresh(r.project.id);
      expect(r.streams.streamsOf(r.project.id).map((v) => v.branch)).not.toContain("sq/merged");
    },
  );

  it("a Stream whose working copy was removed is dropped", { timeout: 60_000 }, async () => {
    const r = liveRig();
    const gone = r.stream("gone");
    sh(r.root, "worktree", "remove", "--force", gone.dir);
    await r.streams.checkLanded(r.project.id);
    expect(r.store.ducksInStream(gone.ws.id)).toEqual([]);
    expect(ids(r)).toEqual(["main"]);
  });

  it(
    "a squash merge counts only when the pull request is confirmed, and a later commit revives the Stream",
    { timeout: 60_000 },
    async () => {
      let prMerged = false;
      const seen: boolean[] = [];
      const r = liveRig({
        mergeState: async (_project, ws, withPr) => {
          seen.push(withPr);
          const tip = sh(ws.path, "rev-parse", "HEAD");
          return { merged: withPr && prMerged, byPullRequest: withPr && prMerged, tip, base: "refs/heads/main" };
        },
      });
      const a = r.stream("a");
      await r.streams.checkLanded(r.project.id); // history only: nothing merged
      expect(ids(r)).toContain(a.ws.id);
      prMerged = true;
      await r.streams.checkLanded(r.project.id, { pullRequests: true });
      expect(ids(r)).not.toContain(a.ws.id);
      expect(seen).toEqual([false, true]);
      // the person keeps working on the branch: another commit, and the Stream is back
      fs.writeFileSync(path.join(a.dir, "more.txt"), "more\n");
      sh(a.dir, "add", ".");
      sh(a.dir, "commit", "-q", "-m", "more");
      prMerged = false;
      await r.streams.checkLanded(r.project.id);
      expect(ids(r)).toContain(a.ws.id);
    },
  );

  it("onPullRequest drops the Stream only for a merged pull request", () => {
    const r = liveRig();
    const a = r.stream("a");
    r.streams.onPullRequest(a.ws.id, "open");
    expect(ids(r)).toContain(a.ws.id);
    r.streams.onPullRequest(a.ws.id, "merged");
    expect(ids(r)).not.toContain(a.ws.id);
  });

  it(
    "a worktree added in Terminal shows within one watch tick, and stop() ends the watchers",
    { timeout: 90_000 },
    async () => {
      const r = liveRig({ watch: true, debounceMs: 50 });
      sh(r.root, "worktree", "add", path.join(r.base, "x"), "-b", "x"); // so .git/worktrees exists
      r.streams.watch(r.project.id);
      r.streams.watch(r.project.id); // idempotent
      await vi.waitFor(() => expect(r.changes.length).toBeGreaterThan(0), { timeout: 30_000 });
      r.changes.length = 0;
      sh(r.root, "worktree", "add", path.join(r.base, "y"), "-b", "y");
      await vi.waitFor(() => expect(ids(r)).toContain("git:y"), { timeout: 30_000 });
      r.streams.stop();
      await new Promise((resolve) => setTimeout(resolve, 200));
      r.changes.length = 0;
      sh(r.root, "worktree", "add", path.join(r.base, "z"), "-b", "z");
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(r.changes).toEqual([]);
    },
  );

  it("runs at most two checks at once however many Ponds change", async () => {
    let now = 0;
    let peak = 0;
    const r = liveRig({
      mergeState: async () => {
        now += 1;
        peak = Math.max(peak, now);
        await new Promise((resolve) => setTimeout(resolve, 30));
        now -= 1;
        return { merged: false, byPullRequest: false, tip: null, base: null };
      },
      runGit: async () => "",
    });
    const second = r.store.createProject({ name: "two", rootPath: path.join(r.base, "two"), defaultBranch: "main" });
    const third = r.store.createProject({ name: "three", rootPath: path.join(r.base, "three"), defaultBranch: "main" });
    for (const p of [r.project, second, third]) {
      for (const n of ["p", "q"]) {
        const dir = path.join(r.base, `${p.id}-${n}`);
        fs.mkdirSync(dir);
        r.store.createWorkspace({ projectId: p.id, name: n, path: dir, branch: `${p.id}-${n}` });
      }
    }
    await Promise.all([r.project, second, third].map((p) => r.streams.checkLanded(p.id)));
    expect(peak).toBeLessThanOrEqual(2);
    expect(peak).toBeGreaterThan(0);
  });
});
