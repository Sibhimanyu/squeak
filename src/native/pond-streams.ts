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
import { classify, isBusyStatus, rollup, type ChatClassification, type ChatRollup } from "../shared/chat-status.js";
import type { StreamDuckWire, StreamPhase } from "../shared/shapes.js";
import { resolveGhBinary } from "./binaries.js";
import { branchMergeState, type BranchState } from "./disk-cleanup.js";
import type { OpenedStream, OpenStreamRequest, Placement } from "./placement.js";
import { repoStates as sharedRepoStates, type RepoStates } from "./repo-state.js";
import { PlacementError } from "./placement.js";
import { openDuckCount, orderDucks, storeWorkReader, streamDuckWires, type WorkReader } from "./stream-ducks.js";
import {
  autoCleanVerdict,
  cleanVerdict,
  judgePhase,
  type PhaseReason,
  mergedAtOf,
  type CleanVerdict,
  type StreamFacts,
} from "./stream-lifecycle.js";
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
  /** The Ducks in it, in `duckList` order (open ones newest first, then Closed). A Duck in several Streams is in each. */
  ducks: DuckRow[];
  /** Every Duck of the Stream with its state (from the `WorkReader`): the one list the count, avatars and click draw. */
  duckList: StreamDuckWire[];
  openDucks: number;
  closedDucks: number;
  /** Active or Finished (`stream-lifecycle.ts`); Main is always Active. */
  phase: StreamPhase;
  /** Why (`stream-lifecycle.ts`); absent while Git has not been read. */
  phaseReason?: PhaseReason;
  /** Finished, its folder exists, no running Duck, a clean tree. */
  canCleanUp: boolean;
  /** What the policy judged it on (internal to the daemon; not on the wire). */
  facts: StreamFacts;
  /** Main only: how many Streams are in phase finished. */
  finishedCount?: number;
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
  /** Commits ahead of / behind `origin/<default>` (the local default without a remote one); null until `refresh` has run. */
  aheadOfBase: number | null;
  behindBase: number | null;
  /** Files with uncommitted changes in the working copy (0 until `refresh` has run). */
  dirtyFiles: number;
  /** The branch's pull request when GitHub gave one. */
  pr?: StreamPr;
  /** Main only: how many merged, clean, chat-free git-only copies `cleanLanded` would remove. */
  landedLeftovers?: number;
}

/** What the Dashboard shows of a pull request. */
export interface StreamPr {
  number: number;
  state: "open" | "merged" | "closed";
  checks: "passing" | "failing" | "running" | "none";
  /** Its page on GitHub (the same `gh pr view` read); the Stream page's Open PR opens it. */
  url?: string;
  /** When GitHub merged it (epoch ms), when it said. Daemon-internal; not on the wire. */
  mergedAt?: number;
}

/**
 * A pull request as the Streams read keeps it: what the wire shows plus the merge time auto-clean needs (a squash merge
 * leaves no trace in history, so GitHub's `mergedAt` is the only clock for it).
 */
export function streamPrOf(pr: {
  number: number;
  state: StreamPr["state"];
  checks: StreamPr["checks"];
  url?: string;
  mergedAt?: number;
}): StreamPr {
  return {
    number: pr.number,
    state: pr.state,
    checks: pr.checks,
    ...(pr.url !== undefined ? { url: pr.url } : {}),
    ...(pr.mergedAt !== undefined ? { mergedAt: pr.mergedAt } : {}),
  };
}

/** The per-folder Git facts `refresh` reads (one `rev-list` and one `status`; the pull request comes from the cache of `GitActions`). */
interface FolderFacts {
  ahead: number | null;
  behind: number | null;
  dirty: number;
  /** The branch tip's commit date (epoch ms); null when git could not say. */
  lastCommitAt: number | null;
  /** The branch landed (its pull request merged, or its tip is in the base and it ever held work), and when. */
  merged: boolean;
  mergedAt: number | null;
  pr?: StreamPr;
  /** The folder is gone or its Git link is broken (`folderMissing`): no Git was asked, the other facts are empty. */
  missing?: boolean;
}

/**
 * A Stream folder Git cannot work in: it is gone, or its `.git` file names a `.git/worktrees/<name>` the repository
 * no longer has (pruned, or the repository moved without a repair). A folder with a `.git` directory, or none at all,
 * is not judged here.
 */
export function folderMissing(dir: string): boolean {
  if (!fs.existsSync(dir)) return true;
  let link: string;
  try {
    const dotGit = path.join(dir, ".git");
    if (!fs.lstatSync(dotGit).isFile()) return false;
    link = fs.readFileSync(dotGit, "utf8");
  } catch {
    return false;
  }
  const gitdir = /^gitdir:\s*(.+)$/m.exec(link)?.[1]?.trim();
  return !gitdir || !fs.existsSync(path.resolve(dir, gitdir));
}

