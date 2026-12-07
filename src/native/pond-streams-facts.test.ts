import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { PondStreams, type StreamPr } from "./pond-streams.js";
import { PondStreamsSnapshot, streamWire } from "./pond-streams-snapshot.js";
import { Placement } from "./placement.js";
import { NativeStore } from "./store.js";
import { WorkspaceManager } from "./workspaces.js";

const sh = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, stdio: "pipe", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" } })
    .toString()
    .trim();

/** A repository whose local `main` is behind `origin/main`, with temp worktrees; git runs for real in temp folders only. */
function rig(opts: { pullRequest?: (folder: string, workspaceId?: string) => Promise<StreamPr | null> } = {}) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pond-facts-")));
  const root = path.join(base, "demo");
  fs.mkdirSync(root);
  sh(root, "init", "-q", "-b", "main");
  sh(root, "config", "user.email", "t@example.com");
  sh(root, "config", "user.name", "t");
  fs.writeFileSync(path.join(root, "a.txt"), "one\n");
  sh(root, "add", ".");
  sh(root, "commit", "-q", "-m", "init");
  const store = new NativeStore(":memory:");
  const workspaces = new WorkspaceManager({ store, squeakRoot: path.join(base, "ws") });
  const project = store.createProject({ name: "demo", rootPath: root, defaultBranch: "main" });
  let t = 1_000_000;
  const advance = (ms: number): void => void (t += ms);
  const runGit = async (dir: string, args: string[]) =>
    execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  const streams = new PondStreams({
    store,
    placement: new Placement({ store, workspaces }),
    runGit,
    now: () => t,
    ...(opts.pullRequest ? { pullRequest: opts.pullRequest } : {}),
  });
  const worked = (branch: string): string => {
    const dir = path.join(base, branch);
    sh(root, "worktree", "add", dir, "-b", branch);
    fs.writeFileSync(path.join(dir, `${branch}.txt`), "x\n");
    sh(dir, "add", ".");
    sh(dir, "commit", "-q", "-m", branch);
    return dir;
  };
  const land = (branch: string) => sh(root, "update-ref", "refs/remotes/origin/main", sh(root, "rev-parse", branch));
  const view = async (match: (v: { main: boolean; branch: string }) => boolean) => {
    await streams.refresh(project.id);
    return streams.streamsOf(project.id).find(match)!;
  };
  return { base, root, store, project, streams, worked, land, view, advance };
}

