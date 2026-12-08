// Attention (work-state design 4): what the person has seen, and what needs them, per scope. Three entry points:
// `apply` is the only writer (an arrival, a screen report, a closed connection), `read` the only reader, `watch` the
// change feed. Nothing else counts unread, fixes a divider or picks a Pond row's mark; the Mac draws the views.
//
// Scopes: `pond:<id>` (a Pond's Room feed, seqs are the Pond feed's), `thread:<duckId>` and `chat:<sessionId>` (seqs are
// the Duck's chat timeline). A scope's marker (readUpTo, notifiedUpTo) is stored in `attention_marker`; everything else
// (arrivals since the marker, what is on screen, dividers) is derived, so a restart rebuilds it from `history`.

import { isSqueakLine, mentions } from "./room.js";
import type { NativeStore, RoomPostRow } from "./store.js";
import type { Change, DuckView, TaskView, WorkReader, WorkState } from "./work-state/index.js";

export type Scope = `pond:${string}` | `thread:${string}` | `chat:${string}`;

export interface AttentionView {
  readUpTo: number;
  latestSeq: number;
  unread: number;
  mentions: number;
  /** Real Needs (a question or an approval waiting for the person); clears when the Need clears. */
  needsYou: number;
  /** The seq the "New" divider sits after: fixed when the scope came on screen with arrivals unread; null otherwise. */
  divider: number | null;
  mark: "waiting" | "unread" | "working" | "error" | null;
}

export interface Arrival {
  scope: Scope;
  seq: number;
  /** Counts toward `unread` (a message from someone else). */
  counts: boolean;
  /** @mentions the person. */
  mentionsOwner: boolean;
  /** What the mention notice shows (additive to the design's event). */
  mention?: { id: string; author: string; text: string };
}

export type AttentionEvent =
  | ({ t: "arrived" } & Arrival)
  | { t: "screen"; conn: string; shown: { scope: Scope; through: number; atBottom: boolean }[] }
  /** The connection's stream closed: nothing it showed is on screen. */
  | { t: "closed"; conn: string };

/** What Attention reads of WorkState: the Duck views, the change feed and (for a Pond's error mark) its Tasks. */
export type AttentionWork = WorkReader & Pick<WorkState, "read">;

export interface Attention {
  apply(e: AttentionEvent): void;
  read(scopes: Scope[]): Record<Scope, AttentionView>;
  watch(fn: (scope: Scope, v: AttentionView) => void): () => void;
  /** The Room header's counts for a Pond: its Ducks working, and its real Needs. */
  header(pond: string): { working: number; needsYou: number };
  /** The two stored markers of a scope (null when never set). */
  marker(scope: Scope): { readUpTo: number | null; notifiedUpTo: number | null };
  /** The newest unread, un-notified @mention of the person in a scope, for the Mac to notify once; null when none. */
  pendingMention(scope: Scope): PendingMention | null;
  /** `notified`: the mention notice for `seq` was shown (forward only). Answers the marker now held. */
  notified(scope: Scope, seq: number): number;
  /**
   * Mark as unread: moves the scope's readUpTo to just before its newest counted item, so the daemon stays the only holder
   * of read state. Answers the view now; unchanged when the scope holds nothing that counts or already has unread.
   */
  markUnread(scope: Scope): AttentionView;
  /** A connection that holds a stream: `release` clears what it showed once its last stream closes. */
  connect(conn: string): () => void;
  dispose(): void;
}

export interface PendingMention {
  seq: number;
  id: string;
  author: string;
  text: string;
}

export interface MarkerPort {
  get(scope: Scope): { readUpTo: number | null; notifiedUpTo: number | null } | null;
  /** Forward only; answers the value now held. */
  advance(scope: Scope, kind: "read" | "notified", seq: number): number;
  /** Moves `read` back to `seq` (mark as unread); the only backward move. */
  rewind(scope: Scope, seq: number): void;
}

