// Owns the phone channel's seen-nonce set (`phone-nonces.json` in the support dir) so a replayed nonce is refused across a
// restart. Must never block or fail a message: lookups are in memory, the write is deferred and swallows its errors.
import fs from "node:fs";
import path from "node:path";
import { writeJsonAtomic } from "../utils/json-file.js";

/** How long a command may claim to live; a nonce is worth remembering no longer than this. */
export const NONCE_WINDOW_MS = 10 * 60_000;
/** The most nonces kept. Past it the ones nearest their expiry go first (a phone sends a few a minute). */
export const NONCE_LEDGER_MAX = 2_000;
/** Writes within this gap are one write. */
const WRITE_DELAY_MS = 100;

export class NonceLedger {
  private readonly file: string;
  private readonly seen = new Map<string, number>();
  private timer: NodeJS.Timeout | null = null;
  private dirty = false;

  constructor(
    supportDir: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = path.join(supportDir, "phone-nonces.json");
    this.load();
  }

  /** A damaged or missing file is an empty ledger; entries already expired or claiming more than the window are dropped. */
  private load(): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch {
      return;
    }
    const seen = (parsed as { seen?: unknown } | null)?.seen;
    if (typeof seen !== "object" || seen === null || Array.isArray(seen)) {
      return;
    }
    const now = this.now();
    for (const [nonce, expiresAt] of Object.entries(seen)) {
      if (typeof expiresAt === "number" && expiresAt >= now && expiresAt <= now + NONCE_WINDOW_MS) {
        this.seen.set(nonce, expiresAt);
      }
    }
    this.trim();
  }

  has(nonce: string): boolean {
    return this.seen.has(nonce);
  }

  add(nonce: string, expiresAt: number): void {
    this.seen.set(nonce, expiresAt);
    this.trim();
    this.schedule();
  }

  size(): number {
    return this.seen.size;
  }

  /** Forgets nonces whose command has expired: the expiry check refuses them first. */
  prune(now: number): void {
    for (const [nonce, expiresAt] of this.seen) {
      if (expiresAt < now) {
        this.seen.delete(nonce);
        this.dirty = true;
      }
    }
  }

  /** Writes now if anything changed (the bridge's stop, and tests). Never throws. */
  flush(): void {
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (!this.dirty) {
      return;
    }
    this.dirty = false;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeJsonAtomic(this.file, { seen: Object.fromEntries(this.seen) }, { mode: 0o600 });
    } catch {
      // Best effort: the in-memory set still refuses a replay until the next restart.
    }
  }

  private trim(): void {
    if (this.seen.size <= NONCE_LEDGER_MAX) {
      return;
    }
    const byExpiry = [...this.seen.entries()].sort((a, b) => a[1] - b[1]);
    for (const [nonce] of byExpiry.slice(0, this.seen.size - NONCE_LEDGER_MAX)) {
      this.seen.delete(nonce);
    }
  }

  private schedule(): void {
    this.dirty = true;
    if (this.timer) {
      return;
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      this.flush();
    }, WRITE_DELAY_MS);
    this.timer.unref();
  }
}
