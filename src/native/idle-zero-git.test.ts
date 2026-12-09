import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { parseWorktrees } from "../fleet/git-state.js";
import { gitSpawnQueue } from "../utils/spawn-queue.js";
import { tempRepo } from "./checkpoints.test-fixture.js";
import { GitActions, parseStatusV2 } from "./git-actions.js";
import { SessionHost, type HostEvent } from "./host.js";
import { mainBranchSoon } from "./main-place.js";
import { Placement } from "./placement.js";
import { PondStreams } from "./pond-streams.js";
import { RepoStates } from "./repo-state.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";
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
});

describe("GET /native/sessions/:id/git answers from the cache while nothing changed", () => {
  it("runs no git process for a repeat read, and reads again after a commit or an index change", async () => {
    const dir = tempRepo();
    const store = new NativeStore(":memory:");
    onTestFinished(() => store.close());
    store.createProject({ name: "app", rootPath: dir, defaultBranch: "main", kind: "git" });
    const session = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    const actions = new GitActions({
      store,
      workspaces: {} as WorkspaceManager,
      send: async () => ({ queued: false }),
      ghBin: null,
      repoStates: states(),
    });
    const first = await actions.status(session.id);
    expect(first).toMatchObject({ branch: "main", dirty: 0 });

    const before = spawns();
    for (let i = 0; i < 5; i++) expect(await actions.status(session.id)).toEqual(first);
    expect(spawns() - before).toBe(0);

    fs.writeFileSync(path.join(dir, "a.txt"), "a2\n");
    git(dir, "add", "a.txt");
    expect((await actions.status(session.id)).dirty).toBe(1);

    git(dir, "commit", "-q", "-m", "second");
    expect((await actions.status(session.id)).dirty).toBe(0);
    const settled = spawns();
    await actions.status(session.id);
    expect(spawns() - settled).toBe(0);
  });

  it("stores the turn's files at its end, serves them without git, and fills older turns in behind the request", async () => {
    const dir = tempRepo();
    const repoStates = states();
    const store = new NativeStore(":memory:");
    let latest: { hooks: RunnerHooks } | undefined;
    let delivered: (() => void) | undefined;
    const host = new SessionHost({
      store,
      repoStates,
      runnerFactory: (_s: SessionRow, hooks: RunnerHooks): Runner => ({
        canSteer: false,
        send: async (_text, o) => {
          await o?.after;
          latest = { hooks };
          hooks.onStatus("working");
          delivered?.();
        },
        steer: async () => false,
        interrupt: async () => {},
        setPermissionMode: async () => {},
        close: async () => {},
      }),
    });
    onTestFinished(async () => {
      await host.stop();
      store.close();
    });
    const s = store.createSession({ cwd: dir, agent: "claude", model: "m", permissionMode: "default" });
    const got = new Promise<void>((resolve) => (delivered = resolve));
    await host.send(s.id, "first", { origin: { kind: "outside" } });
    await got;
    fs.writeFileSync(path.join(dir, "a.txt"), "a2\n");
    fs.writeFileSync(path.join(dir, "new.txt"), "n\n");
    latest!.hooks.onMessage("agent", "assistant", { type: "assistant", uuid: "u-1" });
    await new Promise<void>((resolve) => {
      const onEvent = (e: HostEvent): void => {
        if (e.type === "status" && e.sessionId === s.id && e.status === "idle") {
          host.off("event", onEvent);
          resolve();
        }
      };
      host.on("event", onEvent);
      latest!.hooks.onTurnEnd("idle");
    });

    await vi.waitFor(
      () =>
        expect(
          store
            .turnFiles(s.id)
            .get(1)
            ?.map((f) => f.path)
            .sort(),
        ).toEqual(["a.txt", "new.txt"]),
      { timeout: 30_000 },
    );

    const before = spawns();
    const turns = await host.turns(s.id);
    expect(spawns() - before).toBe(0);
    expect(turns[0]!.files.map((f) => `${f.status} ${f.path}`).sort()).toEqual(["A new.txt", "M a.txt"]);

    rawDbForTests(store).exec("DELETE FROM turn_files");
    const cold = await host.turns(s.id);
    expect(cold[0]!.files).toEqual([]);
    await vi.waitFor(() => expect(store.turnFiles(s.id).get(1)).toHaveLength(2), { timeout: 30_000 });
    expect((await host.turns(s.id))[0]!.files).toHaveLength(2);
  });
});

describe("parseStatusV2", () => {
  it("agrees with the old porcelain count on a real repository", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "status-v2-"));
    try {
      git(dir, "init", "-q", "-b", "main");
      fs.writeFileSync(path.join(dir, "a file.ts"), "x\n");
      fs.writeFileSync(path.join(dir, "b.ts"), "x\n");
      git(dir, "add", "-A");
      git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
      fs.appendFileSync(path.join(dir, "a file.ts"), "y\n");
      fs.mkdirSync(path.join(dir, ".context"));
      fs.writeFileSync(path.join(dir, ".context", "n.md"), "n\n");
      fs.writeFileSync(path.join(dir, "new one.ts"), "n\n");
      git(dir, "mv", "b.ts", "c.ts");
      const v2 = parseStatusV2(git(dir, "status", "--porcelain=v2", "--branch", "--untracked-files=all"));
      const old = git(dir, "status", "--porcelain", "--untracked-files=all")
        .split("\n")
        .filter((l) => l && !l.slice(3).startsWith(".context/")).length;
      expect(v2.branch).toBe("main");
      expect(v2.upstream).toBeNull();
      expect(v2.dirty).toBe(old);
      expect(v2.dirty).toBe(3);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
