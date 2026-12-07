/**
 * Stream lifecycle: the one place that says whether a Stream is Active or Finished, and when its working copy may be
 * cleaned away. Pure functions over facts (no clock, no git, no store), plus `mergedAtOf` (how the merge time is learned)
 * and a small runner for the timer. PondStreams gathers the facts and does the removal.
 *
 * Active: a Duck is open in it, OR it has uncommitted changes, OR it has unmerged commits with activity in the last
 * 14 days, OR it is Main. Everything else is Finished. A fact not read yet (Git has not run) never makes a Stream
 * Finished: nothing is judged idle on a guess. A Stream whose folder is gone, or whose Git link is broken (the
 * repository no longer lists the worktree), is Finished ("missing") unless a Duck is open in it: there is no tree to
 * read, so it would otherwise stay Active forever. It is never cleaned: there is nothing to remove.
 *
 * Clean up (the Finished group's button, or the Stream page's for one Stream) removes the working copy of a Finished
 * Stream and keeps its branch. Auto-clean does the same, on a timer, for a Stream whose branch merged 7 days ago.
 * Neither touches a Stream with an open Duck, a running chat or uncommitted changes.
 *
 * Merge time (`mergedAtOf`): the pull request's `mergedAt` when GitHub said one (it rides the same cached `gh pr view`
 * as the pull-request fact); else the date of the first commit on the base branch that contains the branch tip (the
 * merge commit; for a fast-forward, the commit after the tip, or the tip itself when the base is at it).
 */
import type { StreamPhase } from "../shared/shapes.js";

export const ACTIVE_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
export const AUTO_CLEAN_AFTER_MERGE_MS = 7 * 24 * 60 * 60 * 1000;

/** What the policy reads about one Stream. `null` is "not read yet". */
export interface StreamFacts {
  main: boolean;
  /** Ducks that are not Closed. */
  openDucks: number;
  /** A chat in the Stream has a turn open (working or waiting on a person). */
  busyChat?: boolean;
  /** Files with uncommitted changes. */
  dirtyFiles: number | null;
  /** Commits ahead of the base. */
  aheadOfBase: number | null;
  /** The branch landed: its pull request merged, or its tip is in the base (and it ever held work). */
  merged: boolean;
  /** When it merged (epoch ms); null when not known. */
  mergedAt: number | null;
  /** Newest sign of life: a Duck's last chat activity or the last commit (epoch ms); 0 when none. */
  lastActivityAt: number;
  /** Its folder is gone, or its Git link is broken (`.git` names a `.git/worktrees/<name>` that no longer exists). */
  missing?: boolean;
}

/** Why a Stream is in its phase (the wire's `phaseReason`). Active: main, open-duck, uncommitted, recent-unmerged. Finished: merged, stale, no-commits, missing. */
export type PhaseReason =
  | "main"
  | "open-duck"
  | "uncommitted"
  | "recent-unmerged"
  | "merged"
  | "stale"
  | "no-commits"
  | "missing";

/** The one judgement: the phase and its reason. `reason` is null only while Git has not been read (Active, nothing to say yet). */
export function judgePhase(f: StreamFacts, now: number): { phase: StreamPhase; reason: PhaseReason | null } {
  if (f.main) return { phase: "active", reason: "main" };
  if (f.openDucks > 0) return { phase: "active", reason: "open-duck" };
  if (f.missing) return { phase: "finished", reason: "missing" };
  if (f.dirtyFiles === null || f.aheadOfBase === null) return { phase: "active", reason: null };
  if (f.dirtyFiles > 0) return { phase: "active", reason: "uncommitted" };
  const ahead = f.aheadOfBase > 0 && !f.merged;
  if (ahead && now - f.lastActivityAt < ACTIVE_WINDOW_MS) return { phase: "active", reason: "recent-unmerged" };
  return { phase: "finished", reason: f.merged ? "merged" : ahead ? "stale" : "no-commits" };
}

export function streamPhase(f: StreamFacts, now: number): StreamPhase {
  return judgePhase(f, now).phase;
}

