import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

/**
 * What git reads about a folder (`status`, the change list, a branch name) only moves when something changes it, so
 * the host asks git only then. A repository's state is a key made of the stat of the files git rewrites on a commit,
 * checkout, stage or fetch (`HEAD`, `index`, `packed-refs`, the current branch's ref, the `refs/heads` and
 * `refs/remotes/origin` folders) plus two counters for what `.git` never shows:
 *
 * - `bump(dir)`: the host itself saw an edit, a write or a shell command in that folder (the working tree changed);
 * - the safety refresh: at most one per `safetyMs` per folder, for edits made outside Squeak.
 *
 * A request with an unchanged key answers from `cached`, which spawns nothing. `fs.watch` (when enabled) notices the
 * `.git` files moving between requests and emits `change`, which the host pushes to the Mac so it asks again only then.
 */

export const SAFETY_REFRESH_MS = 60_000;
/**
 * Bursts of changes (a commit rewrites several files; a Duck runs a tool every few seconds) become one `change` event, at
 * most one a second per folder: the Mac asks again at that pace while work goes on, and not at all when it is idle.
 */
const EVENT_DEBOUNCE_MS = 1000;

interface Layout {
  /** The folder whose files git tracks (what `status` reads). */
  workTree: string;
  /** This worktree's own git dir (`HEAD`, `index`): `.git`, or `.git/worktrees/<name>` for a linked worktree. */
  gitDir: string;
  /** The shared git dir (`refs`, `packed-refs`). Equal to `gitDir` outside a linked worktree. */
  commonDir: string;
}

interface Entry {
  layout: Layout | null;
  epoch: number;
  safetyEpoch: number;
  safetyAt: number;
  /** The signature last announced with `change`: what the Mac has been told. */
  emitted: string;
  watchers: fs.FSWatcher[];
  timer: NodeJS.Timeout | null;
  memo: Map<string, { key: string; value: Promise<unknown> }>;
}

export interface RepoChange {
  /** The folder (work tree) whose state moved. */
  dir: string;
}

