// Per-file `+N -M` counts for a work card (Room v3). The card's files come from the Duck's timeline (names only); the
// counts come from git, read against the Stream's target branch through a port. A read is async and the card is built
// synchronously, so `TaskDiffCounts.get` answers from what it holds and starts a read behind it (a working Task's at
// most every `WORKING_REFRESH_MS`, a settled Task's once); `onReady` fires when a read changed what is held, so the
// card is drawn again. A settled Task keeps the last counts it had, persisted beside the daemon's data: once its
// branch is merged and the worktree is gone, git would say nothing, and that never overwrites what was captured.
// Counts that git did not give stay absent: never a guessed 0.

import fs from "node:fs";
import path from "node:path";

import { writeJsonAtomic } from "../utils/json-file.js";

export interface FileCount {
  added: number;
  removed: number;
}

export interface TaskCounts {
  /** Repo-relative path to its counts (binary files are left out: no honest number). */
  files: Record<string, FileCount>;
  totals: { files: number; added: number; removed: number };
}

/** What a read of the Duck's Stream gives: the changed files against its target, as `DiffReader.readChanges` has them. */
export type TaskChangesPort = (sessionId: string) => Promise<{
  files: { path: string; added: number; removed: number; binary?: boolean }[];
  totals: { files: number; added: number; removed: number };
} | null>;

export const WORKING_REFRESH_MS = 20_000;
const KEPT_MAX = 400;

export interface TaskDiffCountsOptions {
  read: TaskChangesPort;
  now: () => number;
  /** Where counts are kept across restarts (absent: in memory only). */
  persistPath?: string;
  /** A read changed the counts held for the Task: draw its card again. */
  onReady: (taskId: string) => void;
}

interface Held {
  counts: TaskCounts;
  at: number;
  /** Captured after the Task ended: final. */
  settled: boolean;
}

export class TaskDiffCounts {
  private held: Map<string, Held> | null = null;
  private readonly asked = new Map<string, number>();
  private readonly inflight = new Set<string>();

  constructor(private readonly o: TaskDiffCountsOptions) {}

  /** The counts held for the Task now; a read starts behind this when it is due (`over`: the Task has ended; `mayRead`: false for a Task that does not own its Stream's changes). */
  get(taskId: string, sessionId: string, over: boolean, mayRead = true): TaskCounts | undefined {
    const held = this.load().get(taskId);
    const last = this.asked.get(taskId);
    const due = over
      ? last === undefined && !held?.settled
      : last === undefined || this.o.now() - last >= WORKING_REFRESH_MS;
    if (mayRead && due && !this.inflight.has(taskId)) void this.refresh(taskId, sessionId, over);
    return held?.counts;
  }

  /** A dropped Task's counts go. */
  forget(taskId: string): void {
    if (this.load().delete(taskId)) this.save();
    this.asked.delete(taskId);
  }

  private async refresh(taskId: string, sessionId: string, over: boolean): Promise<void> {
    this.inflight.add(taskId);
    this.asked.set(taskId, this.o.now());
    try {
      const got = await this.o.read(sessionId);
      // Nothing changed (or nothing readable) never replaces what was captured: the branch may be merged and gone.
      if (!got || got.totals.files === 0) return;
      const files: Record<string, FileCount> = {};
      for (const f of got.files) if (!f.binary) files[f.path] = { added: f.added, removed: f.removed };
      const counts: TaskCounts = { files, totals: { ...got.totals } };
      const m = this.load();
      const before = m.get(taskId);
      if (before && before.settled === over && JSON.stringify(before.counts) === JSON.stringify(counts)) return;
      m.set(taskId, { counts, at: this.o.now(), settled: over });
      this.save();
      this.o.onReady(taskId);
    } catch {
      // best effort: the card goes without counts
    } finally {
      this.inflight.delete(taskId);
    }
  }

  private load(): Map<string, Held> {
    if (this.held) return this.held;
    const m = new Map<string, Held>();
    if (this.o.persistPath) {
      try {
        const raw = JSON.parse(fs.readFileSync(this.o.persistPath, "utf8")) as Record<string, Held>;
        for (const [id, h] of Object.entries(raw)) if (h?.counts?.totals) m.set(id, h);
      } catch {
        // none yet, or unreadable: start empty
      }
    }
    this.held = m;
    return m;
  }

  private save(): void {
    const p = this.o.persistPath;
    if (!p || !this.held) return;
    const newest = [...this.held].sort((a, b) => b[1].at - a[1].at).slice(0, KEPT_MAX);
    this.held = new Map(newest);
    try {
      fs.mkdirSync(path.dirname(p), { recursive: true });
      writeJsonAtomic(p, Object.fromEntries(newest), { mode: 0o600 });
    } catch {
      // best effort
    }
  }
}

/**
 * The counts for a file the timeline named. The timeline keeps the name it saw (often a basename, sometimes a path):
 * an exact path wins, then a path that ends in it, then a basename that only one changed file has. None: absent.
 */
export function countFor(name: string, counts: TaskCounts): FileCount | undefined {
  const exact = counts.files[name];
  if (exact) return exact;
  const paths = Object.keys(counts.files);
  const tail = paths.filter((p) => p.endsWith(`/${name}`));
  if (tail.length === 1) return counts.files[tail[0]!];
  if (tail.length > 1) return undefined;
  const base = path.posix.basename(name);
  const same = paths.filter((p) => path.posix.basename(p) === base);
  return same.length === 1 ? counts.files[same[0]!] : undefined;
}
