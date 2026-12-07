import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { PondStreams } from "./pond-streams.js";
import { PondStreamsSnapshot } from "./pond-streams-snapshot.js";
import { createWorkState, memoryWorkStore, type DuckView, type WorkReader } from "./work-state/index.js";
import { rawDbForTests } from "./store-test-support.js";
import { composeForTest } from "../test-support/compose.js";

const DAY = 24 * 60 * 60 * 1000;

const closers: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (closers.length) await closers.pop()!();
});

const sh = (cwd: string, args: string[], at?: number) =>
  execFileSync("git", args, {
    cwd,
    stdio: "pipe",
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: "/dev/null",
      ...(at !== undefined
        ? { GIT_COMMITTER_DATE: `${Math.floor(at / 1000)} +0000`, GIT_AUTHOR_DATE: `${Math.floor(at / 1000)} +0000` }
        : {}),
    },
  })
    .toString()
    .trim();

/** A fake WorkReader: Duck id to what work-state would say about it. */
function fakeWork(
  states: Record<string, Partial<DuckView>> = {},
): WorkReader & { set: (id: string, v: Partial<DuckView>) => void } {
  const view = (id: string): DuckView => ({
    id,
    pond: "p",
    sessionId: "",
    working: false,
    ducklings: [],
    version: 1,
    changedAt: 0,
    ...states[id],
  });
  return {
    duck: (id) => view(id),
    task: () => null,
    ducksOf: () => Object.keys(states).map(view),
    watch: () => () => undefined,
    set: (id, v) => void (states[id] = { ...states[id], ...v }),
  };
}

function rig(work?: WorkReader) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-finished-")));
  const root = path.join(base, "demo");
  fs.mkdirSync(root);
  sh(root, ["init", "-q", "-b", "main"]);
  sh(root, ["config", "user.email", "t@example.com"]);
  sh(root, ["config", "user.name", "t"]);
  fs.writeFileSync(path.join(root, "a.txt"), "one\n");
  sh(root, ["add", "."]);
  sh(root, ["commit", "-q", "-m", "init"]);
  const runGit = async (dir: string, args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const graph = composeForTest({
    dir: base,
    tokenPath: path.join(base, "hook-token"),
    routines: false,
    workspaces: { squeakRoot: path.join(base, "ws") },
    pondStreams: { runGit, ...(work ? { work } : {}) },
  });
  const { store, workspaces, placement } = graph;
  const project = store.createProject({ name: "demo", rootPath: root, defaultBranch: "main" });
  const streams = new PondStreams({ store, placement, workspaces, runGit, ...(work ? { work } : {}) });
  closers.push(() => fs.rmSync(base, { recursive: true, force: true }));
  /** A Stream with a workspace row, one commit of its own made at `commitAt`; `mergedAt` merges it into origin/main then. */
  const stream = (branch: string, o: { commitAt: number; mergedAt?: number }) => {
    const dir = path.join(base, branch);
    sh(root, ["worktree", "add", dir, "-b", branch]);
    fs.writeFileSync(path.join(dir, `${branch}.txt`), "x\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", branch], o.commitAt);
    const ws = store.createWorkspace({ projectId: project.id, name: branch, path: dir, branch });
    // A Stream with no Duck reads as created when its row was made: pin that to the commit.
    rawDbForTests(store)
      .prepare("UPDATE workspaces SET created_at=? WHERE id=?")
      .run(new Date(o.commitAt).toISOString(), ws.id);
    if (o.mergedAt !== undefined) {
      // Each merge is a new commit on top of origin/main (or main, the first time), so earlier merges keep their dates.
      let top = "main";
      try {
        top = sh(root, ["rev-parse", "--verify", "refs/remotes/origin/main"]);
      } catch {
        // no remote main yet
      }
      const parents = [top, branch].flatMap((b) => ["-p", sh(root, ["rev-parse", b])]);
      sh(root, [
        "update-ref",
        "refs/remotes/origin/main",
        sh(root, ["commit-tree", "-m", "merged", "main^{tree}", ...parents], o.mergedAt),
      ]);
    }
    return { dir, ws };
  };
  const duckIn = (name: string, workspaceId: string, state?: "open" | "closed") => {
    const s = store.createSession({
      cwd: root,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: name,
      workspaceId,
    });
    const d = store.duckForSession(s.id, project.id)!;
    store.updateDuck(d.id, { name, ...(state ? { state } : {}) });
    store.joinDuckStream(d.id, workspaceId);
    return { s, d };
  };
  const branches = () => sh(root, ["branch", "--format=%(refname:short)"]).split("\n").sort();
  return { base, root, store, project, streams, graph, stream, duckIn, branches };
}

