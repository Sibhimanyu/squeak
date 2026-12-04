import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { Placement } from "./placement.js";
import { PondStreams, POND_QUIET_REFRESH_MS } from "./pond-streams.js";
import { RepoStates } from "./repo-state.js";
import { PondStreamsSnapshot } from "./pond-streams-snapshot.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

function rig(runGit: (dir: string, args: string[]) => Promise<string>, ponds = 1) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-snap-")));
  const store = new NativeStore(":memory:");
  const placement = new Placement({ store, workspaces: new WorkspaceManager({ store, workspacesRoot: base }) });
  const streams = new PondStreams({ store, placement, runGit, ttlMs: 0 });
  const ids = Array.from({ length: ponds }, (_, i) => {
    const root = path.join(base, `pond${i}`);
    fs.mkdirSync(root);
    return {
      id: store.createProject({ name: `pond${i}`, rootPath: root, defaultBranch: "main", kind: "git" }).id,
      root,
    };
  });
  return { base, store, streams, ids };
}

const porcelain = (root: string, extra: string) => `worktree ${root}\nHEAD abc\nbranch refs/heads/main\n\n${extra}`;

describe("PondStreamsSnapshot Git driver", () => {
  it("shows a Git-known worktree with its +/- counts in the next read after a background refresh", async () => {
    const r0 = rig(async () => "");
    const wt = path.join(r0.base, "outside");
    fs.mkdirSync(wt);
    const run = async (dir: string, args: string[]) =>
      args[0] === "worktree"
        ? porcelain(r0.ids[0]!.root, `worktree ${wt}\nHEAD def\nbranch refs/heads/feature\n`)
        : " 1 file changed, 5 insertions(+), 2 deletions(-)";
    const streams = new PondStreams({
      store: r0.store,
      placement: new Placement({ store: r0.store, workspaces: new WorkspaceManager({ store: r0.store }) }),
      runGit: run,
      ttlMs: 0,
    });
    const snap = new PondStreamsSnapshot({ store: r0.store, streams, ttlMs: 60_000 });
    const pond = r0.ids[0]!.id;

    const first = snap.read();
    expect(first[pond]!.map((s) => s.id)).toEqual(["main"]);
    await vi.waitFor(() => {
      const next = snap.read()[pond]!;
      expect(next.map((s) => s.branch)).toEqual(["main", "feature"]);
    });
    const feature = snap.read()[pond]![1]!;
    expect(feature).toMatchObject({ hasRow: false, path: wt, added: 5, removed: 2, ducks: [], main: false });
    expect(snap.read()[pond]![0]).toMatchObject({ hasRow: true, path: null });
  });

  it("starts at most 2 Ponds at once, none twice, and finishes them all", async () => {
    let live = 0;
    let peak = 0;
    const started: string[] = [];
    const gates: Array<() => void> = [];
    const run = async (dir: string, args: string[]) => {
      if (args[0] !== "worktree") return "";
      started.push(dir);
      live += 1;
      peak = Math.max(peak, live);
      await new Promise<void>((resolve) => gates.push(resolve));
      live -= 1;
      return `worktree ${dir}\nHEAD a\nbranch refs/heads/main\n`;
    };
    const r = rig(run, 5);
    const snap = new PondStreamsSnapshot({ store: r.store, streams: r.streams, ttlMs: 0, gitEveryMs: 0 });
    snap.read();
    snap.read(); // a second read while Ponds run or wait must not queue them again
    await vi.waitFor(() => expect(started.length).toBe(2));
    expect(peak).toBe(2);
    for (let done = 0; done < 5; done++) {
      await vi.waitFor(() => expect(gates.length).toBeGreaterThan(done));
      gates[done]!();
    }
    await vi.waitFor(() => expect(started.length).toBe(5));
    expect(peak).toBe(2);
    expect(new Set(started).size).toBe(5);
  });

  it("never waits on git: a read returns at once while a Git read hangs", () => {
    const run = (): Promise<string> => new Promise(() => undefined);
    const r = rig(run);
    const snap = new PondStreamsSnapshot({ store: r.store, streams: r.streams, ttlMs: 0 });
    const out = snap.read();
    expect(out[r.ids[0]!.id]!.map((s) => s.id)).toEqual(["main"]);
    expect(snap.read()[r.ids[0]!.id]!.length).toBe(1);
  });

  it("leaves the snapshot alone when a refresh changes nothing", async () => {
    const calls: string[] = [];
    const r = rig(async (dir, args) => {
      calls.push(args[0]!);
      return args[0] === "worktree" ? `worktree ${dir}\nHEAD a\nbranch refs/heads/main\n` : "";
    });
    const snap = new PondStreamsSnapshot({ store: r.store, streams: r.streams, ttlMs: 60_000 });
    const first = snap.read();
    await vi.waitFor(() => expect(calls).toContain("worktree"));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(snap.read()).toBe(first);
  });

  it("drops a Stream at once when its pull request is merged, and stop() reaches the watchers", () => {
    const r = rig(async () => "");
    const ws = r.store.createWorkspace({
      projectId: r.ids[0]!.id,
      name: "feat",
      path: path.join(r.base, "feat"),
      branch: "sq/feat",
    });
    const snap = new PondStreamsSnapshot({ store: r.store, streams: r.streams, ttlMs: 60_000 });
    expect(snap.read()[r.ids[0]!.id]!.map((s) => s.id)).toContain(ws.id);
    snap.pullRequest(ws.id, "merged");
    expect(snap.read()[r.ids[0]!.id]!.map((s) => s.id)).toEqual(["main"]); // the 60 s TTL did not hold the old one
    const stop = vi.spyOn(r.streams, "stop");
    snap.stop();
    expect(stop).toHaveBeenCalledOnce();
  });
});

describe("PondStreams reads from the repository only when a folder of the Pond changed", () => {
  it("skips the timer read while nothing moved, reads again after a bump, and after the quiet limit", async () => {
    let at = 1_000;
    const states = new RepoStates({ now: () => at });
    const calls: string[][] = [];
    const run = async (_dir: string, args: string[]) => {
      calls.push(args);
      return args[0] === "worktree" ? "worktree /x\nHEAD abc\nbranch refs/heads/main\n\n" : "";
    };
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-quiet-")));
    const store = new NativeStore(":memory:");
    const root = path.join(base, "pond");
    fs.mkdirSync(path.join(root, ".git"), { recursive: true });
    const project = store.createProject({ name: "pond", rootPath: root, defaultBranch: "main", kind: "git" });
    const placement = new Placement({ store, workspaces: new WorkspaceManager({ store, workspacesRoot: base }) });
    const streams = new PondStreams({
      store,
      placement,
      runGit: run,
      ttlMs: 30_000,
      now: () => at,
      repoStates: states,
    });

    await streams.refreshIfStale(project.id);
    const first = calls.length;
    expect(first).toBeGreaterThan(0);

    at += 31_000; // past the TTL, nothing changed: no process
    await streams.refreshIfStale(project.id);
    expect(calls.length).toBe(first);

    states.bump(root); // a Duck edited in the Pond's folder
    await streams.refreshIfStale(project.id);
    expect(calls.length).toBeGreaterThan(first);

    const second = calls.length;
    at += POND_QUIET_REFRESH_MS + 1; // the slow refresh for edits made outside Squeak
    await streams.refreshIfStale(project.id);
    expect(calls.length).toBeGreaterThan(second);
    fs.rmSync(base, { recursive: true, force: true });
    store.close();
  });
});
