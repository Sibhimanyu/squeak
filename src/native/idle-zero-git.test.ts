import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { parseWorktrees } from "../fleet/git-state.js";
import { gitSpawnQueue } from "../utils/spawn-queue.js";
import { tempRepo } from "./checkpoints.test-fixture.js";
import { GitActions } from "./git-actions.js";
import { mainBranchSoon } from "./main-place.js";
import { Placement } from "./placement.js";
import { PondStreams } from "./pond-streams.js";
import { parseRemoteUrl, RepoStates } from "./repo-state.js";
import { NativeStore } from "./store.js";
import type { WorkspaceManager } from "./workspaces.js";

// Real git on this Mac stalls ~3 s per launch (endpoint security).
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const git = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();
const spawns = (): number => gitSpawnQueue.started;

const made: RepoStates[] = [];
afterEach(() => {
  while (made.length) made.pop()!.close();
  vi.useRealTimers();
});
const states = (): RepoStates => {
  const s = new RepoStates();
  made.push(s);
  return s;
};

/** A repository with a linked working copy on `sq/a` and an `origin` remote. */
function repoWithCopy() {
  const dir = tempRepo();
  const copy = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "idle-wt-"))), "a");
  onTestFinished(() => fs.rmSync(path.dirname(copy), { recursive: true, force: true }));
  git(dir, "worktree", "add", "-q", "-b", "sq/a", copy);
  git(dir, "remote", "add", "origin", "https://example.com/acme/app.git");
  return { dir, copy };
}

describe("repository reads from the files, no process", () => {
  it("ref tips, the checked-out branch, the working copies and the remote agree with git, loose and packed", () => {
    const { dir, copy } = repoWithCopy();
    const rs = states();
    const agree = (): void => {
      expect(rs.refTip(dir, "refs/heads/main")).toBe(git(dir, "rev-parse", "refs/heads/main"));
      expect(rs.refTip(dir, "refs/heads/sq/a")).toBe(git(dir, "rev-parse", "refs/heads/sq/a"));
      expect(rs.refTip(dir, "refs/heads/nope")).toBeNull();
      expect(rs.refTip(dir, "refs/remotes/origin/main")).toBeNull();
      expect(rs.head(dir)).toEqual({ branch: "main", sha: git(dir, "rev-parse", "HEAD") });
      expect(rs.head(copy)).toEqual({ branch: "sq/a", sha: git(copy, "rev-parse", "HEAD") });
      const mine = parseWorktrees(rs.worktreeList(dir)!).map((w) => [w.path, w.branch]);
      const theirs = parseWorktrees(git(dir, "worktree", "list", "--porcelain")).map((w) => [w.path, w.branch]);
      expect(mine).toEqual(theirs);
      expect(rs.remoteUrl(dir)).toBe(git(dir, "remote", "get-url", "origin"));
      expect(rs.remoteUrl(copy)).toBe("https://example.com/acme/app.git"); // a linked copy shares the config
      expect(rs.remoteUrl(dir, "upstream")).toBeNull();
    };
    agree();
    git(dir, "pack-refs", "--all");
    agree();
  });

  it("reads a detached head, an unborn branch and a folder that is no repository", () => {
    const { dir } = repoWithCopy();
    const rs = states();
    const sha = git(dir, "rev-parse", "HEAD");
    git(dir, "checkout", "-q", "--detach");
    expect(rs.head(dir)).toEqual({ branch: null, sha });
    const fresh = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "idle-unborn-")));
    onTestFinished(() => fs.rmSync(fresh, { recursive: true, force: true }));
    git(fresh, "init", "-q", "-b", "main");
    expect(rs.head(fresh)).toEqual({ branch: "main", sha: null });
    const plain = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "idle-plain-")));
    onTestFinished(() => fs.rmSync(plain, { recursive: true, force: true }));
    expect(rs.head(plain)).toBeUndefined();
    expect(rs.remoteUrl(plain)).toBeUndefined();
  });

  it("leaves the remote to git when a URL rewrite could change what it reports", () => {
    expect(parseRemoteUrl('[remote "origin"]\n\turl = git@github.com:a/b.git\n', "origin")).toBe(
      "git@github.com:a/b.git",
    );
    expect(parseRemoteUrl("[core]\n\tbare = false\n", "origin")).toBeNull();
    expect(
      parseRemoteUrl('[url "ssh://x/"]\n\tinsteadOf = https://x/\n[remote "origin"]\n\turl = https://x/a\n', "origin"),
    ).toBeUndefined();
  });

  it("sees a changed remote, a new tip and a checkout at once, with no cache to wait out", () => {
    const { dir } = repoWithCopy();
    const rs = states();
    expect(rs.remoteUrl(dir)).toBe("https://example.com/acme/app.git");
    git(dir, "remote", "set-url", "origin", "https://example.com/acme/other.git");
    expect(rs.remoteUrl(dir)).toBe("https://example.com/acme/other.git");
    const before = rs.refTip(dir, "refs/heads/main");
    fs.writeFileSync(path.join(dir, "c.txt"), "c\n");
    git(dir, "add", "c.txt");
    git(dir, "commit", "-q", "-m", "next");
    expect(rs.refTip(dir, "refs/heads/main")).not.toBe(before);
    expect(rs.refTip(dir, "refs/heads/main")).toBe(git(dir, "rev-parse", "HEAD"));
    git(dir, "checkout", "-q", "-b", "other");
    expect(rs.head(dir)?.branch).toBe("other");
  });
});

