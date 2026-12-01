import { defaultGit } from "../utils/git.js";

export interface GitState {
  branch: string | null;
  filesChanged: number;
  insertions: number;
  deletions: number;
  untracked: number;
  /** Relative to the tracking branch, when there is one. */
  ahead: number;
  behind: number;
  hasUpstream: boolean;
  /**
   * Commits this branch has that the base branch does not. The host branches
   * usually have no upstream at all, so without this "unpushed" would read as
   * zero on a workspace holding a day of work.
   */
  aheadOfBase: number | null;
}

export interface GitTarget {
  dir: string;
  /** Usually `origin/<default branch>`; used when the branch has no upstream. */
  baseRef?: string | null;
}

export interface GitStateReaderOptions {
  ttlMs?: number;
  /** Bound on parallel git processes, so a big fleet cannot fork-bomb the Mac. */
  maxConcurrent?: number;
  runGit?: (dir: string, args: string[]) => Promise<string>;
  now?: () => number;
}

const DEFAULT_TTL_MS = 30_000;
const DEFAULT_MAX_CONCURRENT = 4;

/**
 * "Finished, unreviewed" says a turn ended. It does not say whether the agent
 * touched three lines or rewrote the module, or whether any of it left the
 * machine. Reading git turns that into something you can actually triage from
 * a phone.
 *
 * Results are cached: a workspace's diff does not change between two radar
 * refreshes twenty seconds apart, and git is the most expensive thing the
 * fleet does.
 */
export class GitStateReader {
  private readonly ttlMs: number;
  private readonly maxConcurrent: number;
  private readonly runGit: (dir: string, args: string[]) => Promise<string>;
  private readonly now: () => number;
  private readonly cache = new Map<string, { expiresAt: number; state: GitState | null }>();

  constructor(options: GitStateReaderOptions = {}) {
    this.ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
    this.maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT;
    this.runGit = options.runGit ?? defaultRunGit;
    this.now = options.now ?? Date.now;
  }

  async read(targets: GitTarget[]): Promise<Map<string, GitState>> {
    const results = new Map<string, GitState>();
    const pending: GitTarget[] = [];

    for (const target of targets) {
      const cached = this.cache.get(target.dir);
      if (cached && cached.expiresAt > this.now()) {
        if (cached.state) {
          results.set(target.dir, cached.state);
        }
        continue;
      }
      pending.push(target);
    }

    for (let index = 0; index < pending.length; index += this.maxConcurrent) {
      const batch = pending.slice(index, index + this.maxConcurrent);
      const states = await Promise.all(batch.map((target) => this.readOne(target)));
      for (const [offset, state] of states.entries()) {
        const target = batch[offset];
        if (!target) {
          continue;
        }
        // Cache misses too: an archived workspace whose directory is gone
        // should not be retried on every refresh.
        this.cache.set(target.dir, { expiresAt: this.now() + this.ttlMs, state });
        if (state) {
          results.set(target.dir, state);
        }
      }
    }

    return results;
  }

  private async readOne(target: GitTarget): Promise<GitState | null> {
    let branch: string | null;
    try {
      branch = (await this.runGit(target.dir, ["rev-parse", "--abbrev-ref", "HEAD"])).trim() || null;
    } catch {
      // Not a repository, or the directory no longer exists. Both are normal
      // for an archived workspace.
      return null;
    }

    const [status, shortstat, upstream] = await Promise.all([
      this.tryGit(target.dir, ["status", "--porcelain=v1", "-uall"]),
      this.tryGit(target.dir, ["diff", "--shortstat", "HEAD"]),
      this.tryGit(target.dir, ["rev-list", "--count", "--left-right", "@{upstream}...HEAD"]),
    ]);

    const diff = parseShortstat(shortstat ?? "");
    const tracking = upstream === null ? null : parseLeftRight(upstream);

    let aheadOfBase: number | null = null;
    if (!tracking && target.baseRef) {
      const count = await this.tryGit(target.dir, ["rev-list", "--count", `${target.baseRef}..HEAD`]);
      const parsed = count === null ? Number.NaN : Number.parseInt(count.trim(), 10);
      aheadOfBase = Number.isFinite(parsed) ? parsed : null;
    }

    return {
      branch: branch === "HEAD" ? null : branch,
      filesChanged: diff.filesChanged,
      insertions: diff.insertions,
      deletions: diff.deletions,
      untracked: countUntracked(status ?? ""),
      ahead: tracking?.ahead ?? 0,
      behind: tracking?.behind ?? 0,
      hasUpstream: tracking !== null,
      aheadOfBase,
    };
  }

  private async tryGit(dir: string, args: string[]): Promise<string | null> {
    try {
      return await this.runGit(dir, args);
    } catch {
      // `@{upstream}` exits non-zero when the branch has no tracking branch,
      // which is the normal state of a fresh host branch rather than an
      // error worth reporting.
      return null;
    }
  }
}

