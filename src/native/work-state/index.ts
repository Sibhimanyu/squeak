// WorkState: the one place that knows what state work is in. Three entry points (design section 3.1): `apply` is the only
// writer, `read` the only reader, `watch` the commit feed. ADMIT, the reducer and the moves are behind this seam.
// The lifecycle moves (TASK_MOVES, whoMay, newTask…) live in ./moves.ts and are re-exported by room-task-lifecycle.ts.

import {
  emptyPond,
  type Change,
  type DuckRec,
  type DuckView,
  type PondWork,
  type TaskRec,
  type TaskView,
  type WorkEffect,
  type WorkFact,
  type WorkRow,
  type WorkStorePort,
} from "./types.js";
import { reduce, registerDuck } from "./reduce.js";
import { duckView, mergeDuckViews, taskView } from "./views.js";

export type * from "./types.js";
export { memoryWorkStore, type MemoryWorkStore } from "./store.js";
export { needOfReply, needOfRequest } from "./needs.js";
export { wireStateOf } from "./views.js";

/** What other modules may know about work: reads and the change feed, never a write. */
export interface WorkReader {
  /** The Duck's state (the one working rule lives here), or null for an unknown Duck. */
  duck(duckId: string): DuckView | null;
  /** One Task's state, or null for an unknown Task. */
  task(taskId: string): TaskView | null;
  /** The Pond's Ducks, most recently changed first. */
  ducksOf(pondId: string): DuckView[];
  /** One call per Task and per Duck change, after commit. Returns the unsubscribe. */
  watch(fn: (c: Change) => void): () => void;
}

export interface WorkState extends WorkReader {
  /** The only writer. Synchronous, never throws; a replayed (session, seq) is a no-op. */
  apply(fact: WorkFact): { changes: Change[]; effects: WorkEffect[] };
  /** A snapshot; unknown ids give empty views. */
  read(q: { pond: string } | { task: string } | { duck: string }): { tasks: TaskView[]; ducks: DuckView[] };
}

