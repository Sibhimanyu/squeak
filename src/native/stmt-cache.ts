import type Database from "better-sqlite3";

type Db = InstanceType<typeof Database>;
type Stmt = ReturnType<Db["prepare"]>;

const caches = new WeakMap<Db, Map<string, Stmt>>();

/**
 * A prepared statement for `sql` on `db`, prepared once and reused. Only for fixed SQL text on the hot paths (a streamed
 * event, a message insert): `prepare` parses and plans the statement every time, which dominates a one-row write.
 * The cache dies with the connection.
 */
export function cachedStmt(db: Db, sql: string): Stmt {
  let m = caches.get(db);
  if (!m) {
    m = new Map();
    caches.set(db, m);
  }
  let s = m.get(sql);
  if (!s) {
    s = db.prepare(sql);
    m.set(sql, s);
  }
  return s;
}
