import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { NativeStore } from "./store.js";
import { RepoPickers, WorkspaceSources, type Runner } from "./workspace-sources.js";
import { WorkspaceManager } from "./workspaces.js";

// Real git on this Mac stalls ~3 s per launch (endpoint security), so a test that spawns a dozen git processes
// outruns the 20 s default; it still fails, just not early.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();

/** origin (bare) with main and feature, a clone as the project, a store and a manager. */
function setup(gh: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-sources-"));
  const seed = path.join(dir, "seed");
  fs.mkdirSync(seed);
  git(seed, "init", "-q", "-b", "main");
  git(seed, "config", "user.email", "t@t");
  git(seed, "config", "user.name", "t");
  fs.writeFileSync(path.join(seed, "a.txt"), "a\n");
  git(seed, "add", ".");
  git(seed, "commit", "-qm", "one");
  git(seed, "checkout", "-qb", "feature");
  fs.writeFileSync(path.join(seed, "b.txt"), "b\n");
  git(seed, "add", ".");
  git(seed, "commit", "-qm", "two");
  git(seed, "checkout", "-q", "main");
  const origin = path.join(dir, "origin.git");
  git(dir, "clone", "-q", "--bare", seed, origin);
  const root = path.join(dir, "proj");
  git(dir, "clone", "-q", origin, root);
  const store = new NativeStore(":memory:");
  const workspaces = new WorkspaceManager({ store, squeakRoot: path.join(dir, "ws"), gitUser: "t" });
  const project = workspaces.addProject(root);
  const calls: string[][] = [];
  const run: Runner = (file, args, cwd, timeoutMs) => {
    if (file === "gh") {
      calls.push(args);
      const key = `${args[0]} ${args[2]}`;
      const answer = gh[key];
      return Promise.resolve(
        answer === undefined
          ? { code: 1, stdout: "", stderr: "no such thing" }
          : { code: 0, stdout: JSON.stringify(answer), stderr: "" },
      );
    }
    return new Promise((resolve) =>
      execFile(file, args, { cwd, timeout: timeoutMs }, (e, stdout, stderr) =>
        resolve({ code: e ? 1 : 0, stdout: String(stdout), stderr: String(stderr) }),
      ),
    );
  };
  const sources = new WorkspaceSources({ store, workspaces, run, ghBin: "gh" });
  return { dir, store, workspaces, project, sources, calls, root };
}