describe("a Stream's duckList is its count and its ids", () => {
  it("lists every Duck, open ones first, closed ones after, with the state work-state gave", () => {
    const work = fakeWork();
    const r = rig(work);
    const { ws } = r.stream("feature", { commitAt: Date.now() });
    const working = r.duckIn("Working", ws.id);
    const asking = r.duckIn("Asking", ws.id);
    const idle = r.duckIn("Idle", ws.id);
    const closed = Array.from({ length: 5 }, (_, i) => r.duckIn(`Gone${i}`, ws.id, "closed"));
    work.set(working.d.id, { working: true, changedAt: 3 });
    work.set(asking.d.id, { need: { kind: "question", requestId: "r", text: "?", options: [] }, changedAt: 2 });
    const view = r.streams.streamsOf(r.project.id).find((v) => v.id === ws.id)!;
    expect(view.duckList).toHaveLength(8);
    expect(view.openDucks).toBe(3);
    expect(view.closedDucks).toBe(5);
    expect(view.openDucks + view.closedDucks).toBe(view.duckList.length);
    expect(view.ducks.map((d) => d.id)).toEqual(view.duckList.map((d) => d.id));
    expect(
      view.duckList
        .slice(0, 3)
        .map((d) => d.id)
        .sort(),
    ).toEqual([working.d.id, asking.d.id, idle.d.id].sort());
    expect(view.duckList.slice(3).every((d) => d.state === "closed")).toBe(true);
    expect(view.duckList.find((d) => d.id === working.d.id)).toMatchObject({ state: "working", name: "Working" });
    expect(view.duckList.find((d) => d.id === asking.d.id)).toMatchObject({
      state: "needs_you",
      statusLine: "Needs you",
    });
    expect(view.duckList.find((d) => d.id === idle.d.id)!.state).toBe("open");
    expect(view.duckList.find((d) => d.id === closed[0]!.d.id)!.statusLine).toMatch(/^Closed/);
    expect(closed).toHaveLength(5);
  });

  it("is what the wire carries: ducks ids equal duckList ids, counts agree, Main carries finishedCount", async () => {
    const r = rig(fakeWork());
    const { ws } = r.stream("old", { commitAt: Date.now() - 40 * DAY });
    const done = r.duckIn("Done", ws.id, "closed");
    rawDbForTests(r.store)
      .prepare("UPDATE sessions SET updated_at=? WHERE id=?")
      .run(new Date(Date.now() - 40 * DAY).toISOString(), done.s.id);
    const snapshot = new PondStreamsSnapshot({ store: r.store, streams: r.streams });
    await r.streams.refresh(r.project.id);
    const wire = snapshot.read()[r.project.id]!;
    const main = wire[0]!;
    const old = wire.find((s) => s.id === ws.id)!;
    expect(old.ducks).toEqual(old.duckList!.map((d) => d.id));
    expect(old.openDucks).toBe(0);
    expect(old.closedDucks).toBe(1);
    expect(old.phase).toBe("finished");
    expect(old.phaseReason).toBe("stale");
    expect(old.canCleanUp).toBe(true);
    expect(main.canCleanUp).toBe(false);
    expect(old.duckList![0]).toMatchObject({ now: null, taskId: null });
    expect(main.phase).toBe("active");
    expect(main.finishedCount).toBe(1);
    expect(old.finishedCount).toBeUndefined();
  });

  it("with no reader given every Duck reads open; a closed Duck is closed", () => {
    const r = rig();
    const { ws } = r.stream("s", { commitAt: Date.now() });
    const d = r.duckIn("Pip", ws.id, "closed");
    const view = r.streams.streamsOf(r.project.id).find((v) => v.id === ws.id)!;
    expect(view.duckList.map((x) => [x.id, x.state])).toEqual([[d.d.id, "closed"]]);
  });

  it("draws a working Duck from a real WorkState: a turn started is working, a turn ended is open", () => {
    const base = rig();
    const { ws } = base.stream("s", { commitAt: Date.now() });
    const busy = base.duckIn("Busy", ws.id);
    const calm = base.duckIn("Calm", ws.id);
    const work = createWorkState({
      store: memoryWorkStore({
        ducks: {
          [busy.s.id]: { pond: base.project.id, duckId: busy.d.id },
          [calm.s.id]: { pond: base.project.id, duckId: calm.d.id },
        },
      }),
    });
    const at = Date.now();
    work.apply({
      t: "turn.started",
      session: busy.s.id,
      seq: 1,
      turnId: "t1",
      origin: { kind: "outside" },
      text: "go",
      at,
    });
    work.apply({
      t: "turn.started",
      session: calm.s.id,
      seq: 1,
      turnId: "t2",
      origin: { kind: "outside" },
      text: "go",
      at,
    });
    work.apply({ t: "turn.ended", session: calm.s.id, seq: 2, turnId: "t2", outcome: "done", at: at + 1 });
    const streams = new PondStreams({
      store: base.store,
      placement: base.graph.placement,
      workspaces: base.graph.workspaces,
      work,
    });
    const states = Object.fromEntries(
      streams
        .streamsOf(base.project.id)
        .find((v) => v.id === ws.id)!
        .duckList!.map((x) => [x.id, x.state]),
    );
    expect(states).toEqual({ [busy.d.id]: "working", [calm.d.id]: "open" });
  });
});

