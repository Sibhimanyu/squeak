import fs from "node:fs";
import path from "node:path";

import { DiffReader, type ChangeFile, type ChangeSet } from "../fleet/diff-view.js";
import { defaultGit, gitFailure } from "../utils/git.js";
import { repoStates as sharedRepoStates, type RepoStates } from "./repo-state.js";
import type { Room } from "./room.js";
import type { NativeStore } from "./store.js";

/** Files listed per Duck (and for Main); more are counted in `totals` and flagged `truncated`. */
export const POND_CHANGES_MAX_FILES = 200;
/** Ducks read per request, most recently active first. */
export const POND_CHANGES_MAX_DUCKS = 40;
/**
 * How long a whole Pond answer is served as is to a reader that asks for the held one (`cached`) before a new read runs
 * behind it. A new read costs no git process while every worktree's state key is unchanged (`RepoStates`).
 */
export const POND_CHANGES_TTL_MS = 4_000;
/** A held answer older than this is not served stale: the reader waits for a new one. */
export const POND_CHANGES_MAX_STALE_MS = 120_000;
const PARALLEL = 8;
/** Git processes the Pond list runs at once, across every Pond and worktree: the rest wait their turn. */
export const POND_CHANGES_GIT_WIDTH = 3;
/** Bytes read from a new file to count its lines; the list shows a count, not the whole of a huge file. */
const UNTRACKED_READ_BYTES = 1024 * 1024;

export interface PondChangeGroup {
  files: ChangeFile[];
  /** Over every changed file git listed (before the per-group cap). */
  totals: { added: number; removed: number; files: number };
  /** More files changed than `files` lists. */
  truncated: boolean;
  /** The commit the diff is measured against; null for plain uncommitted work. */
  base: string | null;
}

export interface PondDuckChanges extends PondChangeGroup {
  duckId: string;
  duckName: string;
  colourSeed: string;
  open: boolean;
  /** One of the Duck's Streams (a Duck in several has one entry each): its branch and id. */
  branch: string;
  workspaceId: string;
}

export interface PondChangesReply {
  projectId: string;
  /** The Pond's main checkout: what is uncommitted there. Absent for a plain-folder Pond (no repository). */
  main?: PondChangeGroup & { branch: string | null };
  /** One entry per Duck and per Stream it is in, most recently active Duck first; a Duck with nothing changed has no files. */
  ducks: PondDuckChanges[];
  /** More Ducks work in Streams than were read. */
  ducksTruncated: boolean;
}

export type RunGit = (dir: string, args: string[]) => Promise<string>;

/** Runs at most `width` tasks at once; the rest queue in order. */
export function createGate(width: number): <T>(task: () => Promise<T>) => Promise<T> {
  let active = 0;
  const waiting: Array<() => void> = [];
  const release = (): void => {
    active -= 1;
    waiting.shift()?.();
  };
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active >= width) await new Promise<void>((resolve) => waiting.push(resolve));
    active += 1;
    try {
      return await task();
    } finally {
      release();
    }
  };
}

// One gate for the whole host: a Pond with hundreds of changed files, or many Ponds read at once, used to start
// dozens of git processes together (45 s for 500 new files), starving every other route of CPU and spawn slots.
const gitGate = createGate(POND_CHANGES_GIT_WIDTH);

export const defaultRunGit: RunGit = (dir, args) =>
  gitGate(async () => {
    // `-C dir` (not cwd) as before; a failed run throws with stdout, stderr and code attached.
    const full = ["-C", dir, "-c", "core.quotepath=off", ...args];
    // Read only: git must not refresh (rewrite) the index, which is half of the repository's state key.
    const r = await defaultGit.run(process.cwd(), full, {
      maxBuffer: 16 * 1024 * 1024,
      timeout: 10_000,
      env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" },
    });
    if (!r.ok) throw gitFailure(full, r);
    return r.stdout;
  });

/** Line count of one new file read in-process (what `git diff --no-index --numstat` reports, without a process). */
export async function countUntrackedLines(dir: string, rel: string): Promise<{ insertions: number; binary: boolean }> {
  const file = path.resolve(dir, rel);
  const st = await fs.promises.lstat(file);
  if (!st.isFile()) return { insertions: 0, binary: false };
  const handle = await fs.promises.open(file, "r");
  try {
    const buf = Buffer.alloc(Math.min(st.size, UNTRACKED_READ_BYTES));
    const { bytesRead } = await handle.read(buf, 0, buf.length, 0);
    const data = buf.subarray(0, bytesRead);
    if (data.subarray(0, 8000).includes(0)) return { insertions: 0, binary: true };
    let lines = 0;
    for (const byte of data) if (byte === 10) lines += 1;
    if (bytesRead > 0 && data[bytesRead - 1] !== 10) lines += 1;
    return { insertions: lines, binary: false };
  } finally {
    await handle.close();
  }
}

