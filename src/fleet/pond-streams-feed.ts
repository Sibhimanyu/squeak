/**
 * The daemon's copy of the host's Pond Streams for `/state.pondStreams`: `read()` is a plain lookup of the last fetch and
 * only kicks a background refresh when stale. It must never wait on, or throw from, the host (the host down keeps the
 * last value).
 */
import type { PondStreamWire } from "../shared/shapes.js";

export class PondStreamsFeed {
  private value: Record<string, PondStreamWire[]> = {};
  private at = Number.NEGATIVE_INFINITY;
  private inflight = false;

  constructor(
    private readonly o: {
      fetch: () => Promise<Record<string, PondStreamWire[]>>;
      ttlMs?: number;
      now?: () => number;
    },
  ) {}

  read(): Record<string, PondStreamWire[]> {
    const now = (this.o.now ?? Date.now)();
    if (!this.inflight && now - this.at >= (this.o.ttlMs ?? 750)) {
      this.inflight = true;
      this.o
        .fetch()
        .then((next) => {
          this.value = next;
        })
        .catch(() => undefined)
        .finally(() => {
          this.at = (this.o.now ?? Date.now)();
          this.inflight = false;
        });
    }
    return this.value;
  }
}