describe("Active and Finished Streams of a real repository", () => {
  it("judges each Stream by its Ducks, its working tree and its commits", async () => {
    const r = rig(fakeWork());
    const recent = r.stream("recent", { commitAt: Date.now() - DAY });
    const stale = r.stream("stale", { commitAt: Date.now() - 30 * DAY });
    const dirty = r.stream("dirty", { commitAt: Date.now() - 30 * DAY });
    const withDuck = r.stream("withduck", { commitAt: Date.now() - 30 * DAY });
    const merged = r.stream("merged", { commitAt: Date.now() - 30 * DAY, mergedAt: Date.now() - 30 * DAY });
    fs.writeFileSync(path.join(dirty.dir, "scratch.txt"), "wip\n");
    r.duckIn("Pip", withDuck.ws.id);
    await r.streams.refresh(r.project.id);
    const phase = (id: string) => r.streams.streamsOf(r.project.id).find((v) => v.id === id)!.phase;
    expect(phase(recent.ws.id)).toBe("active");
    expect(phase(stale.ws.id)).toBe("finished");
    expect(phase(dirty.ws.id)).toBe("active");
    expect(phase(withDuck.ws.id)).toBe("active");
    expect(phase(merged.ws.id)).toBe("finished");
    expect(r.streams.streamsOf(r.project.id)[0]!.finishedCount).toBe(2);
  });

  it("judges a Stream with a missing folder or a broken Git link Finished, offers no clean-up, deletes nothing", async () => {
    const r = rig(fakeWork());
    // "luxembourg": the folder is still there but its `.git/worktrees/<name>` entry is gone (pruned).
    const broken = r.stream("luxembourg", { commitAt: Date.now() - DAY });
    fs.writeFileSync(path.join(broken.dir, "keep.txt"), "user data\n");
    const link = fs.readFileSync(path.join(broken.dir, ".git"), "utf8");
    const gitdir = /^gitdir:\s*(.+)$/m.exec(link)![1]!.trim();
    fs.rmSync(gitdir, { recursive: true, force: true });
    // A folder that is gone altogether.
    const gone = r.stream("gone", { commitAt: Date.now() - DAY });
    sh(r.root, ["worktree", "remove", "--force", gone.dir]);
    await r.streams.refresh(r.project.id);
    const view = (id: string) => r.streams.streamsOf(r.project.id).find((v) => v.id === id);
    for (const id of [broken.ws.id, gone.ws.id]) {
      const v = view(id);
      if (!v) continue; // a removed folder's row may already be retired from the list
      expect(v.phase).toBe("finished");
      expect(v.phaseReason).toBe("missing");
      expect(v.canCleanUp).toBe(false);
    }
    expect(view(broken.ws.id)).toBeDefined();
    const out = await r.streams.cleanFinished(r.project.id);
    expect(out.removed).toEqual([]);
    expect(fs.readFileSync(path.join(broken.dir, "keep.txt"), "utf8")).toBe("user data\n");
    expect(r.branches()).toContain("luxembourg");
  });

  it("is never Finished before Git has been read", () => {
    const r = rig(fakeWork());
    const s = r.stream("unread", { commitAt: Date.now() - 90 * DAY });
    expect(r.streams.streamsOf(r.project.id).find((v) => v.id === s.ws.id)!.phase).toBe("active");
  });
});

