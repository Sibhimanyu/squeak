// One Duck's thread as the Mac draws it: the route and the Cliq mirror both read it from here, so neither derives it again
// (ADR 0017: a mirror consumes the same projection). The input is gathered here; `duck-thread.ts` decides what is in it.
import { duckThread, personItemNonces, type DuckThreadItem, type ThreadPost, type ThreadQuote } from "./duck-thread.js";
import type { SessionHost } from "./host.js";
import { pondOf } from "./pond-of.js";
import type { Room } from "./room.js";
import type { NativeStore, RoomPostRow } from "./store.js";

export const duckThreadQuoteScope = (sessionId: string): string => `duck-thread-quote:${sessionId}`;
/** The most of the Duck's chat a thread reads: its newest turns. */
export const DUCK_THREAD_TURNS = 30;

export interface DuckThreadViewDeps {
  store: NativeStore;
  room: Room;
  host: Pick<SessionHost, "timelinePage">;
}

export interface DuckThreadView {
  sessionId: string;
  duckId: string;
  duckName: string;
  colourSeed: string | null;
  chatStatus: ReturnType<Room["threadOf"]>["chatStatus"];
  items: DuckThreadItem[];
  /** The nonce a person's item was sent with, by item id (not part of the items the Mac draws). */
  nonces: ReadonlyMap<string, string>;
  latestSeq: number;
  /** The Room post the newest thread turn was opened on (its origin's `postId`): what the thread hangs from. Null: none. */
  threadPostId: string | null;
}

/** The Duck's chat when it belongs to this Pond; null for a project or chat that is not. */
export function duckSessionIn(store: NativeStore, projectId: string, sessionId: string) {
  const project = store.getProject(projectId);
  const s = store.getSession(sessionId);
  if (!project || !s) return null;
  const pondId = store.duckBySession(sessionId)?.projectId ?? pondOf(store, s, { lenient: true })?.id;
  return pondId === projectId ? s : null;
}

export function readDuckThread(d: DuckThreadViewDeps, projectId: string, sessionId: string): DuckThreadView | null {
  const { store, room, host } = d;
  const s = duckSessionIn(store, projectId, sessionId);
  if (!s) return null;
  const page = host.timelinePage(sessionId, { turns: DUCK_THREAD_TURNS });
  const thread = room.threadOf(s);
  const duck = store.duckBySession(sessionId);
  const duckId = duck?.id ?? sessionId;

  const asPost = (r: RoomPostRow): ThreadPost => ({
    id: r.id,
    at: r.at,
    authorKind: r.authorKind === "agent" ? "duck" : r.authorKind,
    authorName: room.senderName(r),
    authorId: r.authorId ?? null,
    text: r.text,
    ...(r.deletedAt !== null ? { deleted: true } : {}),
  });
  const posts = new Map<string, ThreadPost>();
  const quotes = new Map<string, ThreadQuote>();
  const want = (postId: string | undefined): void => {
    if (!postId || posts.has(postId)) return;
    const row = store.roomPostById(postId);
    if (row && row.projectId === projectId) posts.set(postId, asPost(row));
  };
  const nonce = (v: unknown): void => {
    if (typeof v !== "string" || quotes.has(v)) return;
    const raw = store.idempotencyGet(duckThreadQuoteScope(sessionId), v);
    if (raw) quotes.set(v, JSON.parse(raw) as ThreadQuote);
  };
  let threadPostId: string | null = null;
  for (const e of page.events) {
    if (e.type === "turn.started") {
      if (e.origin?.kind === "thread" && e.origin.postId) threadPostId = e.origin.postId;
      want(e.fromRoom?.postId);
      nonce(e.clientNonce);
    } else if (e.type === "step.added" && e.kind === "steer") {
      const detail = e.detail as { fromRoom?: { postId?: string }; clientNonce?: unknown } | undefined;
      want(detail?.fromRoom?.postId);
      nonce(detail?.clientNonce);
    }
  }
  const addressed = store
    .roomPostsTo(sessionId)
    .filter((r) => r.projectId === projectId)
    .map(asPost);

  const items = duckThread({
    events: page.events,
    requests: store.recentRequests(sessionId),
    posts,
    addressed,
    quotes,
    ownerName: room.ownerName(),
    duckName: thread.name,
  });
  return {
    sessionId,
    duckId,
    duckName: thread.name,
    colourSeed: duck?.colourSeed ?? null,
    chatStatus: thread.chatStatus,
    items,
    nonces: personItemNonces(page.events),
    latestSeq: page.lastSeq,
    threadPostId,
  };
}
