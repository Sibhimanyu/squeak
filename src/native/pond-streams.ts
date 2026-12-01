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
import type { OpenedStream, OpenStreamRequest, Placement } from "./placement.js";
import { PlacementError } from "./placement.js";
import type { DuckRow, NativeStore } from "./store.js";
import type { WorkspaceRow } from "./types.js";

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
  now?: () => number;
  /** Runs git in a folder and returns stdout (throws on failure). Default: the shared git helper. */
  runGit?: (dir: string, args: string[]) => Promise<string>;
  /** How long `refreshIfStale` trusts the cache (ms). */
  ttlMs?: number;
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

export class PondStreams {
  private readonly now: () => number;
  private readonly runGit: (dir: string, args: string[]) => Promise<string>;
  private readonly ttlMs: number;
  private readonly cache = new Map<string, PondCache>();
  private readonly inFlight = new Map<string, Promise<void>>();

  constructor(private readonly o: PondStreamsOptions) {
    this.now = o.now ?? Date.now;
    this.runGit = o.runGit ?? defaultRunGit;
    this.ttlMs = o.ttlMs ?? 30_000;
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

  /** Main first, then the Pond's live Streams by `lastActiveAt` newest first (ties: oldest created first). */
  streamsOf(pondId: string): StreamView[] {
    const { store } = this.o;
    const project = store.getProject(pondId);
    if (!project) return [];
    const live = store.listWorkspaces(pondId).filter((w) => w.state !== "archived");
    const members = new Map<string, DuckRow[]>(live.map((w) => [w.id, []]));
    const inMain: DuckRow[] = [];
    for (const duck of store.listDucks(pondId)) {
      if (duck.currentSessionId && store.getSession(duck.currentSessionId)?.archivedAt) continue;
      const mine = store.duckStreams(duck.id);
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
    store.createWorkspace({
      projectId: pondId,
      name: path.basename(known.path),
      path: known.path,
      branch: known.branch,
    });
    store.adoptWorkspaces();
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
