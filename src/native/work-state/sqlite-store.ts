// The production WorkStorePort: WorkState's rows and per-chat cursors in native.db (`work_state`, `work_cursor`), written
// in one transaction per commit, and `locate` answered from the pond/duck directory (the same rows every other module
// reads: `duckBySession`, `duckRow`, `roomTaskRow`, `pondOf`). WorkState never sees SQL; this file never sees a fact.

import type Database from "better-sqlite3";

import { pondOf } from "../pond-of.js";
import type { NativeStore } from "../store.js";
import type { DuckRec, WorkRow, WorkStorePort } from "./types.js";

type Db = InstanceType<typeof Database>;
type Row = Record<string, unknown>;

/** A Duck's row id in `work_state`: one per chat (a Duck with two chats keeps both), so the table's PK never collides. */
const duckRowId = (session: string): string => `duck:${session}`;

export interface CursorWrite {
  session: string;
  seq: number;
  /** The chat's Pond, kept with the cursor so a Pond's cursors load without its rows. */
  pond?: string | undefined;
}

/**
 * The two tables, over one connection (`NativeStore.workTables()` hands this out, as it does `timelineLog()`). Every
 * write is a transaction; a throw inside rolls all of it back.
 */
export class WorkTables {
  constructor(private readonly db: Db) {}

  /** One Pond's rows, oldest change first. */
  rows(pond: string): WorkRow[] {
    return (this.db.prepare("SELECT * FROM work_state WHERE pond_id=? ORDER BY changed_at, id").all(pond) as Row[]).map(
      (r) => ({
        // a Duck's real id lives in its record; the table's id is `duck:<session>`
        id: r.kind === "duck" ? (JSON.parse(r.data as string) as DuckRec).id : (r.id as string),
        kind: r.kind as "task" | "duck",
        pond: r.pond_id as string,
        ...(r.session_id ? { session: r.session_id as string } : {}),
        version: r.version as number,
        changedAt: r.changed_at as number,
        data: JSON.parse(r.data as string) as WorkRow["data"],
      }),
    );
  }

  /** The cursors of the chats of one Pond. */
  cursorsOf(pond: string): Record<string, number> {
    const out: Record<string, number> = {};
    for (const r of this.db
      .prepare("SELECT session_id, seq FROM work_cursor WHERE json_extract(data, '$.pond')=?")
      .all(pond) as Row[])
      out[r.session_id as string] = r.seq as number;
    return out;
  }

  cursor(session: string): number | undefined {
    const r = this.db.prepare("SELECT seq FROM work_cursor WHERE session_id=?").get(session) as Row | undefined;
    return r ? (r.seq as number) : undefined;
  }

  /** Every chat that has a cursor, with its seq. */
  allCursors(): CursorWrite[] {
    return (this.db.prepare("SELECT session_id, seq, data FROM work_cursor").all() as Row[]).map((r) => {
      const pond = r.data ? (JSON.parse(r.data as string) as { pond?: string | null }).pond : undefined;
      return { session: r.session_id as string, seq: r.seq as number, ...(pond ? { pond } : {}) };
    });
  }

  /** Every Pond that has a stored row. */
  ponds(): string[] {
    return (this.db.prepare("SELECT DISTINCT pond_id FROM work_state").all() as Row[]).map((r) => r.pond_id as string);
  }

  /** The Pond a stored Task or Duck row is in. */
  pondOfRow(kind: "task" | "duck", id: string): string | undefined {
    const r =
      kind === "task"
        ? (this.db.prepare("SELECT pond_id FROM work_state WHERE id=? AND kind='task'").get(id) as Row | undefined)
        : (this.db
            .prepare("SELECT pond_id FROM work_state WHERE kind='duck' AND json_extract(data, '$.id')=? LIMIT 1")
            .get(id) as Row | undefined);
    return r ? (r.pond_id as string) : undefined;
  }

  /** One transaction: upsert the rows and the cursors. Throws (and keeps nothing) when any of it fails. */
  commit(rows: WorkRow[], cursors: CursorWrite[]): void {
    const upsert = this.db.prepare(
      `INSERT INTO work_state (id, kind, pond_id, session_id, data, version, changed_at) VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET kind=excluded.kind, pond_id=excluded.pond_id, session_id=excluded.session_id,
         data=excluded.data, version=excluded.version, changed_at=excluded.changed_at`,
    );
    const cursor = this.db.prepare(
      "INSERT INTO work_cursor (session_id, seq, data) VALUES (?,?,?) ON CONFLICT(session_id) DO UPDATE SET seq=excluded.seq, data=excluded.data",
    );
    this.db.transaction(() => {
      for (const row of rows) {
        const id = row.kind === "duck" ? duckRowId(row.session ?? (row.data as DuckRec).sessionId) : row.id;
        upsert.run(id, row.kind, row.pond, row.session ?? null, JSON.stringify(row.data), row.version, row.changedAt);
      }
      for (const c of cursors) cursor.run(c.session, c.seq, JSON.stringify({ pond: c.pond ?? null }));
    })();
  }

  /** For the back-fill: run `fn` and everything it wrote as one transaction. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }
}

/** The adapter WorkState takes in production. */
export function sqliteWorkStore(store: NativeStore): WorkStorePort & { tables: WorkTables } {
  const tables = store.workTables();
  const pondOfSession = (session: string): { pond: string; duckId?: string } | undefined => {
    const duck = store.duckBySession(session);
    if (duck) return { pond: duck.projectId, duckId: duck.id };
    const s = store.getSession(session);
    const pond = s ? pondOf(store, s, { lenient: true }) : null;
    return pond ? { pond: pond.id } : undefined;
  };
  return {
    tables,
    load(pond) {
      return { rows: tables.rows(pond), cursors: tables.cursorsOf(pond) };
    },
    commit(rows, cursors) {
      const list = Object.entries(cursors).map(([session, seq]) => ({
        session,
        seq,
        pond: rows.find((r) => r.session === session)?.pond ?? pondOfSession(session)?.pond,
      }));
      tables.commit(rows, list);
    },
    locate(ref) {
      if ("session" in ref) return pondOfSession(ref.session);
      if ("task" in ref) {
        const row = store.roomTaskRow(ref.task);
        if (row) return { pond: row.projectId };
        const pond = tables.pondOfRow("task", ref.task);
        return pond ? { pond } : undefined;
      }
      const duck = store.duckRow(ref.duck);
      if (duck) return { pond: duck.projectId, duckId: duck.id };
      const pond = tables.pondOfRow("duck", ref.duck);
      return pond ? { pond, duckId: ref.duck } : undefined;
    },
  };
}
