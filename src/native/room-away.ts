// Room v3, "while you were away": what changed in a Pond's Room since the person last read it, worded by the daemon so the
// Mac only draws it. From their read marker: what needs them first, then the work that landed or failed, then one line about
// the messages. Pure over plain facts (`buildAway`); two readers gather the facts, one for the Owner's own Room (the
// store and the work cards) and one for a Member's page (what Members are sent: the Tasks' documents and the posts).

import type { RoomDoc, RoomTaskDoc, WorkCardDoc } from "../shared/room-documents.js";
import { countsAsUnread } from "./room-unread.js";
import type { RoomView } from "./room-view.js";
import type { NativeStore, RoomPostRow } from "./store.js";
import type { WorkCardStatus } from "./room-work-card.js";

export interface AwayItem {
  id: string;
  kind: "needs-you" | "landed" | "failed" | "messages";
  text: string;
  /** The work card (its Task id) the item is about; the Mac scrolls to it and flashes it. */
  cardId?: string;
  /** The Duck's chat, for "Open chat". */
  sessionId?: string;
  /** The Room post to jump to (the card's own post, or the first unread message). */
  postId?: string;
  /** A `needs-you` item about an open question or approval: the request, and the action the Mac sends from the away list (`answer` a question, `allow` an approval). */
  requestId?: string;
  action?: "answer" | "allow";
}

export interface Away {
  /** The time the person last read the Room (ms); items are what changed after it. */
  since: number;
  items: AwayItem[];
}

/** One work card as the away list needs it. */
export interface AwayCardFact {
  id: string;
  title: string;
  status: WorkCardStatus;
  duckName: string;
  sessionId?: string;
  postId?: string;
  /** What the Duck waits on (status `asking`). */
  ask?: { kind: "question" | "approval"; text: string; requestId?: string };
  /** The settled fold line ("PR #214 merged", "Failed: Publishing the appcast"). */
  outcome?: string;
  /** Why it needs the person, when the card says only that (a Member's view has no request). */
  reason?: string;
  /** When the card last changed. */
  changedAt: number;
}

export interface AwayPostFact {
  id: string;
  authorName: string;
  at: number;
}

const lowerFirst = (s: string): string => (s ? s[0]!.toLowerCase() + s.slice(1) : s);

/** "Asha posted 1 message", "Asha and Dev posted 3 messages", "Asha, Dev and 2 others posted 6 messages". */
export function messagesLine(posts: readonly AwayPostFact[]): string {
  const names: string[] = [];
  for (const p of posts) if (p.authorName && !names.includes(p.authorName)) names.push(p.authorName);
  const who =
    names.length <= 1
      ? (names[0] ?? "People")
      : names.length === 2
        ? `${names[0]} and ${names[1]}`
        : `${names[0]}, ${names[1]} and ${names.length - 2} ${names.length - 2 === 1 ? "other" : "others"}`;
  return `${who} posted ${posts.length} ${posts.length === 1 ? "message" : "messages"}`;
}

/**
 * The away list: needs-you cards first (they need the person now, whenever they asked), then cards that landed or failed after
 * `since`, newest first, then one line about the messages after `since`. Empty: no items (the Mac draws no header).
 */
export function buildAway(i: { since: number; cards: readonly AwayCardFact[]; posts: readonly AwayPostFact[] }): Away {
  const ref = (c: AwayCardFact) => ({
    cardId: c.id,
    ...(c.sessionId ? { sessionId: c.sessionId } : {}),
    ...(c.postId ? { postId: c.postId } : {}),
  });
  const newest = (a: AwayCardFact, b: AwayCardFact): number => b.changedAt - a.changedAt || a.id.localeCompare(b.id);
  const items: AwayItem[] = [];
  for (const c of i.cards.filter((c) => c.status === "asking" || (c.reason && c.status !== "done")).sort(newest)) {
    const text = c.ask
      ? c.ask.kind === "question"
        ? `${c.duckName} has a question · ${c.title}`
        : `${c.duckName} needs your OK to ${lowerFirst(c.ask.text)} · ${c.title}`
      : `${c.title} needs you${c.reason ? ` · ${c.reason}` : ""}`;
    const act: Pick<AwayItem, "requestId" | "action"> = c.ask?.requestId
      ? { requestId: c.ask.requestId, action: c.ask.kind === "question" ? "answer" : "allow" }
      : {};
    items.push({ id: `need:${c.id}`, kind: "needs-you", text, ...ref(c), ...act });
  }
  const settled = i.cards
    .filter((c) => (c.status === "done" || c.status === "failed") && !c.reason && c.changedAt > i.since)
    .sort(newest);
  for (const c of settled) {
    const failed = c.status === "failed";
    items.push({
      id: `${failed ? "failed" : "landed"}:${c.id}`,
      kind: failed ? "failed" : "landed",
      text: `${c.title} · ${c.outcome ?? (failed ? "Stopped" : "Done")}`,
      ...ref(c),
    });
  }
  const posted = i.posts.filter((p) => p.at > i.since);
  if (posted.length > 0) {
    items.push({
      id: "messages",
      kind: "messages",
      text: messagesLine(posted),
      postId: [...posted].sort((a, b) => a.at - b.at)[0]!.id,
    });
  }
  return { since: i.since, items };
}

