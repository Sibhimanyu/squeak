import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { PhonePond } from "./native-phone.js";
import { MainRepoFinder, matchPond } from "./pond-match.js";
import { buildPondRoom } from "./pond-room.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const tmp = (): string => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "squeak-pond-")));
  dirs.push(dir);
  return dir;
};

const pond = (id: string, name: string, extra: Partial<PhonePond> = {}): PhonePond => ({
  id,
  name,
  shared: false,
  members: [],
  ...extra,
});

/** A main repo with a linked worktree, laid out the way `git worktree add` leaves it. */
function makeWorktree(): { main: string; worktree: string } {
  const root = tmp();
  const main = path.join(root, "repos", "greenroom");
  const worktree = path.join(root, "workspaces", "greenroom", "hong-kong");
  const admin = path.join(main, ".git", "worktrees", "hong-kong");
  fs.mkdirSync(admin, { recursive: true });
  fs.mkdirSync(worktree, { recursive: true });
  fs.writeFileSync(path.join(admin, "commondir"), "../..\n");
  fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${admin}\n`);
  return { main, worktree };
}

describe("matchPond", () => {
  const finder = () => new MainRepoFinder();

  it("matches by project id before anything else", () => {
    const ponds = [pond("a", "Shop", { projectId: "p1", folder: "/x/shop" }), pond("b", "Blog", { projectId: "p2" })];
    expect(matchPond(ponds, { projectId: "p2", cwd: "/x/shop/src", repoName: "shop" }, finder())?.id).toBe("b");
  });

  it("matches a cwd under a pond's project folder, the deepest folder winning", () => {
    const ponds = [
      pond("a", "Mono", { projectId: "p1", folder: "/work/mono" }),
      pond("b", "Mono web", { projectId: "p2", folder: "/work/mono/web" }),
    ];
    expect(matchPond(ponds, { cwd: "/work/mono/web/src" }, finder())?.id).toBe("b");
    expect(matchPond(ponds, { cwd: "/work/mono/api" }, finder())?.id).toBe("a");
    expect(matchPond(ponds, { cwd: "/work/monorepo" }, finder())).toBeNull();
  });

  it("matches a git worktree through the main repository's common dir", () => {
    const { main, worktree } = makeWorktree();
    const ponds = [pond("g", "greenroom", { projectId: "pg", folder: main })];
    expect(matchPond(ponds, { cwd: worktree, repoName: null }, finder())?.id).toBe("g");
    expect(matchPond(ponds, { cwd: path.join(worktree, "src", "deep") }, finder())?.id).toBe("g");
  });

  it("never matches by repo name, workspace name or title", () => {
    const ponds = [pond("a", "Shop", { projectId: "p1" }), pond("n", "Blog", { kind: "joined" })];
    expect(matchPond(ponds, { repoName: "shop", projectId: "other" }, finder())).toBeNull();
    expect(matchPond(ponds, { repoName: "Blog" }, finder())).toBeNull();
  });
});

/** A repo whose `.git/config` names `origin`, with an optional linked worktree kept elsewhere. */
function makeRepo(folder: string, origin: string, worktree?: string): void {
  const git = path.join(folder, ".git");
  fs.mkdirSync(git, { recursive: true });
  fs.writeFileSync(path.join(git, "config"), `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${origin}\n`);
  if (worktree) {
    const admin = path.join(git, "worktrees", path.basename(worktree));
    fs.mkdirSync(admin, { recursive: true });
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(admin, "commondir"), "../..\n");
    fs.writeFileSync(path.join(worktree, ".git"), `gitdir: ${admin}\n`);
  }
}

describe("matchPond by project identity", () => {
  it("puts a worktree of the project's repo, and a clone with the same origin, in that project's pond", () => {
    const root = tmp();
    const projectRepo = path.join(root, "squeak", "repos", "app");
    const clone = path.join(root, "conductor", "repos", "app");
    const worktree = path.join(root, "conductor", "workspaces", "app", "ushuaia");
    makeRepo(projectRepo, "git@github.com:acme/app.git");
    makeRepo(clone, "https://github.com/acme/app", worktree);
    const ponds = [pond("p", "App", { projectId: "pa", folder: projectRepo })];
    const repos = new MainRepoFinder();
    expect(matchPond(ponds, { cwd: worktree, repoName: "ushuaia" }, repos)?.id).toBe("p");
    expect(matchPond(ponds, { cwd: clone }, repos)?.id).toBe("p");
    expect(repos.repoName(worktree)).toBe("app");
  });

  it("leaves an unrelated repo in Other, even with a worktree folder named like the project", () => {
    const root = tmp();
    const projectRepo = path.join(root, "repos", "app");
    const other = path.join(root, "elsewhere", "other");
    const lookalike = path.join(root, "elsewhere", "app-ushuaia", "app");
    makeRepo(projectRepo, "git@github.com:acme/app.git");
    makeRepo(other, "git@github.com:acme/other.git", path.join(root, "wt", "app"));
    fs.mkdirSync(lookalike, { recursive: true });
    const ponds = [pond("p", "App", { projectId: "pa", folder: projectRepo })];
    const repos = new MainRepoFinder();
    expect(matchPond(ponds, { cwd: path.join(root, "wt", "app"), repoName: "app" }, repos)).toBeNull();
    expect(matchPond(ponds, { cwd: lookalike, repoName: "app" }, repos)).toBeNull();
  });
});

describe("the Pond Room view", () => {
  const OWNER = { kind: "person", id: "owner", name: "Sam" };

  const post = (seq: number, id: string, text: string, author: Record<string, unknown> = OWNER) => ({
    seq,
    id,
    author,
    kind: "message",
    level: "room",
    text,
    at: seq * 1000,
  });

  describe("buildPondRoom", () => {
    it("draws people's messages, mine on the right, a Duck's words by its chosen name", () => {
      const doc = buildPondRoom("p", {
        member: false,
        page: {
          threads: [{ sessionId: "s1", title: "icon work", name: "Pixel" }],
          posts: [
            post(1, "a", "fix the icon"),
            post(2, "b", "ok", { kind: "person", id: "m2", name: "Aarav" }),
            { ...post(3, "c", "on it", { kind: "agent", id: "s1", name: "icon work" }), sessionId: "s1" },
            { ...post(4, "d", "secret"), level: "agents" },
          ],
          tasks: [],
        },
      });
      expect(doc.items).toMatchObject([
        { t: "message", who: "You", mine: true, canTask: true },
        { t: "message", who: "Aarav", mine: false },
        { t: "message", who: "Pixel", duck: true },
      ]);
      expect(doc.items).toHaveLength(3);
      expect(doc).toMatchObject({ canPost: true, canTask: true });
    });

    it("draws a Task with its state and the routing line, and leaves dropped ones out", () => {
      const doc = buildPondRoom("p", {
        member: false,
        page: {
          posts: [post(1, "a", "make the icons crisp")],
          threads: [],
          tasks: [
            {
              id: "task:1",
              messageId: "a",
              title: "Make the icons crisp",
              text: "make the icons crisp",
              state: "working",
              suggestion: { sessionId: "s1", title: "Pixel", reason: "related to the icon work" },
              handedTo: { sessionId: "s1", title: "Pixel" },
              createdAt: 1500,
            },
            { id: "task:2", messageId: "zzz", title: "gone", state: "dropped", createdAt: 1600 },
            { id: "task:3", messageId: "b", title: "later", state: "waiting", proposed: true, createdAt: 1700 },
            {
              id: "task:4",
              messageId: "c",
              title: "shipped",
              state: "done",
              result: "Icons are crisp.",
              createdAt: 1800,
            },
          ],
        },
      });
      const tasks = doc.items.filter((i) => i.t === "task");
      expect(tasks).toMatchObject([
        {
          taskId: "task:1",
          state: "working",
          stateLabel: "Working",
          routing: "→ given to Pixel (related to the icon work)",
          canDrop: true,
        },
        { taskId: "task:3", stateLabel: "Suggested", routing: "→ a new duck", canDrop: true },
        { taskId: "task:4", state: "done", result: "Icons are crisp." },
      ]);
      expect((tasks[2] as { canDrop?: true }).canDrop).toBeUndefined();
      // The message that has a live Task is not offered Make task again.
      expect((doc.items[0] as { canTask?: true }).canTask).toBeUndefined();
    });

    it("a Member's Room is theirs by member id, read-only for Tasks, with the offline line and the reason", () => {
      const doc = buildPondRoom("p", {
        member: true,
        selfId: "m2",
        page: {
          posts: [
            post(1, "a", "hello", { kind: "person", id: "m1", name: "Sam" }),
            post(2, "b", "hi", { kind: "person", id: "m2", name: "Aarav" }),
          ],
          tasks: [{ id: "t", messageId: "a", title: "x", state: "working", createdAt: 3000 }],
          ownerOffline: { line: "Sam's Mac is offline; Ducks will pick this up when it's back" },
          canPost: false,
        },
      });
      expect(doc.items).toMatchObject([
        { t: "message", who: "Sam", mine: false },
        { t: "message", who: "You", mine: true },
        { t: "task" },
      ]);
      const flags = doc.items.map((i) => i as { canTask?: boolean; canDrop?: boolean });
      expect(flags.some((i) => i.canTask || i.canDrop)).toBe(false);
      expect(doc).toMatchObject({
        canPost: false,
        canTask: false,
        offline: "Sam's Mac is offline; Ducks will pick this up when it's back",
      });
      expect(doc.reason).toBeTruthy();
    });
  });
});