describe("cleanFinished", () => {
  it("removes the working copy of Finished Streams, keeps the branches, and leaves the active ones", async () => {
    const r = rig(fakeWork());
    const stale = r.stream("stale", { commitAt: Date.now() - 30 * DAY });
    const merged = r.stream("merged", { commitAt: Date.now() - 2 * DAY, mergedAt: Date.now() - DAY });
    const recent = r.stream("recent", { commitAt: Date.now() - DAY });
    const out = await r.streams.cleanFinished(r.project.id);
    expect(out.removed.sort()).toEqual(["merged", "stale"]);
    expect(out.skipped).toEqual([]);
    expect(fs.existsSync(stale.dir)).toBe(false);
    expect(fs.existsSync(merged.dir)).toBe(false);
    expect(fs.existsSync(recent.dir)).toBe(true);
    expect(r.branches()).toEqual(["main", "merged", "recent", "stale"]);
    expect(r.store.getWorkspace(stale.ws.id)!.state).toBe("archived");
    expect(r.streams.streamsOf(r.project.id).map((v) => v.branch)).toEqual(["main", "recent"]);
  });

  it("judges again now: a Stream that got changes after the list was drawn stays", async () => {
    const r = rig(fakeWork());
    const stale = r.stream("stale", { commitAt: Date.now() - 30 * DAY });
    await r.streams.refresh(r.project.id);
    fs.writeFileSync(path.join(stale.dir, "late.txt"), "unsaved\n");
    const out = await r.streams.cleanFinished(r.project.id);
    expect(out.removed).toEqual([]);
    expect(fs.readFileSync(path.join(stale.dir, "late.txt"), "utf8")).toBe("unsaved\n");
    expect(r.branches()).toContain("stale");
  });

  it("skips one with a running chat, saying so", async () => {
    const r = rig(fakeWork());
    const stale = r.stream("stale", { commitAt: Date.now() - 30 * DAY });
    const s = r.store.createSession({
      cwd: stale.dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "x",
      workspaceId: stale.ws.id,
    });
    r.store.setStatus(s.id, "working");
    const out = await r.streams.cleanFinished(r.project.id);
    expect(out).toEqual({ removed: [], skipped: [{ branch: "stale", reason: "a chat is running in it" }] });
    expect(fs.existsSync(stale.dir)).toBe(true);
  });

  it("folds the old merged leftovers in: a git-only merged copy goes too, its branch kept", async () => {
    const r = rig(fakeWork());
    const dir = path.join(r.base, "leftover");
    sh(r.root, ["worktree", "add", dir, "-b", "leftover"]);
    fs.writeFileSync(path.join(dir, "l.txt"), "x\n");
    sh(dir, ["add", "."]);
    sh(dir, ["commit", "-q", "-m", "l"]);
    sh(r.root, ["update-ref", "refs/remotes/origin/main", sh(r.root, ["rev-parse", "leftover"])]);
    await r.streams.refresh(r.project.id);
    expect(r.streams.streamsOf(r.project.id)[0]!.landedLeftovers).toBe(1);
    const out = await r.streams.cleanFinished(r.project.id);
    expect(out.removed).toEqual(["leftover"]);
    expect(fs.existsSync(dir)).toBe(false);
    expect(r.branches()).toContain("leftover");
  });
});