/**
 * Every Duck's changed files in a Pond, grouped by Duck and Stream, plus Main's uncommitted changes. It reads through
 * the same `DiffReader` the Mac's per-chat Changes list uses, once per worktree, and remembers each answer.
 */
export class PondChangesReader {
  private readonly reader: DiffReader;
  private readonly runGit: RunGit;
  private readonly states: RepoStates;
  private readonly now: () => number;
  private readonly maxFiles: number;
  /** The last whole answer per Pond, served at once while a new one is read behind it. */
  private readonly replies = new Map<string, { at: number; value: PondChangesReply }>();
  private readonly inflight = new Map<string, Promise<PondChangesReply | null>>();

  constructor(
    private readonly deps: {
      store: NativeStore;
      room: Room;
      runGit?: RunGit;
      now?: () => number;
      maxFiles?: number;
      repoStates?: RepoStates;
    },
  ) {
    this.states = deps.repoStates ?? sharedRepoStates;
    this.runGit = deps.runGit ?? defaultRunGit;
    // With the real git, new files are counted in-process; a test's injected runGit keeps the git path.
    this.reader = new DiffReader({
      runGit: this.runGit,
      ...(deps.runGit ? {} : { countUntracked: countUntrackedLines }),
    });
    this.now = deps.now ?? Date.now;
    this.maxFiles = deps.maxFiles ?? POND_CHANGES_MAX_FILES;
  }

  /**
   * The Pond's changes, read now (simultaneous requests share one read). With `cached` a held answer is returned at
   * once instead, and a read runs behind it when the answer is older than `POND_CHANGES_TTL_MS`: for a caller that
   * would rather draw something now and ask again than wait on git.
   */
  async read(projectId: string, opts: { cached?: boolean } = {}): Promise<PondChangesReply | null> {
    const held = this.replies.get(projectId);
    if (held && opts.cached) {
      const age = this.now() - held.at;
      if (age < POND_CHANGES_TTL_MS) return held.value;
      if (age < POND_CHANGES_MAX_STALE_MS) {
        void this.refresh(projectId).catch(() => undefined);
        return held.value;
      }
    }
    return this.refresh(projectId);
  }

  /** Resolves when the read in progress for the Pond (if any) is done. */
  async settled(projectId: string): Promise<void> {
    await this.inflight.get(projectId)?.then(
      () => undefined,
      () => undefined,
    );
  }

  private refresh(projectId: string): Promise<PondChangesReply | null> {
    const running = this.inflight.get(projectId);
    if (running) return running;
    const next: Promise<PondChangesReply | null> = this.compute(projectId)
      .then((value) => {
        if (value) this.replies.set(projectId, { at: this.now(), value });
        else this.replies.delete(projectId);
        return value;
      })
      .finally(() => {
        if (this.inflight.get(projectId) === next) this.inflight.delete(projectId);
      });
    this.inflight.set(projectId, next);
    return next;
  }

  private async compute(projectId: string): Promise<PondChangesReply | null> {
    const { store, room } = this.deps;
    const project = store.getProject(projectId);
    if (!project) return null;
    const isGit = project.kind === "git";
    // A Duck may be in several Streams: one entry per (Duck, Stream), a Duck's entries together in join order.
    const streamsOf = (d: ReturnType<Room["listDucks"]>[number]): Array<{ workspaceId: string; branch: string }> =>
      d.streams ?? [];
    const streams = room.listDucks(projectId).filter((d) => streamsOf(d).length > 0);
    const picked = streams.slice(0, POND_CHANGES_MAX_DUCKS);

    const jobs: Array<() => Promise<void>> = [];
    const out: PondDuckChanges[] = [];
    let main: PondChangesReply["main"];
    if (isGit) {
      jobs.push(async () => {
        const group = await this.group(project.rootPath, null);
        const branch = (await this.branchOf(project.rootPath)) ?? project.defaultBranch ?? null;
        main = { ...(group ?? emptyGroup()), branch };
      });
      for (const [duck, place] of picked.flatMap((d) => streamsOf(d).map((p) => [d, p] as const))) {
        const ws = store.getWorkspace(place.workspaceId);
        if (!ws) continue;
        const slot = out.length;
        out.push({
          ...emptyGroup(),
          duckId: duck.id,
          duckName: duck.name,
          colourSeed: duck.colourSeed,
          open: duck.open,
          branch: place.branch,
          workspaceId: ws.id,
        });
        jobs.push(async () => {
          const target = store.getTargetBranch(ws.id) ?? project.defaultBranch ?? "main";
          const group = await this.group(ws.path, target);
          if (group) out[slot] = { ...out[slot]!, ...group };
        });
      }
    }
    await runLimited(jobs, PARALLEL);
    return { projectId, ...(main ? { main } : {}), ducks: out, ducksTruncated: streams.length > picked.length };
  }

