// Owns "move the Ponds that live in the old folder layout into the new one", once (`host_migrations` key
// `pond-folders-v1`), and the dry run that says what it would do.
//
//   old: ~/squeak/repos/<name>, a loose ~/squeak/<Name>, ~/squeak/workspaces/<Pond>/<stream>
//   new: ~/squeak/<pond-slug>/main, ~/squeak/<pond-slug>/streams/<stream>   (pond-folders.ts owns the layout)
//
// Per Pond: `git worktree move` each Stream, then move the main checkout and `git worktree repair`, copy the Claude
// history of every moved folder (the old copy stays), then rewrite every stored path by prefix in one transaction
// (`store-path-rewrite.ts`). It touches only what is under ~/squeak: a Pond added from elsewhere keeps its folder and only
// its Streams under ~/squeak/workspaces move. A Pond with a chat working, a running script or a conflicting folder is
// skipped and tried again later; nothing is ever deleted (an old folder that is not empty stays, with a README saying
// where things went). Must not decide the layout (PondFolders does) or know SQL (the store does).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isBusyStatus } from "../shared/chat-status.js";
import { defaultGit } from "../utils/git.js";
import { writeJsonAtomic } from "../utils/json-file.js";
import { logger } from "../utils/logger.js";
import {
  LEGACY_REPOS_DIR,
  LEGACY_WORKSPACES_DIR,
  MAIN_DIR,
  STREAMS_DIR,
  realOrResolved,
  type PondFolders,
} from "./pond-folders.js";
import type { PathMove, PathRewriteCount } from "./store-path-rewrite.js";
import type { NativeStore } from "./store.js";
import { uniqueSlug } from "./stream-names.js";
import type { ProjectRow, SessionRow, WorkspaceRow } from "./types.js";

/** The `host_migrations` key; the copy of native.db is `native.db.backup-before-pond-folders-v1`. */
export const POND_FOLDERS_V1 = "pond-folders-v1";

export type SkipReason = "busy-chat" | "running-duck" | "script-running" | "conflict" | "move-failed";

export interface PlannedMove {
  kind: "main" | "stream";
  /** The path as native.db stores it (rewritten by prefix). */
  from: string;
  to: string;
  workspaceId?: string;
  /** `pending`: the folder is still at `from`. `disk-moved`: it is at `to` already (a crash or an earlier run); only the rows follow. */
  state: "pending" | "disk-moved";
}

export interface PondPlan {
  pondId: string;
  pondName: string;
  /** Where its Streams (and main) belong: `~/squeak/<slug>`. */
  container: string;
  moves: PlannedMove[];
  /** Per move: the stored rows a rewrite would change (columns with no row are left out). */
  rewrites: Array<{ from: string; to: string; columns: PathRewriteCount[] }>;
  /** Claude history folders that get a copy under the new path's name (the old stays). */
  claudeCopies: PathMove[];
  skip?: { reason: SkipReason; detail: string };
}

export interface MigrationPlan {
  /** Ponds with something left to do (or skipped); a Pond already in the new layout is not listed. */
  ponds: PondPlan[];
  /** Ponds that cannot move now. */
  skipped: number;
}

export interface MigrationDeps {
  store: NativeStore;
  folders: PondFolders;
  /** Claude's `projects` folder (history is keyed by folder). Default `$CLAUDE_CONFIG_DIR/projects`, else `~/.claude/projects`. */
  claudeProjectsDir?: string;
  setUpCopies?: { rewritePrefix(from: string, to: string): number };
  /** A setup or run script runs in this Stream (`WorkspaceManager.scriptRunning`). */
  scriptRunning?: (workspaceId: string) => boolean;
  /** The host has an agent turn running for this chat even though its row says idle. */
  sessionActive?: (sessionId: string) => boolean;
  /** True before the host starts: a "working" row is left over from the last run (the host ends it at start), not a running chat. */
  rowsStale?: () => boolean;
  /** Closes the chat's idle agent process so the next message starts in the new folder (`SessionHost.standDown`). */
  standDown?: (sessionId: string) => Promise<void>;
  /** Called after a Pond's folders and rows moved (watchers keyed by path let go of the old ones). */
  onPondMoved?: (pondId: string, moves: PathMove[]) => void;
  git?: Pick<typeof defaultGit, "run">;
}

