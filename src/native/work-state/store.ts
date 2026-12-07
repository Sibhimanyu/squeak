// The in-memory WorkStorePort: the test adapter, and the contract the sqlite adapter (a later lane) must keep. Rows are
// stored as JSON, so a record that does not survive JSON fails here first.

import type { DuckRec, WorkRow, WorkStorePort } from "./types.js";

export interface MemoryWorkStore extends WorkStorePort {
  /** Test hook: make the next `commit` throw (a persistence failure). */
  failNextCommit(): void;
  /** Test hook: everything committed so far. */
  rows(): WorkRow[];
}

/** `ducks`: the chats the directory knows, each with its Pond and Duck id. */
export function memoryWorkStore(
  init: { ducks?: Record<string, { pond: string; duckId: string }> } = {},
): MemoryWorkStore {
  const rows = new Map<string, string>(); // `${pond}\n${kind}\n${id}` -> JSON
  const cursors = new Map<string, number>(); // session -> seq
  const sessionPond = new Map<string, { pond: string; duckId: string }>(Object.entries(init.ducks ?? {}));
  const taskPond = new Map<string, string>();
  const duckPond = new Map<string, string>();
  let fail = false;
  for (const [, v] of sessionPond) duckPond.set(v.duckId, v.pond);

  return {
    load(pond) {
      const out: WorkRow[] = [];
      for (const json of rows.values()) {
        const row = JSON.parse(json) as WorkRow;
        if (row.pond === pond) out.push(row);
      }
      const cs: Record<string, number> = {};
      for (const row of out) if (row.session && cursors.has(row.session)) cs[row.session] = cursors.get(row.session)!;
      for (const [session, v] of sessionPond)
        if (v.pond === pond && cursors.has(session)) cs[session] = cursors.get(session)!;
      return { rows: out, cursors: cs };
    },
    commit(changed, cs) {
      if (fail) {
        fail = false;
        throw new Error("commit failed");
      }
      for (const row of changed) {
        rows.set(`${row.pond}\n${row.kind}\n${row.id}`, JSON.stringify(row));
        if (row.kind === "task") taskPond.set(row.id, row.pond);
        else {
          const duck = row.data as DuckRec;
          duckPond.set(duck.id, row.pond);
          sessionPond.set(duck.sessionId, { pond: row.pond, duckId: duck.id });
        }
      }
      for (const [session, seq] of Object.entries(cs)) cursors.set(session, seq);
    },
    locate(ref) {
      if ("session" in ref) return sessionPond.get(ref.session);
      if ("task" in ref) {
        const pond = taskPond.get(ref.task);
        return pond ? { pond } : undefined;
      }
      const pond = duckPond.get(ref.duck);
      return pond ? { pond, duckId: ref.duck } : undefined;
    },
    failNextCommit() {
      fail = true;
    },
    rows() {
      return [...rows.values()].map((j) => JSON.parse(j) as WorkRow);
    },
  };
}
