import type Database from "better-sqlite3";

// Owns "every column of native.db that holds an absolute folder path", and moving them by prefix when a folder moves
// (`folder-migration.ts`). It must not decide what moves or touch the disk. A new column that stores a path is added
// to PATH_COLUMNS, and `store-path-rewrite.test.ts` fails until it is (it lists the schema's path-like columns).

type Db = InstanceType<typeof Database>;

/**
 * - `path`: the column is a path (or null).
 * - `cwd-key`: `cwd:<path>` (a diff comment's key for a chat that runs in a Pond's main folder).
 * - `json`: text with the path inside quotes (`"path":"/a/b/c"`).
 */
export type PathForm = "path" | "cwd-key" | "json";

export interface PathColumn {
  table: string;
  column: string;
  form: PathForm;
}

export const PATH_COLUMNS: readonly PathColumn[] = [
  { table: "projects", column: "root_path", form: "path" },
  { table: "workspaces", column: "path", form: "path" },
  { table: "sessions", column: "cwd", form: "path" },
  { table: "shown_artifacts", column: "path", form: "path" },
  { table: "diff_comments", column: "workspace_key", form: "cwd-key" },
  { table: "room_posts", column: "canvases", form: "json" },
];

export interface PathMove {
  from: string;
  to: string;
}

export interface PathRewriteCount {
  table: string;
  column: string;
  rows: number;
}

/** SQLite's `substr` counts characters (code points), not UTF-16 units. */
function chars(text: string): number {
  return Array.from(text).length;
}

function tableExists(db: Db, table: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table);
}

/** The prefix `from` as a column's text would start with it, and what replaces it. */
function affix(form: PathForm, move: PathMove): { from: string; to: string } {
  return form === "cwd-key" ? { from: `cwd:${move.from}`, to: `cwd:${move.to}` } : { from: move.from, to: move.to };
}

function count(db: Db, c: PathColumn, move: PathMove): number {
  const a = affix(c.form, move);
  if (c.form === "json") {
    const row = db
      .prepare(`SELECT count(*) AS n FROM ${c.table} WHERE instr(${c.column}, ?) > 0 OR instr(${c.column}, ?) > 0`)
      .get(`"${a.from}/`, `"${a.from}"`) as { n: number };
    return row.n;
  }
  const row = db
    .prepare(`SELECT count(*) AS n FROM ${c.table} WHERE ${c.column} = ? OR substr(${c.column}, 1, ?) = ?`)
    .get(a.from, chars(a.from) + 1, `${a.from}/`) as { n: number };
  return row.n;
}

/** How many rows `rewritePathRows` would change for this move, per column. Reads only. */
export function countPathRows(db: Db, move: PathMove): PathRewriteCount[] {
  return PATH_COLUMNS.filter((c) => tableExists(db, c.table)).map((c) => ({
    table: c.table,
    column: c.column,
    rows: count(db, c, move),
  }));
}

/**
 * Rewrites every stored path equal to `move.from` or under it (a path boundary, never a longer name that merely
 * starts with it) to `move.to`. The caller wraps all the moves of one Pond in one transaction.
 */
export function rewritePathRows(db: Db, move: PathMove): PathRewriteCount[] {
  const out: PathRewriteCount[] = [];
  for (const c of PATH_COLUMNS) {
    if (!tableExists(db, c.table)) continue;
    const a = affix(c.form, move);
    let rows: number;
    if (c.form === "json") {
      rows = db
        .prepare(
          `UPDATE ${c.table} SET ${c.column} = replace(replace(${c.column}, ?, ?), ?, ?)
            WHERE instr(${c.column}, ?) > 0 OR instr(${c.column}, ?) > 0`,
        )
        .run(`"${a.from}/`, `"${a.to}/`, `"${a.from}"`, `"${a.to}"`, `"${a.from}/`, `"${a.from}"`).changes;
    } else {
      rows = db
        .prepare(
          `UPDATE ${c.table} SET ${c.column} = ? || substr(${c.column}, ?)
            WHERE ${c.column} = ? OR substr(${c.column}, 1, ?) = ?`,
        )
        .run(a.to, chars(a.from) + 1, a.from, chars(a.from) + 1, `${a.from}/`).changes;
    }
    out.push({ table: c.table, column: c.column, rows });
  }
  return out;
}
