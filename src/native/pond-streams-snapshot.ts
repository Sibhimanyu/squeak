/**
 * The host's cached `{[pondId]: PondStreamWire[]}` for `GET /native/pond-streams`: PondStreams.streamsOf for every Pond,
 * rebuilt at most once per TTL (or after `invalidate`), so a read is a plain lookup. It owns the driver for Git: a read
 * starts background `refreshIfStale` runs (at most 2 Ponds at once, never two of one Pond) but never awaits them, and a
 * run that changed a Pond's Streams invalidates the snapshot so the next read, and so the ETag, moves.
 */
import type { PondStreamWire } from "../shared/shapes.js";
import type { CleanLandedResult, PondStreams, StreamView } from "./pond-streams.js";
import type { NativeStore } from "./store.js";

export const POND_STREAMS_TTL_MS = 750;
/** How many Ponds the background Git read works on at once. */
export const POND_GIT_CONCURRENCY = 2;
/** How often one Pond's Git read is started (PondStreams keeps its own cache of the same age). */
export const POND_GIT_EVERY_MS = 30_000;

export function streamWire(view: StreamView): PondStreamWire {
  return {
    id: view.id,
    name: view.name,
    branch: view.branch,
    main: view.main,
    ducks: view.ducks.map((d) => d.id),
    status: view.status,
    added: view.added,
    removed: view.removed,
    hasRow: view.hasRow,
    path: view.path,
    lastActiveAt: view.lastActiveAt,
    aheadOfBase: view.aheadOfBase,
    behindBase: view.behindBase,
    dirtyFiles: view.dirtyFiles,
    ...(view.pr ? { pr: view.pr } : {}),
    ...(view.landedLeftovers !== undefined ? { landedLeftovers: view.landedLeftovers } : {}),
  };
}

export class PondStreamsSnapshot {
  private last: { at: number; value: Record<string, PondStreamWire[]> } | null = null;
  private readonly queued: string[] = [];
  private readonly started = new Map<string, number>();
  private readonly active = new Set<string>();
  private running = 0;

  constructor(
    private readonly o: {
      store: NativeStore;
      streams: PondStreams;
      now?: () => number;
      ttlMs?: number;
      concurrency?: number;
      gitEveryMs?: number;
    },
  ) {
    // A merge, a removal or a new working copy seen by the watchers: the next read, and so the ETag, moves.
    o.streams.onChange(() => this.invalidate());
  }

  /** A pull request's state, from `GitActions`: a merged one drops the Stream (`PondStreams.onPullRequest`). */
  pullRequest(streamId: string, state: "open" | "closed" | "merged"): void {
    this.o.streams.onPullRequest(streamId, state);
  }

  /** `PondStreams.cleanLanded`, then the next read, and so the ETag, moves. */
  async cleanLanded(pondId: string): Promise<CleanLandedResult> {
    const result = await this.o.streams.cleanLanded(pondId);
    this.invalidate();
    return result;
  }

  /** Stops the Pond watchers (host shutdown). */
  stop(): void {
    this.o.streams.stop();
  }

  /** The last snapshot, rebuilt when older than the TTL or invalidated. Never waits on git. */
  read(): Record<string, PondStreamWire[]> {
    const now = this.now();
    if (this.last && now - this.last.at < (this.o.ttlMs ?? POND_STREAMS_TTL_MS)) return this.last.value;
    const value: Record<string, PondStreamWire[]> = {};
    for (const project of this.o.store.listProjects()) {
      value[project.id] = this.o.streams.streamsOf(project.id).map(streamWire);
      this.schedule(project.id, now);
      this.o.streams.watch(project.id); // idempotent, and a no-op unless watching is on
    }
    this.last = { at: now, value };
    return value;
  }

  invalidate(): void {
    this.last = null;
  }

  private now(): number {
    return (this.o.now ?? Date.now)();
  }

  /** Queue the Pond's Git read when its last start is old enough and it is not already queued or running. */
  private schedule(pondId: string, now: number): void {
    const at = this.started.get(pondId);
    if (at !== undefined && now - at < (this.o.gitEveryMs ?? POND_GIT_EVERY_MS)) return;
    if (this.queued.includes(pondId) || this.active.has(pondId)) return;
    this.started.set(pondId, now);
    this.queued.push(pondId);
    this.pump();
  }

  private pump(): void {
    while (this.running < (this.o.concurrency ?? POND_GIT_CONCURRENCY) && this.queued.length > 0) {
      const pondId = this.queued.shift()!;
      this.running += 1;
      this.active.add(pondId);
      void this.refreshOne(pondId).finally(() => {
        this.running -= 1;
        this.active.delete(pondId);
        this.pump();
      });
    }
  }

  private async refreshOne(pondId: string): Promise<void> {
    const before = JSON.stringify(this.o.streams.streamsOf(pondId).map(streamWire));
    try {
      await this.o.streams.refreshIfStale(pondId);
    } catch {
      return; // refresh never throws; a bug here must not stop the queue
    }
    if (JSON.stringify(this.o.streams.streamsOf(pondId).map(streamWire)) !== before) this.invalidate();
  }
}