export function createWorkState(deps: { store: WorkStorePort; clock?: never }): WorkState {
  const { store } = deps;
  const ponds = new Map<string, PondWork>();
  const listeners = new Set<(c: Change) => void>();

  const pondState = (pond: string): PondWork => {
    let state = ponds.get(pond);
    if (!state) {
      const { rows, cursors } = store.load(pond);
      state = { ...emptyPond(pond), cursors: { ...cursors } };
      for (const row of rows) {
        if (row.kind === "task") state.tasks[row.id] = row.data as TaskRec;
        else state.ducks[(row.data as DuckRec).sessionId] = row.data as DuckRec;
      }
      ponds.set(pond, state);
    }
    return state;
  };

  const pondOfTask = (task: string): string | undefined => {
    for (const [pond, state] of ponds) if (state.tasks[task]) return pond;
    return store.locate({ task })?.pond;
  };

  /** The Ponds a fact is about, and for a chat's fact the Duck the directory knows it as. */
  const target = (fact: WorkFact): { pond: string; session?: { id: string; duckId: string } }[] => {
    switch (fact.t) {
      case "task.made":
      case "task.imported":
        return [{ pond: fact.pond }];
      case "tick":
        return [...ponds.keys()].map((pond) => ({ pond }));
      case "routed":
      case "act":
      case "move":
      case "spec":
      case "pr":
      case "outcome": {
        const pond = pondOfTask(fact.task);
        return pond ? [{ pond }] : [];
      }
      default: {
        for (const [pond, state] of ponds) {
          const duck = state.ducks[fact.session];
          if (duck) {
            const real = duck.id === duck.sessionId ? store.locate({ session: fact.session })?.duckId : undefined;
            return [{ pond, session: { id: fact.session, duckId: real ?? duck.id } }];
          }
        }
        const loc = store.locate({ session: fact.session });
        return loc ? [{ pond: loc.pond, session: { id: fact.session, duckId: loc.duckId ?? fact.session } }] : [];
      }
    }
  };

  const rowsOf = (before: PondWork, after: PondWork): WorkRow[] => {
    const rows: WorkRow[] = [];
    for (const [id, rec] of Object.entries(after.tasks)) {
      if (rec === before.tasks[id]) continue;
      const session = rec.task.handedTo?.sessionId;
      rows.push({
        id,
        kind: "task",
        pond: after.pond,
        ...(session ? { session } : {}),
        version: rec.version,
        changedAt: rec.changedAt,
        data: rec,
      });
    }
    for (const [session, duck] of Object.entries(after.ducks)) {
      if (duck === before.ducks[session]) continue;
      rows.push({
        id: duck.id,
        kind: "duck",
        pond: after.pond,
        session,
        version: duck.version,
        changedAt: duck.changedAt,
        data: duck,
      });
    }
    return rows;
  };

  const apply: WorkState["apply"] = (fact) => {
    const changes: Change[] = [];
    const effects: WorkEffect[] = [];
    for (const t of target(fact)) {
      try {
        let before = pondState(t.pond);
        if (t.session) before = registerDuck(before, t.session.id, t.session.duckId);
        const r = reduce(before, fact);
        const cursors: Record<string, number> = {};
        for (const [k, v] of Object.entries(r.state.cursors)) if (before.cursors[k] !== v) cursors[k] = v;
        const rows = rowsOf(before, r.state);
        // 8: a persistence failure keeps nothing, cursor included, so the next replay applies it again
        if (rows.length > 0 || Object.keys(cursors).length > 0) store.commit(rows, cursors);
        ponds.set(t.pond, r.state);
        changes.push(...r.changes);
        effects.push(...r.effects);
      } catch {
        // rolled back: the cache still holds the state before this fact
      }
    }
    for (const c of changes) {
      for (const fn of [...listeners]) {
        try {
          fn(c);
        } catch {
          // a listener's failure is its own
        }
      }
    }
    return { changes, effects };
  };

  const byRecent = <T extends { changedAt: number; id: string }>(a: T, b: T): number =>
    b.changedAt - a.changedAt || (a.id < b.id ? -1 : 1);

  const tasksOfSession = (state: PondWork, session: string): TaskView[] =>
    Object.values(state.tasks)
      .filter((r) => r.task.handedTo?.sessionId === session)
      .map((r) => taskView(state, r))
      .sort(byRecent);

  /** Every chat record of a Duck (a Duck with two chats keeps both). */
  const duckById = (duckId: string): { state: PondWork; ducks: DuckRec[] } | null => {
    const pond =
      store.locate({ duck: duckId })?.pond ??
      [...ponds.keys()].find((p) => Object.values(ponds.get(p)!.ducks).some((d) => d.id === duckId));
    if (!pond) return null;
    const state = pondState(pond);
    const ducks = Object.values(state.ducks).filter((d) => d.id === duckId);
    return ducks.length > 0 ? { state, ducks } : null;
  };
  const mergedDuck = (found: { state: PondWork; ducks: DuckRec[] }): DuckView =>
    mergeDuckViews(found.ducks.map((d) => duckView(found.state, d)))!;

  return {
    apply,
    read(q) {
      if ("pond" in q) {
        const state = pondState(q.pond);
        return {
          tasks: Object.values(state.tasks)
            .map((r) => taskView(state, r))
            .sort(byRecent),
          ducks: Object.values(state.ducks)
            .map((d) => duckView(state, d))
            .sort(byRecent),
        };
      }
      if ("task" in q) {
        const pond = pondOfTask(q.task);
        const state = pond ? pondState(pond) : undefined;
        const rec = state?.tasks[q.task];
        if (!state || !rec) return { tasks: [], ducks: [] };
        const session = rec.task.handedTo?.sessionId;
        const duck = session ? state.ducks[session] : undefined;
        return { tasks: [taskView(state, rec)], ducks: duck ? [duckView(state, duck)] : [] };
      }
      const found = duckById(q.duck);
      if (!found) return { tasks: [], ducks: [] };
      const tasks = found.ducks.flatMap((d) => tasksOfSession(found.state, d.sessionId)).sort(byRecent);
      return { tasks, ducks: [mergedDuck(found)] };
    },
    task(taskId) {
      return this.read({ task: taskId }).tasks[0] ?? null;
    },
    duck(duckId) {
      const found = duckById(duckId);
      return found ? mergedDuck(found) : null;
    },
    ducksOf(pondId) {
      const state = pondState(pondId);
      const byId = new Map<string, DuckView[]>();
      for (const d of Object.values(state.ducks)) byId.set(d.id, [...(byId.get(d.id) ?? []), duckView(state, d)]);
      return [...byId.values()].map((v) => mergeDuckViews(v)!).sort(byRecent);
    },
    watch(fn) {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    },
  };
}
