import fs from "node:fs";
import path from "node:path";

import type Database from "better-sqlite3";

import { logger } from "../utils/logger.js";

// native.db's schema: the positional MIGRATIONS list, the guarded-migration helpers and the on-first-use DDL. It owns DDL and the
// host_migrations ledger; it must not read or write chat rows (NativeStore does). Append to MIGRATIONS, never edit it.

type Db = InstanceType<typeof Database>;

/** One entry per schema version; `PRAGMA user_version` is the number applied. Append, never edit. */
export const MIGRATIONS: Array<string | ((db: InstanceType<typeof Database>) => void)> = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, root_path TEXT NOT NULL UNIQUE,
    default_branch TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE workspaces (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT NOT NULL, path TEXT NOT NULL UNIQUE,
    branch TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ready', created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY, workspace_id TEXT, cwd TEXT NOT NULL, agent TEXT NOT NULL,
    agent_session_id TEXT, title TEXT, model TEXT NOT NULL, effort TEXT,
    permission_mode TEXT NOT NULL, status TEXT NOT NULL,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_turn_ended_at TEXT,
    pruned_through INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, role TEXT NOT NULL,
    kind TEXT NOT NULL, payload TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX messages_session ON messages(session_id, seq);
  CREATE TABLE requests (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, payload TEXT NOT NULL,
    created_at TEXT NOT NULL, resolved_at TEXT, resolution TEXT
  );
  CREATE INDEX requests_session ON requests(session_id);
  CREATE TABLE queue (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, text TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX queue_session ON queue(session_id, created_at);
  `,
  `
  CREATE TABLE session_rules (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, kind TEXT NOT NULL, value TEXT NOT NULL, created_at TEXT NOT NULL,
    UNIQUE (session_id, kind, value)
  );
  `,
  `
  ALTER TABLE workspaces ADD COLUMN port INTEGER;
  ALTER TABLE workspaces ADD COLUMN setup_log TEXT NOT NULL DEFAULT '';
  ALTER TABLE workspaces ADD COLUMN branch_renamed INTEGER NOT NULL DEFAULT 0;
  UPDATE workspaces SET branch_renamed = 1;
  CREATE TABLE project_settings (
    project_id TEXT PRIMARY KEY, setup_script TEXT, run_script TEXT, archive_script TEXT,
    branch_prefix TEXT, merge_method TEXT, prompts TEXT NOT NULL DEFAULT '{}'
  );
  `,
  `
  CREATE TABLE turns (
    session_id TEXT NOT NULL, n INTEGER NOT NULL, text TEXT NOT NULL, start_seq INTEGER NOT NULL,
    end_seq INTEGER, start_commit TEXT, end_commit TEXT, created_at TEXT NOT NULL,
    PRIMARY KEY (session_id, n)
  );
  `,
  `
  ALTER TABLE workspaces ADD COLUMN target_branch TEXT;
  CREATE TABLE diff_comments (
    id TEXT PRIMARY KEY, workspace_key TEXT NOT NULL, session_id TEXT, file TEXT NOT NULL, line INTEGER NOT NULL,
    body TEXT NOT NULL, author TEXT NOT NULL, created_at TEXT NOT NULL, resolved_at TEXT
  );
  CREATE INDEX diff_comments_workspace ON diff_comments(workspace_key, file);
  `,
  `
  CREATE TABLE backlog (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE INDEX backlog_project ON backlog(project_id, created_at);
  CREATE TABLE routines (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, prompt TEXT NOT NULL, schedule TEXT NOT NULL,
    agent TEXT NOT NULL, model TEXT NOT NULL, permission_mode TEXT NOT NULL, new_workspace INTEGER NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, last_run_at TEXT, last_session_id TEXT,
    last_error TEXT
  );
  `,
  `
  ALTER TABLE project_settings ADD COLUMN review_model TEXT;
  ALTER TABLE project_settings ADD COLUMN review_effort TEXT;
  `,
  `
  ALTER TABLE messages ADD COLUMN author_id TEXT;
  ALTER TABLE messages ADD COLUMN author_name TEXT;
  ALTER TABLE queue ADD COLUMN author_id TEXT;
  ALTER TABLE queue ADD COLUMN author_name TEXT;
  `,
  `
  ALTER TABLE workspaces ADD COLUMN title TEXT;
  `,
  `
  ALTER TABLE queue ADD COLUMN held INTEGER NOT NULL DEFAULT 0;
  `,
  `
  ALTER TABLE sessions ADD COLUMN archived_at TEXT;
  `,
  `
  UPDATE sessions SET status = CASE status
    WHEN 'needs_user_permission' THEN 'awaiting_approval'
    WHEN 'needs_plan_response' THEN 'awaiting_plan'
    WHEN 'needs_user_input' THEN 'awaiting_answer'
    WHEN 'cancelling' THEN 'stopping'
    ELSE status END
  WHERE status IN ('needs_user_permission','needs_plan_response','needs_user_input','cancelling');
  `,
  `
  ALTER TABLE sessions ADD COLUMN title_auto INTEGER;
  ALTER TABLE sessions ADD COLUMN title_tried INTEGER;
  `,
  `
  ALTER TABLE projects ADD COLUMN kind TEXT NOT NULL DEFAULT 'git';
  `,
  `
  ALTER TABLE project_settings ADD COLUMN clone_dependencies INTEGER;
  `,
  `
  ALTER TABLE project_settings ADD COLUMN auto_compact_tokens INTEGER;
  `,
  `
  CREATE TABLE timeline_events (
    session_id TEXT NOT NULL, seq INTEGER NOT NULL, turn_id TEXT, type TEXT NOT NULL,
    body TEXT NOT NULL, at TEXT NOT NULL,
    PRIMARY KEY (session_id, seq)
  );
  CREATE INDEX timeline_turn ON timeline_events(session_id, turn_id);
  `,
  `
  ALTER TABLE queue ADD COLUMN client_nonce TEXT;
  `,
  // Pond rooms: a time-ordered stream of short posts per project (what each agent is working on).
  `
  CREATE TABLE IF NOT EXISTS room_posts (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, project_id TEXT NOT NULL,
    author_kind TEXT NOT NULL, author_id TEXT, author_name TEXT NOT NULL, session_id TEXT,
    kind TEXT NOT NULL, level TEXT NOT NULL, text TEXT NOT NULL, to_session_id TEXT, at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS room_posts_project ON room_posts(project_id, seq);
  `,
  // Ducks own their branch (docs/ponds.md): the branch on the session (denormalised from its workspace) and the duck's
  // link to its working copy. The duck tables were created lazily until now; they are made here with the very same
  // shape (a no-op where they exist) so the new columns can be added to them. Idempotent backfill: streams become
  // branches (the stream's branch on its chats and on the duck sitting in it), Main chats stay branch-less (= main).
  `
  CREATE TABLE IF NOT EXISTS session_ducks (
    session_id TEXT PRIMARY KEY, name TEXT, role TEXT, state TEXT NOT NULL DEFAULT 'open');
  CREATE TABLE IF NOT EXISTS ducks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT, role TEXT, colour_seed TEXT NOT NULL,
    notebook TEXT NOT NULL DEFAULT '', current_session_id TEXT, created_at TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'open');
  CREATE INDEX IF NOT EXISTS ducks_project ON ducks(project_id);
  CREATE TABLE IF NOT EXISTS duck_sessions (
    session_id TEXT PRIMARY KEY, duck_id TEXT NOT NULL, started_at TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS duck_sessions_duck ON duck_sessions(duck_id);
  ALTER TABLE sessions ADD COLUMN branch TEXT;
  ALTER TABLE ducks ADD COLUMN workspace_id TEXT;
  ALTER TABLE ducks ADD COLUMN branch TEXT;
  UPDATE sessions SET branch = (SELECT w.branch FROM workspaces w WHERE w.id = sessions.workspace_id)
    WHERE branch IS NULL AND workspace_id IS NOT NULL;
  UPDATE ducks SET
    workspace_id = (SELECT s.workspace_id FROM sessions s WHERE s.id = ducks.current_session_id),
    branch = (SELECT s.branch FROM sessions s WHERE s.id = ducks.current_session_id)
    WHERE current_session_id IS NOT NULL AND workspace_id IS NULL;
  `,
  // Artifacts: every `show` tool call (path, duck, session, branch, when) so the Artifacts tab can list what ducks opened.
  `
  CREATE TABLE shown_artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    path TEXT NOT NULL,
    duck_id TEXT,
    session_id TEXT NOT NULL,
    branch TEXT,
    at INTEGER NOT NULL
  );
  CREATE INDEX shown_artifacts_project ON shown_artifacts(project_id, at DESC);
  `,
  // A queued message sent from a pond's room: its turn is the room's, not a direct chat's.
  `
  ALTER TABLE queue ADD COLUMN room INTEGER NOT NULL DEFAULT 0;
  `,
  // A restarted host rebuilds each chat's helpers from its last day of rows: a chat idle for longer is skipped by
  // this index instead of scanning every row it ever stored.
  `
  CREATE INDEX IF NOT EXISTS messages_session_created ON messages(session_id, created_at);
  `,
  // Room Tasks: per-pond start rules (Ask before starting, working-Ducks limit).
  `
  ALTER TABLE project_settings ADD COLUMN ask_before_starting INTEGER;
  ALTER TABLE project_settings ADD COLUMN max_working_ducks INTEGER;
  `,
  // Ducks in the Room: a status line's expandable detail (a spec+plan card's body), and the card a comment is on.
  `
  ALTER TABLE room_posts ADD COLUMN detail TEXT;
  ALTER TABLE room_posts ADD COLUMN reply_to TEXT;
  `,
  // The Pond Notebook: one shared list of lasting lessons per pond (docs/ponds.md). Rows are short lessons; the
  // cap and the trimming of unused ones live in pond-notebook.ts.
  `
  CREATE TABLE IF NOT EXISTS pond_notebook (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, project_id TEXT NOT NULL,
    text TEXT NOT NULL, by TEXT, created_at INTEGER NOT NULL, last_used_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS pond_notebook_project ON pond_notebook(project_id, seq);
  `,
  // Canvas cards in the Room: the canvases a Duck's Task made or changed, as JSON on its done line.
  `
  ALTER TABLE room_posts ADD COLUMN canvases TEXT;
  `,
  // No Archived: one-shot host migrations are recorded here so each runs once, and a deleted Duck's chats are
  // remembered so the archived-to-Closed migration never brings a deleted Duck back.
  `
  CREATE TABLE IF NOT EXISTS host_migrations (name TEXT PRIMARY KEY, at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS deleted_duck_chats (session_id TEXT PRIMARY KEY, at TEXT NOT NULL);
  `,
  // Titles that mean something: how far a chat's automatic title has been re-written (0 none, 1 after real work,
  // 2 at Task done). Appended last so existing databases run it (never insert a migration mid-list).
  `
  ALTER TABLE sessions ADD COLUMN title_stage INTEGER;
  `,
  // Housekeeping notes (Squeak's own, written by migrations): kept in the table, never served to a surface.
  `
  ALTER TABLE messages ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
  `,
  // Duck-to-Duck messages in the Room: a short plain summary (what the Room shows) and the whole original message.
  `
  ALTER TABLE room_posts ADD COLUMN summary TEXT;
  ALTER TABLE room_posts ADD COLUMN full_body TEXT;
  `,
  // A failed chat the person has opened or dismissed stops counting under Needs you (fleet/needs-you.ts). Cleared when the
  // chat leaves the error state, so the next failure counts again.
  `
  ALTER TABLE sessions ADD COLUMN error_seen_at TEXT;
  `,
  // Duck roles (22.8): the role a chat started with and the tool kinds it allows (a comma list), so the runner can refuse
  // the rest. Kept off SessionRow: no surface needs them. Null: no role, nothing refused. Guarded: a database that already
  // has a column (a dev build ran an earlier form of this) skips it.
  (db) => {
    const have = new Set(
      (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!have.has("role_name")) db.exec("ALTER TABLE sessions ADD COLUMN role_name TEXT");
    if (!have.has("role_tools")) db.exec("ALTER TABLE sessions ADD COLUMN role_tools TEXT");
  },
  // Idempotency keys (21.6b): a 7-day ledger of the keys of commands, Member asks and inbox documents already done, so a
  // repeat is acknowledged without running again. Scope is the pond and the sender's member id. Additive; native.db is
  // copied first (`backupBeforeMigration`).
  `
  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key TEXT NOT NULL, scope TEXT NOT NULL, result TEXT NOT NULL, created_at INTEGER NOT NULL,
    PRIMARY KEY (scope, key)
  );
  CREATE INDEX IF NOT EXISTS idempotency_keys_age ON idempotency_keys(created_at);
  `,
  // Memory (10.1): each entry says who wrote it (`by_kind` person or duck, `by_name`, the Task's title for a Duck's) and
  // whether it is pinned (people's entries never drop past the caps). Every existing lesson becomes a Duck entry whose
  // author is unknown (empty name); one the Owner wrote (`by` = "owner") is a person's, pinned, so it is never lost.
  // Guarded so a rerun skips columns already there; native.db is copied first (`backupBeforeMigration`).
  (db) => {
    const have = new Set(
      (db.prepare("PRAGMA table_info(pond_notebook)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!have.has("by_kind")) db.exec("ALTER TABLE pond_notebook ADD COLUMN by_kind TEXT NOT NULL DEFAULT 'duck'");
    if (!have.has("by_name")) db.exec("ALTER TABLE pond_notebook ADD COLUMN by_name TEXT NOT NULL DEFAULT ''");
    if (!have.has("task_title")) db.exec("ALTER TABLE pond_notebook ADD COLUMN task_title TEXT");
    if (!have.has("pinned")) {
      db.exec("ALTER TABLE pond_notebook ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0");
      db.exec("UPDATE pond_notebook SET by_kind='person', pinned=1 WHERE by='owner'");
    }
  },
  // Room post threads, reactions, edit and delete (19.1): the thread a post is in, when it was edited or deleted, and one
  // row per person+emoji+post for reactions (the Owner's Mac merges them into the post's document). Additive only; the
  // backfill of `thread_of` is the separate guarded `backfillPostThreads`. Guarded so a rerun skips what is there.
  (db) => {
    const have = new Set(
      (db.prepare("PRAGMA table_info(room_posts)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!have.has("thread_of")) db.exec("ALTER TABLE room_posts ADD COLUMN thread_of TEXT");
    if (!have.has("edited_at")) db.exec("ALTER TABLE room_posts ADD COLUMN edited_at INTEGER");
    if (!have.has("deleted_at")) db.exec("ALTER TABLE room_posts ADD COLUMN deleted_at INTEGER");
    db.exec(`
      CREATE TABLE IF NOT EXISTS room_post_reactions (
        post_id TEXT NOT NULL, actor_id TEXT NOT NULL, emoji TEXT NOT NULL, at INTEGER NOT NULL,
        PRIMARY KEY (post_id, actor_id, emoji)
      );
      CREATE INDEX IF NOT EXISTS room_posts_thread ON room_posts(thread_of);
    `);
  },
  // Chat item authors (21.8): who wrote a message or queued prompt (`author_kind`: person, duck, room or owner) beside the
  // `author_id`/`author_name` already there. Additive; old rows stay NULL and read as before (no author id: the owner,
  // an id: a person). The data backfill is the separate guarded `backfillAuthorKinds`. native.db is copied first
  // (`backupBeforeMigration`).
  (db) => {
    for (const table of ["messages", "queue"]) {
      const have = new Set(
        (db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>).map((c) => c.name),
      );
      if (!have.has("author_kind")) db.exec(`ALTER TABLE ${table} ADD COLUMN author_kind TEXT`);
    }
  },
  // Room cards (17.1b): a Duck's structured Room post (`RoomCard`, JSON) beside the plain `text` rendering. Additive and
  // nullable; old rows stay NULL and read as text. native.db is copied first (`backupBeforeMigration`).
  (db) => {
    const have = new Set(
      (db.prepare("PRAGMA table_info(room_posts)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!have.has("card")) db.exec("ALTER TABLE room_posts ADD COLUMN card TEXT");
  },
  // Files a turn changed (`turn_files`, JSON `FileChange[]`): worked out once when the turn ends (or lazily for older
  // turns), so `GET /native/sessions/:id/turns` reads rows instead of running git per turn. Additive; a missing row means
  // "not computed yet", never "no files". Rebuildable from the checkpoint commits, so no backup of its own.
  `
  CREATE TABLE IF NOT EXISTS turn_files (
    session_id TEXT NOT NULL, n INTEGER NOT NULL, files TEXT NOT NULL,
    PRIMARY KEY (session_id, n)
  );
  `,
  // Done post -> Stream/PR (Pond Dashboard): the Stream a Duck's Room-level done post was written from, JSON
  // `{streamId, branch, pr?}` (the Stream's workspace id or "main", its branch, the pull request number when the branch
  // had one). Additive and nullable; old rows stay NULL. A new nullable column loses nothing, so no backup of its own.
  (db) => {
    const have = new Set(
      (db.prepare("PRAGMA table_info(room_posts)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!have.has("stream_ref")) db.exec("ALTER TABLE room_posts ADD COLUMN stream_ref TEXT");
  },
  // The Board (spec 30): one row per (pond, Duck), JSON `data` the pond-board module owns (goal, Stream, paths, status).
  // Additive; the facts in it are rebuilt from the host on every read, so no backup of its own.
  `
  CREATE TABLE IF NOT EXISTS pond_board (
    project_id TEXT NOT NULL, duck_id TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
    PRIMARY KEY (project_id, duck_id)
  );
  `,
  // What the person had open when they wrote a Room post (the Stage's artifact, file or diff), JSON `{kind, path, title?}`.
  // Additive and nullable; old rows stay NULL. A new nullable column loses nothing, so no backup of its own.
  (db) => {
    const have = new Set(
      (db.prepare("PRAGMA table_info(room_posts)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!have.has("context")) db.exec("ALTER TABLE room_posts ADD COLUMN context TEXT");
  },
  // The model setup a Pond last started a Duck with (`pond-setup.ts`), JSON, in the Pond's settings row. Additive and
  // nullable; a new nullable column loses nothing, so no backup of its own.
  (db) => {
    const have = new Set(
      (db.prepare("PRAGMA table_info(project_settings)").all() as Array<{ name: string }>).map((c) => c.name),
    );
    if (!have.has("last_setup")) db.exec("ALTER TABLE project_settings ADD COLUMN last_setup TEXT");
  },
  // WorkState (design 7): one row per Task and per Duck, JSON `data` the work-state module owns. A Duck row's id is
  // `duck:<session>` (a Duck with two chats keeps one row per chat). Additive; native.db is copied first
  // (`backup-before-work-state`) all the same, as the design asks.
  `
  CREATE TABLE IF NOT EXISTS work_state (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, pond_id TEXT NOT NULL, session_id TEXT,
    data TEXT NOT NULL, version INTEGER NOT NULL, changed_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS work_state_pond ON work_state(pond_id, kind);
  `,
  // WorkState's per-chat cursor: the last timeline seq folded. Restart replays the timeline past it. Copy first
  // (`backup-before-work-cursor`).
  `
  CREATE TABLE IF NOT EXISTS work_cursor (
    session_id TEXT PRIMARY KEY, seq INTEGER NOT NULL, data TEXT
  );
  `,
  // Attention (design 4, 7): the person's place in a scope (`pond:<id>`, `thread:<duckId>`, `chat:<sessionId>`), a
  // forward-only seq. Copy first (`backup-before-attention-marker`); `attention-markers-1` copies today's once_flags markers.
  `
  CREATE TABLE IF NOT EXISTS attention_marker (
    scope TEXT PRIMARY KEY, read_up_to INTEGER, notified_up_to INTEGER
  );
  `,
];

/**
 * Migrations that copy `native.db` first: the index of the step, and its own `host_migrations` key (so the copy is made
 * once). Never two untested migrations in one release.
 */
/** The index of the one migration whose source contains `marker`: found by content, so appending a migration never moves it. */
function migrationIndexOf(marker: string): number {
  const hits = MIGRATIONS.flatMap((m, i) => ((typeof m === "string" ? m : m.toString()).includes(marker) ? [i] : []));
  if (hits.length !== 1) throw new Error(`BACKUP_BEFORE: ${hits.length} migrations match ${marker}`);
  return hits[0]!;
}

const BACKUP_BEFORE: ReadonlyMap<number, string> = new Map([
  [migrationIndexOf("CREATE TABLE IF NOT EXISTS idempotency_keys"), "backup-before-idempotency-keys"],
  [migrationIndexOf("ADD COLUMN by_name"), "backup-before-memory-entries"],
  [migrationIndexOf("ADD COLUMN author_kind"), "backup-before-chat-item-author"],
  [migrationIndexOf("ADD COLUMN card TEXT"), "backup-before-room-post-card"],
  [migrationIndexOf("CREATE TABLE IF NOT EXISTS work_state"), "backup-before-work-state"],
  [migrationIndexOf("CREATE TABLE IF NOT EXISTS work_cursor"), "backup-before-work-cursor"],
  [migrationIndexOf("CREATE TABLE IF NOT EXISTS attention_marker"), "backup-before-attention-marker"],
]);

/** True once a one-time host migration has been recorded. */
export function migrationDone(db: Db, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM host_migrations WHERE name=?").get(name);
}

export function recordMigration(db: Db, name: string): void {
  db.prepare("INSERT OR IGNORE INTO host_migrations (name, at) VALUES (?,?)").run(name, new Date().toISOString());
}

/** How many `native.db.backup-before-*` copies are kept; each is a full copy of a database that can be gigabytes. */
export const KEEP_BACKUPS = 2;

/** Copies this process made. A start that runs several migrations keeps every one: the first is the pre-batch restore point. */
const madeThisRun = new Set<string>();

/**
 * Deletes `<dbPath>.backup-before-*` copies from earlier runs until `keep` remain in all, newest (by mtime) first. The
 * copies this process made (`madeThisRun`) always stay and count toward `keep`. Never throws: a failed delete is skipped.
 */
export function pruneBackups(dbPath: string, keep: number, mine: ReadonlySet<string> = madeThisRun): void {
  try {
    const dir = path.dirname(dbPath);
    const prefix = `${path.basename(dbPath)}.backup-before-`;
    const older = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(prefix) && !f.endsWith(".partial"))
      .map((f) => path.join(dir, f))
      .filter((full) => !mine.has(full))
      .map((full) => ({ full, mtime: fs.statSync(full).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    const kept = fs.readdirSync(dir).filter((f) => f.startsWith(prefix) && mine.has(path.join(dir, f))).length;
    for (const old of older.slice(Math.max(0, keep - kept))) fs.rmSync(old.full, { force: true });
  } catch {
    /* housekeeping only */
  }
}

/**
 * Copies the whole database beside itself (`native.db.<name>`, a consistent snapshot even in WAL mode) before a migration,
 * once: the copy is recorded under its own `host_migrations` key, and an existing copy is never overwritten. A database
 * in memory has nothing to lose. A copy that fails (a full disk, a permission error) never stops the store opening: it is
 * logged, the partial file removed and the key left unrecorded, so the next open tries again. Returns whether the copy
 * is there: a data migration that runs after the open (08.1c, later 11.2a and 21.8) calls this first and does nothing
 * when it is false. The copy is synchronous (`VACUUM INTO`), so the Room's start waits for it by construction.
 * `copyDatabase` is the store's seam (tests make it fail).
 */
export function backupBeforeMigration(
  db: Db,
  dbPath: string,
  name: string,
  copyDatabase: (dest: string) => void,
): boolean {
  if (dbPath === ":memory:" || migrationDone(db, name)) return true;
  const copy = `${dbPath}.${name}`;
  const partial = `${copy}.partial`;
  try {
    if (!fs.existsSync(copy)) {
      fs.rmSync(partial, { force: true });
      copyDatabase(partial);
      fs.renameSync(partial, copy);
      madeThisRun.add(copy);
    }
    recordMigration(db, name);
    pruneBackups(dbPath, KEEP_BACKUPS);
    return true;
  } catch (error) {
    fs.rmSync(partial, { force: true, recursive: true });
    logger.warn("native.db backup before a migration failed; opening without it, will retry next start", {
      backup: name,
      error: error instanceof Error ? error.message : String(error),
    });
    return false;
  }
}

/** Runs every migration the database has not had; the schema ends at `MIGRATIONS.length`. */
export function migrateSchema(db: Db, dbPath: string, copyDatabase: (dest: string) => void): void {
  const current = db.pragma("user_version", { simple: true }) as number;
  for (let v = current; v < MIGRATIONS.length; v++) {
    const backup = BACKUP_BEFORE.get(v);
    if (backup && current > 0) backupBeforeMigration(db, dbPath, backup, copyDatabase);
    db.transaction(() => {
      const step = MIGRATIONS[v]!;
      if (typeof step === "string") db.exec(step);
      else step(db);
      db.pragma(`user_version = ${v + 1}`);
    })();
  }
  // A new database has nothing to copy. An older one whose copy failed earlier tries again on a start that migrated nothing.
  for (const name of BACKUP_BEFORE.values()) {
    if (current === 0) recordMigration(db, name);
    else if (current === MIGRATIONS.length) backupBeforeMigration(db, dbPath, name, copyDatabase);
  }
}

// DDL the store runs on first use rather than as numbered migrations (each `IF NOT EXISTS`; text kept as it was).

/** The full-text search table (made at open when FTS5 is there). */
export const SEARCH_FTS_DDL = "CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(text, session_id UNINDEXED)";

/** `markOnce`: one-time steps, made on first use. */
export const ONCE_FLAGS_DDL = "CREATE TABLE IF NOT EXISTS once_flags (key TEXT PRIMARY KEY, at INTEGER NOT NULL)";

/** `markRoomBackfilled`: made on first use. */
export const ROOM_BACKFILL_DDL =
  "CREATE TABLE IF NOT EXISTS room_backfill (project_id TEXT PRIMARY KEY, at INTEGER NOT NULL)";

/** Posts a settled work card replaced (the old Duck-update migration): created on first use, never dropped. */
export const ROOM_POST_ABSORBED_DDL =
  "CREATE TABLE IF NOT EXISTS room_post_absorbed (post_id TEXT PRIMARY KEY, task_id TEXT NOT NULL)";

/** Task rows (JSON the room-tasks module owns), made on first use. */
export const ROOM_TASKS_DDL = `CREATE TABLE IF NOT EXISTS room_tasks (
         id TEXT PRIMARY KEY, project_id TEXT NOT NULL, message_id TEXT NOT NULL,
         data TEXT NOT NULL, updated_at INTEGER NOT NULL)`;

export const ROOM_TASKS_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS room_tasks_project ON room_tasks(project_id, updated_at)";

/** Room attachment names (the bytes live in files), made on first use. */
export const ROOM_ATTACHMENTS_DDL = `CREATE TABLE IF NOT EXISTS room_attachments (
         id TEXT PRIMARY KEY, project_id TEXT NOT NULL, post_id TEXT NOT NULL, ord INTEGER NOT NULL,
         kind TEXT NOT NULL, name TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
         width INTEGER, height INTEGER)`;

export const ROOM_ATTACHMENTS_INDEX_DDL =
  "CREATE INDEX IF NOT EXISTS room_attachments_post ON room_attachments(post_id, ord)";

/** The Pond's ducks and their sessions, aliases and streams, made on first use (`session_ducks` is the older table). */
export const DUCKS_DDL = `CREATE TABLE IF NOT EXISTS session_ducks (
         session_id TEXT PRIMARY KEY, name TEXT, role TEXT, state TEXT NOT NULL DEFAULT 'open');
       CREATE TABLE IF NOT EXISTS ducks (
         id TEXT PRIMARY KEY, project_id TEXT NOT NULL, name TEXT, role TEXT, colour_seed TEXT NOT NULL,
         notebook TEXT NOT NULL DEFAULT '', current_session_id TEXT, created_at TEXT NOT NULL,
         state TEXT NOT NULL DEFAULT 'open');
       CREATE INDEX IF NOT EXISTS ducks_project ON ducks(project_id);
       CREATE TABLE IF NOT EXISTS duck_sessions (
         session_id TEXT PRIMARY KEY, duck_id TEXT NOT NULL, started_at TEXT NOT NULL);
       CREATE INDEX IF NOT EXISTS duck_sessions_duck ON duck_sessions(duck_id);
       CREATE TABLE IF NOT EXISTS duck_aliases (
         duck_id TEXT NOT NULL, alias TEXT NOT NULL, PRIMARY KEY (duck_id, alias));
       CREATE TABLE IF NOT EXISTS duck_streams (
         duck_id TEXT NOT NULL, workspace_id TEXT NOT NULL, joined_at TEXT NOT NULL,
         PRIMARY KEY (duck_id, workspace_id));
       CREATE INDEX IF NOT EXISTS duck_streams_workspace ON duck_streams(workspace_id)`;
