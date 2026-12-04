/**
 * PondStreams: the Pond's Streams as the sidebar will list them (Main first, then Streams newest first), each with the
 * Ducks in it and one status rollup. Membership comes only from `duck_streams` (a Duck with none is in Main); `join`
 * and `leave` wrap Placement. Working copies Git knows about (made outside Squeak) are listed too, without a row, from a
 * cache `refresh` fills. `streamsOf` is synchronous and never runs git (it is on the `/state` path); only `refresh`
 * and `join` do. It must not decide status itself (it asks `shared/chat-status.ts`).
 */
import fs from "node:fs";
import path from "node:path";

import { parseWorktrees, readDiffCounts } from "../fleet/git-state.js";
import { defaultGit } from "../utils/git.js";
import { classify, rollup, type ChatClassification, type ChatRollup } from "../shared/chat-status.js";
import { resolveGhBinary } from "./binaries.js";
import { branchMergeState, type BranchState } from "./disk-cleanup.js";
import type { OpenedStream, OpenStreamRequest, Placement } from "./placement.js";
import { PlacementError } from "./placement.js";
import type { DuckRow, NativeStore } from "./store.js";
import type { ProjectRow, WorkspaceRow } from "./types.js";
import type { WorkspaceManager } from "./workspaces.js";

/** The id of the Pond's Main in a `StreamView` (a Stream's id is its workspace id). */
export const MAIN_STREAM_ID = "main";

export interface StreamView {
  id: string;
  name: string;
  branch: string;
  main: boolean;
  /** The Ducks in it, oldest first. A Duck in several Streams is in each. */
  ducks: DuckRow[];
  status: ChatRollup;
  /** Changed lines against HEAD, from the cache `refresh` fills (zero until it has run). */
  added: number;
  removed: number;
  /** False for a working copy only Git knows about: no workspace row until a Duck joins it. */
  hasRow: boolean;
  /** The working copy's folder; null for Main. */
  path: string | null;
  /** Newest chat activity of its Ducks (ms); a Stream nobody is in reads as created. */
  lastActiveAt: number;
}

export interface PondStreamsOptions {
  store: NativeStore;
  placement: Placement;
  /** Sets a working copy made outside Squeak up the first time a Duck joins it (11.6b); absent sets none up. */
  workspaces?: Pick<WorkspaceManager, "setUpAdopted">;
  now?: () => number;
  /** Runs git in a folder and returns stdout (throws on failure). Default: the shared git helper. */
  runGit?: (dir: string, args: string[]) => Promise<string>;
  /** How long `refreshIfStale` trusts the cache (ms). */
  ttlMs?: number;
  /** Turns on `watch` (file watchers on each Pond repository). Off by default: only the live host asks for it. */
  watch?: boolean;
  /** Quiet time after the last file event before the check runs (ms). Default 500. */
  debounceMs?: number;
  /** Fixed path to `gh`, or null for "not installed"; default resolves it. */
  ghBin?: string | null;
  /** Is this Stream's branch merged? `withPr`: GitHub may be asked too (a squash merge). Default: disk-cleanup's rule. */
  mergeState?: (project: ProjectRow, ws: WorkspaceRow, withPr: boolean) => Promise<BranchState>;
}

/** A working copy `git worktree list` reports that no live workspace row covers. */
interface KnownCopy {
  branch: string;
  path: string;
  createdAt: number;
}

interface PondCache {
  at: number;
  known: KnownCopy[];
  /** Changed lines by folder, for rows and known copies alike. */
  counts: Map<string, { added: number; removed: number }>;
}

const DIFF_BATCH = 3;
const GIT_ID = "git:";
/** How long a folder's dirty answer is reused (ms): short, so a new edit or a closed chat shows within a refresh. */
const DIRTY_MEMO_MS = 3000;
/** How many Pond checks (merge and removal) run Git at once. */
const CHECK_CONCURRENCY = 2;
/** Names in `.git` whose change means a fetch, a merge or a new branch tip: the only ones worth a check. */
const GIT_DIR_EVENTS = new Set(["FETCH_HEAD", "packed-refs", "HEAD", "ORIG_HEAD"]);

