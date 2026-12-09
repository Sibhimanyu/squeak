import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { tempRepo } from "./checkpoints.test-fixture.js";
import { RepoStates, SAFETY_REFRESH_MS, type RepoChange } from "./repo-state.js";
import { NativeStore } from "./store.js";
import type { Runner, RunnerHooks, SessionRow } from "./types.js";
import { composeForTest } from "../test-support/compose.js";

// Real git on this Mac stalls ~3 s per launch (endpoint security).
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

const git = (dir: string, ...a: string[]) => execFileSync("git", ["-C", dir, ...a], { encoding: "utf8" }).trim();

const made: RepoStates[] = [];
const states = (now?: () => number): RepoStates => {
  const s = new RepoStates(now ? { now } : {});
  made.push(s);
  return s;
};
afterEach(() => {
  while (made.length) made.pop()!.close();
});

const commit = (dir: string, file: string, text: string): void => {
  fs.writeFileSync(path.join(dir, file), text);
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", `edit ${file}`);
};

describe("RepoStates key", () => {
  it("is the same while nothing changed, and moves on a commit, a stage, a branch switch and a ref update", () => {
    const dir = tempRepo();
    const s = states();
    const seen = new Set<string>([s.key(dir)]);
    expect(s.key(dir)).toBe(s.key(dir));

    commit(dir, "a.txt", "a2\n");
    const afterCommit = s.key(dir);
    expect(seen.has(afterCommit)).toBe(false);
    seen.add(afterCommit);

    fs.writeFileSync(path.join(dir, "b.txt"), "staged\n");
    git(dir, "add", "b.txt");
    const afterStage = s.key(dir);
    expect(seen.has(afterStage)).toBe(false);
    seen.add(afterStage);

    git(dir, "checkout", "-q", "-b", "feature");
    const afterBranch = s.key(dir);
    expect(seen.has(afterBranch)).toBe(false);
    seen.add(afterBranch);

    git(dir, "branch", "other");
    expect(seen.has(s.key(dir))).toBe(false);
  });

  it("follows a linked worktree's own HEAD and index, and a folder inside the repository shares its repository", () => {
    const main = tempRepo();
    const wt = path.join(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "wt-"))), "wt");
    git(main, "worktree", "add", "-q", "-b", "side", wt);
    const s = states();
    const mainKey = s.key(main);
    const wtKey = s.key(wt);
    commit(wt, "w.txt", "w\n");
    expect(s.key(wt)).not.toBe(wtKey);
    // The commit moved a shared ref folder but not the main work tree's HEAD or index.
    expect(s.key(main).split("|").slice(0, 2)).toEqual(mainKey.split("|").slice(0, 2));

    fs.mkdirSync(path.join(main, "sub"));
    const before = s.key(main);
    s.bump(path.join(main, "sub"));
    expect(s.key(main)).not.toBe(before); // a bump in a subfolder is the repository's
    fs.rmSync(path.dirname(wt), { recursive: true, force: true });
  });
});

describe("RepoStates cached", () => {
  it("answers from the cache while the key is unchanged and computes again after a commit or an index change", async () => {
    const dir = tempRepo();
    const s = states();
    const compute = vi.fn(async () => "read");
    await s.cached(dir, "status", compute);
    await s.cached(dir, "status", compute);
    await s.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(1);

    commit(dir, "a.txt", "a2\n");
    await s.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(2);

    fs.writeFileSync(path.join(dir, "c.txt"), "c\n");
    git(dir, "add", "c.txt");
    await s.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(3);
    await s.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(3);
  });

  it("is invalidated by a bump (the host saw a Duck edit in the folder), and by the safety refresh once a minute", async () => {
    const dir = tempRepo();
    let at = 1_000;
    const s = states(() => at);
    const compute = vi.fn(async () => "read");
    await s.cached(dir, "status", compute);
    await s.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(1);

    s.bump(dir);
    await s.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(2);

    at += SAFETY_REFRESH_MS - 1;
    await s.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(2);
    at += 2;
    await s.cached(dir, "status", compute);
    expect(compute).toHaveBeenCalledTimes(3);
    await s.cached(dir, "status", compute); // one safety refresh per minute, not one per ask
    expect(compute).toHaveBeenCalledTimes(3);
  });
});

describe("RepoStates change events", () => {
  const nextChange = (s: RepoStates): Promise<RepoChange> => new Promise((resolve) => s.once("change", resolve));

  it("fs.watch announces a commit made outside the host", async () => {
    const dir = tempRepo();
    const s = states();
    s.enableWatching();
    s.key(dir); // asking starts the watch
    const told = nextChange(s);
    commit(dir, "a.txt", "changed\n");
    expect(await told).toEqual({ dir });
  });
});

const stops: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (stops.length) await stops.pop()!();
});

describe("GET /native/repo-events/stream", () => {
  it("says hello, then tells the Mac which Pond and Stream moved when git's answer may have changed", async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "repo-events-")));
    const root = path.join(dir, "app");
    const streamDir = path.join(dir, "stream");
    // Two folders that look like repositories (a `.git` folder each) are all the state cache needs.
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    fs.mkdirSync(path.join(streamDir, ".git"), { recursive: true });
    const store = new NativeStore(":memory:");
    const project = store.createProject({ name: "app", rootPath: root, defaultBranch: "main", kind: "git" });
    const ws = store.createWorkspace({
      projectId: project.id,
      name: "pip",
      path: streamDir,
      branch: "sq/pip",
    });
    const repoStates = new RepoStates();
    const tokenPath = path.join(dir, "hook-token");
    const { host, server } = composeForTest({
      store,
      dir,
      tokenPath,
      heartbeatMs: 50,
      host: {
        repoStates,
        runnerFactory: (_s: SessionRow, h: RunnerHooks): Runner => ({
          canSteer: false,
          send: async () => h.onStatus("working"),
          steer: async () => false,
          interrupt: async () => {},
          setPermissionMode: async () => {},
          close: async () => {},
        }),
      },
      workspaces: { squeakRoot: path.join(dir, "ws") },
    });
    const port = await server.start();
    const controller = new AbortController();
    stops.push(async () => {
      controller.abort();
      repoStates.close();
      await server.stop();
      await host.stop();
      store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    });
    const token = fs.readFileSync(tokenPath, "utf8").trim();

    const anon = await fetch(`http://127.0.0.1:${port}/native/repo-events/stream`);
    expect(anon.status).toBe(401);

    const res = await fetch(`http://127.0.0.1:${port}/native/repo-events/stream`, {
      headers: { "x-squeak-token": token },
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    let text = "";
    const until = async (needle: string): Promise<void> => {
      while (!text.includes(needle)) {
        const next = await reader.read();
        if (next.done) throw new Error(`stream closed before ${needle}`);
        text += new TextDecoder().decode(next.value);
      }
    };
    await until("event: hello");

    // The host saw a Duck work in the Stream's folder: a Mac that asks again gets a fresh answer.
    repoStates.bump(streamDir);
    await until("event: repo");
    expect(text).toContain(JSON.stringify({ projectId: project.id, workspaceId: ws.id }));

    repoStates.bump(root);
    await until(`data: ${JSON.stringify({ projectId: project.id })}`);
  });
});