/** What `cleanFinished` did: Streams whose working copy went (the branch stays), and the ones left with why. */
export type CleanFinishedResult = CleanLandedResult;

/** What `cleanLanded` did: branches fully removed, and the ones it left with why. */
export interface CleanLandedResult {
  removed: string[];
  skipped: Array<{ branch: string; reason: string }>;
}

export interface PondStreamsOptions {
  store: NativeStore;
  placement: Placement;
  /** Sets a working copy made outside Squeak up the first time a Duck joins it (11.6b); absent sets none up. */
  workspaces?: Pick<WorkspaceManager, "setUpAdopted"> & Partial<Pick<WorkspaceManager, "archiveWorkspace">>;
  /** Where Duck state comes from (open, working, needs you, closed). work-state's reader; default: the TEMPORARY roster adapter in `stream-ducks.ts`. */
  work?: WorkReader;
  now?: () => number;
  /** Runs git in a folder and returns stdout (throws on failure). Default: the shared git helper. */
  runGit?: (dir: string, args: string[]) => Promise<string>;
  /** How long `refreshIfStale` trusts the cache (ms). */
  ttlMs?: number;
  /** What says whether a folder changed since the last read; default is the host's shared one. */
  repoStates?: RepoStates;
  /** Turns on `watch` (file watchers on each Pond repository). Off by default: only the live host asks for it. */
  watch?: boolean;
  /** Quiet time after the last file event before the check runs (ms). Default 500. */
  debounceMs?: number;
  /** Fixed path to `gh`, or null for "not installed"; default resolves it. */
  ghBin?: string | null;
  /** Is this Stream's branch merged? `withPr`: GitHub may be asked too (a squash merge). Default: disk-cleanup's rule. */
  mergeState?: (project: ProjectRow, ws: WorkspaceRow, withPr: boolean) => Promise<BranchState>;
  /** The pull request of the branch checked out in a folder (`GitActions.pullRequestOf`); absent: none is read. */
  pullRequest?: PullRequestReader;
}

/** `workspaceId` is set for a Stream with a row, so a merged pull request can retire it. null: none, or unknown. */
export type PullRequestReader = (folder: string, workspaceId?: string) => Promise<StreamPr | null>;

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
  /** Per folder (Main's included): ahead/behind, dirty files, pull request. */
  facts: Map<string, FolderFacts>;
  /** When each folder's facts were read and under which state key (as `marks` for the counts). */
  factMarks?: Map<string, { key: string; at: number }>;
  /** The copies `dropLanded` hid, so the Dashboard can offer to remove them. */
  landed: KnownCopy[];
  /** Per folder: its own state key and when its count was read, so an unchanged folder is not read again. */
  marks: Map<string, { key: string; at: number }>;
  /** The state key of the Pond's folders when this was read: while it holds, a timer read is skipped. */
  stateKey?: string;
}

/** A pull request answer is asked of GitHub again after this when it may still change, and after `PR_SETTLED_MS` when settled. */
const PR_FRESH_MS = 60_000;
const PR_SETTLED_MS = 300_000;