/** A Stream taken out of the list because its branch merged or its working copy went. */
interface Retired {
  pondId: string;
  branch: string;
  /** The branch tip when it merged; null when the folder was gone; undefined = not read yet. */
  tip: string | null | undefined;
}

interface PondWatch {
  handles: Map<string, fs.FSWatcher>;
}

export class PondStreams {
  private readonly now: () => number;
  private readonly runGit: (dir: string, args: string[]) => Promise<string>;
  private readonly ttlMs: number;
  private readonly cache = new Map<string, PondCache>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly retired = new Map<string, Retired>();
  /** "Merged and had work" per (repository, branch, branch tip, base tip): same tips, same answer, no git again. */
  private readonly landedMemo = new Map<string, boolean>();
  /** Per folder: was it dirty when last asked (read again after a few seconds). */
  private readonly dirtyMemo = new Map<string, { at: number; dirty: boolean }>();
  private readonly listeners: Array<(pondId: string) => void> = [];
  private readonly watched = new Map<string, PondWatch>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  /** Pending file events per Pond: true when a fetch asks for the pull-request check as well. */
  private readonly pending = new Map<string, boolean>();
  private readonly checking = new Set<string>();
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  private stopped = false;

  constructor(private readonly o: PondStreamsOptions) {
    this.now = o.now ?? Date.now;
    this.runGit = o.runGit ?? defaultRunGit;
    this.ttlMs = o.ttlMs ?? 30_000;
  }

  /** `cb(pondId)` runs whenever a Pond's Streams changed outside a request (merge, removal, a new working copy). */
  onChange(cb: (pondId: string) => void): void {
    this.listeners.push(cb);
  }

  private emit(pondId: string): void {
    for (const cb of this.listeners) {
      try {
        cb(pondId);
      } catch {
        // a listener's bug must not stop the others
      }
    }
  }

  /**
   * A Stream's branch merged into the Pond's default branch, or its working copy was removed: every Duck leaves it
   * (`duck_streams` rows go; a Duck in no Stream is in Main), it leaves the list, and listeners (the snapshot) refresh.
   * Never runs git.
   */
  onMergedOrRemoved(streamId: string, tip?: string | null): void {
    const { store } = this.o;
    const ws = store.getWorkspace(streamId);
    if (!ws) return;
    for (const duck of store.ducksInStream(streamId)) store.leaveDuckStream(duck.id, streamId);
    this.retired.set(streamId, { pondId: ws.projectId, branch: ws.branch, tip });
    this.emit(ws.projectId);
  }

  /** GitHub's state for the pull request of a Stream's branch (from `GitActions`): a merged one retires the Stream. */
  onPullRequest(streamId: string, state: "open" | "closed" | "merged"): void {
    if (state === "merged" && !this.retired.has(streamId)) this.onMergedOrRemoved(streamId);
  }

  /**
   * Looks at each live Stream of the Pond: working copy gone, or branch merged (history; with `pullRequests`, GitHub
   * too, which is how a squash merge is seen), and retires those. A retired Stream whose branch moved on (a new commit)
   * or whose folder came back is listed again. Reads Git for the Pond first, so a new working copy shows too.
   * Never throws; at most two run at once, each Pond one at a time.
   */
  async checkLanded(pondId: string, opts: { pullRequests?: boolean } = {}): Promise<void> {
    if (this.checking.has(pondId)) {
      this.pending.set(pondId, (this.pending.get(pondId) ?? false) || opts.pullRequests === true);
      return;
    }
    this.checking.add(pondId);
    try {
      await this.gated(() => this.check(pondId, opts.pullRequests === true));
    } catch {
      // a repository git cannot read keeps what it had
    } finally {
      this.checking.delete(pondId);
      if (this.pending.has(pondId) && !this.stopped && !this.timers.has(pondId)) this.kick(pondId, false);
    }
  }

