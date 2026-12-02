// "What is new since I last looked" for one Pond's Room. With the Room's thread fields on (19.10) the relay's per-person
// `readUpTo` (GET/PUT /ponds/<id>/read, docs/remote-channel.md) is the source of truth; this browser's own marker
// (localStorage) is the offline cache and the fallback when the relay does not answer, and it is all there is without the flag.

import type { KeyValueStore } from "../auth/session.js";

const KEY = (pondId: string): string => `squeak.room.seen.${pondId}`;

/** The newest Room `seq` this browser has shown at the bottom, 0 when it never has. */
export function readSeen(store: KeyValueStore | null, pondId: string): number {
  try {
    const n = Number(store?.getItem(KEY(pondId)));
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Only ever moves forward. */
export function writeSeen(store: KeyValueStore | null, pondId: string, seq: number): void {
  try {
    if (store && seq > readSeen(store, pondId)) store.setItem(KEY(pondId), String(seq));
  } catch {
    // a full or blocked store: the divider just does not remember
  }
}

/** Where the "New" divider sits: the relay's marker when it answered with one, else this browser's own. */
export function startingSeen(remote: number | null | undefined, local: number): number {
  return typeof remote === "number" ? remote : local;
}

/** The mention posts to tell the person about: someone else's, newer than what was notified and what was already read. */
export function mentionsToNotify<T extends { seq: number; mine: boolean }>(
  posts: readonly T[],
  notifiedUpTo: number | null,
  readUpTo: number | null,
): T[] {
  const floor = Math.max(notifiedUpTo ?? 0, readUpTo ?? 0);
  return posts.filter((p) => !p.mine && p.seq > floor).sort((a, b) => a.seq - b.seq);
}

export interface SeqRow {
  id: string;
  seq: number;
  mine: boolean;
}

/**
 * The first row someone else wrote after `seen`. A Pond never looked at (`seen` 0) has no divider: everything would be new.
 * Rows are in reading order.
 */
export function firstUnreadId(rows: readonly SeqRow[], seen: number): string | null {
  if (seen <= 0) return null;
  return rows.find((r) => r.seq > seen && !r.mine)?.id ?? null;
}

/** The browser's store, or null where storage is blocked. */
export function browserStore(): KeyValueStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