describe("per-Stream Git facts", () => {
  it(
    "reads ahead/behind origin/main and dirty files for Main, a Stream with a row and a git-only copy",
    { timeout: 60_000 },
    async () => {
      const r = rig();
      const rowDir = r.worked("row");
      r.store.createWorkspace({ projectId: r.project.id, name: "row", path: rowDir, branch: "row" });
      const outside = r.worked("outside");
      r.land("outside"); // origin/main is now one commit ahead of the fork point, containing `outside`
      fs.writeFileSync(path.join(rowDir, "scratch.txt"), "u\n");
      fs.writeFileSync(path.join(rowDir, "a.txt"), "changed\n");
      fs.writeFileSync(path.join(r.root, "main-dirty.txt"), "u\n");
      await r.streams.refresh(r.project.id);
      const views = r.streams.streamsOf(r.project.id);
      const main = views.find((v) => v.main)!;
      const row = views.find((v) => v.branch === "row")!;
      // Main is on `main`: nothing of its own ahead, the landed commit behind, one untracked file.
      expect([main.aheadOfBase, main.behindBase, main.dirtyFiles]).toEqual([0, 1, 1]);
      // `row` forked before the landing: one commit of its own, one behind, two files touched.
      expect([row.aheadOfBase, row.behindBase, row.dirtyFiles]).toEqual([1, 1, 2]);
      // `outside` is merged and clean: hidden, not listed.
      expect(views.find((v) => v.branch === "outside")).toBeUndefined();
      expect(outside).toBeTruthy();
      const open = r.worked("open"); // cut from main, now behind origin
      await r.streams.refresh(r.project.id);
      const gitOnly = r.streams.streamsOf(r.project.id).find((v) => v.branch === "open")!;
      expect(gitOnly.hasRow).toBe(false);
      expect([gitOnly.aheadOfBase, gitOnly.behindBase, gitOnly.dirtyFiles]).toEqual([1, 1, 0]);
      expect(open).toBeTruthy();
    },
  );

  it("is null and 0 until the first read, and streamsOf runs no git for it", async () => {
    const r = rig();
    const main = r.streams.streamsOf(r.project.id)[0]!;
    expect([main.aheadOfBase, main.behindBase, main.dirtyFiles]).toEqual([null, null, 0]);
    expect(main.pr).toBeUndefined();
  });

  it(
    "carries the pull request, asks for it only for branches ahead of the base, and holds the answer per tip",
    { timeout: 60_000 },
    async () => {
      const pullRequest = vi.fn(
        async (): Promise<StreamPr | null> => ({ number: 7, state: "open", checks: "running" }),
      );
      const r = rig({ pullRequest });
      const dir = r.worked("feat");
      r.store.createWorkspace({ projectId: r.project.id, name: "feat", path: dir, branch: "feat" });
      const feat = await r.view((v) => v.branch === "feat");
      expect(feat.pr).toEqual({ number: 7, state: "open", checks: "running" });
      // What a done post records is read from the same memo, with no git and no network.
      expect(r.streams.cachedPullRequest(dir)).toEqual({ number: 7, state: "open", checks: "running" });
      expect(r.streams.cachedPullRequest(r.root)).toBeNull();
      // Main is not ahead of origin/main: GitHub is not asked about it.
      expect(pullRequest).toHaveBeenCalledTimes(1);
      expect(pullRequest).toHaveBeenCalledWith(dir, expect.any(String));
      expect((await r.view((v) => v.main)).pr).toBeUndefined();
      // Same tip, running checks: read again only after a minute.
      r.advance(10_000);
      await r.streams.refresh(r.project.id);
      expect(pullRequest).toHaveBeenCalledTimes(1);
      r.advance(60_000);
      await r.streams.refresh(r.project.id);
      expect(pullRequest).toHaveBeenCalledTimes(2);
      // A commit is a new tip: asked at once.
      fs.writeFileSync(path.join(dir, "more.txt"), "m\n");
      sh(dir, "add", ".");
      sh(dir, "commit", "-q", "-m", "more");
      await r.streams.refresh(r.project.id);
      expect(pullRequest).toHaveBeenCalledTimes(3);
    },
  );

  it(
    "holds a settled pull request for five minutes and survives a reader that throws",
    { timeout: 60_000 },
    async () => {
      let fail = false;
      const pullRequest = vi.fn(async (): Promise<StreamPr | null> => {
        if (fail) throw new Error("gh down");
        return { number: 9, state: "merged", checks: "passing" };
      });
      const r = rig({ pullRequest });
      const dir = r.worked("feat");
      r.store.createWorkspace({ projectId: r.project.id, name: "feat", path: dir, branch: "feat" });
      await r.streams.refresh(r.project.id);
      r.advance(200_000);
      await r.streams.refresh(r.project.id);
      expect(pullRequest).toHaveBeenCalledTimes(1);
      r.advance(200_000);
      fail = true;
      const feat = await r.view((v) => v.branch === "feat");
      expect(pullRequest).toHaveBeenCalledTimes(2);
      expect(feat.pr).toBeUndefined(); // the failure reads as unknown, and the Stream is still listed with its other facts
      expect(feat.aheadOfBase).toBe(1);
    },
  );

  it("puts the facts on the wire and the landed count on Main only", { timeout: 60_000 }, async () => {
    const pullRequest = async (): Promise<StreamPr | null> => ({ number: 3, state: "open", checks: "passing" });
    const r = rig({ pullRequest });
    const dir = r.worked("feat");
    r.store.createWorkspace({ projectId: r.project.id, name: "feat", path: dir, branch: "feat" });
    r.worked("gone");
    r.land("gone");
    await r.streams.refresh(r.project.id);
    const snapshot = new PondStreamsSnapshot({ store: r.store, streams: r.streams });
    const wire = snapshot.read()[r.project.id]!;
    const main = wire.find((w) => w.main)!;
    const feat = wire.find((w) => w.branch === "feat")!;
    expect(main.landedLeftovers).toBe(1);
    expect(feat).not.toHaveProperty("landedLeftovers");
    expect(feat).toMatchObject({ aheadOfBase: 1, dirtyFiles: 0, pr: { number: 3, state: "open", checks: "passing" } });
    expect(JSON.parse(JSON.stringify(streamWire(r.streams.streamsOf(r.project.id)[0]!)))).toHaveProperty("behindBase");
    expect(feat.pr).not.toHaveProperty("url"); // GitHub gave none: the Mac hides Open PR
  });

  it("carries the pull request's url on the wire, from the same read as its state", { timeout: 60_000 }, async () => {
    const url = "https://github.com/o/r/pull/4";
    const pullRequest = vi.fn(
      async (): Promise<StreamPr | null> => ({ number: 4, state: "open", checks: "none", url }),
    );
    const r = rig({ pullRequest });
    const dir = r.worked("feat");
    r.store.createWorkspace({ projectId: r.project.id, name: "feat", path: dir, branch: "feat" });
    await r.streams.refresh(r.project.id);
    const wire = new PondStreamsSnapshot({ store: r.store, streams: r.streams }).read()[r.project.id]!;
    expect(wire.find((w) => w.branch === "feat")!.pr).toEqual({ number: 4, state: "open", checks: "none", url });
    expect(pullRequest).toHaveBeenCalledTimes(1);
  });
});