describe("cleanStream (the Stream page's Clean up)", () => {
  it("removes only that Stream's working copy and keeps its branch", async () => {
    const r = rig(fakeWork());
    const one = r.stream("one", { commitAt: Date.now() - 30 * DAY });
    const two = r.stream("two", { commitAt: Date.now() - 30 * DAY });
    const out = await r.streams.cleanStream(r.project.id, one.ws.id);
    expect(out).toEqual({ removed: ["one"], skipped: [] });
    expect(fs.existsSync(one.dir)).toBe(false);
    expect(fs.existsSync(two.dir)).toBe(true);
    expect(r.store.getWorkspace(one.ws.id)!.state).toBe("archived");
    expect(r.store.getWorkspace(two.ws.id)!.state).not.toBe("archived");
    expect(r.branches()).toEqual(["main", "one", "two"]);
  });

  it("refuses an Active Stream, a dirty one and Main, judged on facts read now, and the branches survive", async () => {
    const r = rig(fakeWork());
    const active = r.stream("active", { commitAt: Date.now() - DAY });
    const dirty = r.stream("dirty", { commitAt: Date.now() - 30 * DAY });
    await r.streams.refresh(r.project.id);
    expect(r.streams.streamsOf(r.project.id).find((v) => v.id === dirty.ws.id)!.canCleanUp).toBe(true);
    fs.writeFileSync(path.join(dirty.dir, "late.txt"), "unsaved\n"); // after the page was drawn
    expect(await r.streams.cleanStream(r.project.id, active.ws.id)).toEqual({
      removed: [],
      skipped: [{ branch: "active", reason: "it is active again: it has unmerged commits with recent activity" }],
    });
    expect(await r.streams.cleanStream(r.project.id, dirty.ws.id)).toEqual({
      removed: [],
      skipped: [{ branch: "dirty", reason: "it has uncommitted changes" }],
    });
    expect(await r.streams.cleanStream(r.project.id, "main")).toEqual({
      removed: [],
      skipped: [{ branch: "main", reason: "it is Main" }],
    });
    expect(fs.existsSync(active.dir)).toBe(true);
    expect(fs.readFileSync(path.join(dirty.dir, "late.txt"), "utf8")).toBe("unsaved\n");
    expect(fs.existsSync(path.join(r.root, "a.txt"))).toBe(true);
    expect(r.branches()).toEqual(["active", "dirty", "main"]);
  });

  it("refuses one with an open Duck, and answers null for a Stream or Pond that is not there", async () => {
    const r = rig(fakeWork());
    const s = r.stream("withduck", { commitAt: Date.now() - 30 * DAY });
    r.duckIn("Pip", s.ws.id);
    expect(await r.streams.cleanStream(r.project.id, s.ws.id)).toEqual({
      removed: [],
      skipped: [{ branch: "withduck", reason: "a Duck is open in it" }],
    });
    expect(fs.existsSync(s.dir)).toBe(true);
    expect(await r.streams.cleanStream(r.project.id, "nope")).toBeNull();
    expect(await r.streams.cleanStream("no-pond", s.ws.id)).toBeNull();
  });

  it("removes a git-only Finished copy through the same path, its branch kept", async () => {
    const r = rig(fakeWork());
    const dir = path.join(r.base, "outside");
    sh(r.root, ["worktree", "add", dir, "-b", "outside"]); // made outside Squeak, no commit of its own: Finished
    await r.streams.refresh(r.project.id);
    const v = r.streams.streamsOf(r.project.id).find((x) => x.branch === "outside")!;
    expect([v.hasRow, v.phase, v.phaseReason]).toEqual([false, "finished", "no-commits"]);
    expect(await r.streams.cleanStream(r.project.id, v.id)).toEqual({ removed: ["outside"], skipped: [] });
    expect(fs.existsSync(dir)).toBe(false);
    expect(r.branches()).toContain("outside");
  });
});

