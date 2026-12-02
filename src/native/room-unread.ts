// Spec 19, slice 19.7: what is unread in a Pond's Room for the person on this Mac, from their `readUpTo` (a Pond feed seq) and
// the posts after it. The Mac draws the "New" divider from the posts it holds (SqueakMacCore `RoomReadRules`, the same unit);
// the sidebar's count and the mention notice for ponds that are not open come from here, so no surface decides on its own.

import { isSqueakLine, mentions } from "./room.js";
import type { NativeStore, RoomPostRow } from "./store.js";

export interface PondUnread {
  projectId: string;
  readUpTo: number | null;
  notifiedUpTo: number | null;
  latestSeq: number;
  /** Messages from someone else after `readUpTo` (replies in a thread are not counted: the main feed does not show them). */
  unread: number;
  /** Of the posts after `readUpTo`, how many @mention the person (replies included). */
  mentions: number;
  /** The newest mention that has not notified and was not read, for the Mac to notify once; null when none. */
  mention: { seq: number; id: string; author: string; text: string } | null;
}

/** A message in the main feed from someone other than the owner: a person's or a Duck's own words. */
export function countsAsUnread(r: RoomPostRow): boolean {
  if (r.level !== "room" || r.deletedAt !== null || r.threadOf !== null || isSqueakLine(r)) return false;
  if (r.authorKind === "person") return r.authorId !== "owner";
  return r.authorKind === "agent" && r.kind === "message";
}

function mentionsOwner(r: RoomPostRow, name: string): boolean {
  if (r.level !== "room" || r.deletedAt !== null || r.authorKind === "squeak") return false;
  if (r.authorKind === "person" && r.authorId === "owner") return false;
  return mentions(r.text, name);
}

export function pondUnread(store: NativeStore, projectId: string, ownerName: string): PondUnread {
  const readUpTo = store.roomMarker(projectId, "read");
  const notifiedUpTo = store.roomMarker(projectId, "notified");
  const latestSeq = store.latestRoomSeq(projectId);
  // A Pond never read or notified has nothing new: the first marker is the newest post (no flood on first use).
  const readFrom = readUpTo ?? latestSeq;
  const notifyFrom =
    readUpTo === null && notifiedUpTo === null ? latestSeq : Math.max(readUpTo ?? 0, notifiedUpTo ?? 0);
  const from = Math.min(readFrom, notifyFrom);
  const rows = latestSeq > from ? store.roomPosts(projectId, { since: from, limit: 500 }) : [];
  let unread = 0;
  let mentioned = 0;
  let mention: PondUnread["mention"] = null;
  for (const r of rows) {
    const mine = mentionsOwner(r, ownerName);
    if (r.seq > readFrom) {
      if (countsAsUnread(r)) unread += 1;
      if (mine) mentioned += 1;
    }
    if (mine && r.seq > notifyFrom)
      mention = { seq: r.seq, id: r.id, author: r.authorName, text: r.text.slice(0, 200) };
  }
  return { projectId, readUpTo, notifiedUpTo, latestSeq, unread, mentions: mentioned, mention };
}