const ACTIVE_WORDS: Record<PhaseReason, string> = {
  main: "it is Main",
  "open-duck": "a Duck is open in it",
  uncommitted: "it has uncommitted changes",
  "recent-unmerged": "it has unmerged commits with recent activity",
  merged: "",
  stale: "",
  "no-commits": "",
  missing: "",
};

/** Why a Stream is Active, in words, or null when it is Finished. */
export function activeReason(f: StreamFacts, now: number): string | null {
  const j = judgePhase(f, now);
  if (j.phase === "finished") return null;
  return j.reason ? ACTIVE_WORDS[j.reason] : "Git has not been read yet";
}

export type CleanVerdict = { ok: true } | { ok: false; reason: string };

/** Safety that holds for every kind of clean: Main, an open Duck, a running chat and uncommitted changes are never touched. */
function neverTouch(f: StreamFacts): string | null {
  if (f.main) return "it is Main";
  if (f.openDucks > 0) return "a Duck is open in it";
  if (f.busyChat) return "a chat is running in it";
  if (f.missing) return "its folder is missing or its Git link is broken: there is nothing to remove";
  if (f.dirtyFiles === null || f.dirtyFiles > 0) return "it has uncommitted changes";
  return null;
}

/** The Finished group's "Clean up": a Finished Stream, judged again on current facts. */
export function cleanVerdict(f: StreamFacts, now: number): CleanVerdict {
  const never = neverTouch(f);
  if (never) return { ok: false, reason: never };
  const active = activeReason(f, now);
  if (active) return { ok: false, reason: `it is active again: ${active}` };
  return { ok: true };
}

/** Auto-clean: merged, a clean tree, no open Duck, and at least 7 days since the merge. */
export function autoCleanVerdict(f: StreamFacts, now: number): CleanVerdict {
  const never = neverTouch(f);
  if (never) return { ok: false, reason: never };
  if (!f.merged) return { ok: false, reason: "it has not merged" };
  if (f.mergedAt === null) return { ok: false, reason: "the merge time is not known" };
  if (now - f.mergedAt < AUTO_CLEAN_AFTER_MERGE_MS) return { ok: false, reason: "it merged less than 7 days ago" };
  return { ok: true };
}

/** Runs git in a folder and returns stdout (throws on failure). */
export type RunGit = (dir: string, args: string[]) => Promise<string>;

/**
 * When the branch at `tip` merged into `baseRef`, from history (epoch ms), or null when git cannot say. `dir` is any
 * folder of the repository. The first commit on the base that has the tip as an ancestor is the merge commit; with none
 * (the base is at the tip, a fast-forward) the tip's own commit date.
 */
export async function mergedAtOf(run: RunGit, dir: string, tip: string, baseRef: string): Promise<number | null> {
  const secs = (out: string): number | null => {
    const n = Number(out.trim().split("\n")[0]);
    return Number.isFinite(n) && n > 0 ? n * 1000 : null;
  };
  try {
    const first = secs(await run(dir, ["log", "--ancestry-path", "--reverse", "--format=%ct", `${tip}..${baseRef}`]));
    if (first !== null) return first;
    return secs(await run(dir, ["log", "-1", "--format=%ct", tip]));
  } catch {
    return null;
  }
}

/**
 * Runs `clean(pondId)` for each Pond at most once per `everyMs`, one Pond at a time, never throwing. It is driven by a
 * timer that already exists (the snapshot's background Git read), never by a read of `/state`.
 */
export class AutoCleanRunner {
  private readonly last = new Map<string, number>();
  private readonly running = new Set<string>();

  constructor(
    private readonly o: {
      clean: (pondId: string) => Promise<unknown>;
      now?: () => number;
      everyMs?: number;
    },
  ) {}

  async tick(pondId: string): Promise<boolean> {
    const now = (this.o.now ?? Date.now)();
    const at = this.last.get(pondId);
    if (this.running.has(pondId) || (at !== undefined && now - at < (this.o.everyMs ?? 10 * 60_000))) return false;
    this.running.add(pondId);
    this.last.set(pondId, now);
    try {
      await this.o.clean(pondId);
    } catch {
      // a clean that failed is tried again at the next interval
    } finally {
      this.running.delete(pondId);
    }
    return true;
  }
}
