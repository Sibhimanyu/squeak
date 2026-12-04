import crypto from "node:crypto";

/**
 * Builds the `/state` payload from named providers and owns its ETag cache (spec 04, slice 04.7).
 * It decides no field: each provider owns its slice, and the order of the providers is the key order on the wire.
 */

/** One named slice of `/state`. Slices merge in provider order, so a later key overwrites an earlier one in place. */
export interface StateProvider {
  readonly name: string;
  provide(): Record<string, unknown>;
}

export interface StateAssemblerOptions {
  /** How long a built body is reused (ms). Default 750: every reader in that window shares one build. */
  ttlMs?: number;
  /**
   * Safety net (ms): once `invalidate()` has been wired to the sources that change the payload, a clean cache is
   * reused up to this age before a rebuild is forced anyway (for slices nothing signals). Default: the TTL, i.e.
   * the old behaviour of rebuilding every TTL.
   */
  staleAfterMs?: number;
  /** Called after each build (not after a cached read), to warm what the next one needs; its throw is ignored. */
  onBuilt?: () => void;
  now?: () => number;
}

export interface StateEntry {
  body: string;
  etag: string;
}

const DEFAULT_TTL_MS = 750;

export class StateAssembler {
  private cache: { at: number; body: string; etag: string } | null = null;
  private dirty = true;
  private readonly invalidationListeners = new Set<() => void>();

  private constructor(
    private readonly read: () => unknown,
    private readonly options: StateAssemblerOptions,
  ) {}

  /** The payload is the providers' slices, merged in order. */
  static of(providers: readonly StateProvider[], options: StateAssemblerOptions = {}): StateAssembler {
    return new StateAssembler(() => assemble(providers), options);
  }

  /** An already-built payload (a test double or an early daemon answer) under the same cache and ETag. */
  static fromReader(read: () => unknown, options: StateAssemblerOptions = {}): StateAssembler {
    return new StateAssembler(read, options);
  }

  /** The payload, uncached. */
  build(): unknown {
    return this.read();
  }

  /** Something the payload is built from changed: the next `entry()` past the TTL rebuilds. Cheap; call freely. */
  invalidate(): void {
    this.dirty = true;
    for (const listener of [...this.invalidationListeners]) {
      try {
        listener();
      } catch {
        // a waiter's wake-up never breaks the source that signalled
      }
    }
  }

  /** Called on every `invalidate()` (a held long-poll wakes on it). Returns its unsubscribe. */
  onInvalidated(listener: () => void): () => void {
    this.invalidationListeners.add(listener);
    return () => this.invalidationListeners.delete(listener);
  }

  /** The longest a clean cache is reused. */
  get safetyNetMs(): number {
    return Math.max(this.options.ttlMs ?? DEFAULT_TTL_MS, this.options.staleAfterMs ?? 0);
  }

  /** The serialized payload and its ETag: built at most once per TTL, and past the TTL only when dirty or past the safety net. */
  entry(): StateEntry {
    const ttl = this.options.ttlMs ?? DEFAULT_TTL_MS;
    const now = (this.options.now ?? Date.now)();
    const cached = this.cache;
    if (cached && now - cached.at < ttl) return cached;
    if (cached && !this.dirty && now - cached.at < this.safetyNetMs) return cached;
    this.dirty = false;
    const body = JSON.stringify(this.read());
    try {
      this.options.onBuilt?.();
    } catch {
      // warming is best effort
    }
    // An identical body keeps its tag, so a reader's "unchanged" is exact.
    const etag =
      cached?.body === body ? cached.etag : crypto.createHash("sha1").update(body).digest("hex").slice(0, 16);
    this.cache = { at: now, body, etag };
    return this.cache;
  }
}

function assemble(providers: readonly StateProvider[]): Record<string, unknown> {
  const state: Record<string, unknown> = {};
  for (const provider of providers) Object.assign(state, provider.provide());
  return state;
}