export interface MigrationReport {
  dryRun: boolean;
  /** The key was already recorded: nothing was looked at. */
  alreadyDone: boolean;
  plan: MigrationPlan;
  moved: Array<{ pondId: string; pondName: string; moves: PathMove[] }>;
  skipped: Array<{ pondId: string; pondName: string; reason: SkipReason; detail: string }>;
  /** Ponds still to do after this run. */
  left: number;
  /** The key is recorded. */
  done: boolean;
  /** The native.db copy could not be made: nothing moved. */
  backupFailed?: boolean;
}

const claudeFolderName = (p: string): string => p.replace(/[^A-Za-z0-9]/g, "-");
const exists = (p: string): boolean => fs.existsSync(p);

function partsUnder(root: string, p: string): string[] | null {
  const rel = path.relative(root, p);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep);
}

function claudeProjectsDirOf(deps: MigrationDeps): string {
  return (
    deps.claudeProjectsDir ?? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), ".claude"), "projects")
  );
}

/** The sibling folder a loose checkout waits in while its container is made around it. */
function holdingFolder(deps: MigrationDeps, project: ProjectRow): string {
  return path.join(deps.folders.squeakRoot, `.pond-moving-${project.id.replace(/[^A-Za-z0-9_-]/g, "_")}`);
}

/**
 * What a run writes before it changes anything on disk and removes once the rows follow (or the folders are back): the
 * container it chose for the Pond. A run that dies between the two finds it and goes on with the same container; without
 * it the half-moved Pond could not be recognised (its new name is taken by its own folder, so it would be numbered).
 */
const journalFile = (deps: MigrationDeps, projectId: string): string =>
  path.join(deps.folders.squeakRoot, ".pond-folders-journal", `${projectId.replace(/[^A-Za-z0-9_-]/g, "_")}.json`);

export function recordMoveJournal(deps: MigrationDeps, projectId: string, container: string): void {
  const file = journalFile(deps, projectId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJsonAtomic(file, { container }, { mode: 0o600 });
}

function readJournal(deps: MigrationDeps, projectId: string): string | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(journalFile(deps, projectId), "utf8")) as { container?: unknown };
    const c = typeof parsed.container === "string" ? parsed.container : "";
    return c && path.dirname(c) === deps.folders.squeakRoot ? c : null;
  } catch {
    return null;
  }
}

function clearJournal(deps: MigrationDeps, projectId: string): void {
  fs.rmSync(journalFile(deps, projectId), { force: true });
  try {
    fs.rmdirSync(path.dirname(journalFile(deps, projectId)));
  } catch {
    /* other Ponds' entries are still there */
  }
}

/** A folder holding nothing but what migration itself makes. */
function holdsOnlyLayout(dir: string): boolean {
  try {
    return fs.readdirSync(dir).every((n) => n === MAIN_DIR || n === STREAMS_DIR || n === ".DS_Store");
  } catch {
    return false;
  }
}

function mainMove(deps: MigrationDeps, project: ProjectRow, container: string, taken: Set<string>): PlannedMove | null {
  const { folders } = deps;
  const root = realOrResolved(project.rootPath);
  const parts = partsUnder(folders.squeakRoot, root);
  if (!parts) return null; // outside ~/squeak: never moved
  const old = parts.length === 2 && parts[0] === LEGACY_REPOS_DIR;
  const loose = parts.length === 1 && parts[0] !== LEGACY_REPOS_DIR && parts[0] !== LEGACY_WORKSPACES_DIR;
  if (!old && !loose) return null;
  const to = folders.mainPathIn(container);
  if (root === to) return null;
  if (taken.has(to)) return null;
  const pending = (): PlannedMove => ({ kind: "main", from: project.rootPath, to, state: "pending" });
  const moved = (): PlannedMove => ({ kind: "main", from: project.rootPath, to, state: "disk-moved" });
  const fromHere = exists(root);
  const toHere = exists(to);
  if (loose && !fromHere && exists(holdingFolder(deps, project)) && !toHere) return pending(); // resume: it is in the holding folder
  if (!fromHere && !toHere) return null; // the folder is gone: the row stays as it is
  if (fromHere && !toHere) return pending();
  if (!fromHere && toHere) return moved();
  // Both exist. A loose checkout whose folder became the container (only `main` and `streams` in it) is a move that
  // finished on disk; anything else at the target is a conflict the person decides.
  if (loose && partsUnder(root, to) && holdsOnlyLayout(root)) return moved();
  throw new Conflict(`${to} already exists`);
}

class Conflict extends Error {}

