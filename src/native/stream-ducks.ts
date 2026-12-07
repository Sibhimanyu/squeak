/**
 * The Ducks of a Stream with their state: what the Pond Streams wire's `duckList` is made of.
 *
 * Work state (working, needs you) comes from work-state's `WorkReader`, injected (live: late-bound in compose), so the one place that knows what
 * "working" means stays work-state. A Duck's identity (name, colour) and whether it is Closed come from its row.
 * `streamDuckWires` is the one mapping to the wire; `orderDucks` is the one order (open ones newest first, then Closed
 * ones newest first).
 */
import type { StreamDuckState, StreamDuckWire } from "../shared/shapes.js";
import type { DuckRow, NativeStore } from "./store.js";
import type { DuckView, WorkReader } from "./work-state/index.js";

/** A reader that knows no Duck: every Duck reads as open. The default until a live `WorkReader` is given. */
export const noWorkReader: WorkReader = {
  duck: () => null,
  task: () => null,
  ducksOf: () => [],
  watch: () => () => undefined,
};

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
