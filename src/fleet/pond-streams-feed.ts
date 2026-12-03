/**
 * The daemon's copy of the host's Pond Streams for `/state.pondStreams`: `read()` is a plain lookup of the last fetch and
 * only kicks a background refresh when stale. It must never wait on, or throw from, the host (the host down keeps the
 * last value).
 */
import type { PondStreamWire } from "../shared/shapes.js";

export class PondStreamsFeed<T extends object = Record<string, PondStreamWire[]>> {
  private value = {} as T;
  private at = Number.NEGATIVE_INFINITY;
  private inflight = false;
  private failed = false;

  constructor(
    private readonly o: {
      fetch: () => Promise<T>;
      ttlMs?: number;
      now?: () => number;
    },
  ) {}

  /** False once the last fetch failed (the host is down); true before the first one, so a start is not "offline". */
  reachable(): boolean {
    return !this.failed;
  }

  read(): T {
    const now = (this.o.now ?? Date.now)();
    if (!this.inflight && now - this.at >= (this.o.ttlMs ?? 750)) {
      this.inflight = true;
      this.o
        .fetch()
        .then((next) => {
          this.value = next;
          this.failed = false;
        })
        .catch(() => {
          this.failed = true;
        })
        .finally(() => {
          this.at = (this.o.now ?? Date.now)();
          this.inflight = false;
        });
    }
    return this.value;
  }
}
