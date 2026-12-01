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

  /** The serialized payload and its ETag, built at most once per TTL however many readers ask. */
  entry(): StateEntry {
    const ttl = this.options.ttlMs ?? DEFAULT_TTL_MS;
    const now = (this.options.now ?? Date.now)();
    const cached = this.cache;
    if (cached && now - cached.at < ttl) return cached;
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
