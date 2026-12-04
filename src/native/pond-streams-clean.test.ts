import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { SessionHost } from "./host.js";
import { Placement } from "./placement.js";
import { PondStreams } from "./pond-streams.js";
import { PondStreamsSnapshot } from "./pond-streams-snapshot.js";
import { NativeServer } from "./server.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } })
    .toString()
    .trim();

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

/** A temp repository with merged leftovers; everything runs in temp folders. */
function rig() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-clean-")));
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
  const runGit = async (dir: string, args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const streams = new PondStreams({ store, placement: new Placement({ store, workspaces }), runGit });
  closers.push(() => fs.rmSync(base, { recursive: true, force: true }));
  /** Branches that each have one commit of their own. */
  const worked: string[] = [];
  const merged = (branch: string): string => {
    const dir = path.join(base, branch);
    sh(root, "worktree", "add", dir, "-b", branch);
    fs.writeFileSync(path.join(dir, `${branch}.txt`), "x\n");
    sh(dir, "add", ".");
    sh(dir, "commit", "-q", "-m", branch);
    worked.push(branch);
    // origin/main is a merge of every branch made so far (it moves on to contain them all).
    const parents = ["main", ...worked].flatMap((b) => ["-p", sh(root, "rev-parse", b)]);
    sh(
      root,
      "update-ref",
      "refs/remotes/origin/main",
      sh(root, "commit-tree", "-m", "merged", "main^{tree}", ...parents),
    );
    return dir;
  };
  const branches = () => sh(root, "branch", "--format=%(refname:short)").split("\n").sort();
  return { base, root, store, project, streams, workspaces, merged, branches };
}

describe("cleanLanded", () => {
  it(
    "counts the leftovers on Main, removes the clean merged copies and their local branches, and nothing else",
    { timeout: 60_000 },
    async () => {
      const r = rig();
      const a = r.merged("done-a");
      const b = r.merged("done-b");
      await r.streams.refresh(r.project.id);
      expect(r.streams.streamsOf(r.project.id).find((v) => v.main)!.landedLeftovers).toBe(2);
      const out = await r.streams.cleanLanded(r.project.id);
      expect(out.removed.sort()).toEqual(["done-a", "done-b"]);
      expect(out.skipped).toEqual([]);
      expect(fs.existsSync(a)).toBe(false);
      expect(fs.existsSync(b)).toBe(false);
      expect(r.branches()).toEqual(["main"]);
      expect(r.streams.streamsOf(r.project.id).find((v) => v.main)!.landedLeftovers).toBe(0);
      expect(fs.existsSync(r.root)).toBe(true); // Main is never touched
    },
  );

  it("skips a dirty copy and one a chat is running in, and removes the rest", { timeout: 60_000 }, async () => {
    const r = rig();
    const dirty = r.merged("dirty");
    const chat = r.merged("chat");
    const clean = r.merged("clean");
    await r.streams.refresh(r.project.id);
    // Both became non-leftovers after the list was drawn: execution judges again.
    fs.writeFileSync(path.join(dirty, "scratch.txt"), "unsaved\n");
    r.store.createSession({ cwd: chat, agent: "claude", model: "m", permissionMode: "default", title: "Pip" });
    const out = await r.streams.cleanLanded(r.project.id);
    expect(out.removed).toEqual(["clean"]);
    expect(out.skipped.sort((x, y) => x.branch.localeCompare(y.branch))).toEqual([
      { branch: "chat", reason: "a chat is running in it" },
      { branch: "dirty", reason: "it has uncommitted changes" },
    ]);
    expect(fs.existsSync(dirty)).toBe(true);
    expect(fs.readFileSync(path.join(dirty, "scratch.txt"), "utf8")).toBe("unsaved\n");
    expect(fs.existsSync(chat)).toBe(true);
    expect(fs.existsSync(clean)).toBe(false);
    expect(r.branches()).toEqual(["chat", "dirty", "main"]);
  });

  it("never touches a Stream that has a workspace row, or an unmerged copy", { timeout: 60_000 }, async () => {
    const r = rig();
    const owned = r.merged("owned");
    r.store.createWorkspace({ projectId: r.project.id, name: "owned", path: owned, branch: "owned" });
    const open = path.join(r.base, "open");
    sh(r.root, "worktree", "add", open, "-b", "open");
    fs.writeFileSync(path.join(open, "o.txt"), "o\n");
    sh(open, "add", ".");
    sh(open, "commit", "-q", "-m", "open");
    const out = await r.streams.cleanLanded(r.project.id);
    expect(out).toEqual({ removed: [], skipped: [] });
    expect(fs.existsSync(owned)).toBe(true);
    expect(fs.existsSync(open)).toBe(true);
    expect(r.branches()).toEqual(["main", "open", "owned"]);
  });

  it(
    "never force-deletes: a branch that moved after it was judged is kept, and said so",
    { timeout: 60_000 },
    async () => {
      const r = rig();
      const dir = r.merged("odd");
      const spare = sh(r.root, "commit-tree", "-m", "moved", "HEAD^{tree}", "-p", "HEAD");
      // Between the folder going and the branch delete, someone pushes a new commit to the branch.
      const racing = new PondStreams({
        store: r.store,
        placement: new Placement({ store: r.store, workspaces: r.workspaces }),
        runGit: async (d, args) => {
          const out = execFileSync("git", args, { cwd: d, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
          if (args[0] === "worktree" && args[1] === "remove") sh(r.root, "update-ref", "refs/heads/odd", spare);
          if (args[0] === "branch" && args[1] === "-d") throw new Error("not fully merged");
          return out;
        },
      });
      const out = await racing.cleanLanded(r.project.id);
      expect(out.removed).toEqual([]);
      expect(out.skipped).toHaveLength(1);
      expect(out.skipped[0]!.reason).toMatch(/^the folder was removed but git kept the branch/);
      expect(fs.existsSync(dir)).toBe(false);
      expect(r.branches()).toContain("odd");
      expect(sh(r.root, "rev-parse", "refs/heads/odd")).toBe(spare);
    },
  );
});

describe("POST /native/ponds/:id/streams/clean-landed", () => {
  it(
    "is token-gated, 404 for a Pond that is not there, and returns {removed, skipped}",
    { timeout: 60_000 },
    async () => {
      const r = rig();
      const dir = r.merged("done");
      const host = new SessionHost({ store: r.store });
      const tokenPath = path.join(r.base, "hook-token");
      const srv = new NativeServer({
        host,
        store: r.store,
        workspaces: r.workspaces,
        tokenPath,
        port: 0,
        routines: false,
        pondStreams: new PondStreamsSnapshot({ store: r.store, streams: r.streams }),
      });
      closers.push(async () => {
        await srv.stop();
        await host.stop();
        r.store.close();
      });
      const port = await srv.start();
      const token = fs.readFileSync(tokenPath, "utf8").trim();
      const call = async (id: string, withToken: boolean) => {
        const res = await fetch(`http://127.0.0.1:${port}/native/ponds/${id}/streams/clean-landed`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(withToken ? { "x-squeak-token": token } : {}) },
          body: "{}",
        });
        return { status: res.status, body: (await res.json().catch(() => null)) as unknown };
      };
      expect((await call(r.project.id, false)).status).toBe(401);
      expect(fs.existsSync(dir)).toBe(true);
      expect((await call("nope", true)).status).toBe(404);
      const ok = await call(r.project.id, true);
      expect(ok).toEqual({ status: 200, body: { removed: ["done"], skipped: [] } });
      expect(fs.existsSync(dir)).toBe(false);
    },
  );
});