function streamMoves(
  deps: MigrationDeps,
  project: ProjectRow,
  rows: WorkspaceRow[],
  container: string,
  otherPaths: Set<string>,
): PlannedMove[] {
  const { folders } = deps;
  const legacy = folders.legacyWorkspacesRoot;
  const streamsDir = folders.streamsDirIn(container);
  const planned = new Set<string>();
  const out: PlannedMove[] = [];
  for (const ws of rows) {
    const real = realOrResolved(ws.path);
    const parts = partsUnder(legacy, real);
    if (!parts || parts.length !== 2) continue; // not in the old Stream folder: left where it is
    const base = path.basename(real);
    const first = path.join(streamsDir, base);
    if (real === first) continue;
    const fromHere = exists(real);
    if (!fromHere) {
      // Gone: leave the row. Moved by an earlier run that did not reach the rows: it is at the first choice.
      if (exists(first) && !otherPaths.has(first)) {
        planned.add(first);
        out.push({ kind: "stream", from: ws.path, to: first, workspaceId: ws.id, state: "disk-moved" });
      }
      continue;
    }
    const to = path.join(
      streamsDir,
      uniqueSlug(base, (s) => {
        const p = path.join(streamsDir, s);
        return exists(p) || planned.has(p) || otherPaths.has(p);
      }),
    );
    planned.add(to);
    out.push({ kind: "stream", from: ws.path, to, workspaceId: ws.id, state: "pending" });
  }
  return out;
}

function busyReason(
  deps: MigrationDeps,
  project: ProjectRow,
  rows: WorkspaceRow[],
  froms: string[],
): SkipReason | null {
  const { store } = deps;
  const ids = new Set(rows.map((w) => w.id));
  const under = (cwd: string): boolean => froms.some((f) => cwd === f || cwd.startsWith(`${f}${path.sep}`));
  for (const s of store.listSessions()) {
    if (s.archivedAt) continue;
    if (!(s.workspaceId && ids.has(s.workspaceId)) && !under(s.cwd)) continue;
    const rowBusy = deps.rowsStale?.() === true ? false : isBusyStatus(s.status);
    if (!rowBusy && deps.sessionActive?.(s.id) !== true) continue;
    return s.workspaceId && ids.has(s.workspaceId) ? "running-duck" : "busy-chat";
  }
  for (const w of rows) if (deps.scriptRunning?.(w.id)) return "script-running";
  return null;
}

function claudeCopiesOf(deps: MigrationDeps, moves: PlannedMove[], sessions: SessionRow[]): PathMove[] {
  const dir = claudeProjectsDirOf(deps);
  const out = new Map<string, PathMove>();
  for (const m of moves) {
    const cwds = new Set<string>([m.from]);
    for (const s of sessions) if (s.cwd === m.from || s.cwd.startsWith(`${m.from}${path.sep}`)) cwds.add(s.cwd);
    for (const cwd of cwds) {
      const to = m.to + cwd.slice(m.from.length);
      const from = path.join(dir, claudeFolderName(cwd));
      const dest = path.join(dir, claudeFolderName(to));
      if (exists(from) && !exists(dest)) out.set(from, { from, to: dest });
    }
  }
  return [...out.values()];
}

/** What would move for one Pond, reading only. Null when nothing is left for it. */
function planPond(
  deps: MigrationDeps,
  project: ProjectRow,
  takenRoots: Set<string>,
  allPaths: Set<string>,
): PondPlan | null {
  const { store, folders } = deps;
  const container = readJournal(deps, project.id) ?? folders.containerOf(project, { ignoreOwnRoot: true });
  const rows = store.listWorkspaces(project.id);
  const base = (): PondPlan => ({
    pondId: project.id,
    pondName: project.name,
    container,
    moves: [],
    rewrites: [],
    claudeCopies: [],
  });
  const plan = base();
  try {
    const main = mainMove(deps, project, container, takenRoots);
    const others = new Set(allPaths);
    for (const r of rows) others.delete(r.path);
    others.delete(project.rootPath);
    const streams = project.kind === "git" ? streamMoves(deps, project, rows, container, others) : [];
    plan.moves = [...streams, ...(main ? [main] : [])];
  } catch (error) {
    if (!(error instanceof Conflict)) throw error;
    plan.skip = { reason: "conflict", detail: error.message };
    return plan;
  }
  if (plan.moves.length === 0) return null;
  const sessions = store.listSessions();
  for (const m of plan.moves) {
    const columns = store.countPathRows({ from: m.from, to: m.to }).filter((c) => c.rows > 0);
    plan.rewrites.push({ from: m.from, to: m.to, columns });
  }
  plan.claudeCopies = claudeCopiesOf(deps, plan.moves, sessions);
  if (plan.moves.some((m) => m.state === "pending")) {
    const busy = busyReason(
      deps,
      project,
      rows,
      [project.rootPath, ...rows.map((w) => w.path)].filter((p) => p),
    );
    if (busy) plan.skip = { reason: busy, detail: busyDetail(busy) };
  }
  return plan;
}

