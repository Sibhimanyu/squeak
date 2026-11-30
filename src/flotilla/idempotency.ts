/**
 * The idempotency ledger (docs/ponds.md, "Idempotency keys"): a command, a Member's ask or an inbox document carries an
 * optional `key`; a second one with the same key from the same sender is acknowledged without running again. Scope is the
 * pond and the sender's member id, so two senders never collide. A key is written only AFTER the work succeeded (a failed
 * attempt leaves it unwritten, so a retry runs), and a same-key arrival while the first still runs waits for it.
 */

/** Keys are kept this long, then purged. */
export const IDEMPOTENCY_KEEP_MS = 7 * 24 * 60 * 60 * 1000;
const PURGE_EVERY_MS = 60 * 60 * 1000;

/** Where keys live: the daemon's `native.db` (`NativeStore`), or memory when a service runs without one. */
export interface KeyBackend {
  get(scope: string, key: string): string | undefined;
  put(scope: string, key: string, result: string, at: number): void;
  /** Deletes keys written before `before`. */
  purge(before: number): void;
}

export function memoryKeys(): KeyBackend {
  const rows = new Map<string, { result: string; at: number }>();
  const id = (scope: string, key: string): string => `${scope}\u0000${key}`;
  return {
    get: (scope, key) => rows.get(id(scope, key))?.result,
    put: (scope, key, result, at) => void rows.set(id(scope, key), { result, at }),
    purge: (before) => {
      for (const [k, v] of rows) if (v.at < before) rows.delete(k);
    },
  };
}

export class IdempotencyLedger {
  private readonly running = new Map<string, Promise<string | undefined>>();
  private lastPurge = 0;

  constructor(
    private backend: KeyBackend,
    private readonly now: () => number = Date.now,
  ) {
    this.purge();
  }

  /** Swaps where keys are kept (the daemon wires its `native.db` in). */
  use(backend: KeyBackend): void {
    this.backend = backend;
    this.purge();
  }

  /** The stored result of a key already done, else undefined. */
  seen(scope: string, key: string): string | undefined {
    return this.backend.get(scope, key);
  }

  /** Purges keys older than seven days; with `force` false, at most once an hour. */
  purge(force = true): void {
    const at = this.now();
    if (!force && at - this.lastPurge < PURGE_EVERY_MS) return;
    this.lastPurge = at;
    try {
      this.backend.purge(at - IDEMPOTENCY_KEEP_MS);
    } catch {
      // A purge that fails is tried again later; it never blocks the work.
    }
  }

  /**
   * Runs `run` once per (scope, key). A key already done returns its stored result without running; one running now is
   * waited for (and its result returned). `run` returns the result to remember, or `undefined` to remember nothing (it
   * did not do the work); a throw remembers nothing either, so a retry runs. Without a key, `run` just runs.
   */
  async once(
    scope: string,
    key: string | undefined,
    run: () => Promise<string | undefined>,
  ): Promise<string | undefined> {
    if (!key) return run();
    this.purge(false);
    const id = `${scope}\u0000${key}`;
    for (;;) {
      const done = this.backend.get(scope, key);
      if (done !== undefined) return done;
      const first = this.running.get(id);
      if (!first) break;
      // The first attempt's result is ours; if it failed, we take our turn.
      const outcome = await first.then(
        (result) => ({ result }),
        () => null,
      );
      if (outcome) return outcome.result;
    }
    const attempt = (async () => {
      const result = await run();
      if (result !== undefined) this.backend.put(scope, key, result, this.now());
      return result;
    })();
    this.running.set(id, attempt);
    try {
      return await attempt;
    } finally {
      this.running.delete(id);
    }
  }
}
