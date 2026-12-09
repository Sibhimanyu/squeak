// RoomView: what is in a Pond's Room, answered once. The page, the moments, "while you were away", the live push and the
// Member publish all ask this module, so they cannot drift. It owns:
//   - the feed rule: absorbed posts (a settled work card replaced them) and Squeak's own lines are in no result, for anyone;
//   - the reader's cuts, applied only to the Owner's page: "took it" lines, a Duck's thread updates, repeated "finished" lines;
//   - the settled-card window: the Owner's page covers the cards that began inside its posts' window, every other caller
//     gets the whole Room (no age cut on a settled card, only the `SETTLED_CARDS_MAX` cap);
//   - the page window maths (`since`/`before` seqs into the ms the cards cover) and the `hasOlder` probe.
// Callers wanting wire posts still call `room.toPosts(projectId, read.rows)`; this module never builds wire shapes.
import { flag } from "../squeak/flags.js";
import { isPondLine, isSqueakLine, type Room } from "./room.js";
import type { RoomTaskItem } from "./room-task-types.js";
import type { RoomTasks } from "./room-tasks.js";
import type { NativeStore, RoomPostRow } from "./store.js";
import type { TurnBase } from "./room-turns.js";

/** The page's window, as the route parses it: seqs, forwards (`since`), backwards (`before`), or the newest. */
export interface RoomPageWindow {
  since?: number;
  before?: number;
  limit?: number;
}

export interface RoomReadOptions {
  /** The Owner's page: only the readable feed, in this window. Without it, the Room's whole record. */
  page?: RoomPageWindow;
  /** Record reads only: the posts after this seq (default 0) and at most `limit` of them (default all). */
  since?: number;
  limit?: number;
  /**
   * Record reads only: keep the posts a card absorbed. For a reader that looks for questions to a person, which are
   * announced whatever became of their post (ADR-0011); never for a reader that shows messages.
   */
  includeAbsorbed?: boolean;
}

export interface RoomRead {
  /** Oldest first. Absorbed posts and Squeak's lines never appear; the page also drops the reader-only hides. */
  rows: RoomPostRow[];
  /** Oldest first, each with its `card`. Live Tasks always; settled ones at any age unless a page window excludes them. */
  tasks: RoomTaskItem[];
  latestSeq: number;
  /** The ms the settled cards cover: `{ from: 0, to: Infinity }` when not paged. */
  window: { from: number; to: number };
  /** Paged reads only: a post older than the page's first exists. */
  hasOlder: boolean;
}

/** What the feed rule needs of the Room: the store and a Duck's turns. */
export interface FeedRuleDeps {
  store: NativeStore;
  turnsOf(sessionId: string): readonly TurnBase[];
}

/** The Room's record: every row but the ones a card replaced and Squeak's own lines. */
export function recordRows(store: NativeStore, rows: RoomPostRow[]): RoomPostRow[] {
  const absorbed = store.absorbedPostIds(rows.map((r) => r.id));
  return rows.filter((r) => !absorbed.has(r.id) && !isSqueakLine(r));
}

/**
 * The rows the Room feed serves a reader: only what a person would read. People's messages, Duck messages, asks, plan cards
 * and hand-offs (Duck to Duck included) stay; "took it" (`working`), Squeak's own lines (a Stream joined) and
 * repeated "finished" lines go. An old `done` row is served only when it is its turn's last one, once per Task turn,
 * and only for a turn sent from the Room. Everything stays in storage for the code that reads it.
 */