/** When the person last read this Pond's Room, from their marker (a Pond feed seq); null when they never have (nothing is new). */
export function readSince(store: NativeStore, projectId: string): number | null {
  const marker = store.roomMarker(projectId, "read");
  if (marker === null) return null;
  const row = store.roomPosts(projectId, { since: marker - 1, limit: 1 })[0];
  if (!row) return null;
  // The marker's own post is read; one gone from the feed leaves the next post as the first unread.
  return row.seq === marker ? row.at : row.at - 1;
}

/** One work card (the Owner's own, or a Member's projection of it) as the away list needs it. */
function cardFact(
  c: Pick<WorkCardDoc, "id" | "title" | "status" | "postId" | "moment" | "outcome"> & {
    duck: { name: string; sessionId: string };
  },
  changedAt: number,
): AwayCardFact {
  const m = c.moment;
  return {
    id: c.id,
    title: c.title,
    status: c.status,
    duckName: c.duck.name,
    // A Member's card carries no chat id (""): nothing to open on their side.
    ...(c.duck.sessionId ? { sessionId: c.duck.sessionId } : {}),
    postId: c.postId,
    ...(c.status === "asking" && m && (m.kind === "question" || m.kind === "approval")
      ? { ask: { kind: m.kind, text: m.text, requestId: m.requestId } }
      : {}),
    ...(c.outcome ? { outcome: c.outcome } : {}),
    changedAt,
  };
}

/** The Owner's own Room: the marker, the work cards and the posts after it. `since` overrides the marker (ms). */
export function ownerAway(
  d: { store: NativeStore; view: Pick<RoomView, "read"> },
  projectId: string,
  override?: number,
): Away {
  const since = override ?? readSince(d.store, projectId);
  if (since === null) return { since: Date.now(), items: [] };
  const cards: AwayCardFact[] = [];
  const read = d.view.read(projectId, { since: d.store.roomMarker(projectId, "read") ?? 0, limit: 500 });
  for (const t of read.tasks) if (t.card) cards.push(cardFact(t.card, t.updatedAt));
  // The marker is a seq; the posts after the read time (a post at the same instant is the read one).
  const rows: RoomPostRow[] = read.rows.filter((r) => countsAsUnread(r) && r.at > since);
  return buildAway({
    since,
    cards,
    posts: rows.map((r) => ({ id: r.id, authorName: r.authorName, at: r.at })),
  });
}

/**
 * A Member's view of the Owner's Room: from the page Members are sent. A Task document with a `card` is read as the Owner's own
 * card is (the real Duck's name, the open question or approval with its request, the outcome). One with no card (an older Owner's
 * Mac) keeps the fallback: it shows only when it says so (`needsYou`); done and stopped Tasks land and fail as on the Owner's.
 * `since` is the Member's own read time (ms); `selfId` leaves out their own posts.
 */
export function memberAway(
  page: { posts: readonly RoomDoc[]; tasks: readonly RoomTaskDoc[] },
  since: number,
  selfId: string,
): Away {
  const cards: AwayCardFact[] = [];
  for (const t of page.tasks) {
    // A card (an Owner's Mac that publishes them) says what a Task's Duck is doing, exactly as on the Owner's own Room.
    if (t.card) {
      cards.push(cardFact(t.card, t.updatedAt));
      continue;
    }
    const failed = t.state === "dropped" || t.state === "blocked";
    const status: WorkCardStatus =
      t.state === "done"
        ? "done"
        : failed
          ? "failed"
          : t.needsYou
            ? "failed"
            : t.state === "working"
              ? "working"
              : "waiting";
    cards.push({
      id: t.id,
      title: t.title,
      status,
      duckName: "A Duck",
      postId: t.messageId,
      ...(t.needsYou ? { reason: t.needsYou.reason } : {}),
      ...(t.state === "dropped" ? { outcome: "Dropped" } : {}),
      ...(t.state === "blocked" ? { outcome: "Stopped before it finished" } : {}),
      changedAt: t.updatedAt,
    });
  }
  return buildAway({
    since,
    cards,
    posts: page.posts
      .filter((p) => p.kind === "message" && !p.deletedAt && !p.threadOf && p.author.id !== selfId)
      .map((p) => ({ id: p.id, authorName: p.author.name, at: p.at })),
  });
}