describe("workspace sources", () => {
  it("checks out an existing branch from origin as is, and never renames it", async () => {
    const { store, project, sources } = setup();
    const { workspace } = await sources.create(project.id, { kind: "branch", branch: "origin/feature" });
    expect(workspace.branch).toBe("feature");
    expect(git(workspace.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("feature");
    expect(fs.existsSync(path.join(workspace.path, "b.txt"))).toBe(true);
    expect(store.branchRenamePending(workspace.id)).toBe(false);
    // A branch lives in one worktree only.
    await expect(sources.create(project.id, { kind: "branch", branch: "feature" })).rejects.toThrow(
      /already checked out/,
    );
    await expect(sources.create(project.id, { kind: "branch", branch: "nope" })).rejects.toThrow(/no branch nope/);
    await expect(sources.create(project.id, { kind: "branch", branch: "--upload-pack=x" })).rejects.toThrow(
      /not a branch/,
    );
  });

  it("cuts a new branch from another base, which becomes the target", async () => {
    const { store, project, sources } = setup();
    const { workspace } = await sources.create(project.id, { kind: "base", branch: "feature" });
    expect(workspace.branch).toBe(`t/${workspace.name}`);
    expect(fs.existsSync(path.join(workspace.path, "b.txt"))).toBe(true);
    expect(store.getTargetBranch(workspace.id)).toBe("feature");
    expect(store.branchRenamePending(workspace.id)).toBe(true);
  });

  it("opens a pull request's head branch with its base as the target; refuses forks", async () => {
    const { store, project, sources } = setup({
      "pr 7": { headRefName: "feature", baseRefName: "main", isCrossRepository: false, title: "Add b", state: "OPEN" },
      "pr 8": { headRefName: "x", baseRefName: "main", isCrossRepository: true, title: "Fork", state: "OPEN" },
    });
    const made = await sources.create(project.id, { kind: "pr", number: 7 });
    expect(made.workspace.branch).toBe("feature");
    expect(made.title).toBe("#7 Add b");
    expect(store.getTargetBranch(made.workspace.id)).toBeNull();
    await expect(sources.create(project.id, { kind: "pr", number: 8 })).rejects.toThrow(/fork/);
    await expect(sources.create(project.id, { kind: "pr", number: 9 })).rejects.toThrow(/GitHub said/);
  });

  it("names an issue's branch after it and suggests a first message that closes it", async () => {
    const { store, project, sources } = setup({
      "issue 12": { title: "Fix the login bug!", body: "Steps...", url: "https://github.com/o/r/issues/12" },
    });
    const made = await sources.create(project.id, { kind: "issue", number: 12 });
    expect(made.workspace.branch).toBe("t/12-fix-the-login-bug");
    expect(made.prompt).toContain("Work on issue #12: Fix the login bug!");
    expect(made.prompt).toContain('"Fixes #12"');
    expect(store.branchRenamePending(made.workspace.id)).toBe(false);
  });

  it("clones into its own Pond folder (<slug>/main); a given folder keeps the clone there and an existing clone is just added", async () => {
    const { dir, sources, root } = setup();
    // The fake runner clones from the local project instead of the network.
    const local = new WorkspaceSources({
      store: sources["options"].store,
      workspaces: sources["options"].workspaces,
      run: (file, args, cwd) => {
        const dest = args[args.length - 1]!;
        execFileSync("git", ["clone", "-q", root, dest], { cwd });
        return Promise.resolve({ code: 0, stdout: "", stderr: "" });
      },
    });
    const p = await local.clone("owner/proj");
    expect(p.name).toBe("proj");
    expect(p.rootPath).toBe(fs.realpathSync(path.join(dir, "ws", "proj", "main")));
    // The same repository again is a second Pond; its folder name takes -2.
    const again = await local.clone("https://github.com/owner/proj.git");
    expect(again.id).not.toBe(p.id);
    expect(again.rootPath).toBe(fs.realpathSync(path.join(dir, "ws", "proj-2", "main")));
    // A folder the person names keeps the clone where it is; asking again adds the same one.
    const kept = await local.clone("owner/proj", path.join(dir, "elsewhere"), "Kept");
    expect(kept.rootPath).toBe(fs.realpathSync(path.join(dir, "elsewhere", "proj")));
    expect((await local.clone("owner/proj", path.join(dir, "elsewhere"))).id).toBe(kept.id);
    await expect(local.clone("/etc")).rejects.toThrow(/owner\/repo/);
  });
});

const realRun: Runner = (file, args, cwd, timeoutMs) =>
  new Promise((resolve) =>
    execFile(file, args, { cwd, timeout: timeoutMs }, (e, stdout, stderr) =>
      resolve({ code: e ? 1 : 0, stdout: String(stdout), stderr: String(stderr) }),
    ),
  );

describe("pickers", () => {
  it("lists branches newest first, local and origin deduped, with current and checked-out flags", async () => {
    const { store, project, workspaces } = setup();
    git(project.rootPath, "branch", "local-only");
    workspaces.createWorkspace(project.id, undefined, undefined, "in-tree");
    const pickers = new RepoPickers({ store, run: realRun });
    const { branches } = await pickers.branches(project.id);
    const by = Object.fromEntries(branches.map((b) => [b.name, b]));
    expect(branches.map((b) => b.name).filter((n) => n === "main")).toHaveLength(1);
    expect(by.main).toMatchObject({ remote: true, current: true, checkedOut: true });
    expect(by.feature).toMatchObject({ remote: true, current: false, checkedOut: false });
    expect(by["local-only"]).toMatchObject({ remote: false, checkedOut: false });
    expect(by["in-tree"]).toMatchObject({ remote: false, checkedOut: true });
    expect(by.HEAD).toBeUndefined();
    const times = branches.map((b) => Date.parse(b.lastCommitAt!));
    expect(times).toEqual([...times].sort((a, b) => b - a));
    // No fetch unless asked.
    const calls: string[][] = [];
    const spy = new RepoPickers({ store, run: (f, a, c, t) => (calls.push(a), realRun(f, a, c, t)) });
    await spy.branches(project.id);
    expect(calls.some((a) => a[0] === "fetch")).toBe(false);
    await spy.branches(project.id, { fetch: true });
    expect(calls.find((a) => a[0] === "fetch")).toEqual(["fetch", "--prune"]);
    await expect(pickers.branches("nope")).rejects.toThrow(/No such project/);
  });

  it("lists pull requests and issues through gh, cached 60 s; a missing gh is data, not an error", async () => {
    const { store, project } = setup();
    let now = 1_000_000;
    const asked: string[][] = [];
    const run: Runner = (_f, args) => {
      asked.push(args);
      return Promise.resolve({
        code: 0,
        stdout: JSON.stringify([
          {
            number: 1,
            title: "Old",
            author: { login: "a" },
            updatedAt: "2026-01-01T00:00:00Z",
            headRefName: "x",
            isCrossRepository: false,
            url: "u1",
          },
          {
            number: 2,
            title: "New",
            author: { login: "b" },
            updatedAt: "2026-02-01T00:00:00Z",
            headRefName: "y",
            isCrossRepository: true,
            url: "u2",
          },
        ]),
        stderr: "",
      });
    };
    const pickers = new RepoPickers({ store, run, ghBin: "gh", now: () => now });
    const pulls = await pickers.pulls(project.id);
    expect(pulls.available).toBe(true);
    expect(pulls.items.map((i) => i.number)).toEqual([2, 1]);
    expect(pulls.items[0]).toEqual({
      number: 2,
      title: "New",
      author: "b",
      updatedAt: "2026-02-01T00:00:00Z",
      branch: "y",
      fork: true,
      url: "u2",
    });
    expect(asked[0]).toEqual([
      "pr",
      "list",
      "--json",
      "number,title,author,updatedAt,headRefName,isCrossRepository,url",
      "--limit",
      "50",
    ]);
    await pickers.pulls(project.id);
    expect(asked).toHaveLength(1);
    now += 61_000;
    await pickers.pulls(project.id);
    expect(asked).toHaveLength(2);
    const issues = await pickers.issues(project.id);
    expect(issues.items[0]).not.toHaveProperty("branch");
    expect(asked[2]![0]).toBe("issue");

    expect(await new RepoPickers({ store, ghBin: null }).pulls(project.id)).toEqual({
      items: [],
      available: false,
      reason: "GitHub CLI isn't installed",
    });
    const failing = (stderr: string) =>
      new RepoPickers({ store, ghBin: "gh", run: () => Promise.resolve({ code: 1, stdout: "", stderr }) });
    expect(
      (await failing("To get started with GitHub CLI, please run:  gh auth login").issues(project.id)).reason,
    ).toBe("not signed in to GitHub CLI");
    expect((await failing("no git remotes found").issues(project.id)).reason).toBe("no GitHub remote");
    expect((await failing("boom").issues(project.id)).available).toBe(false);
  });
});
