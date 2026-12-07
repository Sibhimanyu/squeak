// Attention's production ports and feeds (design 4, 5): where `history`/`latest` read, and the two sources of arrivals
// (Room posts, a Duck's replies). Wired in compose.ts's Attention block.

import type { TimelineEvent } from "../shared/timeline-event.js";
import type { Arrival, Attention, AttentionDeps, Scope } from "./attention.js";
import { arrivalOfPost } from "./attention.js";
import type { HostEvent } from "./host.js";
import type { NativeStore, RoomPostRow } from "./store.js";

/** The chat a thread or chat scope reads: the Duck's current chat. */
function sessionOf(store: NativeStore, scope: Scope): string | null {
  if (scope.startsWith("chat:")) return scope.slice("chat:".length);
  if (scope.startsWith("thread:")) return store.duckRow(scope.slice("thread:".length))?.currentSessionId ?? null;
  return null;
}

/** A Duck's finished reply: an arrival in its thread and chat scopes (the timeline seq is the seq). */
function replyArrival(scope: Scope, seq: number): Arrival {
  return { scope, seq, counts: true, mentionsOwner: false };
}

export function storeReads(store: NativeStore, ownerName: () => string): Pick<AttentionDeps, "latest" | "history"> {
  return {
    latest(scope) {
      if (scope.startsWith("pond:")) return store.latestRoomSeq(scope.slice("pond:".length));
      const session = sessionOf(store, scope);
      return session ? store.timelineLog().peekSeq(session) : 0;
    },
    history(scope, after) {
      if (scope.startsWith("pond:")) {
        const pond = scope.slice("pond:".length);
        if (store.latestRoomSeq(pond) <= after) return [];
        const name = ownerName();
        const posts = store.roomPosts(pond, { since: after, limit: 500 });
        const hidden = store.absorbedPostIds(posts.map((r) => r.id));
        return posts
          .filter((r) => !hidden.has(r.id))
          .map((r) => arrivalOfPost(r, name))
          .filter((a) => a.counts || a.mentionsOwner);
      }
      const session = sessionOf(store, scope);
      if (!session) return [];
      const out: Arrival[] = [];
      const log = store.timelineLog();
      for (let from = after; ; ) {
        const events = log.after(session, from, 1000);
        for (const e of events) if (e.type === "reply.done") out.push(replyArrival(scope, e.seq));
        if (events.length < 1000) break;
        from = events[events.length - 1]!.seq;
      }
      return out;
    },
  };
}

/** Feeds Attention from the Room (`post`) and from the chats (`reply.done`). Returns the unsubscribe. */
export function feedAttention(d: {
  attention: Attention;
  store: NativeStore;
  room: {
    on(e: "post", fn: (r: RoomPostRow) => void): unknown;
    off(e: "post", fn: (r: RoomPostRow) => void): unknown;
    ownerName(): string;
  };
  host: { on(e: "event", fn: (e: HostEvent) => void): unknown; off(e: "event", fn: (e: HostEvent) => void): unknown };
}): () => void {
  const onPost = (row: RoomPostRow): void =>
    d.attention.apply({ t: "arrived", ...arrivalOfPost(row, d.room.ownerName()) });
  const onEvent = (e: HostEvent): void => {
    if (e.type !== "timeline") return;
    const ev = e.event as TimelineEvent;
    if (ev.type !== "reply.done" || typeof ev.seq !== "number") return;
    d.attention.apply({ t: "arrived", ...replyArrival(`chat:${e.sessionId}`, ev.seq) });
    const duck = d.store.duckBySession(e.sessionId);
    if (duck) d.attention.apply({ t: "arrived", ...replyArrival(`thread:${duck.id}`, ev.seq) });
  };
  d.room.on("post", onPost);
  d.host.on("event", onEvent);
  return () => {
    d.room.off("post", onPost);
    d.host.off("event", onEvent);
  };
}
