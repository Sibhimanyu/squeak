/**
 * The Ducks of a Stream with their state: what the Pond Streams wire's `duckList` is made of.
 *
 * Work state (working, needs you) comes from work-state's `WorkReader`, injected, so the one place that knows what
 * "working" means stays work-state. A Duck's identity (name, colour) and whether it is Closed come from its row.
 * `streamDuckWires` is the one mapping to the wire; `orderDucks` is the one order (open ones newest first, then Closed
 * ones newest first).
 */
import { classify } from "../shared/chat-status.js";
import type { StreamDuckState, StreamDuckWire } from "../shared/shapes.js";
import type { DuckRow, NativeStore } from "./store.js";

// MIRROR of work-state/index.ts: replace with import type once it is on master
export interface DuckView {
  id: string;
  pond: string;
  sessionId: string;
  working: boolean;
  now?: string;
  ducklings: unknown[];
  need?: unknown;
  taskId?: string;
  version: number;
  changedAt: number;
}

// MIRROR of work-state/index.ts: replace with import type once it is on master
export interface WorkReader {
  duck(duckId: string): DuckView | null;
  ducksOf(pondId: string): DuckView[];
  watch(fn: (...a: unknown[]) => void): () => void;
}

/** Open ones (working, needs_you, open) newest first, then Closed ones newest first; a tie keeps the id order. */
export function orderDucks(ducks: readonly StreamDuckWire[]): StreamDuckWire[] {
  const rank = (d: StreamDuckWire): number => (d.state === "closed" ? 1 : 0);
  return [...ducks].sort(
    (a, b) => rank(a) - rank(b) || (b.lastActiveAt ?? 0) - (a.lastActiveAt ?? 0) || a.id.localeCompare(b.id),
  );
}

export function openDuckCount(ducks: readonly StreamDuckWire[]): number {
  return ducks.filter((d) => d.state !== "closed").length;
}

/** "4m", "3h", "2d" (under a minute reads "just now"). */
export function agoWords(ms: number): string {
  if (ms < 60_000) return "just now";
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m`;
  if (ms < 86_400_000) return `${Math.floor(ms / 3_600_000)}h`;
  return `${Math.floor(ms / 86_400_000)}d`;
}

/**
 * One Duck on the wire. State: Closed (the row) wins; else `need` is needs_you, `working` is working, else open. No
 * rule of its own about what working is.
 */
export function streamDuckWire(
  row: DuckRow,
  view: Pick<DuckView, "working" | "need" | "now" | "taskId"> | null,
  at: { now: number; lastActiveAt: number | null },
): StreamDuckWire {
  const ago = at.lastActiveAt === null ? null : agoWords(Math.max(0, at.now - at.lastActiveAt));
  let state: StreamDuckState;
  let line: string;
  if (row.state === "closed") {
    state = "closed";
    line = ago === null ? "Closed" : ago === "just now" ? "Closed just now" : `Closed ${ago} ago`;
  } else if (view?.need) {
    state = "needs_you";
    line = "Needs you";
  } else if (view?.working) {
    state = "working";
    line = "Working";
  } else {
    state = "open";
    line = ago === null ? "Idle" : `Idle ${ago}`;
  }
  return {
    id: row.id,
    name: row.name ?? row.lastName ?? "Duck",
    colourSeed: row.colourSeed,
    state,
    statusLine: line,
    lastActiveAt: at.lastActiveAt,
    currentSessionId: row.currentSessionId,
    now: view?.now ?? null,
    taskId: view?.taskId ?? null,
  };
}

/** Every Duck of a Pond as a wire entry, by Duck id (the Stream picks its members from it). */
export function streamDuckWires(o: {
  store: NativeStore;
  work: WorkReader;
  pondId: string;
  now: number;
}): Map<string, StreamDuckWire> {
  const views = new Map(o.work.ducksOf(o.pondId).map((v) => [v.id, v] as const));
  const out = new Map<string, StreamDuckWire>();
  for (const row of o.store.listDucks(o.pondId)) {
    const session = row.currentSessionId ? o.store.getSession(row.currentSessionId) : null;
    const updated = session ? Date.parse(session.updatedAt) : Number.NaN;
    const view = views.get(row.id) ?? null;
    const lastActiveAt = Math.max(Number.isFinite(updated) ? updated : 0, view?.changedAt ?? 0) || null;
    out.set(row.id, streamDuckWire(row, view, { now: o.now, lastActiveAt }));
  }
  return out;
}

/**
 * TEMPORARY: delete when work-state is wired live (step B) and its `WorkReader` replaces this.
 * Today's roster as a `WorkReader`: a Duck is working or needs you by the existing chat-status `classify` of its chat.
 * There is no rule of its own here, only that mapping.
 */
export function storeWorkReader(o: { store: NativeStore; now?: () => number }): WorkReader {
  const now = o.now ?? Date.now;
  const view = (d: DuckRow): DuckView => {
    const session = d.currentSessionId ? o.store.getSession(d.currentSessionId) : null;
    const c = session
      ? classify(
          { status: session.status, errorSeenAt: session.errorSeenAt, updatedAt: session.updatedAt },
          { nowMs: now() },
        )
      : null;
    const need = c?.needsYou ? { kind: c.needsYou.reason } : undefined;
    return {
      id: d.id,
      pond: d.projectId,
      sessionId: d.currentSessionId ?? "",
      working: c?.activity === "working",
      ducklings: [],
      ...(need ? { need } : {}),
      version: 0,
      changedAt: session ? Date.parse(session.updatedAt) || 0 : 0,
    };
  };
  return {
    duck: (id) => {
      const row = o.store.duckRow(id);
      return row ? view(row) : null;
    },
    ducksOf: (pondId) => o.store.listDucks(pondId).map(view),
    watch: () => () => undefined, // the store has no change feed: the snapshot's TTL moves a read
  };
}
