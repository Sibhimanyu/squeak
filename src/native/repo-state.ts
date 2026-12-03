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

/** A ref's sha from its loose file, else `packed-refs`; null when absent; undefined for a symbolic ref (ask the tool). */
function readRef(commonDir: string, ref: string): string | null | undefined {
  const loose = readText(path.join(commonDir, ref))?.trim();
  if (loose !== undefined) return /^[0-9a-f]{40,64}$/.test(loose) ? loose : undefined;
  const packed = readText(path.join(commonDir, "packed-refs"));
  if (packed === null) return null;
  for (const line of packed.split("\n")) {
    if (line.endsWith(` ${ref}`) && /^[0-9a-f]{40,64} /.test(line)) return line.slice(0, line.indexOf(" "));
  }
  return null;
}

/** `url` of `[remote "<name>"]` in a config file; undefined when a rewrite (`insteadOf`) could change what is reported. */
export function parseRemoteUrl(config: string, remote: string): string | null | undefined {
  let section = "";
  let url: string | null = null;
  for (const raw of config.split("\n")) {
    const line = raw.trim();
    const head = /^\[(.+)\]$/.exec(line);
    if (head?.[1]) {
      section = head[1].trim();
      continue;
    }
    const kv = /^([A-Za-z][\w-]*)\s*=\s*(.*)$/.exec(line);
    if (!kv?.[1]) continue;
    const key = kv[1].toLowerCase();
    if (/^url\b/i.test(section) && (key === "insteadof" || key === "pushinsteadof")) return undefined;
    if (section === `remote "${remote}"` && key === "url" && url === null) url = kv[2]!.replace(/^"(.*)"$/, "$1");
  }
  return url;
}

export class RepoStates extends EventEmitter {
  private readonly entries = new Map<string, Entry>();
  private readonly remotes = new Map<string, { stamp: string; url: string | null | undefined }>();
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

  /** The repository's layout when its ref files can speak for it (not reftable); else null: the caller asks the tool. */
  private diskLayout(dir: string): Layout | null {
    const layout = this.layoutOf(dir);
    if (!layout || fs.existsSync(path.join(layout.commonDir, "reftable"))) return null;
    return layout;
  }

  /** A folder's repository layout without starting to track it (no watchers): for readers that only look once. */
  private layoutOf(dir: string): Layout | null {
    return this.entries.get(path.resolve(dir))?.layout ?? resolveLayout(dir);
  }

  /**
   * Where `ref` (`refs/heads/main`, `refs/remotes/origin/main`) points, read from the loose ref file, else `packed-refs`:
   * the sha, `null` when the ref does not exist, `undefined` when the files cannot say (not a repository, reftable, a
   * symbolic ref): the caller asks the tool. Starts no process.
   */
  refTip(dir: string, ref: string): string | null | undefined {
    const layout = this.diskLayout(dir);
    return layout ? readRef(layout.commonDir, ref) : undefined;
  }

  /**
   * The checked-out branch and its tip, from `HEAD` and the ref files: `branch` is null when detached, `sha` is null on an
   * unborn branch. undefined when the files cannot say. Starts no process.
   */
  head(dir: string): { branch: string | null; sha: string | null } | undefined {
    const layout = this.diskLayout(dir);
    if (!layout) return undefined;
    const text = readText(path.join(layout.gitDir, "HEAD"))?.trim();
    if (!text) return undefined;
    const m = /^ref:\s*(\S+)/.exec(text);
    if (!m?.[1]) return /^[0-9a-f]{40,64}$/.test(text) ? { branch: null, sha: text } : undefined;
    const sha = readRef(layout.commonDir, m[1]);
    if (sha === undefined) return undefined;
    return { branch: m[1].replace(/^refs\/heads\//, ""), sha };
  }

  /**
   * The repository's working copies in `worktree list --porcelain` form, rebuilt from `.git/worktrees/*` (each linked
   * working copy has a folder there with its `gitdir` and `HEAD` files) with no process. null when the layout is not the
   * plain one (a bare repository, reftable): the caller asks the tool.
   */
  worktreeList(dir: string): string | null {
    const layout = this.diskLayout(dir);
    if (!layout || path.basename(layout.commonDir) !== ".git") return null;
    const block = (folder: string, gitDir: string, extra = ""): string => {
      const text = readText(path.join(gitDir, "HEAD"))?.trim() ?? "";
      const m = /^ref:\s*(\S+)/.exec(text);
      const sha = m?.[1] ? (readRef(layout.commonDir, m[1]) ?? "") : text;
      const lines = [`worktree ${folder}`];
      if (sha) lines.push(`HEAD ${sha}`);
      lines.push(m?.[1] ? `branch ${m[1]}` : "detached");
      if (extra) lines.push(extra);
      return lines.join("\n");
    };
    let main = path.dirname(layout.commonDir);
    try {
      main = fs.realpathSync(main);
    } catch {
      // keep the path as written
    }
    const blocks = [block(main, layout.commonDir)];
    let names: string[] = [];
    try {
      names = fs.readdirSync(path.join(layout.commonDir, "worktrees")).sort();
    } catch {
      // no linked working copies
    }
    for (const name of names) {
      const folder = path.join(layout.commonDir, "worktrees", name);
      const pointer = readText(path.join(folder, "gitdir"))?.trim();
      if (!pointer) continue;
      blocks.push(
        block(
          path.dirname(pointer),
          folder,
          fs.existsSync(pointer) ? "" : "prunable gitdir file points to non-existent location",
        ),
      );
    }
    return blocks.join("\n\n") + "\n";
  }

  /**
   * The URL of a remote (`origin`) from the repository's `config`, read again only when that file changed. null when the
   * repository has no such remote; undefined when the config cannot say (not a repository, URL rewrites such as
   * `insteadOf`): the caller asks the tool. Starts no process.
   */
  remoteUrl(dir: string, remote = "origin"): string | null | undefined {
    const layout = this.layoutOf(dir);
    if (!layout) return undefined;
    const file = path.join(layout.commonDir, "config");
    const key = `${file}\0${remote}`;
    const now = stamp(file);
    const hit = this.remotes.get(key);
    if (hit && hit.stamp === now) return hit.url;
    const text = readText(file);
    const url = text === null ? undefined : parseRemoteUrl(text, remote);
    this.remotes.set(key, { stamp: now, url });
    return url;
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
