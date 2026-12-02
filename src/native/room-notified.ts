// Spec 19, slice 19.11: a mention notifies once across a person's devices. The relay keeps the person's private
// `notifiedUpTo` (a Pond feed seq, beside `readUpTo`); this file is the rule and the port the Room reads it through.

import type { RoomPostRow } from "./store.js";

/** A mention notifies only when it is newer than the marker (null: nothing notified yet). */
export function shouldNotify(mentionSeq: number, notifiedUpTo: number | null): boolean {
  return notifiedUpTo === null || mentionSeq > notifiedUpTo;
}

/** Where the Room reads and advances the person's marker, and how it notifies. Absent: no mention notice is made. */
export interface MentionNoticePort {
  notifiedUpTo(projectId: string): Promise<number | null> | number | null;
  /** Records that everything up to `seq` has notified (the relay keeps it monotonic). */
  advance(projectId: string, seq: number): Promise<unknown> | void;
  notify(row: RoomPostRow): Promise<unknown> | void;
}

/** Notifies for `row` when it is newer than the marker, then advances the marker. Never throws. */
export async function noticeMention(port: MentionNoticePort, row: RoomPostRow): Promise<boolean> {
  try {
    if (!shouldNotify(row.seq, await port.notifiedUpTo(row.projectId))) return false;
    await port.notify(row);
    await port.advance(row.projectId, row.seq);
    return true;
  } catch {
    return false;
  }
}
