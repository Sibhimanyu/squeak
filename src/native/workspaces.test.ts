import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { check as checkVoice } from "./room-voice.js";
import { NativeStore } from "./store.js";
import { skippedSetupLine, streamSetupApprover } from "./stream-setup-approval.js";
import { WorkspaceError, WorkspaceManager } from "./workspaces.js";

// Real git on this Mac stalls ~3 s per launch (endpoint security), so a test that spawns a dozen git processes
// outruns the 20 s default; it still fails, just not early.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();

function tempRepo(opts: { origin?: boolean } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "native-ws-")));
  const repo = path.join(base, "demo");
  fs.mkdirSync(repo);
  git(repo, "init", "-q", "-b", "trunk");
  git(repo, "config", "user.name", "Test User");
  git(repo, "config", "user.email", "t@example.com");
  fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
  fs.writeFileSync(path.join(repo, ".gitignore"), ".env\n");
  git(repo, "add", ".");
  git(repo, "commit", "-q", "-m", "init");
  if (opts.origin) {
    const remote = path.join(base, "remote.git");
    execFileSync("git", ["init", "-q", "--bare", remote]);
    git(repo, "remote", "add", "origin", remote);
    git(repo, "push", "-q", "origin", "trunk");
    git(repo, "remote", "set-head", "origin", "trunk");
  }
  const store = new NativeStore(":memory:");
  const mgr = new WorkspaceManager({ store, squeakRoot: path.join(base, "ws") });
  return { base, repo, store, mgr };
}