describe("auto-clean (cleanFinished with auto)", () => {
  it("removes a merged Stream 7 days after the merge, and not before", async () => {
    const r = rig(fakeWork());
    const old = r.stream("old", { commitAt: Date.now() - 12 * DAY, mergedAt: Date.now() - 8 * DAY });
    const fresh = r.stream("fresh", { commitAt: Date.now() - 3 * DAY, mergedAt: Date.now() - 2 * DAY });
    const out = await r.streams.cleanFinished(r.project.id, { auto: true });
    expect(out).toEqual({ removed: ["old"], skipped: [] });
    expect(fs.existsSync(old.dir)).toBe(false);
    expect(fs.existsSync(fresh.dir)).toBe(true);
    expect(r.branches()).toContain("old");
  });

  it("never touches a Stream with a running or open Duck, or uncommitted changes, however old the merge", async () => {
    const work = fakeWork();
    const r = rig(work);
    const mergedAt = Date.now() - 20 * DAY;
    const running = r.stream("running", { commitAt: Date.now() - 30 * DAY, mergedAt });
    const open = r.stream("open", { commitAt: Date.now() - 30 * DAY, mergedAt });
    const dirty = r.stream("dirty", { commitAt: Date.now() - 30 * DAY, mergedAt });
    const chat = r.stream("chat", { commitAt: Date.now() - 30 * DAY, mergedAt });
    const duck = r.duckIn("Busy", running.ws.id);
    work.set(duck.d.id, { working: true });
    r.duckIn("Idle", open.ws.id);
    fs.writeFileSync(path.join(dirty.dir, "wip.txt"), "wip\n");
    const s = r.store.createSession({
      cwd: chat.dir,
      agent: "claude",
      model: "m",
      permissionMode: "default",
      title: "c",
      workspaceId: chat.ws.id,
    });
    r.store.setStatus(s.id, "working");
    const out = await r.streams.cleanFinished(r.project.id, { auto: true });
    expect(out.removed).toEqual([]);
    for (const x of [running, open, dirty, chat]) expect(fs.existsSync(x.dir)).toBe(true);
  });

  it("runs on the snapshot's background Git read, not on a read of the snapshot", async () => {
    const r = rig(fakeWork());
    const old = r.stream("old", { commitAt: Date.now() - 12 * DAY, mergedAt: Date.now() - 8 * DAY });
    const snapshot = new PondStreamsSnapshot({
      store: r.store,
      streams: r.streams,
      autoClean: true,
      gitEveryMs: 0,
      ttlMs: 0,
    });
    snapshot.read(); // a read starts the background run but never does the clean itself
    expect(fs.existsSync(old.dir)).toBe(true);
    for (let i = 0; i < 100 && fs.existsSync(old.dir); i++) await new Promise((res) => setTimeout(res, 50));
    expect(fs.existsSync(old.dir)).toBe(false);
  });

  it("is off unless asked (tests and non-live graphs never auto-clean)", async () => {
    const r = rig(fakeWork());
    const old = r.stream("old", { commitAt: Date.now() - 12 * DAY, mergedAt: Date.now() - 8 * DAY });
    const snapshot = new PondStreamsSnapshot({ store: r.store, streams: r.streams, gitEveryMs: 0, ttlMs: 0 });
    snapshot.read();
    await r.streams.refresh(r.project.id);
    await new Promise((res) => setTimeout(res, 300));
    expect(fs.existsSync(old.dir)).toBe(true);
  });
});

