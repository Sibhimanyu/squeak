/**
 * The host's cached `{[pondId]: PondStreamWire[]}` for `GET /native/pond-streams`: PondStreams.streamsOf for every Pond,
 * rebuilt at most once per TTL (or after `invalidate`), so a read is a plain lookup. It must not run git.
 */
import type { PondStreamWire } from "../shared/shapes.js";
import type { PondStreams, StreamView } from "./pond-streams.js";
import type { NativeStore } from "./store.js";

export const POND_STREAMS_TTL_MS = 750;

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
    lastActiveAt: view.lastActiveAt,
  };
}

export class PondStreamsSnapshot {
  private last: { at: number; value: Record<string, PondStreamWire[]> } | null = null;

  constructor(private readonly o: { store: NativeStore; streams: PondStreams; now?: () => number; ttlMs?: number }) {}

  /** The last snapshot, rebuilt when older than the TTL or invalidated. */
  read(): Record<string, PondStreamWire[]> {
    const now = (this.o.now ?? Date.now)();
    if (this.last && now - this.last.at < (this.o.ttlMs ?? POND_STREAMS_TTL_MS)) return this.last.value;
    const value: Record<string, PondStreamWire[]> = {};
    for (const project of this.o.store.listProjects())
      value[project.id] = this.o.streams.streamsOf(project.id).map(streamWire);
    this.last = { at: now, value };
    return value;
  }

  invalidate(): void {
    this.last = null;
  }
}
