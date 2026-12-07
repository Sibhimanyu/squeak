import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  POND_FOLDERS_V1,
  formatMigrationPlan,
  planFolderMigration,
  recordMoveJournal,
  runFolderMigration,
  startFolderMigration,
  type MigrationDeps,
} from "./folder-migration.js";
import { PondFolders } from "./pond-folders.js";
import { SetUpCopies } from "./set-up-copies.js";
import { NativeStore } from "./store.js";
import { rawDbForTests } from "./store-test-support.js";
import type { SessionRow } from "./types.js";

// Real git repositories and worktrees per case: slow under a loaded full suite, as in the other real-git files.
vi.setConfig({ testTimeout: 90_000, hookTimeout: 90_000 });

// Everything here happens in a temp tree standing in for the home folder; the real ~/squeak is never read or written.

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

const claudeName = (p: string): string => p.replace(/[^A-Za-z0-9]/g, "-");

/** A temp "home" with the old layout: git Ponds in repos/, Streams in workspaces/, a loose Pond, an add-existing one. */
function fixture(options: { busy?: boolean } = {}) {
  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "folder-migration-")));
  dirs.push(home);
  const squeak = path.join(home, "squeak");
  const support = path.join(home, "support");
  fs.mkdirSync(support, { recursive: true });
  const claude = path.join(home, "claude-projects");
  fs.mkdirSync(claude);
  const store = new NativeStore(path.join(support, "native.db"));
  const repo = (dir: string): string => {
    fs.mkdirSync(dir, { recursive: true });
    git(dir, "init", "-q", "-b", "main");
    git(dir, "config", "user.email", "t@t");
    git(dir, "config", "user.name", "t");
    fs.writeFileSync(path.join(dir, "a.txt"), "a\n");
    git(dir, "add", ".");
    git(dir, "commit", "-qm", "one");
    return dir;
  };
  const stream = (
    projectId: string,
    main: string,
    folder: string,
    name: string,
    state: "ready" | "archived" = "ready",
  ) => {
    if (state === "ready") {
      fs.mkdirSync(path.dirname(folder), { recursive: true });
      git(main, "worktree", "add", "-q", "-b", `u/${name}`, folder);
    }
    return store.createWorkspace({ projectId, name, path: folder, branch: `u/${name}`, state });
  };
  const chat = (cwd: string, workspaceId: string | null = null): SessionRow =>
    store.createSession({ cwd, workspaceId, agent: "claude", model: "m", permissionMode: "default", title: "t" });

  // Alpha: cloned into repos/, two live Streams and a gone archived one.
  const alphaMain = repo(path.join(squeak, "repos", "alpha"));
  const alpha = store.createProject({ name: "Alpha", rootPath: alphaMain, defaultBranch: "main" });
  const wren = stream(alpha.id, alphaMain, path.join(squeak, "workspaces", "Alpha", "wren"), "wren");
  const otter = stream(alpha.id, alphaMain, path.join(squeak, "workspaces", "Alpha", "otter"), "otter");
  const ghost = stream(alpha.id, alphaMain, path.join(squeak, "workspaces", "Alpha", "ghost"), "ghost", "archived");
  const alphaMainChat = chat(alphaMain);
  const alphaWrenChat = chat(path.join(wren.path, "src"), wren.id);
  fs.mkdirSync(path.join(wren.path, "src"));
  store.recordShownArtifact({
    projectId: alpha.id,
    path: path.join(wren.path, "out.html"),
    sessionId: alphaWrenChat.id,
    at: 1,
  });
  store.addDiffComment({
    workspaceKey: `cwd:${alphaMain}`,
    sessionId: alphaMainChat.id,
    file: "a.txt",
    line: 1,
    body: "hmm",
    author: "user",
  });
  rawDbForTests(store)
    .prepare(
      "INSERT INTO room_posts (id, project_id, author_kind, author_name, kind, level, text, at, canvases) VALUES ('p1', ?, 'duck', 'Pixel', 'message', 'info', 'x', 1, ?)",
    )
    .run(alpha.id, JSON.stringify([{ id: "c", path: path.join(wren.path, "canvases", "x.canvas"), slug: "x" }]));
  // Claude's history of the chats, keyed by folder.
  for (const cwd of [alphaMain, path.join(wren.path, "src")]) {
    fs.mkdirSync(path.join(claude, claudeName(cwd)));
    fs.writeFileSync(path.join(claude, claudeName(cwd), "s.jsonl"), "{}\n");
  }
  const setUpCopies = new SetUpCopies(support);
  setUpCopies.add(otter.path);

  // Beta: a loose folder Pond made from scratch.
  const betaMain = path.join(squeak, "Beta");
  fs.mkdirSync(betaMain, { recursive: true });
  fs.writeFileSync(path.join(betaMain, "notes.txt"), "keep me\n");
  const beta = store.createProject({ name: "Beta", rootPath: betaMain, defaultBranch: "main", kind: "folder" });
  chat(betaMain);

  // Gamma: added from elsewhere; only its Stream under ~/squeak/workspaces moves.
  const gammaMain = repo(path.join(home, "code", "gamma"));
  const gamma = store.createProject({ name: "Gamma", rootPath: gammaMain, defaultBranch: "main" });
  const crow = stream(gamma.id, gammaMain, path.join(squeak, "workspaces", "Gamma", "crow"), "crow");

  // Delta: a Duck is working in its Stream.
  const deltaMain = repo(path.join(squeak, "repos", "delta"));
  const delta = store.createProject({ name: "Delta", rootPath: deltaMain, defaultBranch: "main" });
  const heron = stream(delta.id, deltaMain, path.join(squeak, "workspaces", "Delta", "heron"), "heron");
  const heronChat = chat(heron.path, heron.id);
  const duck = store.createDuck({ projectId: delta.id, name: "Pixel", currentSessionId: heronChat.id });
  if (options.busy !== false) store.setStatus(heronChat.id, "working");

  // Zeta: a Conductor folder, never moved.
  const zetaMain = repo(path.join(home, "conductor", "repos", "zeta"));
  const zeta = store.createProject({ name: "Zeta", rootPath: zetaMain, defaultBranch: "main" });
  const zetaStream = stream(zeta.id, zetaMain, path.join(home, "conductor", "workspaces", "zeta", "x"), "x");

  const folders = new PondFolders(store, { squeakRoot: squeak });
  const standDown = vi.fn(async () => undefined);
  const moved = vi.fn();
  const deps: MigrationDeps = {
    store,
    folders,
    claudeProjectsDir: claude,
    setUpCopies,
    standDown,
    onPondMoved: moved,
  };
  return {
    home,
    squeak,
    support,
    claude,
    store,
    folders,
    deps,
    standDown,
    moved,
    setUpCopies,
    projects: { alpha, beta, gamma, delta, zeta },
    streams: { wren, otter, ghost, crow, heron, zetaStream },
    chats: { alphaMainChat, alphaWrenChat, heronChat },
    duck,
    alphaMain,
    betaMain,
    gammaMain,
    deltaMain,
    zetaMain,
    claudeName,
    repo,
  };
}