function busyDetail(reason: SkipReason): string {
  switch (reason) {
    case "busy-chat":
      return "a chat in this Pond is working or waiting";
    case "running-duck":
      return "a Duck in this Pond is running";
    case "script-running":
      return "a setup or run script is running in one of its Streams";
    default:
      return reason;
  }
}

/** The whole plan, reading only (the dry run). */
export function planFolderMigration(deps: MigrationDeps): MigrationPlan {
  const projects = deps.store.listProjects();
  const takenRoots = new Set(projects.map((p) => p.rootPath));
  const allPaths = new Set<string>(takenRoots);
  for (const p of projects) for (const w of deps.store.listWorkspaces(p.id)) allPaths.add(w.path);
  const ponds: PondPlan[] = [];
  for (const project of projects) {
    const p = planPond(deps, project, takenRoots, allPaths);
    if (p) ponds.push(p);
  }
  return { ponds, skipped: ponds.filter((p) => p.skip).length };
}

/** The plan as lines a person can read (the dry run's output): moves, row rewrites, Claude history copies, skips. */
export function formatMigrationPlan(plan: MigrationPlan, relativeTo = ""): string[] {
  const short = (p: string): string => (relativeTo && p.startsWith(relativeTo) ? `~${p.slice(relativeTo.length)}` : p);
  const lines: string[] = [];
  for (const p of plan.ponds) {
    lines.push(`Pond ${p.pondName} -> ${short(p.container)}`);
    if (p.skip) lines.push(`  SKIP (${p.skip.reason}): ${p.skip.detail}`);
    for (const m of p.moves) {
      const how = m.kind === "stream" ? "git worktree move" : "move";
      const state = m.state === "disk-moved" ? " (already on disk, rows only)" : "";
      lines.push(`  ${how} ${short(m.from)} -> ${short(m.to)}${state}`);
    }
    for (const r of p.rewrites) {
      const rows = r.columns.map((c) => `${c.table}.${c.column} x${c.rows}`).join(", ");
      lines.push(`  rewrite rows under ${short(r.from)}: ${rows || "none"}`);
    }
    for (const c of p.claudeCopies)
      lines.push(`  copy Claude history ${path.basename(c.from)} -> ${path.basename(c.to)}`);
  }
  if (plan.ponds.length === 0) lines.push("Nothing to move.");
  return lines;
}

// ---- moving ----------------------------------------------------------------------------------------------------

function readme(): string {
  return [
    "# Squeak moved your folders",
    "",
    "Squeak now keeps each Pond in one folder of its own:",
    "",
    "    ~/squeak/<pond>/main/             the Pond's main checkout",
    "    ~/squeak/<pond>/streams/<stream>/ each Stream (a git worktree)",
    "",
    "What used to be in this folder moved there. Squeak never deletes your files: anything still here is something",
    "Squeak did not move (a Pond that was busy, or a folder it was not sure about). Squeak tries again later.",
    "",
  ].join("\n");
}

function writeReadmes(deps: MigrationDeps): void {
  for (const dir of [deps.folders.legacyReposRoot, deps.folders.legacyWorkspacesRoot]) {
    if (!exists(dir)) continue;
    try {
      fs.writeFileSync(path.join(dir, "README.md"), readme());
    } catch (error) {
      logger.warn("folder migration could not write a README", { dir, error: String(error) });
    }
  }
}

/** Removes the per-Pond folders the Streams' move left empty in the old workspaces folder (never a full one). */
function tidy(deps: MigrationDeps, moves: PlannedMove[]): void {
  const legacy = deps.folders.legacyWorkspacesRoot;
  for (const m of moves) {
    if (m.kind !== "stream") continue;
    const dir = path.dirname(realOrResolved(m.from));
    if (dir === legacy || !partsUnder(legacy, dir)) continue;
    try {
      fs.rmdirSync(dir);
    } catch {
      /* not empty: it stays */
    }
  }
}

