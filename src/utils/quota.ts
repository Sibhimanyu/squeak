/**
 * One in-memory sliding-window limiter: at most `limit` takes per key in the last `windowMs`. A restart is a fresh window.
 * A refused take records nothing. With an explicit `at` (a Member's own clock, a backlog applied late) only entries at or
 * before `at` count; with none, the clock's now is used and every entry in the window counts.
 */
export class Quota {
  private readonly log = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  /** Takes a slot for `key`: false (and nothing recorded) when the key already has `limit` in the window. */
  take(key: string, at?: number): boolean {
    const recent = this.prune(key, at);
    if (recent.length >= this.limit) return false;
    recent.push(at ?? this.now());
    return true;
  }

  /** Whether `key` is at its limit, without taking a slot (for a limit that counts only what succeeded). */
  full(key: string, at?: number): boolean {
    return this.prune(key, at).length >= this.limit;
  }

  /** When the oldest slot still in the window was taken (when it frees up), or null when `key` has none. */
  oldest(key: string, at?: number): number | null {
    return this.prune(key, at)[0] ?? null;
  }

  /** Counts one for `key` without checking the limit. */
  record(key: string, at?: number): void {
    this.prune(key, at).push(at ?? this.now());
  }

  private prune(key: string, at?: number): number[] {
    const now = at ?? this.now();
    const recent = (this.log.get(key) ?? []).filter((t) => now - t < this.windowMs && (at === undefined || t <= at));
    this.log.set(key, recent);
    return recent;
  }
}