export interface AttentionDeps {
  markers: MarkerPort;
  work: AttentionWork;
  /** The newest seq a scope holds (0 when empty): seeds a first-ever scope and `latestSeq` after a restart. */
  latest(scope: Scope): number;
  /** The scope's arrivals after `after` that count or mention the person (a restart rebuilds unread from these). */
  history(scope: Scope, after: number): Arrival[];
  /** The Duck a chat belongs to, for a chat scope's mark. */
  duckOfChat?(sessionId: string): string | null;
  now?: () => number;
}

/** A message in the main feed from someone other than the owner: a person's or a Duck's own words. */
export function countsAsUnread(r: RoomPostRow): boolean {
  if (r.level !== "room" || r.deletedAt !== null || r.threadOf !== null || isSqueakLine(r)) return false;
  if (r.authorKind === "person") return r.authorId !== "owner";
  return r.authorKind === "agent" && r.kind === "message";
}

export function mentionsOwner(r: RoomPostRow, name: string): boolean {
  if (r.level !== "room" || r.deletedAt !== null || r.authorKind === "squeak") return false;
  if (r.authorKind === "person" && r.authorId === "owner") return false;
  return mentions(r.text, name);
}

/** A Room post as an arrival in its Pond's scope (today's counting and mention rules). */
export function arrivalOfPost(r: RoomPostRow, ownerName: string): Arrival {
  const mine = mentionsOwner(r, ownerName);
  return {
    scope: `pond:${r.projectId}`,
    seq: r.seq,
    counts: countsAsUnread(r),
    mentionsOwner: mine,
    ...(mine ? { mention: { id: r.id, author: r.authorName, text: r.text.slice(0, 200) } } : {}),
  };
}

/** A Need that waits on a person: a question or an approval. The 3-failures rule has no request behind it. */
const realNeed = (d: DuckView): boolean => d.need !== undefined && d.need.kind !== "failures";

interface ScopeState {
  /** Arrivals that count or mention, by seq. Pruned at the marker. */
  log: Map<number, Arrival>;
  latest: number;
  divider: number | null;
}

