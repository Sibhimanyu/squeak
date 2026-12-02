// "What is new since I last looked" for one Pond's Room, kept in this browser only (localStorage). The relay's per-person
// `readUpTo` (GET/PUT /ponds/<id>/read, docs/remote-channel.md) has no web client yet; slice 19.10 swaps this store for it.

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