function readText(file: string): string | null {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function resolveLayout(start: string): Layout | null {
  let dir = path.resolve(start);
  for (let i = 0; i < 40; i++) {
    const dotGit = path.join(dir, ".git");
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(dotGit);
    } catch {
      // not here: look in the parent
    }
    if (st?.isDirectory()) return { workTree: dir, gitDir: dotGit, commonDir: dotGit };
    if (st?.isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readText(dotGit) ?? "");
      if (!m?.[1]) return null;
      const gitDir = path.resolve(dir, m[1].trim());
      const common = readText(path.join(gitDir, "commondir"))?.trim();
      return { workTree: dir, gitDir, commonDir: common ? path.resolve(gitDir, common) : gitDir };
    }
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

function stamp(file: string): string {
  try {
    const st = fs.statSync(file);
    // The index and refs are replaced through a lock file and a rename, so the inode and size move with every write
    // even when the mtime repeats (a coarse clock, or two writes inside one tick).
    return `${st.mtimeMs}:${st.ino}:${st.size}`;
  } catch {
    return "-";
  }
}

/** The ref file `HEAD` names (`refs/heads/main`), or "" when HEAD is detached. */
function currentRef(gitDir: string): string {
  const m = /^ref:\s*(\S+)/.exec(readText(path.join(gitDir, "HEAD")) ?? "");
  return m?.[1] ?? "";
}

function gitSignature(l: Layout): string {
  const ref = currentRef(l.gitDir);
  return [
    stamp(path.join(l.gitDir, "HEAD")),
    stamp(path.join(l.gitDir, "index")),
    ref ? stamp(path.join(l.commonDir, ref)) : "-",
    stamp(path.join(l.commonDir, "packed-refs")),
    stamp(path.join(l.commonDir, "refs", "heads")),
    stamp(path.join(l.commonDir, "refs", "remotes", "origin")),
  ].join("|");
}

export class RepoStates extends EventEmitter {
  private readonly entries = new Map<string, Entry>();
  private watching = false;
  private readonly now: () => number;
  private readonly safetyMs: number;
  /** `gitSignature` reads, for tests: a request that is answered from the cache costs only these stats. */
  signatureReads = 0;

  constructor(opts: { now?: () => number; safetyMs?: number } = {}) {
    super();
    this.now = opts.now ?? Date.now;
    this.safetyMs = opts.safetyMs ?? SAFETY_REFRESH_MS;
    this.setMaxListeners(0);
  }

  /** Starts `fs.watch` on the repositories asked about from now on (the host does; tests that do not need it skip it). */
  enableWatching(): void {
    this.watching = true;
  }

  private entry(dir: string): Entry {
    const root = path.resolve(dir);
    let e = this.entries.get(root);
    if (!e) {
      e = {
        layout: null,
        epoch: 0,
        safetyEpoch: 0,
        safetyAt: this.now(),
        emitted: "",
        watchers: [],
        timer: null,
        memo: new Map(),
      };
      this.entries.set(root, e);
    }
    if (!e.layout) {
      e.layout = resolveLayout(root);
      // One Entry per work tree: a chat in a subfolder shares its repository's counters.
      if (e.layout && e.layout.workTree !== root) {
        const shared = this.entry(e.layout.workTree);
        this.entries.set(root, shared);
        return shared;
      }
      if (e.layout) {
        e.emitted = this.signature(e);
        this.watch(e, root);
      }
    }
    return e;
  }

  /**
   * The state key of the folder's repository. Reads a handful of files with `stat`, never starts a process. Asking
   * counts as a read for the safety refresh: the first ask after `safetyMs` gets a new key.
   */
  key(dir: string): string {
    const e = this.entry(dir);
    if (this.now() - e.safetyAt >= this.safetyMs) {
      e.safetyEpoch += 1;
      e.safetyAt = this.now();
    }
    return this.compute(e);
  }

  private compute(e: Entry): string {
    this.signatureReads += 1;
    // `.git` may appear after the first ask (git init): look again until it does.
    if (!e.layout) return `norepo|${e.epoch}|${e.safetyEpoch}`;
    return `${gitSignature(e.layout)}|${e.epoch}|${e.safetyEpoch}`;
  }

  /**
   * Whether `refs/heads/<branch>` exists, read from the ref files (a loose file, else `packed-refs`) with no process. null
   * when the files cannot say (not a repository, or the reftable format): the caller asks git.
   */
  hasBranch(dir: string, branch: string): boolean | null {
    const layout = this.entry(dir).layout;
    if (!layout || fs.existsSync(path.join(layout.commonDir, "reftable"))) return null;
    const ref = `refs/heads/${branch}`;
    try {
      if (fs.statSync(path.join(layout.commonDir, ref)).isFile()) return true;
    } catch {
      // not a loose ref: it may be packed
    }
    const packed = readText(path.join(layout.commonDir, "packed-refs"));
    if (packed === null) return false;
    return packed.split("\n").some((line) => line.endsWith(` ${ref}`));
  }

  /**
   * The folder's state without the safety counter: what changed through git or through the host's own bumps. For a reader
   * that has its own slow refresh and only wants to skip a read when nothing moved.
   */
  stateKey(dir: string): string {
    return this.signature(this.entry(dir));
  }

  /** The host saw an edit, a write or a shell command in this folder: the next read is fresh, and listeners are told. */
  bump(dir: string): void {
    const e = this.entry(dir);
    e.epoch += 1;
    this.schedule(e, dir);
  }

  /**
   * `compute()` answered from the cache while the key is unchanged, else runs it (concurrent callers share one run).
   * `name` separates what is cached for the same folder (status, branch, changes).
   */
  cached<T>(dir: string, name: string, compute: () => Promise<T>): Promise<T> {
    const e = this.entry(dir);
    const key = this.key(dir);
    const hit = e.memo.get(name);
    if (hit && hit.key === key) return hit.value as Promise<T>;
    const value = compute();
    const mine = { key, value: value as Promise<unknown> };
    e.memo.set(name, mine);
    // A failed read is not kept: the next ask tries again.
    value.catch(() => {
      if (e.memo.get(name) === mine) e.memo.delete(name);
    });
    return value;
  }

  /** Drops what `cached` holds under `name`, so the next ask computes again. */
  forget(dir: string, name: string): void {
    this.entry(dir).memo.delete(name);
  }

  private schedule(e: Entry, dir: string): void {
    if (e.timer) return;
    e.timer = setTimeout(() => {
      e.timer = null;
      if (!this.entries.has(path.resolve(dir))) return;
      // What a reader would see, minus the safety counter (which moves only on a read): told once per real change.
      const sig = this.signature(e);
      if (sig === e.emitted) return;
      e.emitted = sig;
      if (e.layout) this.emit("change", { dir: e.layout.workTree } satisfies RepoChange);
    }, EVENT_DEBOUNCE_MS);
    e.timer.unref();
  }

  private signature(e: Entry): string {
    return `${e.layout ? gitSignature(e.layout) : "norepo"}|${e.epoch}`;
  }

  private watch(e: Entry, dir: string): void {
    if (!this.watching || !e.layout) return;
    const l = e.layout;
    const onEvent = (): void => this.schedule(e, dir);
    const open = (target: string, recursive: boolean): void => {
      try {
        const w = fs.watch(target, { persistent: false, recursive }, onEvent);
        w.on("error", () => w.close());
        e.watchers.push(w);
      } catch {
        // A folder that is gone, or no watch to be had: the stat on each request still answers.
      }
    };
    // `HEAD` and `index` (a commit, checkout or stage rewrites them), and `packed-refs` when it is the shared dir.
    open(l.gitDir, false);
    if (l.commonDir !== l.gitDir) open(l.commonDir, false);
    open(path.join(l.commonDir, "refs"), true);
  }

  /** Stops every watcher and timer (the host stopping, a test ending). */
  close(): void {
    for (const e of new Set(this.entries.values())) {
      for (const w of e.watchers) w.close();
      e.watchers = [];
      if (e.timer) clearTimeout(e.timer);
      e.timer = null;
    }
    this.entries.clear();
  }
}

/** The host's one instance: the daemon-facing readers and the host's edit hook share it. */
export const repoStates = new RepoStates();