  /** One Stream's whole change list (every file, uncapped but for the reader's own cap); null when the Stream is gone. */
  async readStream(workspaceId: string): Promise<{
    workspaceId: string;
    branch: string;
    base: string | null;
    files: ChangeFile[];
    totals: ChangeSet["totals"];
  } | null> {
    const found = this.streamFolder(workspaceId);
    if (!found) return null;
    const set = await this.changeSet(found.dir, found.target);
    if (!set) return null;
    return { workspaceId, branch: found.branch, base: set.base, files: set.files, totals: set.totals };
  }

  /** One listed file's diff in a Stream: the list, never the request, decides what git is asked about. */
  async readStreamPatch(
    workspaceId: string,
    filePath: string,
  ): Promise<{ path: string; patch: string; truncated: boolean } | null> {
    const found = this.streamFolder(workspaceId);
    if (!found) return null;
    const set = await this.changeSet(found.dir, found.target);
    if (!set) return null;
    const patch = await this.reader.readChangePatch(found.dir, set.base, set, filePath);
    return patch ? { path: filePath, ...patch } : null;
  }

  private streamFolder(workspaceId: string): { dir: string; target: string; branch: string } | null {
    const { store } = this.deps;
    const ws = store.getWorkspace(workspaceId);
    if (!ws || ws.state === "archived" || !fs.existsSync(ws.path)) return null;
    const project = store.getProject(ws.projectId);
    if (!project || project.kind !== "git") return null;
    return { dir: ws.path, target: store.getTargetBranch(ws.id) ?? project.defaultBranch ?? "main", branch: ws.branch };
  }

  private async group(dir: string, targetBranch: string | null): Promise<PondChangeGroup | null> {
    if (!fs.existsSync(dir)) return null;
    const set = await this.changeSet(dir, targetBranch);
    if (!set) return null;
    return {
      files: set.files.slice(0, this.maxFiles),
      totals: set.totals,
      truncated: set.files.length > this.maxFiles,
      base: set.base,
    };
  }

  /**
   * The worktree's changes. Answered from the cache, with no git process, while the repository's state key is as a
   * moment ago (`RepoStates.key`: HEAD, index, refs, edits the host saw, and a safety refresh every minute).
   */
  private async changeSet(dir: string, targetBranch: string | null): Promise<ChangeSet | null> {
    const name = `changes\0${targetBranch ?? ""}`;
    const value = await this.states.cached(dir, name, async () => {
      let base: string | null;
      try {
        // Each git call is a process spawn (about 50 ms here): the two that decide whether this is a repository run
        // side by side.
        // The ref files say whether HEAD is a commit (a repository with history) with no process at all.
        const head = this.deps.runGit ? undefined : this.states.head(dir);
        if (head && !head.sha) return null;
        const [, mergeBase] = await Promise.all([
          head ? Promise.resolve("") : this.runGit(dir, ["rev-parse", "HEAD"]),
          targetBranch ? this.mergeBase(dir, targetBranch) : Promise.resolve(null),
        ]);
        base = mergeBase;
      } catch {
        return null; // not a repository, or no commits
      }
      return this.reader.readChanges(dir, base);
    });
    // A "no answer" is asked again next time, not held until the repository moves.
    if (value === null) this.states.forget(dir, name);
    return value;
  }

  /** Where the Stream left its target branch, as a commit git can diff against. */
  private async mergeBase(dir: string, branch: string): Promise<string | null> {
    for (const ref of [`origin/${branch}`, branch]) {
      try {
        const sha = (await this.runGit(dir, ["merge-base", "HEAD", ref])).trim();
        if (sha) return sha;
      } catch {
        // try the next spelling
      }
    }
    return null;
  }

  private branchOf(dir: string): Promise<string | null> {
    return this.states.cached(dir, "branch", async () => {
      const head = this.deps.runGit ? undefined : this.states.head(dir);
      if (head) return head.branch && head.sha ? head.branch : null;
      try {
        const b = (await this.runGit(dir, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
        return b && b !== "HEAD" ? b : null;
      } catch {
        return null;
      }
    });
  }
}

function emptyGroup(): PondChangeGroup {
  return { files: [], totals: { added: 0, removed: 0, files: 0 }, truncated: false, base: null };
}

async function runLimited(jobs: Array<() => Promise<void>>, width: number): Promise<void> {
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < jobs.length) await jobs[next++]!();
  };
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
}