describe("POST /native/ponds/:id/streams/clean-finished", () => {
  it("is token-gated, 404 for no Pond, removes Finished folders and keeps branches", { timeout: 60_000 }, async () => {
    const r = rig(fakeWork());
    const stale = r.stream("stale", { commitAt: Date.now() - 30 * DAY });
    const live = r.stream("live", { commitAt: Date.now() - DAY });
    const { host, server: srv, tokenPath } = r.graph;
    closers.push(async () => {
      await srv.stop();
      await host.stop();
      r.store.close();
    });
    const port = await srv.start();
    const token = fs.readFileSync(tokenPath, "utf8").trim();
    const call = async (id: string, withToken: boolean) => {
      const res = await fetch(`http://127.0.0.1:${port}/native/ponds/${id}/streams/clean-finished`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(withToken ? { "x-squeak-token": token } : {}) },
        body: "{}",
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as unknown };
    };
    expect((await call(r.project.id, false)).status).toBe(401);
    expect(fs.existsSync(stale.dir)).toBe(true);
    expect((await call("nope", true)).status).toBe(404);
    const ok = await call(r.project.id, true);
    expect(ok).toEqual({ status: 200, body: { removed: ["stale"], skipped: [] } });
    expect(fs.existsSync(stale.dir)).toBe(false);
    expect(fs.existsSync(live.dir)).toBe(true);
    expect(r.branches()).toEqual(["live", "main", "stale"]);
  });
});

describe("POST /native/ponds/:id/streams/:streamId/clean", () => {
  it(
    "is token-gated, 404 for no Pond or Stream, removes only that Stream and keeps its branch",
    { timeout: 60_000 },
    async () => {
      const r = rig(fakeWork());
      const one = r.stream("one", { commitAt: Date.now() - 30 * DAY });
      const two = r.stream("two", { commitAt: Date.now() - 30 * DAY });
      const live = r.stream("live", { commitAt: Date.now() - DAY });
      const { host, server: srv, tokenPath } = r.graph;
      closers.push(async () => {
        await srv.stop();
        await host.stop();
        r.store.close();
      });
      const port = await srv.start();
      const token = fs.readFileSync(tokenPath, "utf8").trim();
      const call = async (id: string, streamId: string, withToken = true) => {
        const res = await fetch(
          `http://127.0.0.1:${port}/native/ponds/${id}/streams/${encodeURIComponent(streamId)}/clean`,
          {
            method: "POST",
            headers: { "content-type": "application/json", ...(withToken ? { "x-squeak-token": token } : {}) },
            body: "{}",
          },
        );
        return { status: res.status, body: (await res.json().catch(() => null)) as unknown };
      };
      expect((await call(r.project.id, one.ws.id, false)).status).toBe(401);
      expect(fs.existsSync(one.dir)).toBe(true);
      expect((await call("nope", one.ws.id)).status).toBe(404);
      expect((await call(r.project.id, "nope")).status).toBe(404);
      expect(await call(r.project.id, live.ws.id)).toEqual({
        status: 200,
        body: {
          removed: [],
          skipped: [{ branch: "live", reason: "it is active again: it has unmerged commits with recent activity" }],
        },
      });
      expect(await call(r.project.id, one.ws.id)).toEqual({ status: 200, body: { removed: ["one"], skipped: [] } });
      expect(fs.existsSync(one.dir)).toBe(false);
      expect(fs.existsSync(two.dir)).toBe(true);
      expect(fs.existsSync(live.dir)).toBe(true);
      expect(r.branches()).toEqual(["live", "main", "one", "two"]);
    },
  );
});