describe("an idle repository costs no git process", () => {
  function pond() {
    const { dir, copy } = repoWithCopy();
    const store = new NativeStore(":memory:");
    onTestFinished(() => store.close());
    const project = store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "git" });
    store.createWorkspace({ projectId: project.id, name: "a", path: copy, branch: "sq/a" });
    const rs = states();
    const streams = new PondStreams({
      store,
      placement: new Placement({ store, workspaces: {} as WorkspaceManager }),
      repoStates: rs,
      ttlMs: 0,
    });
    return { dir, copy, project, streams, rs };
  }

  it("makes zero spawns across many polls of the Pond snapshot, the Main branch and the remote", async () => {
    const { dir, project, streams, rs } = pond();
    await streams.refresh(project.id); // the one cold read
    const before = spawns();
    for (let i = 0; i < 25; i++) {
      await streams.refreshIfStale(project.id);
      expect(await mainBranchSoon(dir)).toBe("main");
      expect(rs.remoteUrl(dir)).toBe("https://example.com/acme/app.git");
      expect(rs.worktreeList(dir)).toContain("branch refs/heads/sq/a");
    }
    expect(spawns() - before).toBe(0);
  });

  it("reads again only the folder that moved, when a commit or a ref change lands", async () => {
    const { dir, copy, project, streams } = pond();
    await streams.refresh(project.id);
    const idle = spawns();
    await streams.refreshIfStale(project.id);
    expect(spawns() - idle).toBe(0);

    fs.writeFileSync(path.join(copy, "n.txt"), "one\n");
    git(copy, "add", "n.txt"); // the Stream's index moved; Main's files did not
    const before = spawns();
    await streams.refreshIfStale(project.id);
    // That one folder only: its diff, then its Dashboard facts (ahead/behind, dirty files, the tip for its pull request).
    // Plus one: the reflog read that says whether a branch at its base ever held work of its own (merged by history).
    expect(spawns() - before).toBe(5);
    expect(streams.streamsOf(project.id).find((s) => s.branch === "sq/a")).toMatchObject({ added: 1, removed: 0 });

    git(copy, "commit", "-q", "-m", "n"); // a commit: HEAD's ref moved
    await streams.refreshIfStale(project.id);
    expect(streams.streamsOf(project.id).find((s) => s.branch === "sq/a")).toMatchObject({ added: 0 });
    const settled = spawns();
    await streams.refreshIfStale(project.id);
    expect(spawns() - settled).toBe(0);

    git(dir, "checkout", "-q", "-b", "elsewhere"); // Main's branch changed
    expect(await mainBranchSoon(dir)).toBe("elsewhere");
  });
});

describe("the pull-request answer is kept for a minute", () => {
  /** A `gh` that counts its runs in a file and answers like a signed-out one (the answer that was never kept). */
  function fakeGh(body: string) {
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "idle-gh-")));
    onTestFinished(() => fs.rmSync(folder, { recursive: true, force: true }));
    const bin = path.join(folder, "gh");
    const log = path.join(folder, "runs");
    fs.writeFileSync(bin, `#!/bin/sh\necho x >> "${log}"\n${body}\n`, { mode: 0o755 });
    const runs = (): number =>
      fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean).length : 0;
    return { bin, runs };
  }

  function setup(body: string) {
    const dir = tempRepo();
    git(dir, "checkout", "-q", "-b", "feature");
    const store = new NativeStore(":memory:");
    onTestFinished(() => store.close());
    store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "git" });
    const session = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    const gh = fakeGh(body);
    const actions = new GitActions({
      store,
      workspaces: {} as WorkspaceManager,
      send: async () => ({ queued: false }),
      ghBin: gh.bin,
      repoStates: states(),
    });
    return { dir, session, actions, gh };
  }

  it("asks GitHub once for many polls, again after 60 s, and at once when the branch tip moves", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { dir, session, actions, gh } = setup('echo "no pull requests found for branch" >&2\nexit 1');
    for (let i = 0; i < 12; i++) expect((await actions.status(session.id)).prReason).toBe("none");
    expect(gh.runs()).toBe(1);

    vi.setSystemTime(Date.now() + 30_000);
    await actions.status(session.id);
    expect(gh.runs()).toBe(1); // inside the TTL

    vi.setSystemTime(Date.now() + 100_000);
    await actions.status(session.id);
    expect(gh.runs()).toBe(2); // "no pull request" is asked again after its longer TTL

    fs.writeFileSync(path.join(dir, "f.txt"), "f\n");
    git(dir, "add", "f.txt");
    git(dir, "commit", "-q", "-m", "f");
    await actions.status(session.id);
    expect(gh.runs()).toBe(3); // a new tip is a new question, TTL or not
  });

  it("keeps a failed or timed-out answer for the TTL too, not one process per poll", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { session, actions, gh } = setup('echo "HTTP 502" >&2\nexit 1');
    for (let i = 0; i < 12; i++) expect((await actions.status(session.id)).prReason).toBe("unavailable");
    expect(gh.runs()).toBe(1);
    vi.setSystemTime(Date.now() + 61_000);
    await actions.status(session.id);
    expect(gh.runs()).toBe(2);
  });
});
