import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { tempRepo } from "./checkpoints.test-fixture.js";
import { RepoStates, SAFETY_REFRESH_MS, type RepoChange } from "./repo-state.js";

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

  it("keeps names apart, shares a run in flight, and does not keep a failure", async () => {
    const dir = tempRepo();
    const s = states();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const slow = vi.fn(async () => {
      await gate;
      return 1;
    });
    const a = s.cached(dir, "x", slow);
    const b = s.cached(dir, "x", slow);
    const other = await s.cached(dir, "y", async () => 2);
    release();
    expect(await Promise.all([a, b])).toEqual([1, 1]);
    expect(slow).toHaveBeenCalledTimes(1);
    expect(other).toBe(2);

    const flaky = vi.fn().mockRejectedValueOnce(new Error("no")).mockResolvedValue("ok");
    await expect(s.cached(dir, "f", flaky)).rejects.toThrow("no");
    await expect(s.cached(dir, "f", flaky)).resolves.toBe("ok");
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

  it("a bump is announced once, however many edits land together", async () => {
    const dir = tempRepo();
    const s = states();
    s.key(dir);
    const got: RepoChange[] = [];
    s.on("change", (c: RepoChange) => got.push(c));
    const first = nextChange(s);
    s.bump(dir);
    s.bump(dir);
    s.bump(dir);
    expect(await first).toEqual({ dir });
    expect(got).toHaveLength(1);
  });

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

describe("RepoStates hasBranch", () => {
  it("reads loose and packed refs without a process, and says null where the files cannot tell", () => {
    const dir = tempRepo();
    git(dir, "branch", "loose");
    git(dir, "branch", "packed");
    git(dir, "pack-refs", "--all", "--prune");
    git(dir, "branch", "fresh");
    const s = states();
    expect(s.hasBranch(dir, "main")).toBe(true);
    expect(s.hasBranch(dir, "packed")).toBe(true); // only in packed-refs
    expect(s.hasBranch(dir, "fresh")).toBe(true); // loose
    expect(s.hasBranch(dir, "mai")).toBe(false); // a prefix is not the branch
    expect(s.hasBranch(dir, "gone")).toBe(false);
    git(dir, "branch", "-D", "packed");
    expect(s.hasBranch(dir, "packed")).toBe(false);
    const plain = fs.mkdtempSync(path.join(os.tmpdir(), "not-a-repo-"));
    expect(s.hasBranch(plain, "main")).toBeNull();
    fs.rmSync(plain, { recursive: true, force: true });
  });
});
