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
    expect(formatMigrationPlan({ ponds: [], skipped: 0 })).toEqual(["Nothing to move."]);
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
    recordMoveJournal(f.deps, f.projects.alpha.id, alpha); // what the dead run wrote first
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