/** A finished move on disk and the way back. */
interface Moved {
  undo(): Promise<void>;
}

/**
 * Moves one Pond's folders: the main checkout (through a holding folder when it is loose, so its container can be made
 * around the same name), `git worktree repair` so every Stream's link finds it, then each Stream with
 * `git worktree move`, then one more repair, then the copies of Claude history. Any failure puts the folders back.
 */
async function movePond(deps: MigrationDeps, project: ProjectRow, plan: PondPlan): Promise<Moved> {
  const { folders } = deps;
  const git = deps.git ?? defaultGit;
  const streams = plan.moves.filter((m) => m.kind === "stream");
  const main = plan.moves.find((m) => m.kind === "main");
  const isGit = project.kind === "git";
  const mainFrom = realOrResolved(project.rootPath);
  const mainAt = (): string => (main && exists(main.to) ? main.to : mainFrom);
  const done: Array<() => Promise<void>> = [];
  const gitIn = async (cwd: string, args: string[]): Promise<void> => {
    const r = await git.run(cwd, args, { timeout: 120_000 });
    if (!r.ok) {
      throw new Error(`git ${args.slice(0, 2).join(" ")} failed: ${(r.stderr || String(r.code)).trim().slice(0, 300)}`);
    }
  };
  const repair = (links: string[]): Promise<void> => gitIn(mainAt(), ["worktree", "repair", ...links.filter(exists)]);
  const rollback = async (): Promise<void> => {
    let clean = true;
    for (const undo of done.reverse()) {
      try {
        await undo();
      } catch (error) {
        clean = false;
        logger.error("folder migration could not put a folder back", { pond: project.name, error: String(error) });
      }
    }
    if (isGit && streams.length > 0) {
      await repair(streams.map((s) => realOrResolved(s.from))).catch(() => undefined);
    }
    // Everything is where it was: the next run starts from scratch. Otherwise the journal stays and it goes on from here.
    if (clean) clearJournal(deps, project.id);
  };
  try {
    if (plan.moves.some((m) => m.state === "pending")) recordMoveJournal(deps, project.id, plan.container);
    if (main && main.state === "pending") {
      const container = path.dirname(main.to);
      const hold = holdingFolder(deps, project);
      const loose = path.dirname(mainFrom) === folders.squeakRoot;
      if (loose) {
        if (!exists(hold)) fs.renameSync(mainFrom, hold);
        fs.mkdirSync(container, { recursive: true });
        fs.renameSync(hold, main.to);
      } else {
        fs.mkdirSync(container, { recursive: true });
        fs.renameSync(mainFrom, main.to);
      }
      done.push(async () => {
        fs.renameSync(main.to, loose ? hold : mainFrom);
        if (loose) {
          // The container may be the very name the checkout had: it goes once empty, then the checkout returns.
          try {
            fs.rmdirSync(folders.streamsDirIn(container));
          } catch {
            /* none was made */
          }
          fs.rmdirSync(container);
          fs.renameSync(hold, mainFrom);
        }
      });
    }
    if (isGit && streams.length > 0 && main) {
      // The main checkout may have moved (now or in an earlier run): the Streams' links are stale until repaired.
      await repair(streams.filter((s) => s.state === "pending").map((s) => realOrResolved(s.from)));
    }
    for (const m of streams.filter((s) => s.state === "pending")) {
      const from = realOrResolved(m.from);
      fs.mkdirSync(path.dirname(m.to), { recursive: true });
      await gitIn(mainAt(), ["worktree", "move", from, m.to]);
      done.push(() => gitIn(mainAt(), ["worktree", "move", m.to, from]));
    }
    if (isGit && plan.moves.some((m) => m.state === "pending")) await repair(streams.map((s) => s.to));
  } catch (error) {
    await rollback();
    throw error;
  }
  // Claude history: copied under the new folder's name, never overwritten, never deleted.
  for (const c of plan.claudeCopies) {
    try {
      fs.cpSync(c.from, c.to, { recursive: true, force: false, errorOnExist: false });
    } catch (error) {
      logger.warn("folder migration could not copy Claude history", { from: c.from, error: String(error) });
    }
  }
  return { undo: rollback };
}

/**
 * Runs the migration once over every Pond in the old layout (`dryRun`: only the plan). Skipped Ponds are tried again by
 * the next call; the key is recorded when none is left. Safe to call again and again.
 */
