// Spec 19, slice 19.7's `pondUnread`, now a thin adapter over Attention (design 4): the counting rules live in
// attention.ts and the Mac draws what it reads. Remaining callers: GET /native/room/unread and GET
// /native/projects/:id/room/read (routes/room.ts). `countsAsUnread` is re-exported for room-away.ts.

import type { Attention } from "./attention.js";

export { countsAsUnread } from "./attention.js";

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

export function pondUnread(attention: Attention, projectId: string): PondUnread {
  const scope = `pond:${projectId}` as const;
  const v = attention.read([scope])[scope]!;
  const m = attention.marker(scope);
  return {
    projectId,
    readUpTo: m.readUpTo,
    notifiedUpTo: m.notifiedUpTo,
    latestSeq: v.latestSeq,
    unread: v.unread,
    mentions: v.mentions,
    mention: attention.pendingMention(scope),
  };
}
