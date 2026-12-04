import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { PondStreams } from "./pond-streams.js";
import { Placement } from "./placement.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } })
    .toString()
    .trim();

/** A repository whose local `main` is behind `origin/main`, like the greenroom checkout. */
function rig() {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-landed-")));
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
  const calls: string[][] = [];
  const runGit = async (dir: string, args: string[]) => {
    calls.push(args);
    return execFileSync("git", args, { cwd: dir, encoding: "utf8" });
  };
  const streams = new PondStreams({ store, placement: new Placement({ store, workspaces }), runGit });
  /** A working copy with one commit of its own. */
  const worked = (branch: string): string => {
    const dir = path.join(base, branch);
    sh(root, "worktree", "add", dir, "-b", branch);
    fs.writeFileSync(path.join(dir, `${branch}.txt`), "x\n");
    sh(dir, "add", ".");
    sh(dir, "commit", "-q", "-m", branch);
    return dir;
  };
  const land = (branch: string) => sh(root, "update-ref", "refs/remotes/origin/main", sh(root, "rev-parse", branch));
  const branches = async () => {
    await streams.refresh(project.id);
    return streams
      .streamsOf(project.id)
      .filter((v) => !v.main)
      .map((v) => v.branch)
      .sort();
  };
  return { base, root, store, project, streams, calls, worked, land, branches };
}

describe("Streams Git knows about, once their branch landed", () => {
  it(
    "hides a clean copy whose branch is merged into origin/main, and shows an unmerged one",
    { timeout: 60_000 },
    async () => {
      const r = rig();
      r.worked("done");
      r.land("done"); // origin/main moves; local main stays behind
      r.worked("open"); // forked from main, has a commit origin/main lacks
      expect(await r.branches()).toEqual(["open"]);
    },
  );

  it("shows a merged copy that has uncommitted changes", { timeout: 60_000 }, async () => {
    const r = rig();
    const dir = r.worked("done");
    r.land("done");
    fs.writeFileSync(path.join(dir, "scratch.txt"), "untracked\n");
    expect(await r.branches()).toEqual(["done"]);
  });

  it(
    "shows a fresh branch sitting at the base (no work yet), including tip equal to base",
    { timeout: 60_000 },
    async () => {
      const r = rig();
      sh(r.root, "worktree", "add", path.join(r.base, "fresh"), "-b", "fresh");
      expect(await r.branches()).toEqual(["fresh"]); // no origin ref yet: measured against local main
      sh(r.root, "update-ref", "refs/remotes/origin/main", sh(r.root, "rev-parse", "fresh"));
      expect(await r.branches()).toEqual(["fresh"]); // tip equals base, but it never held work
    },
  );

  it("shows a merged copy with a chat running in its folder", { timeout: 60_000 }, async () => {
    const r = rig();
    const dir = r.worked("done");
    r.land("done");
    expect(await r.branches()).toEqual([]);
    r.store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default", title: "Pip" });
    expect(await r.branches()).toEqual(["done"]);
  });

  it(
    "measures against origin/main, not the stale local main, and does not repeat the merge check",
    { timeout: 60_000 },
    async () => {
      const r = rig();
      r.worked("done");
      r.land("done");
      await r.branches();
      r.calls.length = 0;
      await r.branches();
      expect(r.calls.filter((c) => c[0] === "merge-base" || c[0] === "reflog")).toEqual([]);
    },
  );
});