export async function runFolderMigration(
  deps: MigrationDeps,
  options: { dryRun?: boolean } = {},
): Promise<MigrationReport> {
  const { store } = deps;
  const empty: MigrationPlan = { ponds: [], skipped: 0 };
  if (store.migrationDone(POND_FOLDERS_V1)) {
    return {
      dryRun: options.dryRun === true,
      alreadyDone: true,
      plan: empty,
      moved: [],
      skipped: [],
      left: 0,
      done: true,
    };
  }
  const plan = planFolderMigration(deps);
  const report: MigrationReport = {
    dryRun: options.dryRun === true,
    alreadyDone: false,
    plan,
    moved: [],
    skipped: [],
    left: plan.ponds.length,
    done: false,
  };
  if (options.dryRun) return report;
  const runnable = plan.ponds.filter((p) => !p.skip);
  for (const p of plan.ponds) {
    if (p.skip) report.skipped.push({ pondId: p.pondId, pondName: p.pondName, ...p.skip });
  }
  if (runnable.length > 0 && !store.backupBeforeMigration(`backup-before-${POND_FOLDERS_V1}`)) {
    report.backupFailed = true;
    return report;
  }
  for (const pond of runnable) {
    const project = store.getProject(pond.pondId);
    if (!project) continue;
    try {
      // Streams and main first, on disk; then the rows, all in one transaction. A failed rewrite puts the folders back.
      const moved = await movePond(deps, project, pond);
      const moves: PathMove[] = pond.moves.map((m) => ({ from: m.from, to: m.to }));
      try {
        store.rewritePaths(moves);
        clearJournal(deps, project.id);
      } catch (error) {
        await moved.undo();
        throw error;
      }
      for (const m of moves) {
        try {
          deps.setUpCopies?.rewritePrefix(m.from, m.to);
        } catch (error) {
          logger.warn("folder migration could not update set-up-copies.json", { error: String(error) });
        }
      }
      for (const s of store.listSessions()) {
        if (s.archivedAt || !pond.moves.some((m) => s.cwd === m.to || s.cwd.startsWith(`${m.to}${path.sep}`))) continue;
        await deps.standDown?.(s.id).catch(() => undefined);
      }
      deps.onPondMoved?.(pond.pondId, moves);
      tidy(deps, pond.moves);
      report.moved.push({ pondId: pond.pondId, pondName: pond.pondName, moves });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      logger.warn("folder migration skipped a Pond", { pond: pond.pondName, error: detail });
      report.skipped.push({ pondId: pond.pondId, pondName: pond.pondName, reason: "move-failed", detail });
    }
  }
  if (report.moved.length > 0) writeReadmes(deps);
  report.left = plan.ponds.length - report.moved.length;
  if (report.left === 0) {
    store.recordMigration(POND_FOLDERS_V1);
    report.done = true;
  }
  return report;
}

// ---- running it in the host --------------------------------------------------------------------------------------

export interface FolderMigrationRunner {
  stop(): void;
  /** One pass now (no overlap with a running one). */
  runNow(): Promise<MigrationReport | null>;
}

/**
 * The host's side: one pass now, then every `intervalMs` until nothing is left. Does nothing at all when `enabled` is
 * false (the flag `pondFolderMigration`, off until the owner approves it).
 */
export function startFolderMigration(
  deps: MigrationDeps,
  options: { enabled: boolean; intervalMs?: number },
): FolderMigrationRunner {
  let running: Promise<MigrationReport | null> | null = null;
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  const pass = (): Promise<MigrationReport | null> => {
    if (!options.enabled || stopped) return Promise.resolve(null);
    if (running) return running;
    running = runFolderMigration(deps)
      .then((report) => {
        if (report.done && timer) {
          clearInterval(timer);
          timer = null;
        }
        if (report.moved.length || report.skipped.length) {
          logger.info("pond folder migration", {
            moved: report.moved.map((m) => m.pondName),
            skipped: report.skipped.map((s) => `${s.pondName}: ${s.reason}`),
            left: report.left,
          });
        }
        return report;
      })
      .catch((error) => {
        logger.warn("pond folder migration failed; will retry", { error: String(error) });
        return null;
      })
      .finally(() => {
        running = null;
      });
    return running;
  };
  if (options.enabled) {
    timer = setInterval(() => void pass(), options.intervalMs ?? 15 * 60_000);
    timer.unref();
  }
  return {
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
    runNow: pass,
  };
}