type Fixture = ReturnType<typeof fixture>;

/** Everything under a folder, as relative paths (files and folders), for "nothing changed". */
function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      if (e.name === ".git" && e.isDirectory()) continue;
      out.push(path.relative(root, full));
      if (e.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out.sort();
}

function rows(f: Fixture) {
  const db = rawDbForTests(f.store);
  return {
    projects: db.prepare("SELECT name, root_path FROM projects ORDER BY name").all(),
    workspaces: db.prepare("SELECT name, path FROM workspaces ORDER BY name").all(),
    sessions: db.prepare("SELECT cwd FROM sessions ORDER BY cwd").all(),
  };
}

const idle = (f: Fixture): void => f.store.setStatus(f.chats.heronChat.id, "idle", true);

describe("folder migration: dry run", () => {
  it("returns the plan (moves, row rewrites, skips) and touches nothing", async () => {
    const f = fixture();
    const before = { disk: tree(f.home), rows: rows(f) };
    const report = await runFolderMigration(f.deps, { dryRun: true });
    expect(report.dryRun).toBe(true);
    expect(tree(f.home)).toEqual(before.disk);
    expect(rows(f)).toEqual(before.rows);
    expect(f.store.migrationDone(POND_FOLDERS_V1)).toBe(false);
    expect(fs.existsSync(path.join(f.support, `native.db.backup-before-${POND_FOLDERS_V1}`))).toBe(false);

    const byName = Object.fromEntries(report.plan.ponds.map((p) => [p.pondName, p]));
    expect(Object.keys(byName).sort()).toEqual(["Alpha", "Beta", "Delta", "Gamma"]);
    // Alpha: both live Streams and the main checkout; the archived Stream whose folder is gone is not a move.
    expect(byName.Alpha!.moves.map((m) => [m.kind, m.from, m.to])).toEqual([
      ["stream", path.join(f.squeak, "workspaces", "Alpha", "wren"), path.join(f.squeak, "alpha", "streams", "wren")],
      ["stream", path.join(f.squeak, "workspaces", "Alpha", "otter"), path.join(f.squeak, "alpha", "streams", "otter")],
      ["main", f.alphaMain, path.join(f.squeak, "alpha", "main")],
    ]);
    expect(byName.Alpha!.skip).toBeUndefined();
    const alphaRewrites = byName.Alpha!.rewrites.flatMap((r) => r.columns.map((c) => `${c.table}.${c.column}`));
    expect(alphaRewrites).toEqual(
      expect.arrayContaining([
        "workspaces.path",
        "sessions.cwd",
        "projects.root_path",
        "shown_artifacts.path",
        "diff_comments.workspace_key",
        "room_posts.canvases",
      ]),
    );
    expect(byName.Alpha!.claudeCopies).toHaveLength(2);
    // Beta (loose) goes into its own container; Gamma keeps its main and moves only its Stream.
    expect(byName.Beta!.moves).toEqual([
      { kind: "main", from: f.betaMain, to: path.join(f.squeak, "beta", "main"), state: "pending" },
    ]);
    expect(byName.Gamma!.moves.map((m) => m.kind)).toEqual(["stream"]);
    expect(byName.Gamma!.moves[0]!.to).toBe(path.join(f.squeak, "gamma", "streams", "crow"));
    // Delta has a running Duck: skipped, with the reason.
    expect(byName.Delta!.skip).toMatchObject({ reason: "running-duck" });
    expect(report.plan.skipped).toBe(1);
  });

  it("prints readably", () => {
    const f = fixture();
    const lines = formatMigrationPlan(planFolderMigration(f.deps), f.home);
    expect(lines).toContain("Pond Alpha -> ~/squeak/alpha");
    expect(lines).toContain("  git worktree move ~/squeak/workspaces/Alpha/wren -> ~/squeak/alpha/streams/wren");
    expect(lines).toContain("  move ~/squeak/Beta -> ~/squeak/beta/main");
    expect(lines.some((l) => l.startsWith("  SKIP (running-duck)"))).toBe(true);
    expect(formatMigrationPlan({ ponds: [], skipped: 0, unknownFolders: [] })).toEqual(["Nothing to move."]);
  });
});