export function readerRows(d: FeedRuleDeps, rows: RoomPostRow[]): RoomPostRow[] {
  const turnAt = (sessionId: string, at: number) => {
    let found: TurnBase | undefined;
    for (const t of d.turnsOf(sessionId)) if (t.startedAt <= at) found = t;
    return found;
  };
  // A line a settled work card replaced (the Duck-update migration) is that card now, not a row.
  const absorbed = d.store.absorbedPostIds(rows.map((r) => r.id));
  return rows.filter((r) => {
    if (absorbed.has(r.id)) return false;
    if (isSqueakLine(r) || (r.authorKind === "squeak" && !isPondLine(r))) return false;
    if (r.kind === "working") return false;
    // 19.2: a Duck's update in a Task's thread is not a main-Room line (the card shows its latest state).
    if (r.threadOf && r.authorKind === "agent" && flag("roomPostThreads")) return false;
    if (r.kind !== "done") return true;
    if (r.authorKind !== "agent" || !r.sessionId) return false;
    const turn = turnAt(r.sessionId, r.at);
    if (!turn?.room) return false;
    // The turn owns every done line until the chat's next turn begins (a Duck may post just after its turn ended).
    const next = d.turnsOf(r.sessionId).find((t) => t.startedAt > turn.startedAt)?.startedAt ?? Infinity;
    const last = d.store
      .duckRoomPosts(r.sessionId, turn.startedAt, next - 1)
      .filter((p) => p.kind === "done")
      .at(-1);
    return last?.id === r.id;
  });
}

/**
 * `RoomView.shows` without a view: does the live stream send this post? One rule for the Mac's push and for a mirror, which
 * only has the feed rule's inputs. Exported so no second copy of it exists.
 */
export function feedShows(rule: FeedRuleDeps, row: RoomPostRow): boolean {
  if (isSqueakLine(row) || rule.store.absorbedPostIds([row.id]).has(row.id)) return false;
  return readerRows(rule, [row]).length > 0 || (!!row.threadOf && flag("roomPostThreads"));
}

export class RoomView {
  constructor(private readonly o: { store: NativeStore; room: Room; tasks: RoomTasks }) {}

  private get rule(): FeedRuleDeps {
    return { store: this.o.store, turnsOf: (id) => this.o.room.turnsOf(id) };
  }

  /**
   * The Room. By default the whole record (moments, away and the Member publish read this); with `opts.page` the Owner's
   * page. An unknown project reads empty.
   */
  read(projectId: string, opts: RoomReadOptions = {}): RoomRead {
    const { store, tasks } = this.o;
    const latestSeq = store.latestRoomSeq(projectId);
    if (!opts.page) {
      const stored = store.roomPosts(projectId, { since: opts.since ?? 0, limit: opts.limit ?? 1_000_000 });
      const rows = opts.includeAbsorbed ? stored.filter((r) => !isSqueakLine(r)) : recordRows(store, stored);
      const window = { from: 0, to: Infinity };
      return { rows, tasks: tasks.list(projectId, window), latestSeq, window, hasOlder: false };
    }
    const { since, before } = opts.page;
    const limit = Math.min(200, Math.max(1, opts.page.limit ?? 100));
    const stored = store.roomPosts(projectId, {
      ...(since !== undefined ? { since } : {}),
      ...(before !== undefined ? { before } : {}),
      limit,
    });
    const rows = readerRows(this.rule, stored);
    // Settled cards follow the posts' window (by seq, like the posts): this page covers from its oldest post (or the very
    // start when nothing older exists) up to the page after it (`before`'s post), or on to now.
    const first = rows[0];
    const hasOlder = first
      ? store.roomPosts(projectId, { before: first.seq, limit: 1 }).length > 0
      : since === undefined;
    const from = since !== undefined ? (store.roomPostAtSeq(projectId, since) ?? 0) : first && hasOlder ? first.at : 0;
    const to = before !== undefined ? (store.roomPostAtSeq(projectId, before) ?? Infinity) : Infinity;
    const window = { from, to };
    return { rows, tasks: tasks.list(projectId, window), latestSeq, window, hasOlder };
  }

  /**
   * Does the live stream send this post as it arrives? The page's feed rule for one row, so push and page cannot drift,
   * plus the one thing the push adds: a post in a thread also goes out (the Mac keeps threads out of the main feed).
   */
  shows(row: RoomPostRow): boolean {
    return feedShows(this.rule, row);
  }
}