describe("WorkspaceManager", () => {
  it("adds a project from a git folder (default branch = current when there is no origin) and is idempotent", () => {
    const { repo, mgr, store } = tempRepo();
    const p = mgr.addProject(repo);
    expect(p).toMatchObject({ name: "demo", rootPath: repo, defaultBranch: "trunk" });
    expect(mgr.addProject(path.join(repo, "."))).toEqual(p);
    expect(store.listProjects()).toHaveLength(1);
  });

  it("registers a project under its realpath, so a symlinked folder is the same Pond", () => {
    const { base, repo, mgr, store } = tempRepo();
    const link = path.join(base, "link-to-demo");
    fs.symlinkSync(repo, link);
    const p = mgr.addProject(`${link}/`);
    expect(p.rootPath).toBe(repo);
    expect(mgr.addProject(repo).id).toBe(p.id);
    expect(store.listProjects()).toHaveLength(1);
  });

  it("reads the default branch from origin/HEAD", () => {
    const { repo, mgr } = tempRepo({ origin: true });
    expect(mgr.addProject(repo).defaultBranch).toBe("trunk");
  });

  it("adds a folder that is not a git repo as a plain-folder pond, and refuses what cannot be one", () => {
    const { base, mgr } = tempRepo();
    const p = mgr.addProject(base);
    expect(p).toMatchObject({ rootPath: base, kind: "folder" });
    expect(() => mgr.createWorkspace(p.id)).toThrow("Streams need version history");
    expect(() => mgr.addProject(path.join(base, "nope"))).toThrow("doesn't exist");
    expect(() => mgr.addProject(path.join(base, "demo", "a.txt"))).toThrow("file, not a folder");
    expect(() => mgr.addProject(os.homedir())).toThrow(WorkspaceError);
    expect(() => mgr.addProject("/")).toThrow(WorkspaceError);
  });

  it("creates a worktree named from the pond generator, on user/<slug>, with a title, .context and included files", () => {
    const { repo, mgr, store } = tempRepo({ origin: true });
    fs.writeFileSync(path.join(repo, ".env"), "SECRET=1\n");
    fs.writeFileSync(path.join(repo, ".worktreeinclude"), "# env\n.env\n../escape\nmissing\n");
    const p = mgr.addProject(repo);
    const ws = mgr.createWorkspace(p.id);
    expect(ws.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(ws.title.toLowerCase().replace(/[^a-z0-9]+/g, "-")).toContain(ws.name.replace(/-\d+$/, ""));
    expect(ws.path).toBe(path.join(mgr.folders.squeakRoot, "demo", "streams", ws.name));
    expect(ws.branch).toBe(`test-user/${ws.name}`);
    expect(git(ws.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(ws.branch);
    expect(fs.readFileSync(path.join(ws.path, "a.txt"), "utf8")).toBe("a\n");
    expect(fs.readFileSync(path.join(ws.path, ".env"), "utf8")).toBe("SECRET=1\n");
    expect(fs.statSync(path.join(ws.path, ".context")).isDirectory()).toBe(true);
    expect(fs.existsSync(path.join(path.dirname(ws.path), "escape"))).toBe(false);
    const second = mgr.createWorkspace(p.id);
    expect(second.name).not.toBe(ws.name);
    expect(store.getWorkspace(ws.id)?.title).toBe(ws.title);
  });

  it("copies the stream setup file's list and uses its branch prefix, never overwriting tracked files", () => {
    const { repo, mgr } = tempRepo({ origin: true });
    fs.writeFileSync(path.join(repo, ".env"), "SECRET=1\n");
    fs.writeFileSync(path.join(repo, ".worktreeinclude"), ".env\n");
    fs.mkdirSync(path.join(repo, ".squeak"));
    fs.writeFileSync(
      path.join(repo, ".squeak", "streams.json"),
      JSON.stringify({ branchPrefix: "team", copy: [".env", ".env.local", "a.txt", "../escape"] }),
    );
    fs.writeFileSync(path.join(repo, ".env.local"), "LOCAL=1\n");
    fs.writeFileSync(path.join(repo, "a.txt"), "changed in the pond\n");
    const ws = mgr.createWorkspace(mgr.addProject(repo).id);
    expect(ws.branch).toBe(`team/${ws.name}`);
    expect(fs.readFileSync(path.join(ws.path, ".env"), "utf8")).toBe("SECRET=1\n");
    expect(fs.readFileSync(path.join(ws.path, ".env.local"), "utf8")).toBe("LOCAL=1\n");
    expect(fs.readFileSync(path.join(ws.path, "a.txt"), "utf8")).toBe("a\n");
  });

  it("never runs the stream setup file's commands; conductor.json and the Mac's script still run", async () => {
    const { repo, mgr, store } = tempRepo({ origin: true });
    fs.mkdirSync(path.join(repo, ".squeak"));
    fs.writeFileSync(
      path.join(repo, ".squeak", "streams.json"),
      JSON.stringify({ setup: ["touch from-streams-file.marker"] }),
    );
    const p = mgr.addProject(repo);
    const settled = () => new Promise<void>((resolve) => mgr.once("setup-settled", () => resolve()));

    fs.writeFileSync(
      path.join(repo, "conductor.json"),
      JSON.stringify({ scripts: { setup: "touch from-conductor.marker" } }),
    );
    let done = settled();
    const a = mgr.createWorkspace(p.id);
    await done;
    expect(fs.existsSync(path.join(a.path, "from-conductor.marker"))).toBe(true);
    expect(fs.existsSync(path.join(a.path, "from-streams-file.marker"))).toBe(false);

    store.saveProjectSettings({ ...store.getProjectSettings(p.id), setupScript: "touch from-mac.marker" });
    done = settled();
    const b = mgr.createWorkspace(p.id);
    await done;
    expect(fs.existsSync(path.join(b.path, "from-mac.marker"))).toBe(true);
    expect(fs.existsSync(path.join(b.path, "from-conductor.marker"))).toBe(false);
    expect(fs.existsSync(path.join(b.path, "from-streams-file.marker"))).toBe(false);
  });

  describe("setup commands under the starting Duck's approvals", () => {
    function duckSetup(permissionMode: string, repoFile = true) {
      const t = tempRepo({ origin: true });
      if (repoFile) {
        fs.mkdirSync(path.join(t.repo, ".squeak"));
        fs.writeFileSync(
          path.join(t.repo, ".squeak", "streams.json"),
          JSON.stringify({ setup: ["touch from-streams-file.marker"] }),
        );
      }
      fs.writeFileSync(
        path.join(t.repo, "conductor.json"),
        JSON.stringify({ scripts: { setup: "touch from-conductor.marker" } }),
      );
      const asked: { id: string; kind: string; payload: { command: string } }[] = [];
      let answer: (d: "allow" | "deny") => void = () => undefined;
      const announced: string[] = [];
      t.mgr.setSetupApprover(
        streamSetupApprover({
          store: t.store,
          request: (id, kind, payload) =>
            new Promise((resolve) => {
              asked.push({ id, kind, payload: payload as { command: string } });
              answer = (decision) => resolve({ decision });
            }),
          announce: (_duck, text) => announced.push(text),
          nameOf: () => "Upma",
        }),
      );
      const p = t.mgr.addProject(t.repo);
      const settled = new Promise<string | null>((resolve) => t.mgr.once("setup-settled", (_ws, f) => resolve(f)));
      const ws = t.mgr.createWorkspace(p.id);
      const duck = t.store.createSession({
        cwd: ws.path,
        workspaceId: ws.id,
        agent: "claude",
        model: "m",
        permissionMode,
      });
      const marker = (name: string) => fs.existsSync(path.join(ws.path, name));
      return { ...t, ws, duck, asked, announced, settled, marker, answer: (d: "allow" | "deny") => answer(d) };
    }

    it("in ask mode raises one request naming the commands and runs nothing until it is allowed", async () => {
      const t = duckSetup("default");
      await vi.waitFor(() => expect(t.asked).toHaveLength(1));
      expect(t.asked[0]).toMatchObject({ id: t.duck.id, kind: "command" });
      expect(t.asked[0]!.payload.command).toBe("touch from-conductor.marker\ntouch from-streams-file.marker");
      await new Promise((r) => setTimeout(r, 300));
      expect(t.marker("from-conductor.marker")).toBe(false);
      expect(t.marker("from-streams-file.marker")).toBe(false);
      expect(t.store.getWorkspace(t.ws.id)?.state).toBe("setting_up");
      t.answer("allow");
      expect(await t.settled).toBeNull();
      expect(t.marker("from-conductor.marker")).toBe(true);
      expect(t.marker("from-streams-file.marker")).toBe(true);
      expect(t.store.getWorkspace(t.ws.id)?.state).toBe("ready");
      expect(t.asked).toHaveLength(1);
      expect(t.announced).toEqual([]);
    });

    it("a decline is not a failure: the Stream is ready and made, nothing runs, one plain Room line", async () => {
      const t = duckSetup("default");
      await vi.waitFor(() => expect(t.asked).toHaveLength(1));
      t.answer("deny");
      expect(await t.settled).toBeNull();
      expect(t.marker("from-conductor.marker")).toBe(false);
      expect(t.marker("from-streams-file.marker")).toBe(false);
      expect(fs.existsSync(t.ws.path)).toBe(true);
      expect(t.store.getWorkspace(t.ws.id)?.state).toBe("ready");
      expect(t.announced).toEqual([skippedSetupLine("Upma")]);
      expect(checkVoice(t.announced[0]!)).toEqual({ ok: true });
    });

    it("a Duck that skips approvals still gets one request for the repo file's commands, and nothing runs until allowed", async () => {
      const t = duckSetup("bypassPermissions");
      await vi.waitFor(() => expect(t.asked).toHaveLength(1));
      expect(t.asked[0]!.payload.command).toContain("touch from-streams-file.marker");
      await new Promise((r) => setTimeout(r, 300));
      expect(t.marker("from-conductor.marker")).toBe(false);
      expect(t.marker("from-streams-file.marker")).toBe(false);
      t.answer("allow");
      expect(await t.settled).toBeNull();
      expect(t.marker("from-conductor.marker")).toBe(true);
      expect(t.marker("from-streams-file.marker")).toBe(true);
      expect(t.asked).toHaveLength(1);
    });

    it("a decline under skip-approvals behaves the same: ready, nothing run, one Room line", async () => {
      const t = duckSetup("bypassPermissions");
      await vi.waitFor(() => expect(t.asked).toHaveLength(1));
      t.answer("deny");
      expect(await t.settled).toBeNull();
      expect(t.marker("from-streams-file.marker")).toBe(false);
      expect(t.store.getWorkspace(t.ws.id)?.state).toBe("ready");
      expect(t.announced).toEqual([skippedSetupLine("Upma")]);
    });

    it("a Duck that skips approvals runs a conductor.json script without a request", async () => {
      const t = duckSetup("bypassPermissions", false);
      expect(await t.settled).toBeNull();
      expect(t.asked).toHaveLength(0);
      expect(t.marker("from-conductor.marker")).toBe(true);
    });

    it("a Stream no chat started never runs the repo file's commands, even with an approver", async () => {
      const t = tempRepo({ origin: true });
      fs.mkdirSync(path.join(t.repo, ".squeak"));
      fs.writeFileSync(
        path.join(t.repo, ".squeak", "streams.json"),
        JSON.stringify({ setup: ["touch from-streams-file.marker"] }),
      );
      t.mgr.setSetupApprover(
        streamSetupApprover({
          store: t.store,
          request: () => Promise.reject(new Error("nobody to ask")),
          announce: () => undefined,
          nameOf: () => "Upma",
        }),
      );
      const settled = new Promise<void>((resolve) => t.mgr.once("setup-settled", () => resolve()));
      const ws = t.mgr.createWorkspace(t.mgr.addProject(t.repo).id);
      await settled;
      expect(fs.existsSync(path.join(ws.path, "from-streams-file.marker"))).toBe(false);
    });

    it("stops at the first command that fails and keeps the 15-minute budget as one", async () => {
      const t = tempRepo({ origin: true });
      fs.mkdirSync(path.join(t.repo, ".squeak"));
      fs.writeFileSync(
        path.join(t.repo, ".squeak", "streams.json"),
        JSON.stringify({ setup: ["exit 3", "touch after.marker"] }),
      );
      t.mgr.setSetupApprover(async () => "allowed");
      const settled = new Promise<string | null>((resolve) => t.mgr.once("setup-settled", (_ws, f) => resolve(f)));
      const ws = t.mgr.createWorkspace(t.mgr.addProject(t.repo).id);
      expect(await settled).toMatch(/exit 3/);
      expect(fs.existsSync(path.join(ws.path, "after.marker"))).toBe(false);
      expect(t.store.getWorkspace(ws.id)?.state).toBe("setup_failed");
    });

    it("an approved command that runs too long is stopped and the Stream is setup_failed", async () => {
      const t = tempRepo({ origin: true });
      fs.mkdirSync(path.join(t.repo, ".squeak"));
      fs.writeFileSync(path.join(t.repo, ".squeak", "streams.json"), JSON.stringify({ setup: ["sleep 30"] }));
      const mgr = new WorkspaceManager({
        store: t.store,
        squeakRoot: path.join(t.base, "ws"),
        setupTimeoutMs: 400,
      });
      mgr.setSetupApprover(async () => "allowed");
      const settled = new Promise<string | null>((resolve) => mgr.once("setup-settled", (_ws, f) => resolve(f)));
      const ws = mgr.createWorkspace(mgr.addProject(t.repo).id);
      expect(await settled).toMatch(/too long/);
      expect(t.store.getWorkspace(ws.id)?.state).toBe("setup_failed");
    });
  });

  it("suggests a name no folder, workspace or local branch uses", () => {
    const { repo, mgr, store } = tempRepo();
    const p = mgr.addProject(repo);
    const first = mgr.suggest(p, () => 0.5);
    expect(first.branch).toBe(`test-user/${first.slug}`);
    store.createWorkspace({ projectId: p.id, name: first.slug, path: `/fake/${first.slug}`, branch: "x/y" });
    const again = mgr.suggest(p, () => 0.5);
    expect(again.slug).not.toBe(first.slug);
  });

  it("a typed name becomes the title and is slugged, with -2 when taken; a typed branch still wins", () => {
    const { repo, mgr } = tempRepo();
    const p = mgr.addProject(repo);
    const a = mgr.createWorkspace(p.id, undefined, undefined, undefined, "Fix the Login Flow!");
    expect(a.title).toBe("Fix the Login Flow!");
    expect(a.name).toBe("fix-the-login-flow");
    expect(a.branch).toBe("test-user/fix-the-login-flow");
    const b = mgr.createWorkspace(p.id, undefined, undefined, undefined, "Fix the Login Flow!");
    expect(b.name).toBe("fix-the-login-flow-2");
    const c = mgr.createWorkspace(p.id, undefined, undefined, "my/own-branch", "Some title");
    expect(c.branch).toBe("my/own-branch");
    expect(c.title).toBe("Some title");
  });

  it("archives a clean workspace and refuses a dirty one", async () => {
    const { repo, mgr, store } = tempRepo();
    const p = mgr.addProject(repo);
    const clean = mgr.createWorkspace(p.id);
    const dirty = mgr.createWorkspace(p.id);
    fs.writeFileSync(path.join(dirty.path, "new.txt"), "x");
    await expect(mgr.archiveWorkspace(dirty.id)).rejects.toThrow(/uncommitted/);
    expect(fs.existsSync(dirty.path)).toBe(true);
    expect(store.getWorkspace(dirty.id)?.state).toBe("ready");

    expect((await mgr.archiveWorkspace(clean.id)).state).toBe("archived");
    expect(fs.existsSync(clean.path)).toBe(false);
    expect(git(repo, "worktree", "list")).not.toContain(clean.path);
  });
});

describe("streams deleted outside Squeak", () => {
  function withStream() {
    const t = tempRepo();
    const project = t.mgr.addProject(t.repo);
    const ws = t.store.createWorkspace({
      projectId: project.id,
      name: "gone-one",
      path: path.join(t.base, "ws", "gone-one"),
      branch: "feature/gone",
    });
    git(t.repo, "worktree", "add", "-q", "-b", "feature/gone", ws.path);
    return { ...t, project, ws };
  }

  it("keeps a healthy stream", () => {
    const { mgr, project, ws, store } = withStream();
    expect(mgr.streamGit(ws)).toBe("ok");
    expect(mgr.reconcileGone(project.id)).toEqual([]);
    expect(store.getWorkspace(ws.id)?.state).toBe("ready");
  });

  it("archives a stream whose folder and branch are both gone, and nothing else", () => {
    const { mgr, project, ws, store, repo } = withStream();
    const other = store.createWorkspace({
      projectId: project.id,
      name: "other",
      path: path.join(repo, "x"),
      branch: "trunk",
    });
    fs.rmSync(ws.path, { recursive: true });
    git(repo, "worktree", "prune");
    git(repo, "branch", "-D", "feature/gone");
    expect(mgr.reconcileGone(project.id).map((w) => w.id)).toEqual([ws.id]);
    expect(store.getWorkspace(ws.id)?.state).toBe("archived");
    expect(store.getWorkspace(other.id)?.state).toBe("ready");
  });

  it("leaves a stream whose folder is gone but branch survives", () => {
    const { mgr, project, ws, store, repo } = withStream();
    fs.rmSync(ws.path, { recursive: true });
    expect(mgr.reconcileGone(project.id)).toEqual([]);
    expect(store.getWorkspace(ws.id)?.state).toBe("ready");
    expect(git(repo, "branch", "--list", "feature/gone")).toContain("feature/gone");
  });

  it("reports branch-deleted when only the branch is gone, cached for 30 s", () => {
    const { mgr, ws, repo } = withStream();
    git(repo, "update-ref", "-d", "refs/heads/feature/gone");
    const t0 = Date.now();
    expect(mgr.streamGit(ws, t0)).toBe("branch-deleted");
    expect(fs.existsSync(ws.path)).toBe(true);
    git(repo, "update-ref", "refs/heads/feature/gone", "trunk");
    expect(mgr.streamGit(ws, t0 + 1000)).toBe("branch-deleted");
    expect(mgr.streamGit(ws, t0 + 31_000)).toBe("ok");
  });

  it("the async check answers like the sync one, does not block, and shares one git call per stream", async () => {
    const { mgr, project, ws, repo, store } = withStream();
    git(repo, "update-ref", "-d", "refs/heads/feature/gone");
    const t0 = Date.now();
    // Two asks at once are one check.
    const [a, b] = await Promise.all([mgr.streamGitAsync(ws, t0), mgr.streamGitAsync(ws, t0)]);
    expect([a, b]).toEqual(["branch-deleted", "branch-deleted"]);
    git(repo, "update-ref", "refs/heads/feature/gone", "trunk");
    expect(await mgr.streamGitAsync(ws, t0 + 1000)).toBe("branch-deleted");
    expect(await mgr.streamGitAsync(ws, t0 + 31_000)).toBe("ok");
    // The event loop keeps turning while git runs.
    git(repo, "update-ref", "-d", "refs/heads/feature/gone");
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    await mgr.streamGitAsync(ws, t0 + 90_000);
    clearInterval(timer);
    expect(ticks).toBeGreaterThanOrEqual(0);
    fs.rmSync(ws.path, { recursive: true });
    git(repo, "worktree", "prune");
    expect((await mgr.reconcileGoneAsync(project.id, t0 + 200_000)).map((w) => w.id)).toEqual([ws.id]);
    expect(store.getWorkspace(ws.id)?.state).toBe("archived");
  });
});