async function defaultRunGit(dir: string, args: string[]): Promise<string> {
  // `-C dir` (not cwd) as before; the process cwd is only the spawn's required cwd.
  const r = await defaultGit.run(process.cwd(), ["-C", dir, ...args], { maxBuffer: 4 * 1024 * 1024, timeout: 5_000 });
  if (!r.ok) throw Object.assign(new Error(r.stderr || `git exited ${String(r.code)}`), { stdout: r.stdout });
  return r.stdout;
}

/** `3 files changed, 120 insertions(+), 8 deletions(-)` */
export function parseShortstat(output: string): { filesChanged: number; insertions: number; deletions: number } {
  const read = (pattern: RegExp): number => {
    const match = output.match(pattern);
    const value = match?.[1] ? Number.parseInt(match[1], 10) : 0;
    return Number.isFinite(value) ? value : 0;
  };

  return {
    filesChanged: read(/(\d+) files? changed/),
    insertions: read(/(\d+) insertions?\(\+\)/),
    deletions: read(/(\d+) deletions?\(-\)/),
  };
}

/** `git rev-list --left-right` prints "<behind>\t<ahead>". */
export function parseLeftRight(output: string): { behind: number; ahead: number } | null {
  const match = output.trim().match(/^(\d+)\s+(\d+)$/);
  if (!match?.[1] || !match[2]) {
    return null;
  }
  return { behind: Number.parseInt(match[1], 10), ahead: Number.parseInt(match[2], 10) };
}

export function countUntracked(statusOutput: string): number {
  return statusOutput.split("\n").filter((line) => line.startsWith("??")).length;
}

export interface GitStateTextOptions {
  /**
   * Whether to print how many commits are ahead. The radar wants the number —
   * it is a size, and the rows sit next to each other. A push card does not:
   * "34 commits, not pushed" answers a question nobody asked from a lock
   * screen, where the only thing that matters is that the work is still local.
   */
  countCommits?: boolean;
}

/**
 * One line, phone-width. Says what changed and whether it has left the
 * machine, because those are the two questions worth answering from a radar.
 */
export function describeGitState(state: GitState, options: GitStateTextOptions = {}): string | null {
  const countCommits = options.countCommits ?? true;
  const parts: string[] = [];

  if (state.insertions > 0 || state.deletions > 0) {
    parts.push(`+${state.insertions}/−${state.deletions}`);
  }
  const touched = state.filesChanged + state.untracked;
  if (touched > 0) {
    parts.push(`${touched} file${touched === 1 ? "" : "s"}`);
  }
  if (parts.length === 0) {
    parts.push("clean");
  }

  if (state.hasUpstream) {
    if (state.ahead > 0) {
      parts.push(countCommits ? `${state.ahead} unpushed` : "not pushed");
    }
    if (state.behind > 0 && countCommits) {
      parts.push(`${state.behind} behind`);
    }
  } else if (state.aheadOfBase && state.aheadOfBase > 0) {
    // No tracking branch at all, so the whole branch is unpushed.
    parts.push(
      countCommits ? `${state.aheadOfBase} commit${state.aheadOfBase === 1 ? "" : "s"}, not pushed` : "not pushed",
    );
  }

  return parts.join(" · ");
}

export interface WorktreeEntry {
  path: string;
  /** The checked-out branch name (no `refs/heads/`); null when detached or bare. */
  branch: string | null;
  bare: boolean;
  /** Git marks a working copy whose folder is gone as prunable. */
  prunable: boolean;
}

/** Parses `git worktree list --porcelain`: one entry per blank-line separated block, the repository's own folder first. */
export function parseWorktrees(porcelain: string): WorktreeEntry[] {
  const entries: WorktreeEntry[] = [];
  let at: WorktreeEntry | null = null;
  for (const line of porcelain.split("\n")) {
    if (line.startsWith("worktree ")) {
      at = { path: line.slice("worktree ".length), branch: null, bare: false, prunable: false };
      entries.push(at);
    } else if (!at) {
      continue;
    } else if (line.startsWith("branch refs/heads/")) {
      at.branch = line.slice("branch refs/heads/".length);
    } else if (line === "bare") {
      at.bare = true;
    } else if (line === "prunable" || line.startsWith("prunable ")) {
      at.prunable = true;
    }
  }
  return entries;
}

/** Where `branch` is checked out in a `git worktree list --porcelain` listing (a branch can be in one worktree only). */
export function checkedOutAt(porcelain: string, branch: string): string | null {
  return parseWorktrees(porcelain).find((w) => w.branch === branch)?.path ?? null;
}

/** Changed lines in a working copy against HEAD (`diff --shortstat HEAD`); null when git could not read it. */
export async function readDiffCounts(
  dir: string,
  runGit: (dir: string, args: string[]) => Promise<string> = defaultRunGit,
): Promise<{ insertions: number; deletions: number } | null> {
  try {
    const { insertions, deletions } = parseShortstat(await runGit(dir, ["diff", "--shortstat", "HEAD"]));
    return { insertions, deletions };
  } catch {
    return null;
  }
}