export function createAttention(deps: AttentionDeps): Attention {
  const now = deps.now ?? Date.now;
  const bootAt = now();
  const states = new Map<Scope, ScopeState>();
  const shown = new Map<string, Map<Scope, { through: number; atBottom: boolean }>>();
  const open = new Map<string, number>();
  const listeners = new Set<(scope: Scope, v: AttentionView) => void>();
  const lastSent = new Map<Scope, string>();
  /** When a Pond was last on screen at the bottom: an error before it has been seen. Starts at boot (no flood). */
  const seenAt = new Map<Scope, number>();
  /** The failed Tasks (id -> version) a Pond showed when it was last seen: a version that differs is a new failure, even in the same millisecond. */
  const seenFailed = new Map<Scope, Map<string, number>>();

  const onScreen = (scope: Scope): boolean => {
    for (const m of shown.values()) if (m.has(scope)) return true;
    return false;
  };
  const atBottom = (scope: Scope): boolean => {
    for (const m of shown.values()) if (m.get(scope)?.atBottom) return true;
    return false;
  };

  const markerOf = (scope: Scope) => deps.markers.get(scope) ?? { readUpTo: null, notifiedUpTo: null };
  const readOf = (scope: Scope): number => markerOf(scope).readUpTo ?? 0;
  const notifyFrom = (scope: Scope): number => {
    const m = markerOf(scope);
    return Math.max(m.readUpTo ?? 0, m.notifiedUpTo ?? 0);
  };

  /** First touch of a scope since boot: a first-ever scope starts read (no flood), unread is rebuilt from history. */
  function ensure(scope: Scope, firstArrival?: number): ScopeState {
    let st = states.get(scope);
    if (st) return st;
    const latest = deps.latest(scope);
    const m = deps.markers.get(scope);
    if (m === null || m.readUpTo === null) {
      // Not past an arrival that is being applied now: the scope was empty of it a moment ago.
      const seed = firstArrival === undefined ? latest : Math.min(latest, firstArrival - 1);
      deps.markers.advance(scope, "read", Math.max(seed, 0));
    }
    const from = Math.min(readOf(scope), notifyFrom(scope));
    st = { log: new Map(), latest, divider: null };
    for (const a of deps.history(scope, from)) st.log.set(a.seq, a);
    for (const a of st.log.values()) st.latest = Math.max(st.latest, a.seq);
    states.set(scope, st);
    return st;
  }

  const duckOf = (scope: Scope): DuckView | null => {
    if (scope.startsWith("thread:")) return deps.work.duck(scope.slice("thread:".length));
    if (scope.startsWith("chat:")) {
      const id = deps.duckOfChat?.(scope.slice("chat:".length));
      return id ? deps.work.duck(id) : null;
    }
    return null;
  };

  const pondWork = (pond: string): { working: number; needsYou: number; failed: TaskView[] } => {
    const r = deps.work.read({ pond });
    return {
      working: r.ducks.filter((d) => d.working).length,
      needsYou: r.ducks.filter(realNeed).length,
      failed: r.tasks.filter((t) => t.status.k === "failed"),
    };
  };

  function view(scope: Scope): AttentionView {
    const st = ensure(scope);
    const read = readOf(scope);
    let unread = 0;
    let mentioned = 0;
    for (const a of st.log.values()) {
      if (a.seq <= read) continue;
      if (a.counts) unread += 1;
      if (a.mentionsOwner) mentioned += 1;
    }
    const own = scope.startsWith("pond:") ? null : duckOf(scope);
    const w = own === null && scope.startsWith("pond:") ? pondWork(scope.slice("pond:".length)) : null;
    const needsYou = w ? w.needsYou : own && realNeed(own) ? 1 : 0;
    const working = w ? w.working > 0 : (own?.working ?? false);
    const quiet = seenAt.get(scope) ?? bootAt;
    const seenV = seenFailed.get(scope);
    const error = w
      ? w.failed.some((t) => (seenV ? t.changedAt >= quiet && seenV.get(t.id) !== t.version : t.changedAt > quiet))
      : false;
    const mark = needsYou > 0 ? "waiting" : unread > 0 ? "unread" : working ? "working" : error ? "error" : null;
    return {
      readUpTo: read,
      latestSeq: st.latest,
      unread,
      mentions: mentioned,
      needsYou,
      divider: onScreen(scope) ? st.divider : null,
      mark,
    };
  }

  const prune = (scope: Scope, st: ScopeState): void => {
    const keep = Math.min(readOf(scope), notifyFrom(scope));
    for (const seq of st.log.keys()) if (seq <= keep) st.log.delete(seq);
  };

  function emit(scopes: Iterable<Scope>): void {
    for (const scope of new Set(scopes)) {
      if (!states.has(scope)) continue;
      const v = view(scope);
      const json = JSON.stringify(v);
      if (lastSent.get(scope) === json) continue;
      lastSent.set(scope, json);
      for (const fn of [...listeners]) {
        try {
          fn(scope, v);
        } catch {
          // a listener's failure is its own
        }
      }
    }
  }

  const advanceRead = (scope: Scope, st: ScopeState, through: number): void => {
    const to = Math.min(through, st.latest);
    if (to > readOf(scope)) deps.markers.advance(scope, "read", to);
    prune(scope, st);
  };

  function arrived(a: Arrival): void {
    const st = ensure(a.scope, a.seq);
    if (st.log.has(a.seq)) return; // idempotent per seq
    st.latest = Math.max(st.latest, a.seq);
    if (a.counts || a.mentionsOwner) st.log.set(a.seq, a);
    // On screen at the bottom: read on arrival, no badge, no divider.
    if (atBottom(a.scope)) advanceRead(a.scope, st, a.seq);
    emit([a.scope]);
  }

  function screen(conn: string, report: { scope: Scope; through: number; atBottom: boolean }[]): void {
    const before = new Set<Scope>();
    for (const m of shown.values()) for (const s of m.keys()) before.add(s);
    const next = new Map<Scope, { through: number; atBottom: boolean }>();
    for (const r of report) next.set(r.scope, { through: r.through, atBottom: r.atBottom });
    if (next.size === 0) shown.delete(conn);
    else shown.set(conn, next);
    const after = new Set<Scope>();
    for (const m of shown.values()) for (const s of m.keys()) after.add(s);
    const touched = new Set<Scope>([...before, ...after]);
    // The divider: fixed as the scope goes from not shown to shown (before the bottom report moves readUpTo), dropped on leave.
    for (const scope of after) {
      const st = ensure(scope);
      if (!before.has(scope)) st.divider = st.latest > readOf(scope) ? readOf(scope) : null;
    }
    for (const scope of before) if (!after.has(scope)) states.get(scope)!.divider = null;
    for (const r of report) {
      const st = ensure(r.scope);
      if (atBottom(r.scope)) {
        advanceRead(r.scope, st, r.through);
        seenAt.set(r.scope, now());
        if (r.scope.startsWith("pond:"))
          seenFailed.set(
            r.scope,
            new Map(pondWork(r.scope.slice("pond:".length)).failed.map((t) => [t.id, t.version])),
          );
      }
    }
    emit(touched);
  }

  const unwatchWork = deps.work.watch((c: Change) => {
    const scopes: Scope[] = [`pond:${c.pond}`];
    if (c.kind === "duck") scopes.push(`thread:${c.id}`);
    // Every Pond and Duck reports its change, not only the scopes a screen or an arrival has touched (the Mac's always-on
    // stream keeps every sidebar mark current).
    for (const scope of scopes) ensure(scope);
    for (const scope of states.keys()) {
      if (!scope.startsWith("chat:")) continue;
      const duck = deps.duckOfChat?.(scope.slice("chat:".length));
      if (c.kind === "duck" && duck === c.id) scopes.push(scope);
    }
    emit(scopes);
  });

  const api: Attention = {
    apply(e) {
      try {
        if (e.t === "arrived") arrived(e);
        else if (e.t === "screen") screen(e.conn, e.shown);
        else screen(e.conn, []);
      } catch {
        // attention never throws into a feed
      }
    },
    read(scopes) {
      const out = {} as Record<Scope, AttentionView>;
      for (const scope of scopes) out[scope] = view(scope);
      return out;
    },
    watch(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    header(pond) {
      const w = pondWork(pond);
      return { working: w.working, needsYou: w.needsYou };
    },
    marker(scope) {
      ensure(scope);
      return markerOf(scope);
    },
    pendingMention(scope) {
      const st = ensure(scope);
      const from = notifyFrom(scope);
      let best: Arrival | null = null;
      for (const a of st.log.values())
        if (a.mentionsOwner && a.mention && a.seq > from && (!best || a.seq > best.seq)) best = a;
      return best?.mention ? { seq: best.seq, ...best.mention } : null;
    },
    notified(scope, seq) {
      const st = ensure(scope);
      const held = deps.markers.advance(scope, "notified", Math.min(seq, st.latest));
      prune(scope, st);
      return held;
    },
    markUnread(scope) {
      const st = ensure(scope);
      if (view(scope).unread === 0) {
        let newest = 0;
        for (const w of [50, 500]) {
          for (const a of deps.history(scope, Math.max(0, st.latest - w)))
            if (a.counts) newest = Math.max(newest, a.seq);
          if (newest > 0) break;
        }
        if (newest > 0 && newest <= readOf(scope)) {
          deps.markers.rewind(scope, newest - 1);
          for (const a of deps.history(scope, newest - 1)) st.log.set(a.seq, a);
        }
      }
      emit([scope]);
      return view(scope);
    },
    connect(conn) {
      open.set(conn, (open.get(conn) ?? 0) + 1);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const n = (open.get(conn) ?? 1) - 1;
        if (n > 0) open.set(conn, n);
        else {
          open.delete(conn);
          api.apply({ t: "closed", conn });
        }
      };
    },
    dispose() {
      unwatchWork();
      listeners.clear();
    },
  };
  return api;
}

/** The production marker port: `attention_marker` in native.db. */
export function sqliteMarkers(store: NativeStore): MarkerPort {
  return {
    get: (scope) => store.attentionMarker(scope),
    advance: (scope, kind, seq) => store.advanceAttentionMarker(scope, kind, seq),
    rewind: (scope, seq) => store.rewindAttentionMarker(scope, seq),
  };
}