/** A Pond whose folders did not change is read again after this long anyway (edits made outside Squeak touch no key). */
export const POND_QUIET_REFRESH_MS = 300_000;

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
  private readonly states: RepoStates;
  private readonly cache = new Map<string, PondCache>();
  private readonly inFlight = new Map<string, Promise<void>>();
  private readonly retired = new Map<string, Retired>();
  /** "Merged and had work" per (repository, branch, branch tip, base tip): same tips, same answer, no git again. */
  private readonly landedMemo = new Map<string, boolean>();
  /** Per folder: was it dirty when last asked (read again after a few seconds). */
  private readonly prMemo = new Map<string, { at: number; tip: string; pr: StreamPr | null }>();
  private pullRequestReader: PullRequestReader | undefined;
  private readonly work: WorkReader;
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
    this.pullRequestReader = o.pullRequest;
    this.work = o.work ?? storeWorkReader({ store: o.store, now: this.now });
    this.states = o.repoStates ?? sharedRepoStates;
  }

  /** Late binding: the Git actions are built after this (their pull-request callback needs the snapshot). */
  setPullRequestReader(read: PullRequestReader): void {
    this.pullRequestReader = read;
  }

  /** The Pond's folders (Main and its live Streams) as one key; changes when any of them committed, staged or was edited by a Duck. */
  private stateKeyOf(pondId: string): string | null {
    const project = this.o.store.getProject(pondId);
    if (!project || project.kind === "folder") return null;
    const dirs = [
      project.rootPath,
      ...this.o.store
        .listWorkspaces(pondId)
        .filter((w) => w.state !== "archived")
        .map((w) => w.path),
    ];
    return dirs.map((d) => `${d}=${this.states.stateKey(d)}`).join("\n");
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
      const onDisk = this.o.runGit ? undefined : this.states.refTip(project.rootPath, `refs/heads/${r.branch}`);
      if (onDisk !== undefined) tip = onDisk;
      else {
        try {
          tip = (
            await this.runGit(project.rootPath, ["rev-parse", "--verify", "--quiet", `refs/heads/${r.branch}`])
          ).trim();
        } catch {
          tip = null;
        }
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
    const held = this.cache.get(pondId);
    if (held && this.now() - held.at < this.ttlMs) return Promise.resolve();
    // Past the TTL, nothing to read while no folder of the Pond committed, staged or was edited by a Duck: the answer is
    // the same, so the git processes are not started (a slow quiet refresh still covers edits made outside Squeak).
    if (held?.stateKey !== undefined && this.now() - held.at < POND_QUIET_REFRESH_MS) {
      if (this.stateKeyOf(pondId) === held.stateKey) return Promise.resolve();
    }
    return this.refresh(pondId);
  }

  private async readGit(pondId: string): Promise<void> {
    const { store } = this.o;
    const project = store.getProject(pondId);
    if (!project || project.kind === "folder") {
      this.cache.delete(pondId);
      return;
    }
    const stateKey = this.stateKeyOf(pondId) ?? undefined;
    const rows = store.listWorkspaces(pondId);
    // The working copies are the folders under `.git/worktrees`: read there, no process (an injected runner keeps asking).
    const listed =
      (this.o.runGit ? null : this.states.worktreeList(project.rootPath)) ??
      (await this.runGit(project.rootPath, ["worktree", "list", "--porcelain"]));
    const taken = new Set(rows.map((w) => w.path));
    const rowBranches = new Set(rows.filter((w) => w.state !== "archived").map((w) => w.branch));
    const known: KnownCopy[] = [];
    // The first entry is the repository's own folder (Main), never a Stream.
    for (const w of parseWorktrees(listed).slice(1)) {
      if (w.bare || w.prunable || !w.branch || taken.has(w.path) || rowBranches.has(w.branch)) continue;
      known.push({ branch: w.branch, path: w.path, createdAt: createdAt(w.path) });
    }
    const landed = await this.dropLanded(project, known);
    const live = rows.filter((w) => w.state !== "archived");
    const dirs = [...live.map((w) => w.path), ...known.map((k) => k.path)];
    const counts = new Map<string, { added: number; removed: number }>();
    const before = this.cache.get(pondId);
    const marks = new Map<string, { key: string; at: number }>();
    // A folder whose own state is as it was, and whose count is younger than the quiet refresh, keeps its count: one
    // commit in one Stream reads that Stream, not every folder of the Pond.
    const stale: string[] = [];
    for (const dir of dirs) {
      const key = this.states.stateKey(dir);
      const mark = before?.marks.get(dir);
      const kept = before?.counts.get(dir);
      if (mark && kept && mark.key === key && this.now() - mark.at < POND_QUIET_REFRESH_MS) {
        counts.set(dir, kept);
        marks.set(dir, mark);
      } else stale.push(dir);
    }
    for (let i = 0; i < stale.length; i += DIFF_BATCH) {
      await Promise.all(
        stale.slice(i, i + DIFF_BATCH).map(async (dir) => {
          const key = this.states.stateKey(dir);
          const c = await readDiffCounts(dir, this.runGit);
          if (c) {
            counts.set(dir, { added: c.insertions, removed: c.deletions });
            marks.set(dir, { key, at: this.now() });
          }
        }),
      );
    }
    // Git facts for every Stream: Main's folder, each live row, each git-only copy. A few at a time, like the counts.
    const facts = new Map<string, FolderFacts>();
    const targets: Array<{ dir: string; workspaceId?: string; main?: boolean; branch?: string }> = [
      { dir: project.rootPath, main: true },
      ...live.map((w) => ({ dir: w.path, workspaceId: w.id, branch: w.branch })),
      ...known.map((k) => ({ dir: k.path, branch: k.branch })),
    ];
    // Like the counts: a folder whose state key is as it was, read within the quiet refresh, keeps its facts (no git).
    const factMarks = new Map<string, { key: string; at: number }>();
    const toRead: typeof targets = [];
    for (const t of targets) {
      const key = this.states.stateKey(t.dir);
      const mark = before?.factMarks?.get(t.dir);
      const kept = before?.facts.get(t.dir);
      if (mark && kept && mark.key === key && this.now() - mark.at < POND_QUIET_REFRESH_MS) {
        // Same tip (the key holds), so the pull request is asked again on its own clock without git.
        const pr = (kept.ahead ?? 0) > 0 ? await this.heldPullRequest(t.dir, t.workspaceId) : undefined;
        const next: FolderFacts = { ...kept };
        if (pr) next.pr = pr;
        else if (pr === null) delete next.pr;
        if (pr?.state === "merged" && !next.merged) {
          next.merged = true; // merged on GitHub since the last full read
          next.mergedAt = pr.mergedAt ?? null;
        }
        facts.set(t.dir, next);
        factMarks.set(t.dir, mark);
      } else toRead.push(t);
    }
    for (let i = 0; i < toRead.length; i += DIFF_BATCH) {
      await Promise.all(
        toRead.slice(i, i + DIFF_BATCH).map(async (t) => {
          const key = this.states.stateKey(t.dir);
          const f = await this.readFacts(project, t.dir, t.workspaceId, t.main === true, t.branch ?? null);
          if (f) {
            facts.set(t.dir, f);
            factMarks.set(t.dir, { key, at: this.now() });
          }
        }),
      );
    }
    this.cache.set(pondId, {
      at: this.now(),
      known,
      counts,
      facts,
      factMarks,
      landed,
      marks,
      ...(stateKey !== undefined ? { stateKey } : {}),
    });
  }

  /** Ahead/behind `origin/<default>`, dirty files and the pull request of one folder. null when git cannot read it. */
  private async readFacts(
    project: ProjectRow,
    dir: string,
    workspaceId: string | undefined,
    main: boolean,
    branch: string | null,
  ): Promise<FolderFacts | null> {
    if (!main && folderMissing(dir)) {
      return { ahead: null, behind: null, dirty: 0, lastCommitAt: null, merged: false, mergedAt: null, missing: true };
    }
    if (!fs.existsSync(dir)) return null;
    const base = main ? project.defaultBranch : (this.baseOf(workspaceId) ?? project.defaultBranch);
    let ahead: number | null = null;
    let behind: number | null = null;
    let baseRef: string | null = null;
    for (const ref of [`origin/${base}`, base]) {
      try {
        const m = /^(\d+)\s+(\d+)$/.exec(
          (await this.runGit(dir, ["rev-list", "--left-right", "--count", `${ref}...HEAD`])).trim(),
        );
        if (!m) continue;
        behind = Number(m[1]);
        ahead = Number(m[2]);
        baseRef = ref;
        break;
      } catch {
        // no such ref: the next one
      }
    }
    let dirty: number;
    try {
      dirty = (await this.runGit(dir, ["status", "--porcelain", "--untracked-files=all"]))
        .split("\n")
        .filter((l) => l && !l.slice(3).startsWith(".context/")).length;
    } catch {
      return null;
    }
    let lastCommitAt: number | null = null;
    // Only a branch ahead of its base needs a commit date (the 14-day window); one at the base needs no process.
    if ((ahead ?? 0) > 0) {
      try {
        const secs = Number((await this.runGit(dir, ["log", "-1", "--format=%ct", "HEAD"])).trim());
        if (Number.isFinite(secs) && secs > 0) lastCommitAt = secs * 1000;
      } catch {
        // an unborn branch has no commit date
      }
    }
    const out: FolderFacts = { ahead, behind, dirty, lastCommitAt, merged: false, mergedAt: null };
    // Nothing ahead of the base: no pull request to ask GitHub about (Main on the default branch included).
    if (this.pullRequestReader && (ahead ?? 0) > 0) {
      const pr = await this.pullRequestOf(dir, workspaceId);
      if (pr) out.pr = pr;
    }
    if (!main && ahead !== null && baseRef) {
      if (out.pr?.state === "merged") {
        out.merged = true;
        out.mergedAt = out.pr.mergedAt ?? (await mergedAtOf(this.runGit, dir, "HEAD", baseRef));
      } else if (ahead === 0 && branch && (await this.hadWork(project, branch))) {
        out.merged = true; // the tip is in the base and the branch held work of its own
        out.mergedAt = await mergedAtOf(this.runGit, dir, "HEAD", baseRef);
      }
    }
    return out;
  }

  /** The pull request last read for a folder (no git, no network): what a done post records. null when none is known. */
  cachedPullRequest(folder: string): StreamPr | null {
    return this.prMemo.get(folder)?.pr ?? null;
  }

  private baseOf(workspaceId: string | undefined): string | null {
    return workspaceId ? this.o.store.getTargetBranch(workspaceId) : null;
  }

  /** The folder's pull request, asked of GitHub (through `GitActions`' cache) again only when its answer may have moved: the tip changed or the memo aged out. */
  /**
   * The pull request of a folder whose tip has not moved: the held answer while it is fresh, else GitHub is asked again for
   * the same tip. No git. undefined when nothing is held (the next full read asks).
   */
  private async heldPullRequest(dir: string, workspaceId: string | undefined): Promise<StreamPr | null | undefined> {
    const held = this.prMemo.get(dir);
    if (!held || !this.pullRequestReader) return undefined;
    const settled = held.pr !== null && !(held.pr.state === "open" && held.pr.checks === "running");
    if (this.now() - held.at < (settled ? PR_SETTLED_MS : PR_FRESH_MS)) return held.pr;
    let pr: StreamPr | null;
    try {
      pr = await this.pullRequestReader(dir, workspaceId);
    } catch {
      pr = null;
    }
    this.prMemo.set(dir, { at: this.now(), tip: held.tip, pr });
    return pr;
  }

  private async pullRequestOf(dir: string, workspaceId: string | undefined): Promise<StreamPr | null> {
    let tip: string;
    try {
      tip = (await this.runGit(dir, ["rev-parse", "HEAD"])).trim();
    } catch {
      return null;
    }
    const held = this.prMemo.get(dir);
    if (held && held.tip === tip) {
      const age = this.now() - held.at;
      const settled = held.pr !== null && !(held.pr.state === "open" && held.pr.checks === "running");
      if (age < (settled ? PR_SETTLED_MS : PR_FRESH_MS)) return held.pr;
    }
    let pr: StreamPr | null;
    try {
      pr = await this.pullRequestReader!(dir, workspaceId);
    } catch {
      pr = null; // a failed answer is held for the short time too: no retry on every refresh
    }
    if (this.prMemo.size > 500) this.prMemo.clear();
    this.prMemo.set(dir, { at: this.now(), tip, pr });
    return pr;
  }

  /**
   * Takes out of `known` the working copies whose branch already landed in `origin/<default>` (tip reachable from it,
   * a tip equal to it included) and that hold nothing: clean, and no chat running in the folder. A branch that never
   * had a commit of its own (a fresh one at the base) stays: `hadWork`. Never fetches; it reads the refs as they are.
   */
  private async dropLanded(project: ProjectRow, known: KnownCopy[]): Promise<KnownCopy[]> {
    if (known.length === 0) return [];
    const root = project.rootPath;
    const base = await this.baseTipOf(project);
    if (!base) return [];
    if (this.landedMemo.size > 2000) this.landedMemo.clear();
    const merged: KnownCopy[] = [];
    for (const k of known) {
      const tip = await this.tipOf(root, `refs/heads/${k.branch}`);
      if (!tip) continue;
      if (await this.landedByHistory(project, k.branch, tip, base)) merged.push(k);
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
    const hidden = known.filter((k) => hide.has(k.path));
    for (let i = known.length - 1; i >= 0; i--) if (hide.has(known[i]!.path)) known.splice(i, 1);
    return hidden;
  }

  /** Tip reachable from the base and the branch ever held work, remembered per (repository, branch, tip, base tip). */
  private async landedByHistory(project: ProjectRow, branch: string, tip: string, base: string): Promise<boolean> {
    const root = project.rootPath;
    const memoKey = `${root}\0${branch}\0${tip}\0${base}`;
    let landed = this.landedMemo.get(memoKey);
    if (landed === undefined) {
      landed = (await this.isAncestor(root, tip, base)) && (await this.hadWork(project, branch));
      this.landedMemo.set(memoKey, landed);
    }
    return landed;
  }

  private readonly cleaning = new Set<string>();

  /**
   * Removes the merged leftovers `dropLanded` hides (the Dashboard's "Clean up"): each git-only working copy whose
   * branch landed in `origin/<default>`, judged again now (clean, merged, no chat in the folder). `git worktree remove`
   * without `--force`, then `git branch -d` (never `-D`). Main and Streams with a workspace row are never touched; a
   * copy that fails any check, or that git refuses, is listed in `skipped` with the reason and left as it was.
   * One run per Pond at a time (a second call while one runs removes nothing).
   */
  async cleanLanded(pondId: string): Promise<CleanLandedResult> {
    const result: CleanLandedResult = { removed: [], skipped: [] };
    const { store } = this.o;
    const project = store.getProject(pondId);
    if (!project || project.kind !== "git" || this.cleaning.has(pondId)) return result;
    this.cleaning.add(pondId);
    try {
      const rows = store.listWorkspaces(pondId);
      const taken = new Set(rows.map((w) => w.path));
      const rowBranches = new Set(rows.filter((w) => w.state !== "archived").map((w) => w.branch));
      let listed: string;
      try {
        listed = await this.runGit(project.rootPath, ["worktree", "list", "--porcelain"]);
      } catch {
        return result;
      }
      const base = await this.baseTipOf(project);
      if (!base) return result;
      for (const w of parseWorktrees(listed).slice(1)) {
        if (w.bare || w.prunable || !w.branch || taken.has(w.path) || rowBranches.has(w.branch)) continue;
        const branch = w.branch;
        const tip = await this.tipOf(project.rootPath, `refs/heads/${branch}`);
        if (!tip || !(await this.landedByHistory(project, branch, tip, base))) continue; // not a leftover: not listed
        const skip = (reason: string): void => void result.skipped.push({ branch, reason });
        if (this.hasChat(w.path)) {
          skip("a chat is running in it");
          continue;
        }
        this.dirtyMemo.delete(w.path);
        if (await this.isDirty(w.path)) {
          skip("it has uncommitted changes");
          continue;
        }
        const refused = await this.removeCopyFolder(project, w.path);
        if (refused) {
          skip(refused);
          continue;
        }
        try {
          await this.deleteMergedBranch(project, branch, tip, base);
        } catch (error) {
          skip(`the folder was removed but git kept the branch: ${firstLine(error)}`);
          continue;
        }
        result.removed.push(branch);
      }
    } finally {
      this.cleaning.delete(pondId);
    }
    await this.refresh(pondId);
    this.emit(pondId);
    return result;
  }

  /** `git worktree remove` without `--force`; the branch stays. The reason git gave, or null when the folder is gone. */
  private async removeCopyFolder(project: ProjectRow, dir: string): Promise<string | null> {
    try {
      await this.runGit(project.rootPath, ["worktree", "remove", "--", dir]);
    } catch (error) {
      return `git would not remove the folder: ${firstLine(error)}`;
    }
    this.dirtyMemo.delete(dir);
    return null;
  }

  /** A chat with a turn open (running, stopping or waiting on a person) lives in the Stream's folder or workspace. */
  private busyChat(dir: string | null, workspaceId: string | null): boolean {
    return this.o.store
      .listSessions()
      .some(
        (s) =>
          !s.archivedAt &&
          isBusyStatus(s.status) &&
          ((dir !== null && s.cwd === dir) || (workspaceId !== null && s.workspaceId === workspaceId)),
      );
  }

  /**
   * "Clean up" for the Finished group (`auto: false`), and the timer's auto-clean (`auto: true`): removes the working
   * copy of each Finished Stream and keeps its branch (it can be restored by joining it again). Facts are read again now
   * (`refresh`, a fresh dirty check, the Ducks and chats as they are), then `stream-lifecycle.ts` judges: never a Stream
   * with an open Duck, a running chat or uncommitted changes. The removal of one Stream is `removeStreamCopy` (and
   * `removeLandedCopy` for the merged leftovers `dropLanded` hides; they are Finished too), shared with `cleanStream`.
   * `auto` also needs the branch merged and 7 days gone, and reports only what it removed. One run per Pond at a time.
   */
  async cleanFinished(pondId: string, opts: { auto?: boolean } = {}): Promise<CleanFinishedResult> {
    const result: CleanFinishedResult = { removed: [], skipped: [] };
    const { store } = this.o;
    const project = store.getProject(pondId);
    if (!project || project.kind !== "git" || this.cleaning.has(pondId)) return result;
    const auto = opts.auto === true;
    this.cleaning.add(pondId);
    try {
      await this.refresh(pondId);
      const now = this.now();
      const judge = (f: StreamFacts): CleanVerdict => (auto ? autoCleanVerdict(f, now) : cleanVerdict(f, now));
      const note = (branch: string, refused: string | null | undefined): void => {
        if (refused === null) result.removed.push(branch);
        else if (refused !== undefined && !auto) result.skipped.push({ branch, reason: refused });
      };
      for (const v of this.streamsOf(pondId).filter((x) => !x.main && x.phase === "finished")) {
        note(v.branch, await this.removeStreamCopy(project, v, judge));
      }
      for (const k of [...(this.cache.get(pondId)?.landed ?? [])]) {
        note(k.branch, await this.removeLandedCopy(project, k, judge, auto));
      }
    } finally {
      this.cleaning.delete(pondId);
    }
    if (result.removed.length > 0 || !auto) {
      await this.refresh(pondId);
      this.emit(pondId);
    }
    return result;
  }

  /**
   * The Stream page's "Clean up": the same removal as `cleanFinished` for ONE Stream (`streamId` is a `StreamView` id),
   * only when `cleanVerdict` allows it on facts read again now; the branch stays. Main, an Active Stream, an open Duck, a
   * running chat and uncommitted changes are refused in `skipped` with the reason. null when the Pond or the Stream is
   * not there (the route's 404). Shares `cleanFinished`'s one-run-per-Pond lock.
   */
  async cleanStream(pondId: string, streamId: string): Promise<CleanFinishedResult | null> {
    const project = this.o.store.getProject(pondId);
    if (!project || project.kind !== "git") return null;
    if (this.cleaning.has(pondId)) {
      const v = this.streamsOf(pondId).find((x) => x.id === streamId);
      if (!v) return null;
      return { removed: [], skipped: [{ branch: v.branch, reason: "another clean-up of this Pond is running" }] };
    }
    const result: CleanFinishedResult = { removed: [], skipped: [] };
    this.cleaning.add(pondId);
    try {
      await this.refresh(pondId);
      const now = this.now();
      const judge = (f: StreamFacts): CleanVerdict => cleanVerdict(f, now);
      const v = this.streamsOf(pondId).find((x) => x.id === streamId);
      // A git-only copy that landed since the page was drawn is hidden from the list but still this Stream.
      const k = v ? undefined : this.cache.get(pondId)?.landed.find((x) => GIT_ID + x.branch === streamId);
      if (!v && !k) return null;
      const branch = v ? v.branch : k!.branch;
      const refused = v
        ? await this.removeStreamCopy(project, v, judge)
        : await this.removeLandedCopy(project, k!, judge, false);
      if (refused === null) result.removed.push(branch);
      else result.skipped.push({ branch, reason: refused ?? "it is no longer a merged leftover" });
    } finally {
      this.cleaning.delete(pondId);
    }
    await this.refresh(pondId);
    this.emit(pondId);
    return result;
  }

  /**
   * The one removal of a listed Stream's working copy, the branch kept: judged on its facts with a fresh dirty check and
   * the chats as they are, then `archiveWorkspace` for a Stream with a workspace row (archive script, busy and dirty
   * checks, row archived), else `git worktree remove` without `--force`. null when removed, else why not.
   */
  private async removeStreamCopy(
    project: ProjectRow,
    v: StreamView,
    judge: (f: StreamFacts) => CleanVerdict,
  ): Promise<string | null> {
    if (v.path) this.dirtyMemo.delete(v.path);
    const dirty = v.path ? await this.isDirty(v.path) : true;
    const workspaceId = v.hasRow ? v.id : null;
    const verdict = judge({
      ...v.facts,
      dirtyFiles: dirty ? Math.max(1, v.facts.dirtyFiles ?? 0) : 0,
      busyChat: this.busyChat(v.path, workspaceId),
    });
    if (!verdict.ok) return verdict.reason;
    if (!v.path) return "it has no working copy";
    if (!workspaceId) return this.removeCopyFolder(project, v.path);
    const archive = this.o.workspaces?.archiveWorkspace?.bind(this.o.workspaces);
    if (!archive) return "no workspace manager to archive it";
    try {
      await archive(workspaceId);
    } catch (error) {
      return firstLine(error);
    }
    return null;
  }

  /**
   * The same removal for a merged leftover `dropLanded` hid (git-only, Finished by definition), the branch kept. null when
   * removed, the reason when refused, undefined when it is no longer a leftover (its branch moved): nothing to report.
   */
  private async removeLandedCopy(
    project: ProjectRow,
    k: KnownCopy,
    judge: (f: StreamFacts) => CleanVerdict,
    auto: boolean,
  ): Promise<string | null | undefined> {
    this.dirtyMemo.delete(k.path);
    const base = await this.baseTipOf(project);
    const tip = await this.tipOf(project.rootPath, `refs/heads/${k.branch}`);
    if (!base || !tip || !(await this.landedByHistory(project, k.branch, tip, base))) return undefined;
    const dirty = await this.isDirty(k.path);
    const verdict = judge({
      main: false,
      openDucks: 0,
      busyChat: this.hasChat(k.path),
      dirtyFiles: dirty ? 1 : 0,
      aheadOfBase: 0,
      merged: true,
      mergedAt: auto ? await mergedAtOf(this.runGit, project.rootPath, tip, base) : null,
      lastActivityAt: 0,
    });
    if (!verdict.ok) return verdict.reason;
    return this.removeCopyFolder(project, k.path);
  }

  /**
   * `git branch -d`; never `-D`. `-d` measures against the main checkout's HEAD (or the branch's upstream), which is
   * usually behind `origin/<default>` here, so when it refuses, the branch is deleted by `update-ref -d` guarded with the
   * tip we proved is reachable from the base: a branch that moved since is left alone.
   */
  private async deleteMergedBranch(project: ProjectRow, branch: string, tip: string, base: string): Promise<void> {
    const root = project.rootPath;
    try {
      await this.runGit(root, ["branch", "-d", "--", branch]);
      return;
    } catch (error) {
      const now = await this.tipOf(root, `refs/heads/${branch}`);
      if (now !== tip || !(await this.isAncestor(root, tip, base))) throw error;
    }
    await this.runGit(root, ["update-ref", "-d", `refs/heads/${branch}`, tip]);
    try {
      await this.runGit(root, ["config", "--remove-section", `branch.${branch}`]);
    } catch {
      // no per-branch settings to remove
    }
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
    const views = streamDuckWires({ store, work: this.work, pondId, now: this.now() });
    const main = this.view(
      { id: MAIN_STREAM_ID, name: "Main", branch: project.defaultBranch, main: true, hasRow: true, path: null },
      inMain,
      0,
      cached,
      project.rootPath,
      views,
    );
    const streams = live.map((w) =>
      this.view(streamOf(w), members.get(w.id) ?? [], Date.parse(w.createdAt) || 0, cached, w.path, views),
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
      streams.push(this.view(base, [], k.createdAt, cached, k.path, views));
    }
    // `live` is oldest first and the sort is stable, so equal activity keeps creation order.
    streams.sort((a, b) => b.lastActiveAt - a.lastActiveAt);
    main.finishedCount = streams.filter((v) => v.phase === "finished").length;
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
    members: DuckRow[],
    created: number,
    cached: PondCache | undefined,
    folder: string | null,
    views: Map<string, StreamDuckWire>,
  ): StreamView {
    const { store } = this.o;
    const classes: ChatClassification[] = [];
    let last = 0;
    for (const duck of members) {
      const s = duck.currentSessionId ? store.getSession(duck.currentSessionId) : null;
      if (!s) continue;
      classes.push(
        classify({ status: s.status, errorSeenAt: s.errorSeenAt, updatedAt: s.updatedAt }, { nowMs: this.now() }),
      );
      last = Math.max(last, Date.parse(s.updatedAt) || 0);
    }
    const counts = (base.path ? cached?.counts.get(base.path) : undefined) ?? { added: 0, removed: 0 };
    const f = folder ? cached?.facts.get(folder) : undefined;
    // One list: every Duck of the Stream with its state, in the wire's order; `ducks` is the same Ducks in that order.
    const duckList = orderDucks(
      members.flatMap((d) => {
        const w = views.get(d.id);
        return w ? [w] : [];
      }),
    );
    const byId = new Map(members.map((d) => [d.id, d] as const));
    const openDucks = openDuckCount(duckList);
    const lastActiveAt = last || created;
    const facts: StreamFacts = {
      main: base.main,
      openDucks,
      dirtyFiles: f ? f.dirty : null,
      aheadOfBase: f?.ahead ?? null,
      merged: f?.merged ?? false,
      mergedAt: f?.mergedAt ?? null,
      lastActivityAt: Math.max(lastActiveAt, f?.lastCommitAt ?? 0),
      ...(f?.missing || (!base.main && folder !== null && !fs.existsSync(folder)) ? { missing: true } : {}),
    };
    const judged = judgePhase(facts, this.now());
    return {
      ...base,
      ducks: duckList.map((w) => byId.get(w.id)!),
      duckList,
      openDucks,
      closedDucks: duckList.length - openDucks,
      phase: judged.phase,
      ...(judged.reason ? { phaseReason: judged.reason } : {}),
      canCleanUp: judged.phase === "finished" && !facts.missing && !!base.path && fs.existsSync(base.path),
      facts,
      status: rollup(classes),
      ...counts,
      lastActiveAt,
      aheadOfBase: f?.ahead ?? null,
      behindBase: f?.behind ?? null,
      dirtyFiles: f?.dirty ?? 0,
      ...(f?.pr ? { pr: f.pr } : {}),
      ...(base.main ? { landedLeftovers: cached?.landed.length ?? 0 } : {}),
    };
  }
}

function firstLine(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).trim().split("\n")[0] ?? "";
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