describe("folder migration: running it", () => {
  it("moves Streams and main, repairs git, rewrites every stored path, copies history and leaves READMEs", async () => {
    const f = fixture();
    const report = await runFolderMigration(f.deps);
    expect(report.moved.map((m) => m.pondName).sort()).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(report.skipped).toEqual([expect.objectContaining({ pondName: "Delta", reason: "running-duck" })]);
    expect(report.done).toBe(false);
    expect(report.left).toBe(1);
    expect(f.store.migrationDone(POND_FOLDERS_V1)).toBe(false);

    // native.db was copied first.
    expect(fs.existsSync(path.join(f.support, `native.db.backup-before-${POND_FOLDERS_V1}`))).toBe(true);

    // Alpha on disk.
    const alpha = path.join(f.squeak, "alpha");
    expect(fs.readFileSync(path.join(alpha, "main", "a.txt"), "utf8")).toBe("a\n");
    expect(fs.existsSync(f.alphaMain)).toBe(false);
    expect(fs.existsSync(path.join(f.squeak, "workspaces", "Alpha", "wren"))).toBe(false);
    // Git still holds the links, both ways: the list names the new folders and each Stream's git works.
    const list = git(path.join(alpha, "main"), "worktree", "list", "--porcelain");
    expect(list).toContain(`worktree ${path.join(alpha, "streams", "wren")}`);
    expect(list).toContain(`worktree ${path.join(alpha, "streams", "otter")}`);
    expect(git(path.join(alpha, "streams", "wren"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/wren");
    expect(git(path.join(alpha, "streams", "otter"), "status", "--porcelain")).toBe("");
    expect(git(path.join(alpha, "main"), "worktree", "list")).not.toContain("prunable");

    // Beta: the loose folder is the Pond's main now, files intact; nothing loose is left.
    expect(fs.readFileSync(path.join(f.squeak, "beta", "main", "notes.txt"), "utf8")).toBe("keep me\n");
    // (The disk ignores case, so the old name is gone when the listing no longer has it.)
    expect(fs.readdirSync(f.squeak)).toContain("beta");
    expect(fs.readdirSync(f.squeak)).not.toContain("Beta");
    // Gamma: main stayed where it was.
    expect(fs.existsSync(path.join(f.gammaMain, "a.txt"))).toBe(true);
    expect(git(path.join(f.squeak, "gamma", "streams", "crow"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/crow");
    // Zeta (Conductor) was not touched.
    expect(fs.existsSync(path.join(f.zetaMain, "a.txt"))).toBe(true);
    expect(fs.existsSync(f.streams.zetaStream.path)).toBe(true);
    // Delta waits where it was.
    expect(fs.existsSync(f.streams.heron.path)).toBe(true);

    // Every stored path followed.
    const db = rawDbForTests(f.store);
    expect(f.store.getProject(f.projects.alpha.id)!.rootPath).toBe(path.join(alpha, "main"));
    expect(f.store.getProject(f.projects.beta.id)!.rootPath).toBe(path.join(f.squeak, "beta", "main"));
    expect(f.store.getProject(f.projects.gamma.id)!.rootPath).toBe(f.gammaMain);
    expect(f.store.getWorkspace(f.streams.wren.id)!.path).toBe(path.join(alpha, "streams", "wren"));
    expect(f.store.getWorkspace(f.streams.crow.id)!.path).toBe(path.join(f.squeak, "gamma", "streams", "crow"));
    expect(f.store.getSession(f.chats.alphaMainChat.id)!.cwd).toBe(path.join(alpha, "main"));
    expect(f.store.getSession(f.chats.alphaWrenChat.id)!.cwd).toBe(path.join(alpha, "streams", "wren", "src"));
    expect(db.prepare("SELECT path FROM shown_artifacts").get()).toEqual({
      path: path.join(alpha, "streams", "wren", "out.html"),
    });
    expect(db.prepare("SELECT workspace_key FROM diff_comments").get()).toEqual({
      workspace_key: `cwd:${path.join(alpha, "main")}`,
    });
    expect(JSON.parse((db.prepare("SELECT canvases FROM room_posts").get() as { canvases: string }).canvases)).toEqual([
      { id: "c", path: path.join(alpha, "streams", "wren", "canvases", "x.canvas"), slug: "x" },
    ]);
    // An archived Stream whose folder is gone keeps its row exactly.
    expect(f.store.getWorkspace(f.streams.ghost.id)!.path).toBe(path.join(f.squeak, "workspaces", "Alpha", "ghost"));
    // Delta's rows did not move.
    expect(f.store.getProject(f.projects.delta.id)!.rootPath).toBe(f.deltaMain);
    // set-up-copies.json follows too.
    expect(f.setUpCopies.has(path.join(alpha, "streams", "otter"))).toBe(true);
    expect(f.setUpCopies.has(f.streams.otter.path)).toBe(false);

    // Claude's history is copied under the new folder's name; the old one stays.
    for (const [from, to] of [
      [f.alphaMain, path.join(alpha, "main")],
      [path.join(f.streams.wren.path, "src"), path.join(alpha, "streams", "wren", "src")],
    ] as const) {
      expect(fs.readFileSync(path.join(f.claude, claudeName(to), "s.jsonl"), "utf8")).toBe("{}\n");
      expect(fs.existsSync(path.join(f.claude, claudeName(from), "s.jsonl"))).toBe(true);
    }

    // READMEs say where things went; the per-Pond folders the Streams left empty are gone, the two folders stay.
    for (const dir of [path.join(f.squeak, "repos"), path.join(f.squeak, "workspaces")]) {
      expect(fs.readFileSync(path.join(dir, "README.md"), "utf8")).toMatch(/~\/squeak\/<pond>\/main/);
    }
    expect(fs.existsSync(path.join(f.squeak, "workspaces", "Gamma"))).toBe(false);
    expect(fs.existsSync(path.join(f.squeak, "workspaces", "Delta", "heron"))).toBe(true);
    // The chats of moved Ponds were told to restart their agent in the new folder; Delta's was not.
    expect(f.standDown).toHaveBeenCalledWith(f.chats.alphaMainChat.id);
    expect(f.standDown).not.toHaveBeenCalledWith(f.chats.heronChat.id);
    expect(f.moved).toHaveBeenCalledTimes(3);
  });

  it("skips a Pond with a running Duck, then moves it on a later run, then marks the key done", async () => {
    const f = fixture();
    const first = await runFolderMigration(f.deps);
    expect(first.skipped.map((s) => s.pondName)).toEqual(["Delta"]);
    expect(f.store.migrationDone(POND_FOLDERS_V1)).toBe(false);
    // Still busy: skipped again, and moved Ponds are not listed again.
    const second = await runFolderMigration(f.deps);
    expect(second.moved).toEqual([]);
    expect(second.skipped.map((s) => s.reason)).toEqual(["running-duck"]);
    expect(second.plan.ponds.map((p) => p.pondName)).toEqual(["Delta"]);
    // The Duck finishes.
    idle(f);
    const third = await runFolderMigration(f.deps);
    expect(third.moved.map((m) => m.pondName)).toEqual(["Delta"]);
    expect(third.done).toBe(true);
    expect(f.store.migrationDone(POND_FOLDERS_V1)).toBe(true);
    const delta = path.join(f.squeak, "delta");
    expect(git(path.join(delta, "streams", "heron"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/heron");
    expect(f.store.getSession(f.chats.heronChat.id)!.cwd).toBe(path.join(delta, "streams", "heron"));
    expect(f.standDown).toHaveBeenCalledWith(f.chats.heronChat.id);
  });

  it("running it again changes nothing", async () => {
    const f = fixture({ busy: false });
    const first = await runFolderMigration(f.deps);
    expect(first.done).toBe(true);
    const disk = tree(f.home);
    const db = rows(f);
    const again = await runFolderMigration(f.deps);
    expect(again).toMatchObject({ alreadyDone: true, done: true, moved: [], left: 0 });
    expect(tree(f.home)).toEqual(disk);
    expect(rows(f)).toEqual(db);
    // And with the key forgotten, the plan finds nothing left to do: every item is already at its target.
    rawDbForTests(f.store).prepare("DELETE FROM host_migrations WHERE name=?").run(POND_FOLDERS_V1);
    expect(planFolderMigration(f.deps).ponds).toEqual([]);
    const third = await runFolderMigration(f.deps);
    expect(third).toMatchObject({ moved: [], skipped: [], left: 0, done: true });
    expect(tree(f.home)).toEqual(disk);
    expect(rows(f)).toEqual(db);
  });

  it("a busy chat, an agent mid-turn and a running script each skip the Pond", async () => {
    const f = fixture({ busy: false });
    const plan = (over: Partial<MigrationDeps>) =>
      planFolderMigration({ ...f.deps, ...over }).ponds.find((p) => p.pondName === "Delta")!.skip?.reason;
    expect(plan({})).toBeUndefined();
    expect(plan({ sessionActive: (id) => id === f.chats.heronChat.id })).toBe("running-duck");
    expect(plan({ scriptRunning: (id) => id === f.streams.heron.id })).toBe("script-running");
    f.store.setStatus(f.chats.alphaMainChat.id, "awaiting_approval");
    const alpha = planFolderMigration(f.deps).ponds.find((p) => p.pondName === "Alpha")!;
    expect(alpha.skip).toMatchObject({ reason: "busy-chat" });
    // Before the host starts, a "working" row is left over from the last run and does not count.
    expect(
      planFolderMigration({ ...f.deps, rowsStale: () => true }).ponds.find((p) => p.pondName === "Alpha")!.skip,
    ).toBeUndefined();
  });

  it("a folder already at its target is skipped (a crash between the move and the rows resumes)", async () => {
    const f = fixture({ busy: false });
    // Do by hand what a run that died after the folders would have done.
    const alpha = path.join(f.squeak, "alpha");
    // What the dead run wrote first.
    recordMoveJournal(f.deps, f.projects.alpha.id, alpha, [
      { from: f.streams.wren.path, to: path.join(alpha, "streams", "wren") },
      { from: f.streams.otter.path, to: path.join(alpha, "streams", "otter") },
      { from: f.alphaMain, to: path.join(alpha, "main") },
    ]);
    fs.mkdirSync(path.join(alpha, "streams"), { recursive: true });
    git(f.alphaMain, "worktree", "move", f.streams.wren.path, path.join(alpha, "streams", "wren"));
    fs.renameSync(f.alphaMain, path.join(alpha, "main"));
    git(path.join(alpha, "main"), "worktree", "repair", f.streams.otter.path, path.join(alpha, "streams", "wren"));
    const plan = planFolderMigration(f.deps).ponds.find((p) => p.pondName === "Alpha")!;
    expect(plan.moves.map((m) => [m.kind, m.state])).toEqual([
      ["stream", "disk-moved"],
      ["stream", "pending"],
      ["main", "disk-moved"],
    ]);
    const report = await runFolderMigration(f.deps);
    expect(report.moved.map((m) => m.pondName)).toContain("Alpha");
    expect(report.done).toBe(true);
    expect(f.store.getProject(f.projects.alpha.id)!.rootPath).toBe(path.join(alpha, "main"));
    expect(f.store.getWorkspace(f.streams.wren.id)!.path).toBe(path.join(alpha, "streams", "wren"));
    expect(f.store.getWorkspace(f.streams.otter.id)!.path).toBe(path.join(alpha, "streams", "otter"));
    expect(git(path.join(alpha, "streams", "otter"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/otter");
    expect(git(path.join(alpha, "streams", "wren"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/wren");
  });

  it("a target that already holds something is a conflict: nothing of that Pond moves", async () => {
    const f = fixture({ busy: false });
    // Beta's loose folder has a `main` of its own: moving it into `beta/main` would bury it.
    fs.mkdirSync(path.join(f.betaMain, "main"));
    fs.writeFileSync(path.join(f.betaMain, "main", "mine.txt"), "someone's file\n");
    const report = await runFolderMigration(f.deps);
    expect(report.skipped).toEqual([expect.objectContaining({ pondName: "Beta", reason: "conflict" })]);
    expect(report.moved.map((m) => m.pondName).sort()).toEqual(["Alpha", "Delta", "Gamma"]);
    expect(fs.readFileSync(path.join(f.betaMain, "main", "mine.txt"), "utf8")).toBe("someone's file\n");
    expect(fs.readFileSync(path.join(f.betaMain, "notes.txt"), "utf8")).toBe("keep me\n");
    expect(f.store.getProject(f.projects.beta.id)!.rootPath).toBe(f.betaMain);
    expect(report.done).toBe(false);
  });

  it("a name already used on disk gets a number: -2 for a container, -2 for a Stream folder", async () => {
    const f = fixture({ busy: false });
    // `alpha` is somebody's folder: Alpha's container is numbered.
    fs.mkdirSync(path.join(f.squeak, "alpha"));
    fs.writeFileSync(path.join(f.squeak, "alpha", "theirs.txt"), "x");
    const report = await runFolderMigration(f.deps);
    expect(report.moved.map((m) => m.pondName)).toContain("Alpha");
    expect(f.store.getProject(f.projects.alpha.id)!.rootPath).toBe(path.join(f.squeak, "alpha-2", "main"));
    expect(f.store.getWorkspace(f.streams.wren.id)!.path).toBe(path.join(f.squeak, "alpha-2", "streams", "wren"));
    expect(fs.readFileSync(path.join(f.squeak, "alpha", "theirs.txt"), "utf8")).toBe("x");
  });

  it("a Stream folder name taken in the Pond's own container gets a number", async () => {
    const f = fixture({ busy: false });
    // The archived Stream already lives in the layout, so the Pond's container is `alpha` and its own.
    rawDbForTests(f.store)
      .prepare("UPDATE workspaces SET path=? WHERE id=?")
      .run(path.join(f.squeak, "alpha", "streams", "ghost"), f.streams.ghost.id);
    fs.mkdirSync(path.join(f.squeak, "alpha", "streams", "wren"), { recursive: true });
    fs.writeFileSync(path.join(f.squeak, "alpha", "streams", "wren", "other.txt"), "x");
    const report = await runFolderMigration(f.deps);
    expect(report.moved.map((m) => m.pondName)).toContain("Alpha");
    expect(f.store.getWorkspace(f.streams.wren.id)!.path).toBe(path.join(f.squeak, "alpha", "streams", "wren-2"));
    expect(fs.readFileSync(path.join(f.squeak, "alpha", "streams", "wren", "other.txt"), "utf8")).toBe("x");
  });

  it("puts everything back when the git move fails", async () => {
    const f = fixture({ busy: false });
    const real = await import("../utils/git.js");
    const failing = {
      run: (cwd: string, args: string[], opts?: { timeout?: number }) =>
        args[0] === "worktree" && args[1] === "move"
          ? Promise.resolve({ ok: false, stdout: "", stderr: "fatal: refusing", code: 128 })
          : real.defaultGit.run(cwd, args, opts),
    };
    const report = await runFolderMigration({ ...f.deps, git: failing });
    expect(report.skipped.map((s) => s.pondName).sort()).toEqual(["Alpha", "Delta", "Gamma"]);
    expect(report.skipped.every((s) => s.reason === "move-failed")).toBe(true);
    expect(report.moved.map((m) => m.pondName)).toEqual(["Beta"]);
    // Alpha is exactly as it was, and git is whole.
    expect(fs.existsSync(path.join(f.alphaMain, "a.txt"))).toBe(true);
    expect(fs.existsSync(path.join(f.squeak, "alpha", "main"))).toBe(false);
    expect(git(f.streams.wren.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/wren");
    expect(git(f.alphaMain, "worktree", "list")).not.toContain("prunable");
    expect(f.store.getProject(f.projects.alpha.id)!.rootPath).toBe(f.alphaMain);
    expect(f.store.migrationDone(POND_FOLDERS_V1)).toBe(false);
    // The next run, with git behaving, finishes the job.
    const later = await runFolderMigration(f.deps);
    expect(later.done).toBe(true);
  });

  it("does nothing, and no backup is made, when no Pond needs moving", async () => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "folder-migration-empty-")));
    dirs.push(home);
    const store = new NativeStore(path.join(home, "native.db"));
    const folders = new PondFolders(store, { squeakRoot: path.join(home, "squeak") });
    const report = await runFolderMigration({ store, folders });
    expect(report).toMatchObject({ moved: [], skipped: [], left: 0, done: true });
    expect(fs.existsSync(path.join(home, `native.db.backup-before-${POND_FOLDERS_V1}`))).toBe(false);
    expect(fs.existsSync(path.join(home, "squeak"))).toBe(false);
  });

  it("makes no move when the native.db copy fails", async () => {
    const f = fixture({ busy: false });
    vi.spyOn(f.store, "backupBeforeMigration").mockReturnValue(false);
    const report = await runFolderMigration(f.deps);
    expect(report.backupFailed).toBe(true);
    expect(report.moved).toEqual([]);
    expect(fs.existsSync(f.alphaMain)).toBe(true);
    expect(f.store.migrationDone(POND_FOLDERS_V1)).toBe(false);
  });
});

/** Every row path that should exist does, every git link is whole, no journal is left: the run ended consistent. */
function expectConsistent(f: Fixture): void {
  expect(fs.existsSync(path.join(f.squeak, ".pond-folders-journal"))).toBe(false);
  for (const p of f.store.listProjects()) {
    if (!fs.existsSync(p.rootPath)) continue;
    for (const w of f.store.listWorkspaces(p.id)) {
      if (w.state === "archived") continue;
      expect(fs.existsSync(w.path)).toBe(true);
    }
    if (p.kind === "git") expect(git(p.rootPath, "worktree", "list")).not.toContain("prunable");
  }
}

describe("folder migration: what a real home holds", () => {
  it("a Stream whose worktree link is broken moves as plain files, rows follow, the Pond is not held", async () => {
    const f = fixture({ busy: false });
    // Like ~/squeak/workspaces/rasanai/luxembourg: the folder is there, its `.git` names a `.git/worktrees/wren` that is gone.
    fs.writeFileSync(path.join(f.streams.wren.path, "work.txt"), "uncommitted\n");
    fs.rmSync(path.join(f.alphaMain, ".git", "worktrees", "wren"), { recursive: true, force: true });
    const link = fs.readFileSync(path.join(f.streams.wren.path, ".git"), "utf8");
    // And a folder no row names that points at the same missing link (like studio-pause-stops-film).
    const film = path.join(f.squeak, "workspaces", "Alpha", "film");
    fs.mkdirSync(film);
    fs.writeFileSync(path.join(film, ".git"), link);

    const plan = planFolderMigration(f.deps).ponds.find((p) => p.pondName === "Alpha")!;
    expect(plan.skip).toBeUndefined();
    expect(plan.moves.find((m) => m.workspaceId === f.streams.wren.id)).toMatchObject({ notWorktree: true });
    expect(plan.moves.find((m) => m.workspaceId === f.streams.otter.id)!.notWorktree).toBeUndefined();
    expect(formatMigrationPlan(planFolderMigration(f.deps), f.home)).toContain(
      "  move (not a git worktree) ~/squeak/workspaces/Alpha/wren -> ~/squeak/alpha/streams/wren",
    );

    const report = await runFolderMigration(f.deps);
    const alpha = path.join(f.squeak, "alpha");
    const wren = path.join(alpha, "streams", "wren");
    expect(report.moved.find((m) => m.pondName === "Alpha")!.notWorktree).toEqual([wren]);
    expect(report.done).toBe(true);
    // Every file came along, the `.git` file is as it was (no repair tried), the row and the chat follow.
    expect(fs.readFileSync(path.join(wren, "work.txt"), "utf8")).toBe("uncommitted\n");
    expect(fs.readFileSync(path.join(wren, "a.txt"), "utf8")).toBe("a\n");
    expect(fs.readFileSync(path.join(wren, ".git"), "utf8")).toBe(link);
    expect(f.store.getWorkspace(f.streams.wren.id)!.path).toBe(wren);
    expect(f.store.getSession(f.chats.alphaWrenChat.id)!.cwd).toBe(path.join(wren, "src"));
    // The rest of the Pond moved as usual.
    expect(git(path.join(alpha, "streams", "otter"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/otter");
    expect(f.store.getProject(f.projects.alpha.id)!.rootPath).toBe(path.join(alpha, "main"));
    // The unknown folder stays exactly where it is, and the README names it.
    expect(fs.readFileSync(path.join(film, ".git"), "utf8")).toBe(link);
    expect(fs.readFileSync(path.join(f.squeak, "workspaces", "README.md"), "utf8")).toContain("- Alpha/film/");
  });

  it("folders no row names stay where they are, are listed, and a git worktree among them keeps working", async () => {
    const f = fixture({ busy: false });
    const ws = path.join(f.squeak, "workspaces");
    fs.mkdirSync(path.join(ws, "e2e-demo")); // a Pond folder with no Pond at all (like squeak-e2e-demo)
    fs.mkdirSync(path.join(ws, "Alpha", "stray"));
    fs.writeFileSync(path.join(ws, "Alpha", "stray", "x.txt"), "x");
    fs.mkdirSync(path.join(f.squeak, "repos", "orphan"));
    fs.writeFileSync(path.join(f.squeak, "repos", "orphan", "y.txt"), "y");
    // A worktree of Alpha's checkout that Squeak has no row for.
    const side = path.join(ws, "Alpha", "side");
    git(f.alphaMain, "worktree", "add", "-q", "-b", "u/side", side);
    // A link to a Stream that moves (like rasanai/studio-pause-stops-film -> luxembourg): listed, left as it is.
    const link = path.join(ws, "Alpha", "film");
    fs.symlinkSync(f.streams.wren.path, link);

    const plan = planFolderMigration(f.deps);
    expect(plan.unknownFolders.map((u) => [path.relative(f.squeak, u.path), u.empty]).sort()).toEqual(
      [
        ["repos/orphan", false],
        ["workspaces/Alpha/film", false],
        ["workspaces/Alpha/side", false],
        ["workspaces/Alpha/stray", false],
        ["workspaces/e2e-demo", true],
      ].sort(),
    );
    const lines = formatMigrationPlan(plan, f.home);
    expect(lines).toContain("  ~/squeak/workspaces/e2e-demo (empty)");
    expect(lines).toContain("  ~/squeak/workspaces/Alpha/film (a link to ~/squeak/workspaces/Alpha/wren)");

    const report = await runFolderMigration(f.deps);
    expect(report.done).toBe(true);
    expect(fs.existsSync(path.join(ws, "e2e-demo"))).toBe(true);
    expect(fs.readFileSync(path.join(ws, "Alpha", "stray", "x.txt"), "utf8")).toBe("x");
    expect(fs.readFileSync(path.join(f.squeak, "repos", "orphan", "y.txt"), "utf8")).toBe("y");
    // Alpha's checkout moved; the worktree it did not move still finds it, both ways.
    expect(git(side, "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/side");
    expect(git(path.join(f.squeak, "alpha", "main"), "worktree", "list")).not.toContain("prunable");
    const readme = fs.readFileSync(path.join(ws, "README.md"), "utf8");
    for (const s of ["- e2e-demo/ (empty)", "- Alpha/side/", "- Alpha/stray/", "- Alpha/film"]) {
      expect(readme).toContain(s);
    }
    expect(fs.readlinkSync(link)).toBe(f.streams.wren.path);
    expect(fs.readFileSync(path.join(f.squeak, "repos", "README.md"), "utf8")).toContain("- orphan/");
  });

  it("an archived row whose folder is gone stays as it is, even when its target name is in use", async () => {
    const f = fixture({ busy: false });
    // Somebody's folder sits where the gone Stream would have gone; without a journal it is not "already moved".
    const target = path.join(f.squeak, "alpha", "streams", "ghost");
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, "theirs.txt"), "t");
    const plan = planFolderMigration(f.deps).ponds.find((p) => p.pondName === "Alpha")!;
    expect(plan.moves.some((m) => m.workspaceId === f.streams.ghost.id)).toBe(false);
    expect(plan.left).toContainEqual({ path: f.streams.ghost.path, reason: "folder-gone" });
    const report = await runFolderMigration(f.deps);
    expect(report.done).toBe(true);
    expect(f.store.getWorkspace(f.streams.ghost.id)!.path).toBe(f.streams.ghost.path);
    expect(fs.readFileSync(path.join(target, "theirs.txt"), "utf8")).toBe("t");
  });

  it("a Pond whose main is outside ~/squeak: only its Streams under ~/squeak/workspaces move, nothing outside changes", async () => {
    const f = fixture({ busy: false });
    const omegaMain = f.repo(path.join(f.home, "conductor", "repos", "omega"));
    const omega = f.store.createProject({ name: "Omega", rootPath: omegaMain, defaultBranch: "main" });
    const inSqueak = path.join(f.squeak, "workspaces", "omega", "kite");
    const outside = path.join(f.home, "conductor", "workspaces", "omega", "lark");
    for (const [folder, name] of [
      [inSqueak, "kite"],
      [outside, "lark"],
    ] as const) {
      fs.mkdirSync(path.dirname(folder), { recursive: true });
      git(omegaMain, "worktree", "add", "-q", "-b", `u/${name}`, folder);
    }
    const kite = f.store.createWorkspace({ projectId: omega.id, name: "kite", path: inSqueak, branch: "u/kite" });
    const lark = f.store.createWorkspace({ projectId: omega.id, name: "lark", path: outside, branch: "u/lark" });
    const conductorBefore = tree(path.join(f.home, "conductor"));
    const codeBefore = tree(path.join(f.home, "code"));

    const plan = planFolderMigration(f.deps).ponds.find((p) => p.pondName === "Omega")!;
    expect(plan.moves.map((m) => [m.kind, m.from])).toEqual([["stream", inSqueak]]);
    const report = await runFolderMigration(f.deps);
    expect(report.done).toBe(true);
    expect(f.store.getProject(omega.id)!.rootPath).toBe(omegaMain);
    expect(f.store.getWorkspace(kite.id)!.path).toBe(path.join(f.squeak, "omega", "streams", "kite"));
    expect(f.store.getWorkspace(lark.id)!.path).toBe(outside);
    // Outside ~/squeak nothing moved (only git's own records inside .git changed).
    expect(tree(path.join(f.home, "conductor"))).toEqual(conductorBefore);
    expect(tree(path.join(f.home, "code"))).toEqual(codeBefore);
    expect(git(outside, "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/lark");
    expect(git(path.join(f.squeak, "omega", "streams", "kite"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/kite");
    expect(git(omegaMain, "worktree", "list")).not.toContain("prunable");
  });

  it("Ponds whose names slug alike, or slug to a folder in use, each get a container of their own", async () => {
    const f = fixture({ busy: false });
    const make = (name: string, folder: string, stream: string) => {
      const main = f.repo(path.join(f.squeak, "repos", folder));
      const project = f.store.createProject({ name, rootPath: main, defaultBranch: "main" });
      const at = path.join(f.squeak, "workspaces", name, stream);
      fs.mkdirSync(path.dirname(at), { recursive: true });
      git(main, "worktree", "add", "-q", "-b", `u/${stream}`, at);
      const ws = f.store.createWorkspace({ projectId: project.id, name: stream, path: at, branch: `u/${stream}` });
      return { project, ws };
    };
    const siteA = make("Site", "site", "x");
    const siteB = make("site", "site-b", "y");
    const reserved = make("Workspaces", "workspaces-pond", "z");
    const notes = make("Notes", "notes-repo", "n");
    fs.mkdirSync(path.join(f.squeak, "notes"));
    fs.writeFileSync(path.join(f.squeak, "notes", "mine.txt"), "m");

    const plan = planFolderMigration(f.deps);
    const containerOf = (id: string) => path.basename(plan.ponds.find((p) => p.pondId === id)!.container);
    expect(containerOf(siteA.project.id)).toBe("site");
    expect(containerOf(siteB.project.id)).toBe("site-2");
    expect(containerOf(reserved.project.id)).toBe("workspaces-2");
    expect(containerOf(notes.project.id)).toBe("notes-2");
    expect(new Set(plan.ponds.map((p) => p.container.toLowerCase())).size).toBe(plan.ponds.length);

    const report = await runFolderMigration(f.deps);
    expect(report.done).toBe(true);
    expect(f.store.getProject(siteA.project.id)!.rootPath).toBe(path.join(f.squeak, "site", "main"));
    expect(f.store.getProject(siteB.project.id)!.rootPath).toBe(path.join(f.squeak, "site-2", "main"));
    expect(f.store.getWorkspace(siteA.ws.id)!.path).toBe(path.join(f.squeak, "site", "streams", "x"));
    expect(f.store.getWorkspace(siteB.ws.id)!.path).toBe(path.join(f.squeak, "site-2", "streams", "y"));
    expect(fs.readdirSync(path.join(f.squeak, "site", "streams"))).toEqual(["x"]);
    expect(f.store.getProject(reserved.project.id)!.rootPath).toBe(path.join(f.squeak, "workspaces-2", "main"));
    expect(f.store.getProject(notes.project.id)!.rootPath).toBe(path.join(f.squeak, "notes-2", "main"));
    expect(fs.readdirSync(path.join(f.squeak, "notes"))).toEqual(["mine.txt"]);
    expect(git(path.join(f.squeak, "site-2", "streams", "y"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/y");
    expectConsistent(f);
  });

  it("a row that spells ~/squeak in another case still moves (the disk ignores case)", async () => {
    const f = fixture({ busy: false });
    const upper = path.join(f.home, "Squeak", "Beta");
    if (!fs.existsSync(upper)) return; // a case-sensitive disk: two different folders, nothing to test
    rawDbForTests(f.store).prepare("UPDATE projects SET root_path=? WHERE id=?").run(upper, f.projects.beta.id);
    const report = await runFolderMigration(f.deps);
    expect(report.moved.map((m) => m.pondName)).toContain("Beta");
    expect(f.store.getProject(f.projects.beta.id)!.rootPath).toBe(path.join(f.squeak, "beta", "main"));
    expect(fs.readFileSync(path.join(f.squeak, "beta", "main", "notes.txt"), "utf8")).toBe("keep me\n");
  });

  it("a run that dies mid-Pond (no rollback at all): the next run resumes from the journal and ends consistent", async () => {
    const f = fixture({ busy: false });
    const real = await import("../utils/git.js");
    let moves = 0;
    let died!: () => void;
    const dead = new Promise<void>((resolve) => (died = resolve));
    const dying = {
      run: (cwd: string, args: string[], opts?: { timeout?: number }) => {
        if (args[0] === "worktree" && args[1] === "move" && ++moves === 2) {
          died();
          return new Promise<never>(() => undefined); // the process is gone: nothing after this runs
        }
        return real.defaultGit.run(cwd, args, opts);
      },
    };
    void runFolderMigration({ ...f.deps, git: dying });
    await dead;
    // Half done: Alpha's main and first Stream are in the new place, the second Stream and every row are not.
    const alpha = path.join(f.squeak, "alpha");
    expect(fs.existsSync(path.join(alpha, "main"))).toBe(true);
    expect(fs.existsSync(path.join(alpha, "streams", "wren"))).toBe(true);
    expect(fs.existsSync(f.streams.otter.path)).toBe(true);
    expect(f.store.getProject(f.projects.alpha.id)!.rootPath).toBe(f.alphaMain);
    expect(fs.readdirSync(path.join(f.squeak, ".pond-folders-journal"))).toHaveLength(1);

    const plan = planFolderMigration(f.deps).ponds.find((p) => p.pondName === "Alpha")!;
    expect(plan.container).toBe(alpha);
    expect(plan.moves.map((m) => [m.kind, m.state])).toEqual([
      ["stream", "disk-moved"],
      ["stream", "pending"],
      ["main", "disk-moved"],
    ]);
    const next = await runFolderMigration(f.deps);
    expect(next.done).toBe(true);
    expect(f.store.getProject(f.projects.alpha.id)!.rootPath).toBe(path.join(alpha, "main"));
    expect(f.store.getWorkspace(f.streams.wren.id)!.path).toBe(path.join(alpha, "streams", "wren"));
    expect(f.store.getWorkspace(f.streams.otter.id)!.path).toBe(path.join(alpha, "streams", "otter"));
    expect(git(path.join(alpha, "streams", "wren"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/wren");
    expect(git(path.join(alpha, "streams", "otter"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/otter");
    expectConsistent(f);
  });

  it("a run that throws after the first move and cannot finish putting things back: the next run resumes", async () => {
    const f = fixture({ busy: false });
    const real = await import("../utils/git.js");
    let moves = 0;
    let broken = false;
    const dying = {
      run: (cwd: string, args: string[], opts?: { timeout?: number }) => {
        if (args[0] === "worktree" && args[1] === "move" && ++moves === 2) broken = true;
        if (broken) return Promise.reject(new Error("crash after the first move"));
        return real.defaultGit.run(cwd, args, opts);
      },
    };
    const first = await runFolderMigration({ ...f.deps, git: dying });
    expect(first.skipped.find((s) => s.pondName === "Alpha")).toMatchObject({ reason: "move-failed" });
    expect(first.done).toBe(false);
    // The first Stream could not go back: the journal stays so the next run knows it.
    expect(fs.existsSync(path.join(f.squeak, ".pond-folders-journal"))).toBe(true);
    const next = await runFolderMigration(f.deps);
    expect(next.done).toBe(true);
    const alpha = path.join(f.squeak, "alpha");
    expect(f.store.getWorkspace(f.streams.wren.id)!.path).toBe(path.join(alpha, "streams", "wren"));
    expect(git(path.join(alpha, "streams", "wren"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/wren");
    expect(git(path.join(alpha, "streams", "otter"), "rev-parse", "--abbrev-ref", "HEAD")).toBe("u/otter");
    expectConsistent(f);
  });
});

describe("folder migration: in the host", () => {
  it("does nothing while the flag is off", async () => {
    const f = fixture({ busy: false });
    const runner = startFolderMigration(f.deps, { enabled: false });
    expect(await runner.runNow()).toBeNull();
    runner.stop();
    expect(fs.existsSync(f.alphaMain)).toBe(true);
    expect(f.store.migrationDone(POND_FOLDERS_V1)).toBe(false);
  });

  it("retries a skipped Pond on a timer until nothing is left, then stops", async () => {
    vi.useFakeTimers();
    try {
      const f = fixture();
      const runner = startFolderMigration(f.deps, { enabled: true, intervalMs: 1000 });
      const first = await runner.runNow();
      expect(first?.skipped.map((s) => s.pondName)).toEqual(["Delta"]);
      idle(f);
      await vi.advanceTimersByTimeAsync(1000);
      await vi.waitFor(() => expect(f.store.migrationDone(POND_FOLDERS_V1)).toBe(true));
      expect(f.store.getProject(f.projects.delta.id)!.rootPath).toBe(path.join(f.squeak, "delta", "main"));
      runner.stop();
    } finally {
      vi.useRealTimers();
    }
  });
});