  private async gated<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= CHECK_CONCURRENCY) await new Promise<void>((resolve) => this.waiting.push(resolve));
    this.active += 1;
    try {
      return await fn();
    } finally {
      this.active -= 1;
      this.waiting.shift()?.();
    }
  }

  private async check(pondId: string, withPr: boolean): Promise<void> {
    const { store } = this.o;
    const project = store.getProject(pondId);
    if (!project || project.kind !== "git") return;
    // A removed one is dropped before Git is asked: its folder is the proof.
    for (const ws of store.listWorkspaces(pondId)) {
      if (this.stopped) return;
      if (ws.state !== "ready" || this.retired.has(ws.id)) continue;
      if (!fs.existsSync(ws.path)) this.onMergedOrRemoved(ws.id, null);
    }
    await this.unretire(project);
    for (const ws of store.listWorkspaces(pondId)) {
      if (this.stopped) return;
      if (ws.state !== "ready" || this.retired.has(ws.id)) continue;
      const state = await this.mergeStateOf(project, ws, withPr);
      if (state.merged && (state.byPullRequest || (await this.hadWork(project, ws.branch)))) {
        this.onMergedOrRemoved(ws.id, state.tip);
      }
    }
    if (this.stopped) return;
    await this.refresh(pondId);
    this.emit(pondId); // known copies may have appeared or gone
  }

  private mergeStateOf(project: ProjectRow, ws: WorkspaceRow, withPr: boolean): Promise<BranchState> {
    if (this.o.mergeState) return this.o.mergeState(project, ws, withPr);
    const gh = withPr ? (this.o.ghBin !== undefined ? this.o.ghBin : (resolveGhBinary() ?? null)) : null;
    return branchMergeState(project, ws.branch, this.o.store.getTargetBranch(ws.id), gh);
  }

  /**
   * A fresh branch is an ancestor of main (it has not diverged), so "merged by history" needs proof that the branch
   * ever held its own work: a reflog entry besides its creation. No reflog: not merged, never a guess.
   */
  private async hadWork(project: ProjectRow, branch: string): Promise<boolean> {
    try {
      const out = await this.runGit(project.rootPath, ["reflog", "show", "--format=%gs", `refs/heads/${branch}`]);
      return out
        .split("\n")
        .map((l) => l.trim())
        .some((l) => l !== "" && !l.startsWith("branch: Created from"));
    } catch {
      return false;
    }
  }

  /** Lists a retired Stream again when its branch has a new tip or its folder came back. */
  private async unretire(project: ProjectRow): Promise<void> {
    for (const [id, r] of [...this.retired]) {
      if (r.pondId !== project.id) continue;
      const ws = this.o.store.getWorkspace(id);
      if (!ws || ws.state === "archived") {
        this.retired.delete(id);
        continue;
      }
      if (!fs.existsSync(ws.path)) continue;
      let tip: string | null;
      try {
        tip = (
          await this.runGit(project.rootPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${r.branch}`])
        ).trim();
      } catch {
        tip = null;
      }
      if (r.tip === undefined) r.tip = tip;
      else if (r.tip === null || tip !== r.tip) this.retired.delete(id);
    }
  }

  // ---- watching ---------------------------------------------------------------------------------------------

  /**
   * Starts watching the Pond repository (a no-op unless the option is on, for a plain folder, a repository without a
   * `.git` folder, or one already watched): `.git/worktrees` (a working copy added or removed), `.git/refs/heads` (a
   * merge landed), and `.git` itself for a fetch or a new `worktrees` folder. At most three non-persistent watchers per
   * Pond; their events are debounced into one `checkLanded`, the first after a quiet moment from this call.
   */
  watch(pondId: string): void {
    if (!this.o.watch || this.stopped || this.watched.has(pondId)) return;
    const project = this.o.store.getProject(pondId);
    if (!project || project.kind !== "git") return;
    const gitDir = path.join(project.rootPath, ".git");
    try {
      if (!fs.statSync(gitDir).isDirectory()) return;
    } catch {
      return;
    }
    const w: PondWatch = { handles: new Map() };
    this.watched.set(pondId, w);
    const open = (key: string, dir: string, on: (name: string) => void): void => {
      if (w.handles.has(key)) return;
      try {
        const h = fs.watch(dir, { persistent: false }, (_event, name) => on(name === null ? "" : String(name)));
        h.on("error", () => {
          h.close();
          w.handles.delete(key);
        });
        w.handles.set(key, h);
      } catch {
        // the folder is not there (yet): the `.git` watcher opens it when it appears
      }
    };
    const openWorktrees = (): void => open("worktrees", path.join(gitDir, "worktrees"), () => this.kick(pondId, false));
    open("git", gitDir, (name) => {
      if (name === "worktrees") {
        openWorktrees();
        this.kick(pondId, false);
      } else if (name === "FETCH_HEAD") this.kick(pondId, true);
      else if (GIT_DIR_EVENTS.has(name)) this.kick(pondId, false);
    });
    openWorktrees();
    open("heads", path.join(gitDir, "refs", "heads"), () => this.kick(pondId, false));
    this.kick(pondId, false);
  }

  /** Notes an event for the Pond; the check runs once events have been quiet for the debounce. */
  private kick(pondId: string, withPr: boolean): void {
    if (this.stopped) return;
    this.pending.set(pondId, (this.pending.get(pondId) ?? false) || withPr);
    const old = this.timers.get(pondId);
    if (old) clearTimeout(old);
    const timer = setTimeout(() => {
      this.timers.delete(pondId);
      const pr = this.pending.get(pondId) ?? false;
      this.pending.delete(pondId);
      if (!this.stopped) void this.checkLanded(pondId, { pullRequests: pr });
    }, this.o.debounceMs ?? 500);
    timer.unref();
    this.timers.set(pondId, timer);
  }

  /** Closes every watcher and timer; later events, checks and `watch` calls do nothing. */
  stop(): void {
    this.stopped = true;
    for (const t of this.timers.values()) clearTimeout(t);
    this.timers.clear();
    this.pending.clear();
    for (const w of this.watched.values()) for (const h of w.handles.values()) h.close();
    this.watched.clear();
  }

  /**
   * Reads the Pond repository's working copies and each Stream's changed lines into the cache `streamsOf` reads.
   * Never throws (a repository git cannot read just keeps what it had). Concurrent calls share one run.
   */
  refresh(pondId: string): Promise<void> {
    const running = this.inFlight.get(pondId);
    if (running) return running;
    const run = this.readGit(pondId)
      .catch(() => {})
      .finally(() => this.inFlight.delete(pondId));
    this.inFlight.set(pondId, run);
    return run;
  }

  /** `refresh` unless the cache is younger than the TTL. Callers off the `/state` path (a timer) use this. */
  refreshIfStale(pondId: string): Promise<void> {
    const at = this.cache.get(pondId)?.at;
    return at !== undefined && this.now() - at < this.ttlMs ? Promise.resolve() : this.refresh(pondId);
  }

  private async readGit(pondId: string): Promise<void> {
    const { store } = this.o;
    const project = store.getProject(pondId);
    if (!project || project.kind === "folder") {
      this.cache.delete(pondId);
      return;
    }
    const rows = store.listWorkspaces(pondId);
    const listed = await this.runGit(project.rootPath, ["worktree", "list", "--porcelain"]);
    const taken = new Set(rows.map((w) => w.path));
    const rowBranches = new Set(rows.filter((w) => w.state !== "archived").map((w) => w.branch));
    const known: KnownCopy[] = [];
    // The first entry is the repository's own folder (Main), never a Stream.
    for (const w of parseWorktrees(listed).slice(1)) {
      if (w.bare || w.prunable || !w.branch || taken.has(w.path) || rowBranches.has(w.branch)) continue;
      known.push({ branch: w.branch, path: w.path, createdAt: createdAt(w.path) });
    }
    await this.dropLanded(project, known);
    const dirs = [...rows.filter((w) => w.state !== "archived").map((w) => w.path), ...known.map((k) => k.path)];
    const counts = new Map<string, { added: number; removed: number }>();
    for (let i = 0; i < dirs.length; i += DIFF_BATCH) {
      await Promise.all(
        dirs.slice(i, i + DIFF_BATCH).map(async (dir) => {
          const c = await readDiffCounts(dir, this.runGit);
          if (c) counts.set(dir, { added: c.insertions, removed: c.deletions });
        }),
      );
    }
    this.cache.set(pondId, { at: this.now(), known, counts });
  }

  /**
   * Takes out of `known` the working copies whose branch already landed in `origin/<default>` (tip reachable from it,
   * a tip equal to it included) and that hold nothing: clean, and no chat running in the folder. A branch that never
   * had a commit of its own (a fresh one at the base) stays: `hadWork`. Never fetches; it reads the refs as they are.
   */
  private async dropLanded(project: ProjectRow, known: KnownCopy[]): Promise<void> {
    if (known.length === 0) return;
    const root = project.rootPath;
    const base = await this.baseTipOf(project);
    if (!base) return;
    if (this.landedMemo.size > 2000) this.landedMemo.clear();
    const merged: KnownCopy[] = [];
    for (const k of known) {
      const tip = await this.tipOf(root, `refs/heads/${k.branch}`);
      if (!tip) continue;
      const memoKey = `${root}\0${k.branch}\0${tip}\0${base}`;
      let landed = this.landedMemo.get(memoKey);
      if (landed === undefined) {
        landed = (await this.isAncestor(root, tip, base)) && (await this.hadWork(project, k.branch));
        this.landedMemo.set(memoKey, landed);
      }
      if (landed) merged.push(k);
    }
    const hide = new Set<string>();
    for (let i = 0; i < merged.length; i += DIFF_BATCH) {
      await Promise.all(
        merged.slice(i, i + DIFF_BATCH).map(async (k) => {
          if (this.hasChat(k.path)) return;
          if (!(await this.isDirty(k.path))) hide.add(k.path);
        }),
      );
    }
    for (let i = known.length - 1; i >= 0; i--) if (hide.has(known[i]!.path)) known.splice(i, 1);
  }

  /** The tip of `origin/<default>` (the local default only when there is no remote one): what "merged" is measured against. */
  private async baseTipOf(project: ProjectRow): Promise<string | null> {
    for (const ref of [`refs/remotes/origin/${project.defaultBranch}`, `refs/heads/${project.defaultBranch}`]) {
      const tip = await this.tipOf(project.rootPath, ref);
      if (tip) return tip;
    }
    return null;
  }

  private async tipOf(repo: string, ref: string): Promise<string | null> {
    try {
      return (await this.runGit(repo, ["rev-parse", "--verify", "--quiet", ref])).trim() || null;
    } catch {
      return null;
    }
  }

  private async isAncestor(repo: string, tip: string, base: string): Promise<boolean> {
    try {
      await this.runGit(repo, ["merge-base", "--is-ancestor", tip, base]);
      return true;
    } catch {
      return false; // not an ancestor, or git could not say: shown, never a guess
    }
  }

  /** Uncommitted changes (tracked or not). Unreadable counts as dirty. A clean answer is kept while the folder is unchanged. */
  private async isDirty(dir: string): Promise<boolean> {
    const held = this.dirtyMemo.get(dir);
    if (held && this.now() - held.at < DIRTY_MEMO_MS) return held.dirty;
    let dirty: boolean;
    try {
      dirty = (await this.runGit(dir, ["status", "--porcelain"])).trim() !== "";
    } catch {
      dirty = true;
    }
    this.dirtyMemo.set(dir, { at: this.now(), dirty });
    return dirty;
  }

  /** A chat that is not archived runs in this folder. */
  private hasChat(dir: string): boolean {
    return this.o.store.listSessions().some((s) => s.cwd === dir && !s.archivedAt);
  }

  /** Main first, then the Pond's live Streams by `lastActiveAt` newest first (ties: oldest created first). */
  streamsOf(pondId: string): StreamView[] {
    const { store } = this.o;
    const project = store.getProject(pondId);
    if (!project) return [];
    // A merged or removed Stream is not listed (its row stays until someone archives it); no git here.
    const live = store.listWorkspaces(pondId).filter((w) => w.state !== "archived" && !this.retired.has(w.id));
    const members = new Map<string, DuckRow[]>(live.map((w) => [w.id, []]));
    const inMain: DuckRow[] = [];
    for (const duck of store.listDucks(pondId)) {
      if (duck.currentSessionId && store.getSession(duck.currentSessionId)?.archivedAt) continue;
      const mine = store.duckStreams(duck.id).filter((w) => members.has(w.id)); // not a retired Stream
      if (mine.length === 0) inMain.push(duck);
      for (const w of mine) members.get(w.id)?.push(duck);
    }
    const cached = this.cache.get(pondId);
    const main = this.view(
      { id: MAIN_STREAM_ID, name: "Main", branch: project.defaultBranch, main: true, hasRow: true, path: null },
      inMain,
      0,
      cached,
    );
    const streams = live.map((w) =>
      this.view(streamOf(w), members.get(w.id) ?? [], Date.parse(w.createdAt) || 0, cached),
    );
    // A row may have appeared since the cache was read (a join): never list one working copy twice.
    const rowPaths = new Set(store.listWorkspaces(pondId).map((w) => w.path));
    for (const k of cached?.known ?? []) {
      if (rowPaths.has(k.path) || live.some((w) => w.branch === k.branch)) continue;
      const base = {
        id: GIT_ID + k.branch,
        name: k.branch,
        branch: k.branch,
        main: false,
        hasRow: false,
        path: k.path,
      };
      streams.push(this.view(base, [], k.createdAt, cached));
    }
    // `live` is oldest first and the sort is stable, so equal activity keeps creation order.
    streams.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    return [main, ...streams];
  }

  /** The Duck creates or joins a Stream: Placement's `openStream` for the Duck's current chat. */
  join(duckId: string, req: OpenStreamRequest | StreamView): Promise<OpenedStream> {
    const chat = this.chatOf(duckId);
    if (!("hasRow" in req)) return this.o.placement.openStream(chat, req);
    return this.adoptKnown(duckId, req).then(() => this.o.placement.openStream(chat, { branch: req.branch }));
  }

  /** Joining a working copy only Git knew about gives it a workspace row (and any chat already running there). */
  private async adoptKnown(duckId: string, stream: StreamView): Promise<void> {
    const { store } = this.o;
    if (stream.hasRow || stream.main || !stream.path) return;
    const pondId = store.duckRow(duckId)?.projectId;
    if (!pondId) return;
    await this.refresh(pondId);
    const known = this.cache.get(pondId)?.known.find((k) => k.branch === stream.branch);
    if (!known) return; // gone since the list was drawn: Placement refuses it in its own words
    const row = store.createWorkspace({
      projectId: pondId,
      name: path.basename(known.path),
      path: known.path,
      branch: known.branch,
    });
    store.adoptWorkspaces();
    this.o.workspaces?.setUpAdopted(row);
  }

  /** The Duck leaves a Stream (`ref`: its branch or title; omitted when it is in just one). */
  leave(duckId: string, ref?: string): { stream: WorkspaceRow; streams: WorkspaceRow[] } {
    return this.o.placement.leaveStream(this.chatOf(duckId), ref);
  }

  private chatOf(duckId: string): string {
    const sessionId = this.o.store.duckRow(duckId)?.currentSessionId;
    if (!sessionId) throw new PlacementError("this duck has no chat", 409);
    return sessionId;
  }

  private view(
    base: Pick<StreamView, "id" | "name" | "branch" | "main" | "hasRow" | "path">,
    ducks: DuckRow[],
    created: number,
    cached: PondCache | undefined,
  ): StreamView {
    const { store } = this.o;
    const classes: ChatClassification[] = [];
    let last = 0;
    for (const duck of ducks) {
      const s = duck.currentSessionId ? store.getSession(duck.currentSessionId) : null;
      if (!s) continue;
      classes.push(
        classify({ status: s.status, errorSeenAt: s.errorSeenAt, updatedAt: s.updatedAt }, { nowMs: this.now() }),
      );
      last = Math.max(last, Date.parse(s.updatedAt) || 0);
    }
    const counts = (base.path ? cached?.counts.get(base.path) : undefined) ?? { added: 0, removed: 0 };
    return { ...base, ducks, status: rollup(classes), ...counts, lastActiveAt: last || created };
  }
}

function streamOf(w: WorkspaceRow): Pick<StreamView, "id" | "name" | "branch" | "main" | "hasRow" | "path"> {
  return { id: w.id, name: w.title, branch: w.branch, main: false, hasRow: true, path: w.path };
}

async function defaultRunGit(dir: string, args: string[]): Promise<string> {
  const r = await defaultGit.run(dir, args, { timeout: 30_000, maxBuffer: 8 * 1024 * 1024 });
  if (!r.ok) throw new Error(r.stderr || `git ${args[0]} failed`);
  return r.stdout;
}

/** When the folder appeared (ms), so a copy nobody is in sorts by age; 0 when it cannot be read. */
function createdAt(dir: string): number {
  try {
    const s = fs.statSync(dir);
    return s.birthtimeMs || s.mtimeMs;
  } catch {
    return 0;
  }
}
