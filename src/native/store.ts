import type { FileChange } from "./checkpoints.js";
import type { SharedDb } from "../fleet/fleet-store.js";
import { pickDuckName } from "./duck-names.js";
import type { RoomCard } from "../shared/pond-documents.js";
import { prettifyName } from "./stream-names.js";
import { randomUUID } from "node:crypto";
import { NOTEBOOK_ENTRY_MAX, overCap } from "./pond-notebook.js";
import fs from "node:fs";
import path from "node:path";

import Database from "better-sqlite3";

import { compactPayload, runCompaction, type CompactJournal, type CompactOptions } from "./compact.js";
import { TimelineLog } from "./timeline-log.js";
import {
  DUCKS_DDL,
  ONCE_FLAGS_DDL,
  ROOM_ATTACHMENTS_DDL,
  ROOM_ATTACHMENTS_INDEX_DDL,
  ROOM_BACKFILL_DDL,
  ROOM_POST_ABSORBED_DDL,
  ROOM_TASKS_DDL,
  ROOM_TASKS_INDEX_DDL,
  SEARCH_FTS_DDL,
  backupBeforeMigration,
  migrateSchema,
  migrationDone,
  recordMigration,
} from "./store-schema.js";
import { flag } from "../squeak/flags.js";
import { countPathRows, rewritePathRows, type PathMove, type PathRewriteCount } from "./store-path-rewrite.js";
import { cachedStmt } from "./stmt-cache.js";
import { WorkTables } from "./work-state/sqlite-store.js";
import type { RoomPostKind } from "../shared/room-documents.js";

import type {
  AgentKind,
  MessageRow,
  ProjectKind,
  ProjectRow,
  QueueRow,
  RequestKind,
  RequestRow,
  RuleRow,
  AllowRule,
  Resolution,
  SessionRow,
  SessionStatus,
  WorkspaceRow,
  WorkspaceState,
  ProjectSettingsRow,
  MergeMethod,
  TurnRow,
  AuthorKind,
  MessageAuthor,
} from "./types.js";

/** Posts a pond's room keeps; the oldest go when a new one lands past this. */
export const ROOM_KEEP_POSTS = 2000;

export type RoomAuthorKind = "person" | "agent" | "squeak";
export type { RoomPostKind };
export type RoomLevel = "room" | "agents";

/** One `show` tool call kept for the Artifacts tab (`GET /native/projects/<id>/artifacts`). */
export interface ShownArtifactRow {
  projectId: string;
  path: string;
  duckId: string | null;
  sessionId: string;
  branch: string | null;
  at: number;
}

/** Who wrote a Memory entry: a person, or a Duck (name empty when unknown; `taskTitle` the Task it was finishing). */
export interface MemoryAuthor {
  kind: "person" | "duck";
  name: string;
  taskTitle?: string;
}

export interface NotebookRow {
  id: string;
  projectId: string;
  text: string;
  by: MemoryAuthor;
  /** A person's entry: never dropped past the caps. */
  pinned: boolean;
  createdAt: number;
  lastUsedAt: number;
}

/** A Duck is Open (listed, working, can be mentioned) or Closed (resting: history kept, can be reopened). */
export type DuckState = "open" | "closed";

export interface DuckRow {
  id: string;
  projectId: string;
  /** What it is called, Open or Closed (a Closed Duck keeps it); null only on an old Closed row or before it has one. */
  name: string | null;
  /** The name an old Closed row wore when it closed (history; 08.1c copies it back into `name`). */
  lastName: string | null;
  role: string | null;
  /** Seeds the duck's colour: a migrated duck's first session id, else its own id. */
  colourSeed: string;
  notebook: string;
  currentSessionId: string | null;
  createdAt: string;
  /** When the Duck last became Open: its creation, then every Closed-to-Open change. The Pond tab strip's order. */
  openedAt: string;
  state: DuckState;
  /** The working copy (WorkspaceRow, an internal worktree) the duck works in; null = Main, or no session yet. */
  workspaceId: string | null;
  /** The duck's branch (denormalised from that working copy); null = Main, or no session yet. */
  branch: string | null;
}

export interface RoomAttachmentRow {
  id: string;
  kind: "image" | "file";
  name: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
}

export interface RoomPostRow {
  seq: number;
  id: string;
  projectId: string;
  authorKind: RoomAuthorKind;
  authorId: string | null;
  authorName: string;
  sessionId: string | null;
  kind: RoomPostKind;
  level: RoomLevel;
  text: string;
  toSessionId: string | null;
  /** The expandable detail behind a one-line status post, or a spec+plan card's body. */
  detail: string | null;
  /** The card (a `plan` post) a person's comment is on. */
  replyTo: string | null;
  /** The canvases the Task made or changed (a `done` line only), JSON: `RoomCanvasCard[]`. */
  canvases: string | null;
  /** A Duck-to-Duck message in one or two plain sentences (what the Room shows); null until written. */
  summary: string | null;
  /** The whole original message of a Duck-to-Duck post (`text` may be a clipped form of it); null on any other post. */
  fullBody: string | null;
  /** 17.1b: the post as a card (`RoomCard`, JSON; read through `readRoomCard`); null on a post written as text. */
  card: string | null;
  /** 19.1: the post that starts this post's thread (a reply's is the root of its reply chain); null for a post in no thread. */
  threadOf: string | null;
  /** 19.1: when the author edited the text, or deleted the post (the row stays as a tombstone); null otherwise. */
  editedAt: number | null;
  deletedAt: number | null;
  /** A Room-level done post: the Stream it was written from, JSON `{streamId, branch, pr?}`; null on any other post. */
  streamRef: string | null;
  /** What the person had open when they wrote the post, JSON `{kind, path, title?}` (`post-context.ts`); null otherwise. */
  context: string | null;
  at: number;
}

const AUTHOR_KINDS: ReadonlySet<string> = new Set(["person", "duck", "room", "owner"]);
const authorOf = (r: Record<string, unknown>): { author?: MessageAuthor } => {
  if (typeof r.author_name !== "string") return {};
  const kind =
    typeof r.author_kind === "string" && AUTHOR_KINDS.has(r.author_kind) ? (r.author_kind as AuthorKind) : null;
  // The owner's own writes carry no author: absent reads as the owner.
  if (typeof r.author_id !== "string") return {};
  return { author: { id: r.author_id, name: r.author_name, ...(kind ? { kind } : {}) } };
};

export interface DiffCommentRow {
  id: string;
  /** The workspace id, or the chat's folder when it has no workspace. */
  workspaceKey: string;
  sessionId: string | null;
  file: string;
  line: number;
  body: string;
  /** "user", or "agent:<session id>". */
  author: string;
  createdAt: string;
  resolvedAt: string | null;
}

type Row = Record<string, unknown>;

function attachmentRow(r: Row): RoomAttachmentRow {
  return {
    id: r.id as string,
    kind: r.kind as "image" | "file",
    name: r.name as string,
    mime: r.mime as string,
    size: r.size as number,
    ...(typeof r.width === "number" && typeof r.height === "number" ? { width: r.width, height: r.height } : {}),
  };
}

export interface SearchHit {
  sessionId: string;
  in: "title" | "message";
  seq: number | null;
  snippet: string;
  /** Where the match sits in `snippet` (UTF-16 units). */
  start: number;
  length: number;
}

function safeParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
}

/** The text a person wrote or the agent said, nothing else (no tool calls, results or thinking). */
export function searchableText(kind: string, payload: unknown): string {
  const p = payload as Record<string, unknown> | null;
  if (!p || typeof p !== "object") return "";
  if (kind === "user/text") return typeof p.text === "string" ? p.text : "";
  if (kind === "item/agentMessage") return typeof p.text === "string" ? p.text : "";
  if (kind === "assistant") {
    const content = (p.message as { content?: unknown } | undefined)?.content;
    if (typeof content === "string") return content;
    if (Array.isArray(content))
      return content
        .map((b) => (b && (b as { type?: string }).type === "text" ? String((b as { text?: unknown }).text ?? "") : ""))
        .filter(Boolean)
        .join("\n");
  }
  return "";
}

/** A one-line excerpt around the first matching word, and where the word sits in it. */
export function snippetAround(text: string, words: string[]): { snippet: string; start: number; length: number } {
  const lower = text.toLowerCase();
  let at = -1;
  let len = 0;
  for (const w of words) {
    const i = lower.indexOf(w);
    if (i >= 0 && (at < 0 || i < at)) {
      at = i;
      len = w.length;
    }
  }
  if (at < 0) at = 0;
  const from = Math.max(0, at - 40);
  const to = Math.min(text.length, at + len + 80);
  const flat = (x: string): string => x.replace(/\s+/g, " ");
  const lead = flat(text.slice(from, at));
  const prefix = (from > 0 ? "…" : "") + lead.trimStart();
  const rest = flat(text.slice(at, to)).trimEnd() + (to < text.length ? "…" : "");
  return { snippet: prefix + rest, start: prefix.length, length: len };
}

const nowIso = (): string => new Date().toISOString();

function session(r: Row): SessionRow {
  return {
    id: r.id as string,
    workspaceId: (r.workspace_id as string | null) ?? null,
    cwd: r.cwd as string,
    agent: r.agent as AgentKind,
    agentSessionId: (r.agent_session_id as string | null) ?? null,
    title: (r.title as string | null) ?? null,
    model: r.model as string,
    effort: (r.effort as string | null) ?? null,
    permissionMode: r.permission_mode as string,
    status: r.status as SessionStatus,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    lastTurnEndedAt: (r.last_turn_ended_at as string | null) ?? null,
    prunedThrough: r.pruned_through as number,
    archivedAt: (r.archived_at as string | null) ?? null,
    titleAuto: r.title_auto === 1,
    ...(r.status === "error" && r.error_seen_at ? { errorSeenAt: r.error_seen_at as string } : {}),
    ...(r.branch ? { branch: r.branch as string } : {}),
    ...(r.duck_id ? { duckId: r.duck_id as string } : {}),
    ...(r.duck_colour_seed ? { colourSeed: r.duck_colour_seed as string } : {}),
  };
}

const SESSION_COLUMNS =
  "sessions.*, (SELECT duck_id FROM duck_sessions WHERE session_id = sessions.id) AS duck_id, (SELECT d.colour_seed FROM ducks d JOIN duck_sessions ds ON ds.duck_id = d.id WHERE ds.session_id = sessions.id) AS duck_colour_seed";

function request(r: Row): RequestRow {
  return {
    id: r.id as string,
    sessionId: r.session_id as string,
    kind: r.kind as RequestKind,
    payload: JSON.parse(r.payload as string),
    createdAt: r.created_at as string,
    resolvedAt: (r.resolved_at as string | null) ?? null,
    resolution: r.resolution ? (JSON.parse(r.resolution as string) as Resolution) : null,
  };
}

export interface NewSession {
  workspaceId?: string | null;
  cwd: string;
  agent: AgentKind;
  model: string;
  effort?: string | null;
  permissionMode: string;
  title?: string | null;
  /** A Duck role the chat started with and the tool kinds it allows (22.8). Absent: unrestricted. */
  roleName?: string;
  roleTools?: string[];
}

/** Squeak's own sessions, messages and workspaces (SQLite, WAL). */
export class NativeStore {
  private readonly db: InstanceType<typeof Database>;

  constructor(private readonly dbPath: string) {
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.db.pragma("journal_mode = WAL");
    // WAL + NORMAL: a commit no longer fsyncs the log. A power cut can lose the last commits, never corrupt the file.
    this.db.pragma("synchronous = NORMAL");
    this.migrate();
    this.setupSearch();
    this.migrateDuckNotebooks();
  }

  /** The entries of a pond's Memory, oldest first. */
  notebookEntries(projectId: string): NotebookRow[] {
    return (this.db.prepare("SELECT * FROM pond_notebook WHERE project_id=? ORDER BY seq").all(projectId) as Row[]).map(
      (r) => ({
        id: r.id as string,
        projectId: r.project_id as string,
        text: r.text as string,
        by: {
          kind: r.by_kind === "person" ? "person" : "duck",
          name: (r.by_name as string | null) ?? "",
          ...(r.task_title ? { taskTitle: r.task_title as string } : {}),
        },
        pinned: r.pinned === 1,
        createdAt: r.created_at as number,
        lastUsedAt: r.last_used_at as number,
      }),
    );
  }

  /** The Board rows of a pond (spec 30), JSON the pond-board module owns. */
  boardRows(projectId: string): Array<{ duckId: string; data: string }> {
    return (this.db.prepare("SELECT duck_id, data FROM pond_board WHERE project_id=?").all(projectId) as Row[]).map(
      (r) => ({ duckId: r.duck_id as string, data: r.data as string }),
    );
  }

  putBoardRow(projectId: string, duckId: string, data: string, at: number): void {
    this.db
      .prepare(
        `INSERT INTO pond_board (project_id, duck_id, data, updated_at) VALUES (?,?,?,?)
         ON CONFLICT(project_id, duck_id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
      )
      .run(projectId, duckId, data, at);
  }

  deleteBoardRow(projectId: string, duckId: string): void {
    this.db.prepare("DELETE FROM pond_board WHERE project_id=? AND duck_id=?").run(projectId, duckId);
  }

  /** Adds an entry; a person's is pinned. */
  addNotebookEntry(projectId: string, text: string, by: MemoryAuthor, at: number): NotebookRow {
    const id = `nb_${randomUUID()}`;
    const row: NotebookRow = { id, projectId, text, by, pinned: by.kind === "person", createdAt: at, lastUsedAt: at };
    this.restoreNotebookEntry(row);
    return row;
  }

  /** Puts back an entry with its history (an Owner's edit that kept it). */
  restoreNotebookEntry(e: NotebookRow): void {
    // `by` (the old text column) is still written so a rollback to an older host reads the same author.
    this.db
      .prepare(
        `INSERT INTO pond_notebook (id, project_id, text, by, by_kind, by_name, task_title, pinned, created_at, last_used_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        e.id,
        e.projectId,
        e.text,
        e.by.kind === "person" ? "owner" : e.by.name || null,
        e.by.kind,
        e.by.name,
        e.by.taskTitle ?? null,
        e.pinned ? 1 : 0,
        e.createdAt,
        e.lastUsedAt,
      );
  }

  /** An edit in place: new text and author (a person's edit makes it theirs, pinned); times kept. */
  rewriteNotebookEntry(id: string, text: string, by: MemoryAuthor): void {
    this.db
      .prepare("UPDATE pond_notebook SET text=?, by=?, by_kind=?, by_name=?, task_title=?, pinned=? WHERE id=?")
      .run(
        text,
        by.kind === "person" ? "owner" : by.name || null,
        by.kind,
        by.name,
        by.taskTitle ?? null,
        by.kind === "person" ? 1 : 0,
        id,
      );
  }

  removeNotebookEntries(ids: string[]): void {
    const del = this.db.prepare("DELETE FROM pond_notebook WHERE id=?");
    this.db.transaction(() => ids.forEach((id) => del.run(id)))();
  }

  touchNotebookEntries(ids: string[], at: number): void {
    this.notebookUsesTable();
    const up = this.db.prepare("UPDATE pond_notebook SET last_used_at=? WHERE id=?");
    const count = this.db.prepare(
      "INSERT INTO pond_notebook_uses (id, n) VALUES (?, 1) ON CONFLICT(id) DO UPDATE SET n = n + 1",
    );
    this.db.transaction(() =>
      ids.forEach((id) => {
        up.run(at, id);
        count.run(id);
      }),
    )();
  }

  /** How many times each entry of a pond's Memory was given out in a briefing (absent: never). */
  notebookUseCounts(projectId: string): Map<string, number> {
    this.notebookUsesTable();
    const rows = this.db
      .prepare("SELECT u.id, u.n FROM pond_notebook_uses u JOIN pond_notebook e ON e.id = u.id WHERE e.project_id=?")
      .all(projectId) as Row[];
    return new Map(rows.map((r) => [r.id as string, r.n as number]));
  }

  /** The topic filed for each entry of a pond's Memory (absent: not filed yet; the notebook classifies it at read). */
  notebookTopics(projectId: string): Map<string, string> {
    this.notebookTopicsTable();
    const rows = this.db
      .prepare(
        "SELECT t.id, t.topic FROM pond_notebook_topics t JOIN pond_notebook e ON e.id = t.id WHERE e.project_id=?",
      )
      .all(projectId) as Row[];
    return new Map(rows.map((r) => [r.id as string, r.topic as string]));
  }

  setNotebookTopic(id: string, topic: string): void {
    this.notebookTopicsTable();
    this.db
      .prepare(
        "INSERT INTO pond_notebook_topics (id, topic) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET topic=excluded.topic",
      )
      .run(id, topic);
  }

  private notebookTopicsTable(): void {
    this.db.exec("CREATE TABLE IF NOT EXISTS pond_notebook_topics (id TEXT PRIMARY KEY, topic TEXT NOT NULL)");
  }

  // Made on first use (like room_jobs), so the schema snapshot and other lanes' migrations stay untouched.
  private notebookUsesTable(): void {
    this.db.exec("CREATE TABLE IF NOT EXISTS pond_notebook_uses (id TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 0)");
  }

  /**
   * Once: each duck's own notebook (the old per-duck lines) moves into its pond's Notebook, oldest duck first, then
   * the duck's copy is cleared; nothing writes a duck's notebook any more. Resumable: the flag is set last.
   */
  /**
   * Each duck's own notebook (the old per-duck lines) moves into its pond's Notebook, oldest duck first, then the
   * duck's copy is cleared: nothing writes a duck's notebook any more, so this finds nothing after the first run.
   */
  private migrateDuckNotebooks(): void {
    this.ducksTable();
    const rows = this.db
      .prepare("SELECT id, project_id, name, notebook FROM ducks WHERE notebook <> '' ORDER BY created_at, rowid")
      .all() as Row[];
    if (rows.length === 0) return;
    const now = Date.now();
    this.db.transaction(() => {
      const touched = new Set<string>();
      for (const r of rows) {
        const projectId = r.project_id as string;
        const have = new Set(this.notebookEntries(projectId).map((e) => e.text));
        for (const raw of (r.notebook as string).split("\n")) {
          const text = raw
            .replace(/^\s*-\s*/, "")
            .trim()
            .slice(0, NOTEBOOK_ENTRY_MAX);
          if (!text || have.has(text)) continue;
          have.add(text);
          // The Duck whose notebook this was is the author (it was once stored as unknown: every surface drew "A Duck").
          this.addNotebookEntry(projectId, text, { kind: "duck", name: (r.name as string | null) ?? "" }, now);
        }
        touched.add(projectId);
        this.db.prepare("UPDATE ducks SET notebook='' WHERE id=?").run(r.id);
      }
      for (const projectId of touched) this.removeNotebookEntries(overCap(this.notebookEntries(projectId)));
    })();
  }

  /** FTS5 over user and assistant text, rowid = message seq. Absent when this SQLite lacks FTS5 (search then scans). */
  ftsAvailable = false;

  private setupSearch(): void {
    try {
      this.db.exec(SEARCH_FTS_DDL);
    } catch {
      return;
    }
    this.ftsAvailable = true;
    // One-time backfill for chats written before the index existed.
    const have = this.db.prepare("SELECT 1 FROM search_fts LIMIT 1").get();
    if (have) return;
    const ins = this.db.prepare("INSERT INTO search_fts (rowid,text,session_id) VALUES (?,?,?)");
    this.db.transaction(() => {
      for (const r of this.db
        .prepare(
          "SELECT seq,session_id,kind,payload FROM messages WHERE kind IN ('user/text','assistant','item/agentMessage')",
        )
        .all() as Row[]) {
        const text = searchableText(r.kind as string, safeParse(r.payload as string));
        if (text) ins.run(r.seq as number, text, r.session_id as string);
      }
    })();
  }

  /** Sessions whose title or message text matches `q` (every word, prefix), newest message first, one hit each. */
  search(q: string, projectId: string | null, limit = 50): SearchHit[] {
    const words = q.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? [];
    if (!words.length) return [];
    const inProject = (s: SessionRow): boolean => {
      if (!projectId) return true;
      if (s.workspaceId) return this.getWorkspace(s.workspaceId)?.projectId === projectId;
      return this.getProject(projectId)?.rootPath === s.cwd;
    };
    const hits = new Map<string, SearchHit>();
    const rows: Row[] = this.ftsAvailable
      ? (this.db
          .prepare(
            "SELECT rowid AS seq, session_id, text FROM search_fts WHERE search_fts MATCH ? ORDER BY rowid DESC LIMIT 2000",
          )
          .all(words.map((w) => `"${w}"*`).join(" ")) as Row[])
      : (
          this.db
            .prepare(
              "SELECT seq,session_id,kind,payload FROM messages WHERE kind IN ('user/text','assistant','item/agentMessage') ORDER BY seq DESC LIMIT 20000",
            )
            .all() as Row[]
        )
          .map((r) => ({
            seq: r.seq,
            session_id: r.session_id,
            text: searchableText(r.kind as string, safeParse(r.payload as string)),
          }))
          .filter((r) => r.text && words.every((w) => (r.text as string).toLowerCase().includes(w)));
    const allowed = new Map<string, boolean>();
    for (const r of rows) {
      const id = r.session_id as string;
      if (hits.has(id)) continue;
      let ok = allowed.get(id);
      if (ok === undefined) {
        const s = this.getSession(id);
        ok = !!s && inProject(s);
        allowed.set(id, ok);
      }
      if (!ok) continue;
      const text = r.text as string;
      hits.set(id, { sessionId: id, in: "message", seq: r.seq as number, ...snippetAround(text, words) });
      if (hits.size >= limit) break;
    }
    for (const s of this.listSessions()) {
      if (hits.size >= limit) break;
      const title = s.title ?? "";
      if (hits.has(s.id) || !title || !inProject(s)) continue;
      const lower = title.toLowerCase();
      if (words.every((w) => lower.includes(w))) {
        hits.set(s.id, {
          sessionId: s.id,
          in: "title",
          seq: null,
          snippet: title,
          start: Math.max(0, lower.indexOf(words[0]!)),
          length: words[0]!.length,
        });
      }
    }
    return [...hits.values()];
  }

  private migrate(): void {
    migrateSchema(this.db, this.dbPath, (dest) => this.copyDatabase(dest));
  }

  /** Copies the database beside itself before a migration (see `backupBeforeMigration` in store-schema.ts). */
  backupBeforeMigration(name: string): boolean {
    return backupBeforeMigration(this.db, this.dbPath, name, (dest) => this.copyDatabase(dest));
  }

  /** A consistent copy of the database at `dest` (a seam for tests). */
  protected copyDatabase(dest: string): void {
    this.db.prepare("VACUUM INTO ?").run(dest);
  }

  /** The result of a key already done in this scope, else undefined (the flotilla idempotency ledger). */
  idempotencyGet(scope: string, key: string): string | undefined {
    const row = this.db.prepare("SELECT result FROM idempotency_keys WHERE scope=? AND key=?").get(scope, key) as
      | { result: string }
      | undefined;
    return row?.result;
  }

  idempotencyPut(scope: string, key: string, result: string, at: number): void {
    this.db
      .prepare("INSERT OR IGNORE INTO idempotency_keys (key, scope, result, created_at) VALUES (?,?,?,?)")
      .run(key, scope, result, at);
  }

  /** Drops keys written before `before` (ms). */
  idempotencyPurge(before: number): void {
    this.db.prepare("DELETE FROM idempotency_keys WHERE created_at < ?").run(before);
  }

  /** Rows per path column that moving a folder `move.from` to `move.to` would rewrite (reads only; folder-migration.ts). */
  countPathRows(move: PathMove): PathRewriteCount[] {
    return countPathRows(this.db, move);
  }

  /** Moves every stored path under each `move.from` to `move.to`, all in one transaction (folder-migration.ts). */
  rewritePaths(moves: PathMove[]): PathRewriteCount[] {
    return this.db.transaction(() => moves.flatMap((m) => rewritePathRows(this.db, m)))();
  }

  /** Runs `fn` as one SQLite transaction (it rolls back when `fn` throws). */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /**
   * The connection, for an add-on that keeps its own tables in native.db (the Conductor importer's marker tables). The
   * one sanctioned escape: core code uses the named methods, and tests use `rawDbForTests`.
   */
  addonDb(): InstanceType<typeof Database> {
    return this.db;
  }

  /** The connection for a store that owns its own tables here (the Room mirror's `mirror_binding`, `mirror_message`). */
  sharedDb(): SharedDb {
    return this.db as unknown as SharedDb;
  }

  /** The per-chat timeline log over this database (`timeline_events`). */
  timelineLog(): TimelineLog {
    return new TimelineLog(this.db);
  }

  /** WorkState's tables (`work_state`, `work_cursor`) over this database. */
  workTables(): WorkTables {
    return new WorkTables(this.db);
  }

  /** The one-time resumable compaction of old rows in this database (`compact.ts`). */
  runCompaction(o: Omit<CompactOptions, "db">): Promise<CompactJournal> {
    return runCompaction({ ...o, db: this.db });
  }

  // backlog and routines (the Planner's tables; it maps the rows)

  backlogRows(projectId: string): Row[] {
    return this.db
      .prepare("SELECT * FROM backlog WHERE project_id=? ORDER BY created_at DESC, id")
      .all(projectId) as Row[];
  }
  backlogRow(id: string): Row | undefined {
    return this.db.prepare("SELECT * FROM backlog WHERE id=?").get(id) as Row | undefined;
  }
  insertBacklog(id: string, projectId: string, title: string, prompt: string, createdAt: string): void {
    this.db
      .prepare("INSERT INTO backlog (id,project_id,title,prompt,created_at) VALUES (?,?,?,?,?)")
      .run(id, projectId, title, prompt, createdAt);
  }
  /** Deletes the item; returns how many rows went (0: there was none). */
  deleteBacklog(id: string): number {
    return this.db.prepare("DELETE FROM backlog WHERE id=?").run(id).changes;
  }
  routineRowsOfProject(projectId: string): Row[] {
    return this.db.prepare("SELECT * FROM routines WHERE project_id=? ORDER BY created_at, id").all(projectId) as Row[];
  }
  routineRow(id: string): Row | undefined {
    return this.db.prepare("SELECT * FROM routines WHERE id=?").get(id) as Row | undefined;
  }
  enabledRoutineRows(): Row[] {
    return this.db.prepare("SELECT * FROM routines WHERE enabled=1").all() as Row[];
  }
  insertRoutine(r: {
    id: string;
    projectId: string;
    title: string;
    prompt: string;
    schedule: string;
    agent: string;
    model: string;
    permissionMode: string;
    newWorkspace: boolean;
    enabled: boolean;
    createdAt: string;
  }): void {
    this.db
      .prepare(
        "INSERT INTO routines (id,project_id,title,prompt,schedule,agent,model,permission_mode,new_workspace,enabled,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        r.id,
        r.projectId,
        r.title,
        r.prompt,
        r.schedule,
        r.agent,
        r.model,
        r.permissionMode,
        r.newWorkspace ? 1 : 0,
        r.enabled ? 1 : 0,
        r.createdAt,
      );
  }
  updateRoutine(
    id: string,
    f: {
      title: string;
      prompt: string;
      schedule: string;
      agent: string;
      model: string;
      permissionMode: string;
      newWorkspace: boolean;
      enabled: boolean;
    },
  ): void {
    this.db
      .prepare(
        "UPDATE routines SET title=?,prompt=?,schedule=?,agent=?,model=?,permission_mode=?,new_workspace=?,enabled=? WHERE id=?",
      )
      .run(
        f.title,
        f.prompt,
        f.schedule,
        f.agent,
        f.model,
        f.permissionMode,
        f.newWorkspace ? 1 : 0,
        f.enabled ? 1 : 0,
        id,
      );
  }
  /** Deletes the routine; returns how many rows went (0: there was none). */
  deleteRoutine(id: string): number {
    return this.db.prepare("DELETE FROM routines WHERE id=?").run(id).changes;
  }
  markRoutineRan(id: string, at: string, sessionId: string): void {
    this.db
      .prepare("UPDATE routines SET last_run_at=?, last_session_id=?, last_error=NULL WHERE id=?")
      .run(at, sessionId, id);
  }
  markRoutineFailed(id: string, at: string, error: string): void {
    this.db.prepare("UPDATE routines SET last_run_at=?, last_error=? WHERE id=?").run(at, error, id);
  }

  close(): void {
    this.db.close();
  }

  // projects
  createProject(input: { name: string; rootPath: string; defaultBranch: string; kind?: ProjectKind }): ProjectRow {
    const id = randomUUID();
    const createdAt = nowIso();
    const kind = input.kind ?? "git";
    this.db
      .prepare("INSERT INTO projects (id,name,root_path,default_branch,kind,created_at) VALUES (?,?,?,?,?,?)")
      .run(id, input.name, input.rootPath, input.defaultBranch, kind, createdAt);
    return { id, name: input.name, rootPath: input.rootPath, defaultBranch: input.defaultBranch, kind, createdAt };
  }
  setProjectKind(id: string, kind: ProjectKind, defaultBranch?: string): void {
    if (defaultBranch === undefined) this.db.prepare("UPDATE projects SET kind=? WHERE id=?").run(kind, id);
    else this.db.prepare("UPDATE projects SET kind=?, default_branch=? WHERE id=?").run(kind, defaultBranch, id);
  }
  private project(r: Row | undefined): ProjectRow | null {
    return r
      ? {
          id: r.id as string,
          name: r.name as string,
          rootPath: r.root_path as string,
          defaultBranch: r.default_branch as string,
          kind: r.kind === "folder" ? "folder" : "git",
          createdAt: r.created_at as string,
        }
      : null;
  }
  getProject(id: string): ProjectRow | null {
    return this.project(this.db.prepare("SELECT * FROM projects WHERE id=?").get(id));
  }
  getProjectByRoot(rootPath: string): ProjectRow | null {
    return this.project(this.db.prepare("SELECT * FROM projects WHERE root_path=?").get(rootPath));
  }
  listProjects(): ProjectRow[] {
    return (this.db.prepare("SELECT * FROM projects ORDER BY created_at, id").all() as Row[]).map(
      (r) => this.project(r)!,
    );
  }

  /** Chats of this project that are running or waiting on the person (the host's own busy states). */
  busySessionsOfProject(projectId: string): SessionRow[] {
    const rows = this.db
      .prepare(
        `SELECT s.* FROM sessions s JOIN workspaces w ON w.id = s.workspace_id
         WHERE w.project_id = ? AND s.status IN ('working','awaiting_approval','awaiting_plan','awaiting_answer','stopping')`,
      )
      .all(projectId) as Row[];
    // A folder pond's chats have no workspace: they run in the pond's own folder.
    const inFolder = this.db
      .prepare(
        `SELECT s.* FROM sessions s JOIN projects p ON p.root_path = s.cwd
         WHERE p.id = ? AND (s.workspace_id IS NULL OR s.workspace_id = '')
           AND s.status IN ('working','awaiting_approval','awaiting_plan','awaiting_answer','stopping')`,
      )
      .all(projectId) as Row[];
    return [...rows, ...inFolder].map(session);
  }
  /**
   * Forgets a project: its row, workspace rows, settings, backlog and routines. Chats keep their rows and history with
   * the workspace link cleared. Never touches a file or git; the caller has already refused while a chat is busy.
   */
  removeProject(projectId: string): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          "UPDATE sessions SET workspace_id=NULL WHERE workspace_id IN (SELECT id FROM workspaces WHERE project_id=?)",
        )
        .run(projectId);
      for (const t of ["workspaces", "project_settings", "backlog", "routines"] as const) {
        this.db.prepare(`DELETE FROM ${t} WHERE project_id=?`).run(projectId);
      }
      this.db.prepare("DELETE FROM projects WHERE id=?").run(projectId);
    })();
  }

  // workspaces
  createWorkspace(input: {
    projectId: string;
    name: string;
    path: string;
    branch: string;
    state?: WorkspaceState;
    port?: number | null;
    /** The stream's display title, as generated or typed; absent = shown from its name. */
    title?: string | null;
  }): WorkspaceRow {
    const id = randomUUID();
    const createdAt = nowIso();
    const state = input.state ?? "ready";
    const port = input.port ?? null;
    this.db
      .prepare(
        "INSERT INTO workspaces (id,project_id,name,path,branch,state,port,created_at,title) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run(id, input.projectId, input.name, input.path, input.branch, state, port, createdAt, input.title ?? null);
    return {
      id,
      projectId: input.projectId,
      name: input.name,
      path: input.path,
      branch: input.branch,
      state,
      port,
      createdAt,
      title: input.title ?? prettifyName(input.name),
    };
  }
  private workspace(r: Row | undefined): WorkspaceRow | null {
    return r
      ? {
          id: r.id as string,
          projectId: r.project_id as string,
          name: r.name as string,
          path: r.path as string,
          branch: r.branch as string,
          state: r.state as WorkspaceState,
          port: (r.port as number | null) ?? null,
          createdAt: r.created_at as string,
          title: (r.title as string | null) || prettifyName(r.name as string),
        }
      : null;
  }
  getWorkspace(id: string): WorkspaceRow | null {
    return this.workspace(this.db.prepare("SELECT * FROM workspaces WHERE id=?").get(id));
  }
  /** The workspace whose folder is exactly `path` (usable ones first), or null. */
  workspaceByPath(path: string): WorkspaceRow | null {
    if (!path) return null;
    return this.workspace(
      this.db
        .prepare("SELECT * FROM workspaces WHERE path=? ORDER BY (state='archived'), created_at DESC, id LIMIT 1")
        .get(path),
    );
  }
  /**
   * Gives a chat with no workspace the one whose folder is its cwd. Idempotent; a chat whose cwd matches no workspace
   * is left alone. Returns how many it fixed.
   */
  adoptWorkspaces(): number {
    const changes = this.db
      .prepare(
        `UPDATE sessions SET workspace_id = (
           SELECT w.id FROM workspaces w WHERE w.path = sessions.cwd
           ORDER BY (w.state='archived'), w.created_at DESC, w.id LIMIT 1)
         WHERE (workspace_id IS NULL OR workspace_id = '')
           AND EXISTS (SELECT 1 FROM workspaces w WHERE w.path = sessions.cwd)`,
      )
      .run().changes;
    this.db
      .prepare(
        `UPDATE sessions SET branch = (SELECT w.branch FROM workspaces w WHERE w.id = sessions.workspace_id)
         WHERE branch IS NULL AND workspace_id IS NOT NULL`,
      )
      .run();
    return changes;
  }
  listWorkspaces(projectId: string): WorkspaceRow[] {
    return (
      this.db.prepare("SELECT * FROM workspaces WHERE project_id=? ORDER BY created_at, id").all(projectId) as Row[]
    ).map((r) => this.workspace(r)!);
  }
  setWorkspaceState(id: string, state: WorkspaceState): void {
    this.db.prepare("UPDATE workspaces SET state=? WHERE id=?").run(state, id);
    // An archived Stream is one no Duck is in any more.
    if (state === "archived") {
      this.ducksTable();
      this.db.prepare("DELETE FROM duck_streams WHERE workspace_id=?").run(id);
    }
  }
  workspacesInState(state: WorkspaceState): WorkspaceRow[] {
    return (this.db.prepare("SELECT * FROM workspaces WHERE state=? ORDER BY created_at, id").all(state) as Row[]).map(
      (r) => this.workspace(r)!,
    );
  }
  /** The branch this workspace merges into; null = the project's default branch. */
  getTargetBranch(id: string): string | null {
    const r = this.db.prepare("SELECT target_branch FROM workspaces WHERE id=?").get(id) as Row | undefined;
    return (r?.target_branch as string | null | undefined) ?? null;
  }
  setTargetBranch(id: string, branch: string | null): void {
    this.db.prepare("UPDATE workspaces SET target_branch=? WHERE id=?").run(branch, id);
  }

  // diff comments
  addDiffComment(input: Omit<DiffCommentRow, "id" | "createdAt" | "resolvedAt">): DiffCommentRow {
    const row: DiffCommentRow = { id: randomUUID(), createdAt: nowIso(), resolvedAt: null, ...input };
    this.db
      .prepare(
        "INSERT INTO diff_comments (id,workspace_key,session_id,file,line,body,author,created_at) VALUES (?,?,?,?,?,?,?,?)",
      )
      .run(row.id, row.workspaceKey, row.sessionId, row.file, row.line, row.body, row.author, row.createdAt);
    return row;
  }
  diffComments(workspaceKey: string, file?: string): DiffCommentRow[] {
    const rows = (
      file
        ? this.db
            .prepare(
              "SELECT * FROM diff_comments WHERE workspace_key=? AND file=? AND resolved_at IS NULL ORDER BY file, line, created_at",
            )
            .all(workspaceKey, file)
        : this.db
            .prepare(
              "SELECT * FROM diff_comments WHERE workspace_key=? AND resolved_at IS NULL ORDER BY file, line, created_at",
            )
            .all(workspaceKey)
    ) as Row[];
    return rows.map((r) => ({
      id: r.id as string,
      workspaceKey: r.workspace_key as string,
      sessionId: (r.session_id as string | null) ?? null,
      file: r.file as string,
      line: r.line as number,
      body: r.body as string,
      author: r.author as string,
      createdAt: r.created_at as string,
      resolvedAt: (r.resolved_at as string | null) ?? null,
    }));
  }
  resolveDiffComment(workspaceKey: string, id: string): boolean {
    return (
      this.db
        .prepare("UPDATE diff_comments SET resolved_at=? WHERE id=? AND workspace_key=? AND resolved_at IS NULL")
        .run(nowIso(), id, workspaceKey).changes > 0
    );
  }

  usedPorts(): number[] {
    return (this.db.prepare("SELECT port FROM workspaces WHERE port IS NOT NULL").all() as Row[]).map(
      (r) => r.port as number,
    );
  }
  setWorkspacePort(id: string, port: number): void {
    this.db.prepare("UPDATE workspaces SET port=? WHERE id=?").run(port, id);
  }
  getWorkspaceLog(id: string): string {
    const r = this.db.prepare("SELECT setup_log FROM workspaces WHERE id=?").get(id) as Row | undefined;
    return (r?.setup_log as string | undefined) ?? "";
  }
  setWorkspaceLog(id: string, log: string): void {
    this.db.prepare("UPDATE workspaces SET setup_log=? WHERE id=?").run(log, id);
  }
  /** True until the first message has had its chance to rename the branch. */
  branchRenamePending(id: string): boolean {
    const r = this.db.prepare("SELECT branch_renamed FROM workspaces WHERE id=?").get(id) as Row | undefined;
    return r ? r.branch_renamed === 0 : false;
  }
  markBranchRenamed(id: string, branch?: string): void {
    this.db
      .prepare("UPDATE workspaces SET branch_renamed=1, branch=COALESCE(?, branch) WHERE id=?")
      .run(branch ?? null, id);
    if (branch) {
      // The branch is denormalised onto the chats in this working copy and the ducks sitting in it.
      this.db.prepare("UPDATE sessions SET branch=? WHERE workspace_id=?").run(branch, id);
      this.db
        .prepare(
          "UPDATE ducks SET branch=? WHERE current_session_id IN (SELECT s.id FROM sessions s WHERE s.workspace_id=?)",
        )
        .run(branch, id);
    }
  }

  // project settings
  getProjectSettings(projectId: string): ProjectSettingsRow {
    const r = this.db.prepare("SELECT * FROM project_settings WHERE project_id=?").get(projectId) as Row | undefined;
    let prompts: ProjectSettingsRow["prompts"];
    try {
      prompts = r ? (JSON.parse(r.prompts as string) as ProjectSettingsRow["prompts"]) : {};
    } catch {
      prompts = {};
    }
    return {
      projectId,
      setupScript: (r?.setup_script as string | null | undefined) ?? null,
      runScript: (r?.run_script as string | null | undefined) ?? null,
      archiveScript: (r?.archive_script as string | null | undefined) ?? null,
      branchPrefix: (r?.branch_prefix as string | null | undefined) ?? null,
      mergeMethod: (r?.merge_method as MergeMethod | null | undefined) ?? null,
      reviewModel: (r?.review_model as string | null | undefined) ?? null,
      reviewEffort: (r?.review_effort as string | null | undefined) ?? null,
      cloneDependencies: r?.clone_dependencies === 0 ? false : r?.clone_dependencies === 1 ? true : null,
      autoCompactTokens: typeof r?.auto_compact_tokens === "number" ? r.auto_compact_tokens : null,
      askBeforeStarting: r?.ask_before_starting === 0 ? false : r?.ask_before_starting === 1 ? true : null,
      maxWorkingDucks: typeof r?.max_working_ducks === "number" ? r.max_working_ducks : null,
      prompts,
    };
  }
  /** The setup the Pond last started a Duck with (`pond-setup.ts`), as stored JSON; null when none. */
  getPondSetupJson(projectId: string): string | null {
    const r = this.db.prepare("SELECT last_setup FROM project_settings WHERE project_id=?").get(projectId) as
      | { last_setup: string | null }
      | undefined;
    return r?.last_setup ?? null;
  }
  /** Remembers (or with null forgets) the Pond's setup. Touches only its own column, so a settings save never loses it. */
  savePondSetupJson(projectId: string, json: string | null): void {
    this.db
      .prepare(
        `INSERT INTO project_settings (project_id,last_setup) VALUES (?,?)
         ON CONFLICT(project_id) DO UPDATE SET last_setup=excluded.last_setup`,
      )
      .run(projectId, json);
  }
  saveProjectSettings(s: ProjectSettingsRow): void {
    this.db
      .prepare(
        `INSERT INTO project_settings (project_id,setup_script,run_script,archive_script,branch_prefix,merge_method,prompts,review_model,review_effort,clone_dependencies,auto_compact_tokens,ask_before_starting,max_working_ducks)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(project_id) DO UPDATE SET setup_script=excluded.setup_script, run_script=excluded.run_script,
           archive_script=excluded.archive_script, branch_prefix=excluded.branch_prefix,
           merge_method=excluded.merge_method, prompts=excluded.prompts,
           review_model=excluded.review_model, review_effort=excluded.review_effort,
           clone_dependencies=excluded.clone_dependencies, auto_compact_tokens=excluded.auto_compact_tokens,
           ask_before_starting=excluded.ask_before_starting, max_working_ducks=excluded.max_working_ducks`,
      )
      .run(
        s.projectId,
        s.setupScript,
        s.runScript,
        s.archiveScript,
        s.branchPrefix,
        s.mergeMethod,
        JSON.stringify(s.prompts),
        s.reviewModel,
        s.reviewEffort,
        s.cloneDependencies === null ? null : s.cloneDependencies ? 1 : 0,
        s.autoCompactTokens,
        s.askBeforeStarting === null ? null : s.askBeforeStarting ? 1 : 0,
        s.maxWorkingDucks,
      );
  }

  // sessions
  createSession(input: NewSession): SessionRow {
    const id = randomUUID();
    const at = nowIso();
    // A caller that names only the folder still gets the workspace that folder is.
    const workspaceId = input.workspaceId || this.workspaceByPath(input.cwd)?.id || null;
    this.db
      .prepare(
        `INSERT INTO sessions (id,workspace_id,cwd,agent,title,model,effort,permission_mode,status,created_at,updated_at,branch,role_name,role_tools)
         VALUES (?,?,?,?,?,?,?,?,'idle',?,?,?,?,?)`,
      )
      .run(
        id,
        workspaceId,
        input.cwd,
        input.agent,
        input.title ?? null,
        input.model,
        input.effort ?? null,
        input.permissionMode,
        at,
        at,
        (workspaceId ? this.getWorkspace(workspaceId)?.branch : null) ?? null,
        input.roleName ?? null,
        input.roleName ? (input.roleTools ?? []).join(",") : null,
      );
    return this.getSession(id)!;
  }
  getSession(id: string): SessionRow | null {
    const r = this.db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions WHERE id=?`).get(id) as Row | undefined;
    return r ? session(r) : null;
  }
  listSessions(): SessionRow[] {
    return (this.db.prepare(`SELECT ${SESSION_COLUMNS} FROM sessions ORDER BY updated_at DESC, id`).all() as Row[]).map(
      session,
    );
  }
  /** Native ids of chats closed in the host and imported (marker table may not exist). */
  closedImportedIds(): Set<string> {
    const has = this.db
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='imported_conductor_sessions'")
      .get();
    if (!has) return new Set();
    const rows = this.db.prepare("SELECT native_id FROM imported_conductor_sessions WHERE hidden = 1").all() as Row[];
    return new Set(rows.map((r) => r.native_id as string));
  }
  setStatus(id: string, status: SessionStatus, endedTurn = false): void {
    const at = nowIso();
    this.db
      .prepare(
        // The failure stays seen only while the chat stays failed: any other status, or a fresh error after one, counts anew.
        "UPDATE sessions SET error_seen_at=CASE WHEN ?='error' AND status='error' THEN error_seen_at END, status=?, updated_at=?, last_turn_ended_at=COALESCE(?, last_turn_ended_at) WHERE id=?",
      )
      .run(status, status, at, endedTurn ? at : null, id);
  }
  /** The person opened or dismissed this chat's failure. False when the chat is not failed (nothing to dismiss). */
  acknowledgeError(id: string): boolean {
    return (
      this.db
        .prepare("UPDATE sessions SET error_seen_at=? WHERE id=? AND status='error' AND error_seen_at IS NULL")
        .run(nowIso(), id).changes > 0
    );
  }
  /** The words of the chat's latest failure row (`system/error`), for the Duck badge and the Needs-you list. */
  latestErrorText(id: string): string | null {
    const r = this.db
      .prepare(
        "SELECT payload FROM messages WHERE session_id=? AND kind='system/error' AND hidden=0 ORDER BY seq DESC LIMIT 1",
      )
      .get(id) as Row | undefined;
    if (!r) return null;
    try {
      const text = (JSON.parse(r.payload as string) as { text?: unknown }).text;
      return typeof text === "string" && text.trim() ? text.trim() : null;
    } catch {
      return null;
    }
  }
  setAgentSessionId(id: string, agentSessionId: string): void {
    this.db.prepare("UPDATE sessions SET agent_session_id=? WHERE id=?").run(agentSessionId, id);
  }
  /** Points a chat (and the duck it is the current chat of) at another folder, keeping its history and its place in time. */
  moveSessionPlace(
    id: string,
    place: { cwd: string; workspaceId: string | null; branch: string | null },
    /** The duck's joined Stream when it differs from the chat's place (a duck in Main keeps its old branch). */
    duckBranch: string | null = place.branch,
  ): void {
    this.ducksTable();
    this.db.transaction(() => {
      this.db
        .prepare("UPDATE sessions SET cwd=?, workspace_id=?, branch=? WHERE id=?")
        .run(place.cwd, place.workspaceId, place.branch, id);
      this.db.prepare("UPDATE ducks SET branch=? WHERE current_session_id=?").run(duckBranch, id);
      if (place.workspaceId) {
        const duck = this.db.prepare("SELECT id FROM ducks WHERE current_session_id=?").get(id) as Row | undefined;
        if (duck) this.joinDuckStream(duck.id as string, place.workspaceId, "place");
      }
      this.leavePlaceStreams(id, place.workspaceId);
    })();
  }

  clearAgentSessionId(id: string): void {
    this.db.prepare("UPDATE sessions SET agent_session_id=NULL WHERE id=?").run(id);
  }
  setPermissionMode(id: string, mode: string): void {
    this.db.prepare("UPDATE sessions SET permission_mode=?, updated_at=? WHERE id=?").run(mode, nowIso(), id);
  }
  setModel(id: string, model: string, effort: string | null): void {
    this.db.prepare("UPDATE sessions SET model=?, effort=?, updated_at=? WHERE id=?").run(model, effort, nowIso(), id);
  }
  /** Archives (an ISO time) or unarchives (null) one chat; updated_at is left alone so it keeps its place in time. */
  setArchivedAt(id: string, at: string | null): void {
    this.db.prepare("UPDATE sessions SET archived_at=? WHERE id=?").run(at, id);
  }
  /** The person's own title: replaces any earlier one, automatic or not. */
  setTitle(id: string, title: string): void {
    this.db.prepare("UPDATE sessions SET title=?, title_auto=0 WHERE id=?").run(title, id);
  }
  /** An automatic title: only into a chat with no title, so a person's name (or an earlier one) is never replaced. */
  setAutoTitle(id: string, title: string): boolean {
    return (
      this.db.prepare("UPDATE sessions SET title=?, title_auto=1 WHERE id=? AND title IS NULL").run(title, id)
        .changes === 1
    );
  }
  /**
   * Swaps an automatic title for a better one. Only when the title is still `expected` and the person has not set it
   * (title_auto is 1, or never recorded for an older chat), so a rename that races the model call always wins.
   */
  replaceAutoTitle(id: string, expected: string | null, title: string): boolean {
    return (
      this.db
        .prepare(
          "UPDATE sessions SET title=?, title_auto=1 WHERE id=? AND title IS ? AND (title_auto IS NULL OR title_auto=1)",
        )
        .run(title, id, expected).changes === 1
    );
  }
  /** True when the person typed the title (title_auto 0); an older chat that never recorded it is not. */
  titleIsMine(id: string): boolean {
    const r = this.db.prepare("SELECT title, title_auto FROM sessions WHERE id=?").get(id) as Row | undefined;
    return !!r?.title && r.title_auto === 0;
  }
  /** The role a chat started with and its allowed tool kinds; null for a chat with no role (nothing is refused). */
  roleOf(id: string): { name: string; tools: string[] } | null {
    const r = this.db.prepare("SELECT role_name, role_tools FROM sessions WHERE id=?").get(id) as Row | undefined;
    if (typeof r?.role_name !== "string" || !r.role_name) return null;
    const tools = typeof r.role_tools === "string" ? r.role_tools.split(",").filter(Boolean) : [];
    return { name: r.role_name, tools };
  }
  /** How far a chat's re-titling has got: 0 none, 1 after its first real work, 2 at Task done. */
  titleStage(id: string): number {
    const r = this.db.prepare("SELECT title_stage FROM sessions WHERE id=?").get(id) as Row | undefined;
    return typeof r?.title_stage === "number" ? r.title_stage : 0;
  }
  setTitleStage(id: string, stage: number): void {
    this.db.prepare("UPDATE sessions SET title_stage=? WHERE id=?").run(stage, id);
  }
  /** How many tool calls the agent made in the chat (its own, not a helper's). */
  toolUseCount(id: string): number {
    const r = this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM messages WHERE session_id=? AND role='agent' AND kind='assistant'
           AND payload LIKE '%"type":"tool_use"%' AND payload NOT LIKE '%"parent_tool_use_id":"%'`,
      )
      .get(id) as Row;
    return Number(r.n);
  }
  /** The newest plain-text reply of the agent, if any. */
  lastAgentText(id: string): string | null {
    const rows = this.db
      .prepare(
        `SELECT payload FROM messages WHERE session_id=? AND role='agent' AND kind='assistant'
           AND payload NOT LIKE '%"parent_tool_use_id":"%' ORDER BY seq DESC LIMIT 12`,
      )
      .all(id) as Row[];
    for (const r of rows) {
      const c = (JSON.parse(r.payload as string) as { message?: { content?: unknown } }).message?.content;
      const text =
        typeof c === "string"
          ? c
          : Array.isArray(c)
            ? (c as { type?: string; text?: string }[])
                .filter((b) => b?.type === "text" && typeof b.text === "string")
                .map((b) => b.text)
                .join("\n")
            : "";
      if (text.trim()) return text;
    }
    return null;
  }
  /** Remembers that a title was attempted for this chat, so a failure is not retried at every start. */
  markTitleTried(id: string): void {
    this.db.prepare("UPDATE sessions SET title_tried=1 WHERE id=?").run(id);
  }
  titleTried(id: string): boolean {
    const r = this.db.prepare("SELECT title_tried FROM sessions WHERE id=?").get(id) as Row | undefined;
    return r?.title_tried === 1;
  }
  /** The text of a chat's first user message, if it has one. */
  firstUserText(id: string): string | null {
    const r = this.db
      .prepare(
        "SELECT payload FROM messages WHERE session_id=? AND role='user' AND kind='user/text' ORDER BY seq LIMIT 1",
      )
      .get(id) as Row | undefined;
    if (!r) return null;
    const p = JSON.parse(r.payload as string) as { text?: unknown };
    return typeof p.text === "string" && p.text.trim() ? p.text : null;
  }

  // messages
  /** Rewrites one row's payload in place (a compaction row moves from running to done); the row keeps its seq and time. */
  updateMessagePayload(seq: number, payload: unknown): void {
    cachedStmt(this.db, "UPDATE messages SET payload=? WHERE seq=?").run(JSON.stringify(payload ?? null), seq);
  }

  appendMessage(
    sessionId: string,
    role: MessageRow["role"],
    kind: string,
    payload: unknown,
    author?: MessageAuthor,
    /**
     * Housekeeping: Squeak's own bookkeeping, not something that happened in the chat. `quiet` leaves the chat's
     * last activity alone (a note must never make a finished chat look new); `hidden` also keeps the row out of
     * every feed (it stays in the table).
     */
    housekeeping?: { quiet?: boolean; hidden?: boolean },
  ): MessageRow {
    const createdAt = nowIso();
    // Screenshots and huge outputs stay in the agent's own transcript; the row keeps what a surface draws.
    if (role === "agent") payload = compactPayload(kind, payload) ?? payload;
    const info = cachedStmt(
      this.db,
      "INSERT INTO messages (session_id,role,kind,payload,created_at,author_id,author_name,author_kind) VALUES (?,?,?,?,?,?,?,?)",
    ).run(
      sessionId,
      role,
      kind,
      JSON.stringify(payload ?? null),
      createdAt,
      author?.id ?? null,
      author?.name ?? null,
      author?.kind ?? null,
    );
    if (housekeeping?.hidden) cachedStmt(this.db, "UPDATE messages SET hidden=1 WHERE seq=?").run(info.lastInsertRowid);
    if (!housekeeping?.quiet && !housekeeping?.hidden)
      cachedStmt(this.db, "UPDATE sessions SET updated_at=? WHERE id=?").run(createdAt, sessionId);
    if (this.ftsAvailable) {
      const text = searchableText(kind, payload);
      if (text) {
        try {
          cachedStmt(this.db, "INSERT INTO search_fts (rowid,text,session_id) VALUES (?,?,?)").run(
            Number(info.lastInsertRowid),
            text,
            sessionId,
          );
        } catch {
          /* the index is a convenience; never fail a message for it */
        }
      }
    }
    return {
      seq: Number(info.lastInsertRowid),
      sessionId,
      role,
      kind,
      payload,
      createdAt,
      ...(author ? { author } : {}),
    };
  }
  /**
   * `skipKinds`: row kinds left out. A reader that draws no init, progress or rate-limit rows asks not to carry their
   * payloads: a chat's `system/init` rows are 27 KB each and its task progress rows number in the thousands.
   */
  messagesAfter(sessionId: string, after = 0, limit = 500, skipKinds: readonly string[] = []): MessageRow[] {
    const skip = skipKinds.slice(0, 24);
    const not = skip.length > 0 ? ` AND kind NOT IN (${skip.map(() => "?").join(",")})` : "";
    return (
      this.db
        .prepare(`SELECT * FROM messages WHERE session_id=? AND seq>? AND hidden=0${not} ORDER BY seq LIMIT ?`)
        .all(sessionId, after, ...skip, Math.max(1, Math.min(limit, 5000))) as Row[]
    ).map((r) => ({
      seq: r.seq as number,
      sessionId: r.session_id as string,
      role: r.role as MessageRow["role"],
      kind: r.kind as string,
      payload: JSON.parse(r.payload as string),
      createdAt: r.created_at as string,
      ...authorOf(r),
    }));
  }
  /**
   * The rows a restarted host rebuilds a chat's helpers from: the agent's own launch, result, task and notification
   * rows since `sinceIso`, oldest first (a helper's own sidechain rows are left out: they are the bulk).
   */
  helperRows(sessionId: string, sinceIso: string, limit = 20_000): MessageRow[] {
    const rows = this.db
      .prepare(
        `SELECT seq, session_id, role, kind, payload, created_at, author_id, author_name, author_kind FROM messages INDEXED BY messages_session_created
           WHERE session_id=? AND role='agent' AND created_at>=?
           AND (kind='assistant' OR kind='user' OR kind LIKE 'system/task_%')
           AND payload NOT LIKE '%"parent_tool_use_id":"%'
         ORDER BY seq DESC LIMIT ?`,
      )
      .all(sessionId, sinceIso, limit) as Row[];
    return rows.reverse().map((r) => ({
      seq: r.seq as number,
      sessionId: r.session_id as string,
      role: r.role as MessageRow["role"],
      kind: r.kind as string,
      payload: JSON.parse(r.payload as string),
      createdAt: r.created_at as string,
      ...authorOf(r),
    }));
  }
  /** The newest `limit` rows with seq < `before` (no bound when null), oldest first: a chat's tail, and the page before a cursor. */
  messagesBefore(sessionId: string, before: number | null, limit = 500): MessageRow[] {
    const rows = this.db
      .prepare("SELECT * FROM messages WHERE session_id=? AND seq<? AND hidden=0 ORDER BY seq DESC LIMIT ?")
      .all(sessionId, before ?? Number.MAX_SAFE_INTEGER, Math.max(1, Math.min(limit, 5000))) as Row[];
    return rows.reverse().map((r) => ({
      seq: r.seq as number,
      sessionId: r.session_id as string,
      role: r.role as MessageRow["role"],
      kind: r.kind as string,
      payload: JSON.parse(r.payload as string),
      createdAt: r.created_at as string,
      ...authorOf(r),
    }));
  }
  /** Whether anyone other than the owner (a pond member) has written in this chat. */
  hasGuestAuthor(sessionId: string): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM messages WHERE session_id=? AND author_id IS NOT NULL AND (author_kind IS NULL OR author_kind='person') LIMIT 1",
        )
        .get(sessionId) !== undefined
    );
  }
  lastSeq(sessionId: string): number {
    const r = cachedStmt(this.db, "SELECT MAX(seq) AS m FROM messages WHERE session_id=?").get(sessionId) as Row;
    return (r.m as number | null) ?? 0;
  }
  /** Drop a session's messages up to `seq`; a stream asking from before that must reset. */
  pruneMessages(sessionId: string, throughSeq: number): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM messages WHERE session_id=? AND seq<=?").run(sessionId, throughSeq);
      if (this.ftsAvailable)
        this.db.prepare("DELETE FROM search_fts WHERE session_id=? AND rowid<=?").run(sessionId, throughSeq);
      this.db
        .prepare("UPDATE sessions SET pruned_through=MAX(pruned_through, ?) WHERE id=?")
        .run(throughSeq, sessionId);
    })();
  }

  // turns (checkpoints per turn)
  private turn(r: Row): TurnRow {
    return {
      sessionId: r.session_id as string,
      n: r.n as number,
      text: r.text as string,
      startSeq: r.start_seq as number,
      endSeq: (r.end_seq as number | null) ?? null,
      startCommit: (r.start_commit as string | null) ?? null,
      endCommit: (r.end_commit as string | null) ?? null,
      createdAt: r.created_at as string,
    };
  }
  addTurn(sessionId: string, text: string, startSeq: number): TurnRow {
    const r = this.db.prepare("SELECT MAX(n) AS m FROM turns WHERE session_id=?").get(sessionId) as Row;
    const n = ((r.m as number | null) ?? 0) + 1;
    this.db
      .prepare("INSERT INTO turns (session_id,n,text,start_seq,created_at) VALUES (?,?,?,?,?)")
      .run(sessionId, n, text, startSeq, nowIso());
    return this.getTurn(sessionId, n)!;
  }
  getTurn(sessionId: string, n: number): TurnRow | null {
    const r = this.db.prepare("SELECT * FROM turns WHERE session_id=? AND n=?").get(sessionId, n) as Row | undefined;
    return r ? this.turn(r) : null;
  }
  listTurns(sessionId: string): TurnRow[] {
    return (this.db.prepare("SELECT * FROM turns WHERE session_id=? ORDER BY n").all(sessionId) as Row[]).map((r) =>
      this.turn(r),
    );
  }
  /** The newest turn that has not ended. */
  openTurn(sessionId: string): TurnRow | null {
    const r = this.db
      .prepare("SELECT * FROM turns WHERE session_id=? AND end_seq IS NULL ORDER BY n DESC LIMIT 1")
      .get(sessionId) as Row | undefined;
    return r ? this.turn(r) : null;
  }
  setTurnStartCommit(sessionId: string, n: number, commit: string | null): void {
    this.db.prepare("UPDATE turns SET start_commit=? WHERE session_id=? AND n=?").run(commit, sessionId, n);
  }
  endTurn(sessionId: string, n: number, endSeq: number, commit: string | null): void {
    this.db
      .prepare("UPDATE turns SET end_seq=?, end_commit=? WHERE session_id=? AND n=?")
      .run(endSeq, commit, sessionId, n);
  }
  clearTurnCommits(sessionId: string): void {
    this.db.prepare("UPDATE turns SET start_commit=NULL, end_commit=NULL WHERE session_id=?").run(sessionId);
    this.db.prepare("DELETE FROM turn_files WHERE session_id=?").run(sessionId);
  }
  /** The files a turn changed, stored once the turn's checkpoints exist. */
  setTurnFiles(sessionId: string, n: number, files: FileChange[]): void {
    this.db
      .prepare("INSERT OR REPLACE INTO turn_files (session_id, n, files) VALUES (?,?,?)")
      .run(sessionId, n, JSON.stringify(files));
  }
  /** Stored files per turn number; a turn with no entry has not been worked out yet. */
  turnFiles(sessionId: string): Map<number, FileChange[]> {
    const out = new Map<number, FileChange[]>();
    for (const r of this.db.prepare("SELECT n, files FROM turn_files WHERE session_id=?").all(sessionId) as Row[]) {
      try {
        out.set(r.n as number, JSON.parse(r.files as string) as FileChange[]);
      } catch {
        // an unreadable row reads as not computed: the backfill writes it again
      }
    }
    return out;
  }
  /** Turns with both checkpoints and no stored files, newest first: what the background fill works through. */
  turnsMissingFiles(limit: number): Array<{ sessionId: string; n: number; startCommit: string; endCommit: string }> {
    return (
      this.db
        .prepare(
          `SELECT t.session_id, t.n, t.start_commit, t.end_commit FROM turns t
           LEFT JOIN turn_files f ON f.session_id=t.session_id AND f.n=t.n
           WHERE t.start_commit IS NOT NULL AND t.end_commit IS NOT NULL AND f.n IS NULL
           ORDER BY t.created_at DESC LIMIT ?`,
        )
        .all(limit) as Row[]
    ).map((r) => ({
      sessionId: r.session_id as string,
      n: r.n as number,
      startCommit: r.start_commit as string,
      endCommit: r.end_commit as string,
    }));
  }
  /** A fork's copy of an earlier chat's turn: same text and range (already remapped), no checkpoints. */
  copyTurn(sessionId: string, t: { n: number; text: string; startSeq: number; endSeq: number | null }): void {
    this.db
      .prepare("INSERT INTO turns (session_id,n,text,start_seq,end_seq,created_at) VALUES (?,?,?,?,?,?)")
      .run(sessionId, t.n, t.text, t.startSeq, t.endSeq, nowIso());
  }

  // requests
  createRequest(sessionId: string, kind: RequestKind, payload: unknown): RequestRow {
    const id = randomUUID();
    const createdAt = nowIso();
    this.db
      .prepare("INSERT INTO requests (id,session_id,kind,payload,created_at) VALUES (?,?,?,?,?)")
      .run(id, sessionId, kind, JSON.stringify(payload ?? null), createdAt);
    return { id, sessionId, kind, payload, createdAt, resolvedAt: null, resolution: null };
  }
  getRequest(id: string): RequestRow | null {
    const r = this.db.prepare("SELECT * FROM requests WHERE id=?").get(id) as Row | undefined;
    return r ? request(r) : null;
  }
  openRequests(sessionId?: string): RequestRow[] {
    const rows = (
      sessionId
        ? this.db
            .prepare("SELECT * FROM requests WHERE resolved_at IS NULL AND session_id=? ORDER BY created_at")
            .all(sessionId)
        : this.db.prepare("SELECT * FROM requests WHERE resolved_at IS NULL ORDER BY created_at").all()
    ) as Row[];
    return rows.map(request);
  }
  /** A chat's newest `limit` requests, open and answered, oldest first (the Room's thread panel). */
  recentRequests(sessionId: string, limit = 60): RequestRow[] {
    const rows = this.db
      .prepare("SELECT * FROM requests WHERE session_id=? ORDER BY created_at DESC, rowid DESC LIMIT ?")
      .all(sessionId, limit) as Row[];
    return rows.map(request).reverse();
  }
  /** False when it was already resolved. */
  resolveRequest(id: string, resolution: Resolution): boolean {
    const info = this.db
      .prepare("UPDATE requests SET resolved_at=?, resolution=? WHERE id=? AND resolved_at IS NULL")
      .run(nowIso(), JSON.stringify(resolution), id);
    return info.changes === 1;
  }

  // allow rules ("Allow for this session")
  addRule(sessionId: string, rule: AllowRule): RuleRow {
    this.db
      .prepare("INSERT OR IGNORE INTO session_rules (id,session_id,kind,value,created_at) VALUES (?,?,?,?,?)")
      .run(randomUUID(), sessionId, rule.kind, rule.value, nowIso());
    return this.listRules(sessionId).find((r) => r.kind === rule.kind && r.value === rule.value)!;
  }
  listRules(sessionId: string): RuleRow[] {
    return (
      this.db
        .prepare("SELECT * FROM session_rules WHERE session_id=? ORDER BY created_at, rowid")
        .all(sessionId) as Row[]
    ).map((r) => ({
      id: r.id as string,
      sessionId: r.session_id as string,
      kind: r.kind as AllowRule["kind"],
      value: r.value as string,
      createdAt: r.created_at as string,
    }));
  }
  removeRule(sessionId: string, ruleId: string): boolean {
    return (
      this.db.prepare("DELETE FROM session_rules WHERE id=? AND session_id=?").run(ruleId, sessionId).changes === 1
    );
  }

  // queue
  enqueue(sessionId: string, text: string, author?: MessageAuthor, clientNonce?: string, room?: boolean): QueueRow {
    const id = randomUUID();
    const createdAt = nowIso();
    this.db
      .prepare(
        "INSERT INTO queue (id,session_id,text,created_at,author_id,author_name,author_kind,client_nonce,room) VALUES (?,?,?,?,?,?,?,?,?)",
      )
      .run(
        id,
        sessionId,
        text,
        createdAt,
        author?.id ?? null,
        author?.name ?? null,
        author?.kind ?? null,
        clientNonce ?? null,
        room ? 1 : 0,
      );
    return {
      id,
      sessionId,
      text,
      createdAt,
      ...(author ? { author } : {}),
      ...(clientNonce ? { clientNonce } : {}),
      ...(room ? { room: true as const } : {}),
    };
  }
  queued(sessionId: string): QueueRow[] {
    return (
      this.db.prepare("SELECT * FROM queue WHERE session_id=? ORDER BY created_at, rowid").all(sessionId) as Row[]
    ).map((r) => ({
      id: r.id as string,
      sessionId: r.session_id as string,
      text: r.text as string,
      createdAt: r.created_at as string,
      ...(r.held === 1 ? { held: true } : {}),
      ...(r.room === 1 ? { room: true as const } : {}),
      ...(typeof r.client_nonce === "string" && r.client_nonce ? { clientNonce: r.client_nonce } : {}),
      ...authorOf(r),
    }));
  }
  getQueued(sessionId: string, queueId: string): QueueRow | null {
    return this.queued(sessionId).find((q) => q.id === queueId) ?? null;
  }
  /** False when it was not there (already sent or removed). */
  removeQueued(sessionId: string, queueId: string): boolean {
    return this.db.prepare("DELETE FROM queue WHERE id=? AND session_id=?").run(queueId, sessionId).changes === 1;
  }
  updateQueued(sessionId: string, queueId: string, text: string): boolean {
    return (
      this.db.prepare("UPDATE queue SET text=? WHERE id=? AND session_id=?").run(text, queueId, sessionId).changes === 1
    );
  }
  /** Holds (or releases) a queued message that is being edited; a held one is skipped by `dequeue`. */
  holdQueued(sessionId: string, queueId: string, held: boolean): boolean {
    return (
      this.db.prepare("UPDATE queue SET held=? WHERE id=? AND session_id=?").run(held ? 1 : 0, queueId, sessionId)
        .changes === 1
    );
  }
  dequeue(sessionId: string): QueueRow | null {
    const first = this.queued(sessionId).find((q) => !q.held);
    if (!first) return null;
    this.db.prepare("DELETE FROM queue WHERE id=?").run(first.id);
    return first;
  }

  addRoomPost(
    input: Omit<
      RoomPostRow,
      | "seq"
      | "id"
      | "detail"
      | "replyTo"
      | "canvases"
      | "summary"
      | "fullBody"
      | "card"
      | "threadOf"
      | "editedAt"
      | "deletedAt"
      | "streamRef"
      | "context"
    > & {
      threadOf?: string | null;
      id?: string;
      detail?: string | null;
      replyTo?: string | null;
      canvases?: string | null;
      summary?: string | null;
      fullBody?: string | null;
      card?: string | null;
      streamRef?: string | null;
      context?: string | null;
    },
  ): RoomPostRow {
    const id = input.id ?? randomUUID();
    // 19.1 (flag `roomPostThreads`): a reply joins its parent's thread; off, no post gets a thread.
    const threadOf =
      input.threadOf ?? (flag("roomPostThreads") && input.replyTo ? this.threadRootOf(input.replyTo) : null);
    const info = this.db
      .prepare(
        `INSERT INTO room_posts (id, project_id, author_kind, author_id, author_name, session_id, kind, level, text, to_session_id, detail, reply_to, canvases, summary, full_body, card, thread_of, stream_ref, context, at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        id,
        input.projectId,
        input.authorKind,
        input.authorId,
        input.authorName,
        input.sessionId,
        input.kind,
        input.level,
        input.text,
        input.toSessionId,
        input.detail ?? null,
        input.replyTo ?? null,
        input.canvases ?? null,
        input.summary ?? null,
        input.fullBody ?? null,
        input.card ?? null,
        threadOf,
        input.streamRef ?? null,
        input.context ?? null,
        input.at,
      );
    const seq = Number(info.lastInsertRowid);
    this.db
      .prepare(
        `DELETE FROM room_posts WHERE project_id=? AND seq <= COALESCE(
           (SELECT seq FROM room_posts WHERE project_id=? ORDER BY seq DESC LIMIT 1 OFFSET ?), 0)`,
      )
      .run(input.projectId, input.projectId, ROOM_KEEP_POSTS);
    this.dropOrphanReactions();
    return {
      ...input,
      id,
      seq,
      threadOf,
      editedAt: null,
      deletedAt: null,
      detail: input.detail ?? null,
      replyTo: input.replyTo ?? null,
      canvases: input.canvases ?? null,
      summary: input.summary ?? null,
      fullBody: input.fullBody ?? null,
      card: input.card ?? null,
      streamRef: input.streamRef ?? null,
      context: input.context ?? null,
    };
  }

  /** `since`: the first `limit` posts after it; `before`: the newest `limit` before it; neither: the newest. Oldest first. */
  roomPosts(projectId: string, opts: { since?: number; before?: number; limit: number }): RoomPostRow[] {
    const rows =
      opts.since !== undefined
        ? (this.db
            .prepare("SELECT * FROM room_posts WHERE project_id=? AND seq>? ORDER BY seq ASC LIMIT ?")
            .all(projectId, opts.since, opts.limit) as Row[])
        : (
            this.db
              .prepare("SELECT * FROM room_posts WHERE project_id=? AND seq<? ORDER BY seq DESC LIMIT ?")
              .all(projectId, opts.before ?? Number.MAX_SAFE_INTEGER, opts.limit) as Row[]
          ).reverse();
    return rows.map(roomPostRow);
  }

  /** 19.5: a thread's posts, the thread's first post and every reply in it, oldest first. */
  roomThreadPosts(projectId: string, threadId: string): RoomPostRow[] {
    return (
      this.db
        .prepare("SELECT * FROM room_posts WHERE project_id=? AND (id=? OR thread_of=?) ORDER BY seq ASC LIMIT 500")
        .all(projectId, threadId, threadId) as Row[]
    ).map(roomPostRow);
  }

  /** The Room messages addressed to a chat (`to_session_id`), newest `limit`, oldest first. */
  roomPostsTo(sessionId: string, limit = 100): RoomPostRow[] {
    return (
      this.db
        .prepare("SELECT * FROM room_posts WHERE to_session_id=? AND kind='message' ORDER BY seq DESC LIMIT ?")
        .all(sessionId, limit) as Row[]
    )
      .map(roomPostRow)
      .reverse();
  }

  deleteRoomPost(id: string): void {
    this.db.prepare("DELETE FROM room_posts WHERE id=?").run(id);
    this.db.prepare("DELETE FROM room_post_reactions WHERE post_id=?").run(id);
  }

  /** Reactions of posts the room no longer keeps go with them. */
  private dropOrphanReactions(): void {
    this.db.prepare("DELETE FROM room_post_reactions WHERE post_id NOT IN (SELECT id FROM room_posts)").run();
  }

  /**
   * The id of the post that starts the thread a reply to `replyTo` joins: that post's own thread, else the post itself
   * (a reply to a reply stays in the root's thread). Follows `reply_to` up at most 50 steps (a cycle cannot loop); when the
   * post is gone it is `replyTo` itself.
   */
  threadRootOf(replyTo: string): string {
    let id = replyTo;
    for (let i = 0; i < 50; i++) {
      const r = this.db.prepare("SELECT thread_of, reply_to FROM room_posts WHERE id=?").get(id) as Row | undefined;
      if (!r) return id;
      if (r.thread_of) return r.thread_of as string;
      if (!r.reply_to || r.reply_to === id) return id;
      id = r.reply_to as string;
    }
    return id;
  }

  /** 19.2: how many live replies a thread has and its newest one (null with none). Deleted posts do not count. */
  threadReplyStats(threadId: string): { count: number; last: RoomPostRow | null } {
    const count = (
      this.db
        .prepare("SELECT COUNT(*) AS n FROM room_posts WHERE thread_of=? AND deleted_at IS NULL")
        .get(threadId) as {
        n: number;
      }
    ).n;
    const r = this.db
      .prepare("SELECT * FROM room_posts WHERE thread_of=? AND deleted_at IS NULL ORDER BY seq DESC LIMIT 1")
      .get(threadId) as Row | undefined;
    return { count, last: r ? roomPostRow(r) : null };
  }

  /** 19.1: one person's reaction to a post, on or off. True when it changed. A post that is not there takes none. */
  setPostReaction(postId: string, actorId: string, emoji: string, on: boolean, at: number): boolean {
    if (on) {
      if (!this.db.prepare("SELECT 1 FROM room_posts WHERE id=?").get(postId)) return false;
      return (
        this.db
          .prepare("INSERT OR IGNORE INTO room_post_reactions (post_id, actor_id, emoji, at) VALUES (?,?,?,?)")
          .run(postId, actorId, emoji, at).changes === 1
      );
    }
    return (
      this.db
        .prepare("DELETE FROM room_post_reactions WHERE post_id=? AND actor_id=? AND emoji=?")
        .run(postId, actorId, emoji).changes === 1
    );
  }

  /** The reactions of these posts, `{ postId: { emoji: [actor ids, earliest first] } }`; a post with none is absent. */
  postReactions(postIds: readonly string[]): Map<string, Record<string, string[]>> {
    const out = new Map<string, Record<string, string[]>>();
    const sel = this.db.prepare(
      "SELECT actor_id, emoji FROM room_post_reactions WHERE post_id=? ORDER BY at, actor_id",
    );
    for (const id of postIds) {
      const rows = sel.all(id) as Array<{ actor_id: string; emoji: string }>;
      if (rows.length === 0) continue;
      const by: Record<string, string[]> = {};
      for (const r of rows) {
        Object.defineProperty(by, r.emoji, {
          value: [...(by[r.emoji] ?? []), r.actor_id],
          enumerable: true,
          writable: true,
          configurable: true,
        });
      }
      out.set(id, by);
    }
    return out;
  }

  /** 19.1: the author's edit. True when the post is there, not deleted, and the text changed. */
  editRoomPost(id: string, text: string, at: number): boolean {
    return (
      this.db
        .prepare("UPDATE room_posts SET text=?, card=NULL, edited_at=? WHERE id=? AND deleted_at IS NULL AND text<>?")
        .run(text, at, id, text).changes === 1
    );
  }

  /**
   * 16.2b: Squeak rewrites the text of a line it wrote on a Duck's behalf (a trace line grows with the Duck's next change).
   * Not an edit: `edited_at` stays unset, so no reader shows "(edited)". True when the post is there, not deleted, and the
   * text changed.
   */
  updateRoomPostText(id: string, text: string): boolean {
    return (
      this.db.prepare("UPDATE room_posts SET text=? WHERE id=? AND deleted_at IS NULL AND text<>?").run(text, id, text)
        .changes === 1
    );
  }

  /** 17.3: a model-written hand-off line gets its card (the post's text stays the whole message). True when it changed. */
  setRoomPostCard(id: string, card: RoomCard): boolean {
    return (
      this.db.prepare("UPDATE room_posts SET card=? WHERE id=? AND deleted_at IS NULL").run(JSON.stringify(card), id)
        .changes === 1
    );
  }

  /**
   * 17.3: a trace line that grows in place as a card (or, with no card, as plain text). Text, card and the write-up
   * (`full_body`) change together, never one without the others. Not an edit: `edited_at` stays unset.
   */
  updateRoomPostLine(id: string, text: string, card: RoomCard | null): boolean {
    const json = card ? JSON.stringify(card) : null;
    return (
      this.db
        .prepare(
          "UPDATE room_posts SET text=?, card=?, full_body=? WHERE id=? AND deleted_at IS NULL AND (text<>? OR card IS NOT ?)",
        )
        .run(text, json, card?.details ?? null, id, text, json).changes === 1
    );
  }

  /** 19.1: the author's delete: the row stays as a tombstone (text and detail cleared, reactions gone). True when it changed. */
  tombstoneRoomPost(id: string, at: number): boolean {
    const changed =
      this.db
        .prepare(
          "UPDATE room_posts SET text='', detail=NULL, canvases=NULL, card=NULL, full_body=NULL, deleted_at=? WHERE id=? AND deleted_at IS NULL",
        )
        .run(at, id).changes === 1;
    if (changed) this.db.prepare("DELETE FROM room_post_reactions WHERE post_id=?").run(id);
    return changed;
  }

  /**
   * 19.1, once (`room-post-threads-backfill`, after a copy of `native.db`): every existing reply gets the root of its reply
   * chain as `thread_of`. A Task's card post is not derivable from a stored row (17.1b's card column is on hold), so those
   * stay empty until the Task writes its card. Idempotent; returns how many rows changed, or null when the backup failed
   * (nothing touched, the next start tries again).
   */
  backfillPostThreads(): number | null {
    const key = "room-post-threads-backfill";
    if (this.migrationDone(key)) return 0;
    if (!this.backupBeforeMigration(`backup-before-${key}`)) return null;
    let changed = 0;
    this.db.transaction(() => {
      const rows = this.db
        .prepare(
          "SELECT id, reply_to FROM room_posts WHERE reply_to IS NOT NULL AND reply_to<>'' AND thread_of IS NULL ORDER BY seq",
        )
        .all() as Array<{ id: string; reply_to: string }>;
      const set = this.db.prepare("UPDATE room_posts SET thread_of=? WHERE id=?");
      for (const r of rows) {
        const root = this.threadRootOf(r.reply_to);
        if (root !== r.id) changed += set.run(root, r.id).changes;
      }
      this.recordMigration(key);
    })();
    return changed;
  }

  /**
   * Once (`clean-thread-hi-1`, after a copy of `native.db`): hides what Squeak wrote on a Duck's behalf and the rows an
   * unmarked thread reply once made: every `fb:` finish post (not the `fb:trace:` cards), and every `ot:` post that is the
   * echo of a thread reply (a thread post by a person with the same text a moment apart) with its Task, and every reply
   * posted under a root it hid. Posts are linked
   * as absorbed (the feed, the unread count and the moments no longer serve them); the Task is marked `hidden`. Nothing is
   * removed. Idempotent; returns how many rows were hidden, or null when the backup failed (the next start tries again).
   */
  hideThreadHiRows(): number | null {
    const key = "clean-thread-hi-1";
    if (this.migrationDone(key)) return 0;
    if (!this.backupBeforeMigration(`backup-before-${key}`)) return null;
    this.absorbedTable();
    this.tasksTable();
    let hidden = 0;
    this.db.transaction(() => {
      const fb = this.db
        .prepare("SELECT id FROM room_posts WHERE id LIKE 'fb:%' AND id NOT LIKE 'fb:trace:%'")
        .all() as Array<{ id: string }>;
      const ins = this.db.prepare("INSERT OR IGNORE INTO room_post_absorbed (post_id, task_id) VALUES (?,?)");
      for (const r of fb) hidden += ins.run(r.id, "hidden:fb").changes;
      const echoes = this.db
        .prepare(
          `SELECT o.id FROM room_posts o WHERE o.id LIKE 'ot:%' AND EXISTS (
             SELECT 1 FROM room_posts q WHERE q.thread_of IS NOT NULL AND q.author_kind='person' AND q.text=o.text
               AND q.id<>o.id AND ABS(q.at-o.at)<=10000)`,
        )
        .all() as Array<{ id: string }>;
      const tasks = this.db.prepare("SELECT id, data FROM room_tasks WHERE message_id=?");
      const mark = this.db.prepare("UPDATE room_tasks SET data=? WHERE id=?");
      for (const e of echoes) {
        hidden += ins.run(e.id, "hidden:ot").changes;
        for (const t of tasks.all(e.id) as Array<{ id: string; data: string }>) {
          const data = JSON.parse(t.data) as Record<string, unknown>;
          if (data.hidden) continue;
          mark.run(JSON.stringify({ ...data, hidden: true }), t.id);
          hidden += 1;
        }
      }
      // a reply posted under a root this step hid would be an orphan in a thread view: it goes with its root
      hidden += this.db
        .prepare(
          `INSERT OR IGNORE INTO room_post_absorbed (post_id, task_id)
             SELECT r.id, 'hidden:reply' FROM room_posts r WHERE r.thread_of IN (
               SELECT post_id FROM room_post_absorbed WHERE task_id IN ('hidden:fb','hidden:ot'))`,
        )
        .run().changes;
      this.recordMigration(key);
    })();
    return hidden;
  }

  /**
   * 21.8, once (`chat-item-author-kinds`, after a copy of `native.db`): a user message or queued prompt written before
   * `author_kind` existed gets its kind: no author id is the owner's own, an id is a person (a pond member). Idempotent;
   * returns how many rows changed, or null when the backup failed (nothing touched, the next start tries again).
   */
  backfillAuthorKinds(): number | null {
    const key = "chat-item-author-kinds";
    if (this.migrationDone(key)) return 0;
    if (!this.backupBeforeMigration(`backup-before-${key}`)) return null;
    let changed = 0;
    this.db.transaction(() => {
      changed += this.db
        .prepare(
          "UPDATE messages SET author_kind='owner' WHERE role='user' AND author_kind IS NULL AND author_id IS NULL",
        )
        .run().changes;
      changed += this.db
        .prepare("UPDATE messages SET author_kind='person' WHERE author_kind IS NULL AND author_id IS NOT NULL")
        .run().changes;
      changed += this.db
        .prepare("UPDATE queue SET author_kind='owner' WHERE author_kind IS NULL AND author_id IS NULL")
        .run().changes;
      changed += this.db
        .prepare("UPDATE queue SET author_kind='person' WHERE author_kind IS NULL AND author_id IS NOT NULL")
        .run().changes;
      this.recordMigration(key);
    })();
    return changed;
  }

  /**
   * The Duck work lines the card migration reads: `working`, `done`, `plan` and `needs` posts a Duck or Squeak wrote at
   * room level about a chat, not yet inside a card (no `card`, no thread, not deleted, not absorbed), oldest first.
   */
  duckUpdatePosts(): RoomPostRow[] {
    this.absorbedTable();
    return (
      this.db
        .prepare(
          `SELECT * FROM room_posts WHERE kind IN ('working','done','plan','needs') AND author_kind IN ('agent','squeak')
             AND level='room' AND session_id IS NOT NULL AND card IS NULL AND thread_of IS NULL AND deleted_at IS NULL
             AND id NOT IN (SELECT post_id FROM room_post_absorbed) ORDER BY seq ASC`,
        )
        .all() as Row[]
    ).map(roomPostRow);
  }

  /**
   * The Duck's room messages the card migration reads (`duck-posts-to-cards`): an agent's room-level `message` that has no
   * stored card of its own and is not a trace card (those have their own migration), not deleted, not yet absorbed. Replies
   * are included: the planner leaves them as messages and counts them. Oldest first.
   */
  duckMessagePosts(): RoomPostRow[] {
    this.absorbedTable();
    return (
      this.db
        .prepare(
          `SELECT * FROM room_posts WHERE kind='message' AND author_kind='agent' AND level='room' AND session_id IS NOT NULL
             AND card IS NULL AND deleted_at IS NULL AND id NOT LIKE 'fb:trace:%'
             AND id NOT IN (SELECT post_id FROM room_post_absorbed) ORDER BY seq ASC`,
        )
        .all() as Row[]
    ).map(roomPostRow);
  }

  /** Every agent `message` row, whatever its level or state (the dry run accounts for each one). Oldest first. */
  agentMessagePosts(): RoomPostRow[] {
    return (
      this.db
        .prepare("SELECT * FROM room_posts WHERE kind='message' AND author_kind='agent' ORDER BY seq ASC")
        .all() as Row[]
    ).map(roomPostRow);
  }

  /** The trace cards and finish lines the card migration reads (`traces-to-cards`): ids `fb:trace:...`, not absorbed, oldest first. */
  tracePosts(): RoomPostRow[] {
    this.absorbedTable();
    return (
      this.db
        .prepare(
          `SELECT * FROM room_posts WHERE id LIKE 'fb:trace:%' AND deleted_at IS NULL
             AND id NOT IN (SELECT post_id FROM room_post_absorbed) ORDER BY seq ASC`,
        )
        .all() as Row[]
    ).map(roomPostRow);
  }

  /** The ids of every post something replies to or threads under. */
  repliedToPostIds(): Set<string> {
    const rows = this.db
      .prepare(
        `SELECT reply_to AS id FROM room_posts WHERE reply_to IS NOT NULL
         UNION SELECT thread_of AS id FROM room_posts WHERE thread_of IS NOT NULL`,
      )
      .all() as Row[];
    return new Set(rows.map((r) => r.id as string));
  }

  /**
   * Makes the Task and link tables now. A migration calls it before its transaction: a table created inside one that rolls
   * back is gone while the store still believes it exists.
   */
  ensureRoomCardTables(): void {
    this.tasksTable();
    this.absorbedTable();
  }

  private absorbedReady = false;

  private absorbedTable(): void {
    if (this.absorbedReady) return;
    // Created here, not as a migration (like room_backfill): the posts a settled work card replaced stay stored.
    this.db.exec(ROOM_POST_ABSORBED_DDL);
    this.absorbedReady = true;
  }

  /** Marks these posts as replaced by the card of `taskId`: the feed no longer serves them; storage keeps them. */
  absorbRoomPosts(taskId: string, postIds: string[]): void {
    this.absorbedTable();
    const ins = this.db.prepare("INSERT OR IGNORE INTO room_post_absorbed (post_id, task_id) VALUES (?,?)");
    for (const id of postIds) ins.run(id, taskId);
  }

  /** Which of these posts a card replaced. */
  absorbedPostIds(ids: string[]): Set<string> {
    this.absorbedTable();
    const out = new Set<string>();
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      const rows = this.db
        .prepare(`SELECT post_id FROM room_post_absorbed WHERE post_id IN (${part.map(() => "?").join(",")})`)
        .all(...part) as Row[];
      for (const r of rows) out.add(r.post_id as string);
    }
    return out;
  }

  roomPostById(id: string): RoomPostRow | null {
    const r = this.db.prepare("SELECT * FROM room_posts WHERE id=?").get(id) as Row | undefined;
    return r ? roomPostRow(r) : null;
  }

  /** Sets a Duck-to-Duck post's summary (only where it has none yet); true when it changed. */
  setRoomPostSummary(id: string, summary: string): boolean {
    return (
      this.db.prepare("UPDATE room_posts SET summary=? WHERE id=? AND (summary IS NULL OR summary='')").run(summary, id)
        .changes > 0
    );
  }

  /** Duck-to-Duck posts (a Duck's post to another chat, or a hand-off) that have no summary yet, newest first. */
  roomPostsNeedingSummary(limit: number): RoomPostRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM room_posts WHERE author_kind='agent' AND (summary IS NULL OR summary='')
             AND (to_session_id IS NOT NULL OR kind='handoff') ORDER BY seq DESC LIMIT ?`,
        )
        .all(limit) as Row[]
    ).map(roomPostRow);
  }

  /** True once a one-time host migration has been recorded. */
  migrationDone(name: string): boolean {
    return migrationDone(this.db, name);
  }

  recordMigration(name: string): void {
    recordMigration(this.db, name);
  }

  /** True once; the first caller for a pond gets false and the pond is marked. */
  /** Squeak's end lines whose turn has no Started line (the agent's own turns); removed once, they were only noise. */
  dropOrphanRoomEnds(): number {
    return this.db
      .prepare(
        `DELETE FROM room_posts WHERE author_kind='squeak' AND id LIKE 'sq:end:%'
           AND NOT EXISTS (SELECT 1 FROM room_posts s WHERE s.id = 'sq:start:' || substr(room_posts.id, 8))`,
      )
      .run().changes;
  }

  /** Squeak's own per-turn lines and `needs` posts: the room derives turns from timelines now; removed at start. */
  dropSqueakTurnPosts(): number {
    return this.db
      .prepare("DELETE FROM room_posts WHERE author_kind='squeak' AND (id LIKE 'sq:%' OR kind='needs')")
      .run().changes;
  }

  /** The `working` and `done` posts about a chat since an instant (ms), oldest first. */
  roomPostsBySession(sessionId: string, since: number): RoomPostRow[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM room_posts WHERE session_id=? AND kind IN ('working','done') AND at>=? ORDER BY seq ASC",
        )
        .all(sessionId, since) as Row[]
    ).map(roomPostRow);
  }

  /** 19.12: a chat's `plan` cards and its `done` lines that carry canvases since an instant (ms), not deleted, oldest first. */
  roomDocumentPostsBySession(sessionId: string, since: number): RoomPostRow[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM room_posts WHERE session_id=? AND at>=? AND deleted_at IS NULL
             AND (kind='plan' OR (kind='done' AND canvases IS NOT NULL)) ORDER BY seq ASC`,
        )
        .all(sessionId, since) as Row[]
    ).map(roomPostRow);
  }

  /** A chat's newest `done` post: the last thing it reported finishing. */
  latestDonePost(sessionId: string): RoomPostRow | null {
    const r = this.db
      .prepare("SELECT * FROM room_posts WHERE session_id=? AND kind='done' ORDER BY at DESC, seq DESC LIMIT 1")
      .get(sessionId) as Row | undefined;
    return r ? roomPostRow(r) : null;
  }

  /** The room-level posts a chat's Duck wrote itself (messages, asks, finishes) between two instants (ms), oldest first. */
  duckRoomPosts(sessionId: string, from: number, to: number): RoomPostRow[] {
    return (
      this.db
        .prepare(
          "SELECT * FROM room_posts WHERE session_id=? AND author_kind='agent' AND level='room' AND kind IN ('message','needs','done') AND at>=? AND at<=? ORDER BY seq ASC",
        )
        .all(sessionId, from, to) as Row[]
    ).map(roomPostRow);
  }

  /** A chat's newest `working` post at or between two instants (ms): the turn's intent. */
  latestWorkingPost(sessionId: string, from: number, to: number): RoomPostRow | null {
    const r = this.db
      .prepare(
        "SELECT * FROM room_posts WHERE session_id=? AND kind='working' AND at>=? AND at<=? ORDER BY at DESC, seq DESC LIMIT 1",
      )
      .get(sessionId, from, to) as Row | undefined;
    return r ? roomPostRow(r) : null;
  }

  /** The time of a pond's post with this seq. */
  roomPostAtSeq(projectId: string, seq: number): number | null {
    const r = this.db.prepare("SELECT at FROM room_posts WHERE project_id=? AND seq=?").get(projectId, seq) as
      | Row
      | undefined;
    return r ? (r.at as number) : null;
  }

  /** True the first time `key` is marked (a one-time step), false after. */
  markOnce(key: string, at: number): boolean {
    this.db.exec(ONCE_FLAGS_DDL);
    return this.db.prepare("INSERT OR IGNORE INTO once_flags (key, at) VALUES (?,?)").run(key, at).changes === 1;
  }

  /**
   * This Mac's place in a scope (`attention_marker`, design 4): `read` the last seq read, `notified` the last mention that
   * notified. Null until first set. A Pond's scope is `pond:<id>`.
   */
  attentionMarker(scope: string): { readUpTo: number | null; notifiedUpTo: number | null } | null {
    const r = this.db.prepare("SELECT read_up_to, notified_up_to FROM attention_marker WHERE scope=?").get(scope) as
      | Row
      | undefined;
    return r
      ? { readUpTo: (r.read_up_to as number | null) ?? null, notifiedUpTo: (r.notified_up_to as number | null) ?? null }
      : null;
  }

  /** Moves one marker of a scope forward only (a lower or equal seq keeps what is held); answers the marker now held. */
  advanceAttentionMarker(scope: string, kind: "read" | "notified", seq: number): number {
    const col = kind === "read" ? "read_up_to" : "notified_up_to";
    this.db
      .prepare(
        `INSERT INTO attention_marker (scope, ${col}) VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET ${col}=MAX(COALESCE(${col}, -1), excluded.${col})`,
      )
      .run(scope, seq);
    const m = this.attentionMarker(scope);
    return (kind === "read" ? m?.readUpTo : m?.notifiedUpTo) ?? seq;
  }

  /** Sets a scope's `read` marker (backward too): the Mac's "Mark as unread". */
  rewindAttentionMarker(scope: string, seq: number): void {
    this.db
      .prepare(
        "INSERT INTO attention_marker (scope, read_up_to) VALUES (?,?) ON CONFLICT(scope) DO UPDATE SET read_up_to=excluded.read_up_to",
      )
      .run(scope, Math.max(0, seq));
  }

  /** Slice 19.7's Pond marker, now the Pond scope's row in `attention_marker`. */
  roomMarker(projectId: string, kind: "read" | "notified"): number | null {
    const m = this.attentionMarker(`pond:${projectId}`);
    return (kind === "read" ? m?.readUpTo : m?.notifiedUpTo) ?? null;
  }

  /** Moves the marker forward only (a lower or equal seq keeps what is held); answers the marker now held. */
  advanceRoomMarker(projectId: string, kind: "read" | "notified", seq: number): number {
    return this.advanceAttentionMarker(`pond:${projectId}`, kind, seq);
  }

  /**
   * `attention-markers-1`, once (after a copy of `native.db`): today's `room-read:<pond>` and `room-notified:<pond>` once_flags
   * become the Pond scope's row. The once_flags rows stay (rollback). Returns how many markers were copied, or null when the
   * backup failed (nothing touched, the next start tries again).
   */
  migrateAttentionMarkers(): number | null {
    const key = "attention-markers-1";
    if (this.migrationDone(key)) return 0;
    if (!this.backupBeforeMigration(`backup-before-${key}`)) return null;
    this.db.exec(ONCE_FLAGS_DDL);
    let copied = 0;
    this.db.transaction(() => {
      const rows = this.db
        .prepare("SELECT key, at FROM once_flags WHERE key LIKE 'room-read:%' OR key LIKE 'room-notified:%'")
        .all() as Array<{ key: string; at: number }>;
      for (const r of rows) {
        const read = r.key.startsWith("room-read:");
        const pond = r.key.slice(read ? "room-read:".length : "room-notified:".length);
        this.advanceAttentionMarker(`pond:${pond}`, read ? "read" : "notified", r.at);
        copied += 1;
      }
      this.recordMigration(key);
    })();
    return copied;
  }

  markRoomBackfilled(projectId: string, at: number): boolean {
    // Created here, not as a migration: a pond whose room was filled once from its chats' timelines never is again.
    this.db.exec(ROOM_BACKFILL_DDL);
    return (
      this.db.prepare("INSERT OR IGNORE INTO room_backfill (project_id, at) VALUES (?,?)").run(projectId, at)
        .changes === 0
    );
  }

  private tasksReady = false;

  private tasksTable(): void {
    if (this.tasksReady) return;
    // Created here, not as a migration (like room_backfill): a Task is JSON the room-tasks module owns. The table was
    // `room_jobs` before Tasks: it is renamed once and its rows are mapped to the Task states.
    const hasOld = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_jobs'").get();
    const hasNew = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='room_tasks'").get();
    if (hasOld && !hasNew) {
      this.db.exec("DROP INDEX IF EXISTS room_jobs_project");
      this.db.exec("ALTER TABLE room_jobs RENAME TO room_tasks");
    }
    this.db.exec(ROOM_TASKS_DDL);
    this.db.exec(ROOM_TASKS_INDEX_DDL);
    for (const r of this.db.prepare("SELECT id, data FROM room_tasks").all() as Row[]) {
      const next = taskFromJobData(r.data as string);
      if (next) this.db.prepare("UPDATE room_tasks SET data=? WHERE id=?").run(next, r.id as string);
    }
    this.tasksReady = true;
  }

  private attachmentsReady = false;

  private attachmentsTable(): void {
    if (this.attachmentsReady) return;
    // Created here, not as a migration (like room_jobs): the bytes live in files; this only names them.
    this.db.exec(ROOM_ATTACHMENTS_DDL);
    this.db.exec(ROOM_ATTACHMENTS_INDEX_DDL);
    this.attachmentsReady = true;
  }

  addRoomAttachment(row: RoomAttachmentRow & { projectId: string; postId: string; ord: number }): void {
    this.attachmentsTable();
    this.db
      .prepare(
        "INSERT INTO room_attachments (id, project_id, post_id, ord, kind, name, mime, size, width, height) VALUES (?,?,?,?,?,?,?,?,?,?)",
      )
      .run(
        row.id,
        row.projectId,
        row.postId,
        row.ord,
        row.kind,
        row.name,
        row.mime,
        row.size,
        row.width ?? null,
        row.height ?? null,
      );
  }

  /** The attachments of these posts, by post id, in the order they were added. */
  roomAttachmentsOf(postIds: string[]): Map<string, RoomAttachmentRow[]> {
    this.attachmentsTable();
    const out = new Map<string, RoomAttachmentRow[]>();
    for (let i = 0; i < postIds.length; i += 500) {
      const ids = postIds.slice(i, i + 500);
      const rows = this.db
        .prepare(
          `SELECT * FROM room_attachments WHERE post_id IN (${ids.map(() => "?").join(",")}) ORDER BY post_id, ord`,
        )
        .all(...ids) as Row[];
      for (const r of rows) {
        const list = out.get(r.post_id as string) ?? [];
        list.push(attachmentRow(r));
        out.set(r.post_id as string, list);
      }
    }
    return out;
  }

  roomAttachment(id: string): (RoomAttachmentRow & { projectId: string; postId: string }) | null {
    this.attachmentsTable();
    const r = this.db.prepare("SELECT * FROM room_attachments WHERE id=?").get(id) as Row | undefined;
    return r ? { ...attachmentRow(r), projectId: r.project_id as string, postId: r.post_id as string } : null;
  }

  saveRoomTask(row: { id: string; projectId: string; messageId: string; data: string; updatedAt: number }): void {
    this.tasksTable();
    this.db
      .prepare(
        `INSERT INTO room_tasks (id, project_id, message_id, data, updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at`,
      )
      .run(row.id, row.projectId, row.messageId, row.data, row.updatedAt);
  }

  roomTaskRows(projectId: string): Array<{ id: string; projectId: string; messageId: string; data: string }> {
    this.tasksTable();
    return (
      this.db.prepare("SELECT * FROM room_tasks WHERE project_id=? ORDER BY updated_at ASC").all(projectId) as Row[]
    ).map(taskRow);
  }

  roomTaskRow(id: string): { id: string; projectId: string; messageId: string; data: string } | null {
    this.tasksTable();
    const r = this.db.prepare("SELECT * FROM room_tasks WHERE id=?").get(id) as Row | undefined;
    return r ? taskRow(r) : null;
  }

  roomTaskRowByMessage(messageId: string): { id: string; projectId: string; messageId: string; data: string } | null {
    this.tasksTable();
    const rows = this.db
      .prepare("SELECT * FROM room_tasks WHERE message_id=? ORDER BY rowid ASC")
      .all(messageId) as Row[];
    if (rows.length <= 1) return rows[0] ? taskRow(rows[0]) : null;
    // A split (spec 30) leaves its sub-Tasks on the same message: the card is the Task they name as their parent, never a child.
    const parents = new Set<string>();
    const parentOf = new Map<string, string | undefined>();
    for (const r of rows) {
      let parentTaskId: string | undefined;
      try {
        parentTaskId = (JSON.parse(r.data as string) as { parentTaskId?: string }).parentTaskId;
      } catch {
        parentTaskId = undefined;
      }
      parentOf.set(r.id as string, parentTaskId);
      if (parentTaskId) parents.add(parentTaskId);
    }
    const card = rows.find((r) => parents.has(r.id as string)) ?? rows.find((r) => !parentOf.get(r.id as string));
    return taskRow(card ?? rows[0]!);
  }

  private ducksReady = false;

  private ducksTable(): void {
    if (this.ducksReady) return;
    // Created here, not as a migration (like room_jobs): a duck is the pond's own person-like identity (name, role,
    // notebook) that moves between streams, so it lives beside the room, not in the session schema.
    // `session_ducks` is the older per-session table: still created, never read (its rows became ducks by Mac 2.34.6).
    this.db.exec(DUCKS_DDL);
    if (!(this.db.prepare("PRAGMA table_info(ducks)").all() as Row[]).some((c) => c.name === "last_name")) {
      this.db.exec("ALTER TABLE ducks ADD COLUMN last_name TEXT");
    }
    // When the Duck last became Open (the tab strip's order). Rows from before it keep their creation time.
    if (!(this.db.prepare("PRAGMA table_info(ducks)").all() as Row[]).some((c) => c.name === "opened_at")) {
      this.db.exec("ALTER TABLE ducks ADD COLUMN opened_at TEXT");
      this.db.exec("UPDATE ducks SET opened_at = created_at WHERE opened_at IS NULL");
    }
    // How a Duck came to be in a Stream: 'open' (it opened or joined it on purpose, or we cannot tell: rows from before this
    // column) or 'place' (only its chat moved there; it ends when the chat's place moves on).
    if (!(this.db.prepare("PRAGMA table_info(duck_streams)").all() as Row[]).some((c) => c.name === "via")) {
      this.db.exec("ALTER TABLE duck_streams ADD COLUMN via TEXT NOT NULL DEFAULT 'open'");
    }
    this.ducksReady = true;
  }

  /** A chat's duck settings: its duck's name and role (null = none) and state (default open). */
  duckOf(sessionId: string): { name: string | null; role: string | null; state: DuckState } {
    const d = this.duckBySession(sessionId);
    return { name: d?.name ?? null, role: d?.role ?? null, state: d?.state ?? "open" };
  }

  duckRow(id: string): DuckRow | null {
    this.ducksTable();
    const r = this.db
      .prepare(
        "SELECT d.*, (SELECT s.workspace_id FROM sessions s WHERE s.id = d.current_session_id) AS chat_workspace_id FROM ducks d WHERE d.id=?",
      )
      .get(id) as Row | undefined;
    return r ? duckRow(r) : null;
  }

  duckBySession(sessionId: string): DuckRow | null {
    this.ducksTable();
    const r = this.db
      .prepare(
        "SELECT d.*, (SELECT s.workspace_id FROM sessions s WHERE s.id = d.current_session_id) AS chat_workspace_id FROM ducks d JOIN duck_sessions ds ON ds.duck_id=d.id WHERE ds.session_id=?",
      )
      .get(sessionId) as Row | undefined;
    return r ? duckRow(r) : null;
  }

  listDucks(projectId: string): DuckRow[] {
    this.ducksTable();
    return (
      this.db
        .prepare(
          "SELECT d.*, (SELECT s.workspace_id FROM sessions s WHERE s.id = d.current_session_id) AS chat_workspace_id FROM ducks d WHERE d.project_id=? ORDER BY d.created_at, d.id",
        )
        .all(projectId) as Row[]
    ).map(duckRow);
  }

  /** The sessions a duck has had, oldest first. */
  duckSessionIds(duckId: string): string[] {
    this.ducksTable();
    return (
      this.db
        .prepare("SELECT session_id FROM duck_sessions WHERE duck_id=? ORDER BY started_at, session_id")
        .all(duckId) as Row[]
    ).map((r) => r.session_id as string);
  }

  mappedSessionIds(): Set<string> {
    this.ducksTable();
    return new Set(
      (this.db.prepare("SELECT session_id FROM duck_sessions").all() as Row[]).map((r) => r.session_id as string),
    );
  }

  createDuck(input: {
    projectId: string;
    name?: string | null;
    role?: string | null;
    colourSeed?: string;
    currentSessionId?: string | null;
    state?: DuckState;
    createdAt?: string;
  }): DuckRow {
    this.ducksTable();
    const id = randomUUID();
    const at = input.currentSessionId ? this.getSession(input.currentSessionId) : null;
    const seed = input.colourSeed ?? id;
    const given = input.name?.trim() ? input.name : null;
    const createdAt = input.createdAt ?? nowIso();
    // A Duck keeps its name when it closes (ADR 0007): a Closed Duck is born named like any other.
    const name = given ?? this.freshDuckName(input.projectId, seed);
    this.db
      .prepare(
        `INSERT INTO ducks (id, project_id, name, last_name, role, colour_seed, notebook, current_session_id, created_at, opened_at, state, branch)
         VALUES (?,?,?,?,?,?,'',?,?,?,?,?)`,
      )
      .run(
        id,
        input.projectId,
        name,
        null,
        input.role ?? null,
        seed,
        input.currentSessionId ?? null,
        createdAt,
        createdAt,
        input.state ?? "open",
        at?.branch ?? null,
      );
    if (at?.workspaceId) this.joinDuckStream(id, at.workspaceId, "place");
    return this.duckRow(id)!;
  }

  /** Name, role (null clears), notebook, state and current session; a key left out is kept. */
  updateDuck(
    id: string,
    patch: {
      name?: string | null;
      role?: string | null;
      notebook?: string;
      state?: DuckState;
      currentSessionId?: string | null;
      projectId?: string;
    },
  ): void {
    const cur = this.duckRow(id);
    if (!cur) return;
    const pond = patch.projectId !== undefined ? patch.projectId : cur.projectId;
    const state = patch.state !== undefined ? patch.state : cur.state;
    const lastName = cur.lastName;
    // Closing keeps the name (ADR 0007). An Open Duck always wears one: a blank one gets a fresh name no other Duck of
    // the Pond wears, Open or Closed. A Closed row that is still nameless (before the 08.1c copy) stays as it is.
    const wanted = patch.name !== undefined ? patch.name : cur.name;
    const name = wanted?.trim() ? wanted : state === "closed" ? null : this.freshDuckName(pond, cur.colourSeed, id);
    this.db
      .prepare(
        "UPDATE ducks SET name=?, last_name=?, role=?, notebook=?, state=?, current_session_id=?, project_id=?, opened_at=? WHERE id=?",
      )
      .run(
        name,
        lastName,
        patch.role !== undefined ? patch.role : cur.role,
        patch.notebook !== undefined ? patch.notebook : cur.notebook,
        state,
        patch.currentSessionId !== undefined ? patch.currentSessionId : cur.currentSessionId,
        patch.projectId !== undefined ? patch.projectId : cur.projectId,
        // Every Closed-to-Open change puts the Duck last in the tab strip.
        cur.state === "closed" && state === "open" ? nowIso() : cur.openedAt,
        id,
      );
    if (patch.currentSessionId) this.syncDuckLinks(id);
  }

  /** A short name for a Duck: unused by every Duck of the Pond, Closed ones too (they keep theirs), seeded by its colour seed. */
  freshDuckName(projectId: string, seed: string, exceptId?: string): string {
    const taken = this.listDucks(projectId)
      .filter((d) => d.id !== exceptId && d.name)
      .map((d) => d.name as string);
    return pickDuckName(seed, taken);
  }

  /**
   * 08.1c, once (`closed-ducks-keep-names`, after a copy of `native.db`): a Closed Duck wears its old name again (ADR 0007:
   * closing keeps the name). Its `last_name` becomes its `name`, unless another Duck of the Pond already wears that name
   * (an Open Duck took it meanwhile, or a Closed one got it back first): then it gets a fresh unique one. Oldest first, so
   * every host gets the same result. Returns how many Ducks changed, or null when the backup failed (nothing touched,
   * the next start tries again).
   */
  keepClosedDuckNames(): number | null {
    const key = "closed-ducks-keep-names";
    if (this.migrationDone(key)) return 0;
    if (!this.backupBeforeMigration(`backup-before-${key}`)) return null;
    this.ducksTable();
    const rows = this.db
      .prepare(
        `SELECT id FROM ducks WHERE state='closed' AND (name IS NULL OR TRIM(name)='')
           AND last_name IS NOT NULL AND TRIM(last_name)<>'' ORDER BY created_at, id`,
      )
      .all() as Row[];
    let changed = 0;
    this.db.transaction(() => {
      for (const r of rows) {
        const d = this.duckRow(r.id as string);
        if (!d?.lastName) continue;
        const wanted = d.lastName.trim();
        const taken = this.listDucks(d.projectId).some(
          (o) => o.id !== d.id && o.name && o.name.trim().toLowerCase() === wanted.toLowerCase(),
        );
        const name = taken ? this.freshDuckName(d.projectId, d.colourSeed, d.id) : wanted;
        this.db.prepare("UPDATE ducks SET name=? WHERE id=?").run(name, d.id);
        changed++;
      }
      this.recordMigration(key);
    })();
    return changed;
  }

  /**
   * 11.2a, once (`duck-streams-implied`, after a copy of `native.db`): `duck_streams` is the only Duck membership, so the
   * memberships the old reads implied are recorded as joined: the Stream in `ducks.workspace_id` ('open': we cannot tell
   * how the Duck came to it), and the working copy of the Duck's current chat when that is not archived ('place': only the
   * chat runs there, so it ends when the chat moves on, never a Duck's own choice). Same meaning whatever `ducksOwnBranch`
   * says (the old read ignored the flag too), so no Duck gains or loses a Stream. `ducks.workspace_id` stays in the table,
   * unread. Returns how many memberships were added, or null when the backup failed (nothing touched, the next start tries
   * again). Also runs the one-time `repairPondMoveStreams` first.
   */
  recordImpliedDuckStreams(): number | null {
    this.repairPondMoveStreams();
    const key = "duck-streams-implied";
    if (this.migrationDone(key)) return 0;
    if (!this.backupBeforeMigration(`backup-before-${key}`)) return null;
    this.ducksTable();
    let added = 0;
    this.db.transaction(() => {
      const at = nowIso();
      const column = this.db
        .prepare(
          "SELECT id AS duck_id, workspace_id AS ws FROM ducks WHERE workspace_id IS NOT NULL AND workspace_id<>''",
        )
        .all() as { duck_id: string; ws: string }[];
      const chats = this.db
        .prepare(
          `SELECT d.id AS duck_id, s.workspace_id AS ws FROM ducks d JOIN sessions s ON s.id = d.current_session_id
            WHERE s.archived_at IS NULL AND s.workspace_id IS NOT NULL AND s.workspace_id<>''`,
        )
        .all() as { duck_id: string; ws: string }[];
      const ins = this.db.prepare(
        "INSERT OR IGNORE INTO duck_streams (duck_id, workspace_id, joined_at, via) VALUES (?,?,?,?)",
      );
      for (const r of column) added += ins.run(r.duck_id, r.ws, at, "open").changes;
      for (const r of chats) added += ins.run(r.duck_id, r.ws, at, "place").changes;
      this.recordMigration(key);
    })();
    return added;
  }

  /**
   * Once (`pond-move-streams-repair`, after a copy of `native.db` when it removes anything). The retired `ducks-to-pond`
   * migration (Mac 2.4x, 2026-11-25) joined every chat that ran in a Stream's working copy to that Stream with the default
   * via='open', so a Stream with a long chat history showed every old Duck as its member ("luxembourg": 99, all Closed).
   * Those joins were only where the chat had run, never a Duck's open_stream. They are recognised by their stamp: via='open',
   * joined within a minute before the `ducks-to-pond` row in `host_migrations` (one synchronous transaction; a real
   * open_stream is a separate moment), on a Duck that is not open and whose current chat is not placed in that Stream. A
   * Duck that is open, or working there now, keeps its row. No `ducks-to-pond` row (a database that never ran it) removes
   * nothing. Returns how many rows went, or null when the backup failed (the next start tries again).
   */
  repairPondMoveStreams(): number | null {
    const key = "pond-move-streams-repair";
    if (this.migrationDone(key)) return 0;
    this.ducksTable();
    const moved = this.db.prepare("SELECT at FROM host_migrations WHERE name='ducks-to-pond'").get() as
      | { at: string }
      | undefined;
    const bad = moved
      ? (this.db
          .prepare(
            `SELECT ds.duck_id, ds.workspace_id FROM duck_streams ds JOIN ducks d ON d.id = ds.duck_id
              WHERE ds.via='open' AND d.state<>'open'
                AND ds.joined_at <= ? AND ds.joined_at >= ?
                AND NOT EXISTS (SELECT 1 FROM sessions s WHERE s.id = d.current_session_id AND s.workspace_id = ds.workspace_id)`,
          )
          .all(moved.at, new Date(Date.parse(moved.at) - 60_000).toISOString()) as {
          duck_id: string;
          workspace_id: string;
        }[])
      : [];
    if (bad.length === 0) {
      this.recordMigration(key);
      return 0;
    }
    if (!this.backupBeforeMigration(`backup-before-${key}`)) return null;
    this.db.transaction(() => {
      const del = this.db.prepare("DELETE FROM duck_streams WHERE duck_id=? AND workspace_id=? AND via='open'");
      for (const r of bad) del.run(r.duck_id, r.workspace_id);
      this.recordMigration(key);
    })();
    return bad.length;
  }

  /** Old names a Duck still answers to (@mentions, hand_off), after it was renamed. */
  duckAliases(duckId: string): string[] {
    this.ducksTable();
    return (this.db.prepare("SELECT alias FROM duck_aliases WHERE duck_id=? ORDER BY alias").all(duckId) as Row[]).map(
      (r) => r.alias as string,
    );
  }

  /** Every name a Duck has answered to: current, last and renamed-from. Only for replaying stored text. */
  duckNames(d: { id: string; name: string | null; lastName?: string | null }): string[] {
    return [...new Set([d.name, d.lastName, ...this.duckAliases(d.id)].filter((n): n is string => !!n?.trim()))];
  }

  /** Names every unnamed Duck (oldest first, so the result is the same on every host). Returns how many. */
  nameUnnamedDucks(): number {
    this.ducksTable();
    const rows = this.db
      .prepare("SELECT id FROM ducks WHERE state='open' AND (name IS NULL OR TRIM(name)='') ORDER BY created_at, id")
      .all() as Row[];
    for (const r of rows) this.updateDuck(r.id as string, {});
    return rows.length;
  }

  /**
   * Removes a duck for good: its row and its links to its chats. Its chats are archived (kept in history, out of every
   * list) so nothing reaches the duck again. Returns the chats it had. The caller has refused while one is busy.
   */
  deleteDuck(id: string): string[] {
    this.ducksTable();
    const sessions = this.duckSessionIds(id);
    this.db.transaction(() => {
      const at = nowIso();
      for (const sid of sessions) {
        this.db.prepare("UPDATE sessions SET archived_at=COALESCE(archived_at, ?) WHERE id=?").run(at, sid);
        this.db.prepare("INSERT OR IGNORE INTO deleted_duck_chats (session_id, at) VALUES (?,?)").run(sid, at);
      }
      this.db.prepare("DELETE FROM duck_sessions WHERE duck_id=?").run(id);
      this.db.prepare("DELETE FROM duck_aliases WHERE duck_id=?").run(id);
      this.db.prepare("DELETE FROM ducks WHERE id=?").run(id);
    })();
    return sessions;
  }

  /** The duck's working copy and branch follow its current session's. */
  syncDuckLinks(duckId: string): void {
    this.ducksTable();
    this.db
      .prepare(
        `UPDATE ducks SET
           branch = (SELECT s.branch FROM sessions s WHERE s.id = ducks.current_session_id)
         WHERE id=? AND current_session_id IS NOT NULL`,
      )
      .run(duckId);
    const at = this.duckRow(duckId)?.currentSessionId;
    const ws = at ? this.getSession(at)?.workspaceId : null;
    if (ws) this.joinDuckStream(duckId, ws, "place");
    if (at) this.leavePlaceStreams(at, ws ?? null);
  }

  /**
   * The Duck joins a Stream (a working copy). True when it was not in it yet. `via` 'open' is a Duck's own choice
   * (open_stream); 'place' is only its chat running there, which `leavePlaceStreams` ends when the chat moves on. A
   * later 'open' of a Stream held by 'place' makes it the Duck's own; 'place' never downgrades an 'open'.
   */
  joinDuckStream(duckId: string, workspaceId: string, via: "open" | "place" = "open"): boolean {
    this.ducksTable();
    const added =
      this.db
        .prepare("INSERT OR IGNORE INTO duck_streams (duck_id, workspace_id, joined_at, via) VALUES (?,?,?,?)")
        .run(duckId, workspaceId, nowIso(), via).changes > 0;
    if (!added && via === "open") {
      this.db.prepare("UPDATE duck_streams SET via='open' WHERE duck_id=? AND workspace_id=?").run(duckId, workspaceId);
    }
    return added;
  }

  /**
   * The Duck whose current chat is `sessionId` leaves every Stream it only joined by place (not by open_stream) other
   * than the one the chat is in now (`keep`; null = in Main, keep none).
   */
  private leavePlaceStreams(sessionId: string, keep: string | null): void {
    const duck = this.db.prepare("SELECT id FROM ducks WHERE current_session_id=?").get(sessionId) as Row | undefined;
    if (!duck) return;
    this.db
      .prepare("DELETE FROM duck_streams WHERE duck_id=? AND via='place' AND workspace_id IS NOT ?")
      .run(duck.id, keep);
  }

  /** The Duck leaves a Stream. True when it was in it. */
  leaveDuckStream(duckId: string, workspaceId: string): boolean {
    this.ducksTable();
    return (
      this.db.prepare("DELETE FROM duck_streams WHERE duck_id=? AND workspace_id=?").run(duckId, workspaceId).changes >
      0
    );
  }

  /** The Streams (usable working copies) a Duck is in, in the order it joined them. */
  duckStreams(duckId: string): WorkspaceRow[] {
    this.ducksTable();
    const ids = this.db
      .prepare("SELECT workspace_id FROM duck_streams WHERE duck_id=? ORDER BY joined_at, rowid")
      .all(duckId) as { workspace_id: string }[];
    return ids
      .map((r) => this.getWorkspace(r.workspace_id))
      .filter((w): w is WorkspaceRow => !!w && w.state !== "archived");
  }

  /** Every Duck in a Stream: those that joined it (`duck_streams` is the only membership; any state). */
  ducksInStream(workspaceId: string): DuckRow[] {
    this.ducksTable();
    return (
      this.db
        .prepare(
          `SELECT d.*, (SELECT s.workspace_id FROM sessions s WHERE s.id = d.current_session_id) AS chat_workspace_id FROM ducks d
            WHERE d.id IN (SELECT duck_id FROM duck_streams WHERE workspace_id=?) ORDER BY d.created_at, d.rowid`,
        )
        .all(workspaceId) as Row[]
    ).map(duckRow);
  }

  /** The duck takes `sessionId` as its current place (the older ones stay as its history). */
  attachSessionToDuck(duckId: string, sessionId: string): void {
    this.ducksTable();
    this.db.transaction(() => {
      this.db
        .prepare("INSERT OR REPLACE INTO duck_sessions (session_id, duck_id, started_at) VALUES (?,?,?)")
        .run(sessionId, duckId, nowIso());
      const at = this.getSession(sessionId);
      this.db
        .prepare("UPDATE ducks SET current_session_id=?, branch=? WHERE id=?")
        .run(sessionId, at?.branch ?? null, duckId);
      if (at?.workspaceId) this.joinDuckStream(duckId, at.workspaceId, "place");
      this.leavePlaceStreams(sessionId, at?.workspaceId ?? null);
    })();
  }

  /**
   * One duck per session that has none: the session's own pond and its first session id as the colour seed.
   * Idempotent. Returns the duck.
   */
  duckForSession(sessionId: string, projectId: string): DuckRow | null {
    const had = this.duckBySession(sessionId);
    if (had) {
      if (!had.projectId && projectId) this.updateDuck(had.id, { projectId });
      return this.duckBySession(sessionId);
    }
    const s = this.getSession(sessionId);
    if (!s) return null;
    const duck = this.createDuck({
      projectId,
      colourSeed: sessionId,
      currentSessionId: sessionId,
      createdAt: s.createdAt,
    });
    this.db
      .prepare("INSERT OR IGNORE INTO duck_sessions (session_id, duck_id, started_at) VALUES (?,?,?)")
      .run(sessionId, duck.id, s.createdAt);
    return this.duckBySession(sessionId);
  }

  /** Sets the name and/or role (null clears); a key left out is kept. */
  setDuck(sessionId: string, patch: { name?: string | null; role?: string | null }): void {
    const d = this.duckForSession(sessionId, "");
    if (d) this.updateDuck(d.id, patch);
  }

  /** A `show` tool call: one row the Artifacts tab lists as source "shown". */
  recordShownArtifact(input: {
    projectId: string;
    path: string;
    duckId?: string | null;
    sessionId: string;
    branch?: string | null;
    at: number;
  }): void {
    this.db
      .prepare("INSERT INTO shown_artifacts (project_id, path, duck_id, session_id, branch, at) VALUES (?,?,?,?,?,?)")
      .run(input.projectId, input.path, input.duckId ?? null, input.sessionId, input.branch ?? null, input.at);
  }

  /** Every shown file for a pond, newest first. */
  listShownArtifacts(projectId: string): ShownArtifactRow[] {
    return (
      this.db
        .prepare(
          "SELECT project_id, path, duck_id, session_id, branch, at FROM shown_artifacts WHERE project_id=? ORDER BY at DESC, id DESC",
        )
        .all(projectId) as Row[]
    ).map((r) => ({
      projectId: r.project_id as string,
      path: r.path as string,
      duckId: (r.duck_id as string | null) ?? null,
      sessionId: r.session_id as string,
      branch: (r.branch as string | null) ?? null,
      at: r.at as number,
    }));
  }

  /** Replaces every post of a pond by `rows` (kept in the order given, ids kept, new seqs): the backfill's merge. */
  replaceRoomPosts(
    projectId: string,
    rows: Array<
      Omit<RoomPostRow, "seq" | "detail" | "replyTo" | "canvases"> & {
        detail?: string | null;
        replyTo?: string | null;
        canvases?: string | null;
      }
    >,
  ): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM room_posts WHERE project_id=?").run(projectId);
      for (const r of rows) this.addRoomPost(r);
    })();
  }

  /** When this author last wrote a post in the pond (ms), not counting deleted ones; null when they never did. */
  lastPostAtBy(projectId: string, authorId: string): number | null {
    const r = this.db
      .prepare(
        "SELECT MAX(at) AS m FROM room_posts WHERE project_id=? AND author_id=? AND author_kind='person' AND deleted_at IS NULL",
      )
      .get(projectId, authorId) as Row;
    return (r.m as number | null) ?? null;
  }

  latestRoomSeq(projectId: string): number {
    const r = this.db.prepare("SELECT MAX(seq) AS m FROM room_posts WHERE project_id=?").get(projectId) as Row;
    return (r.m as number | null) ?? 0;
  }

  /** Per session, its newest `working` and newest `done` post (by anyone about it). */
  latestRoomMarks(projectId: string): Map<string, { working?: RoomPostRow; done?: RoomPostRow }> {
    const rows = this.db
      .prepare(
        `SELECT * FROM room_posts WHERE seq IN (
           SELECT MAX(seq) FROM room_posts WHERE project_id=? AND session_id IS NOT NULL AND kind IN ('working','done')
           GROUP BY session_id, kind)`,
      )
      .all(projectId) as Row[];
    const out = new Map<string, { working?: RoomPostRow; done?: RoomPostRow }>();
    for (const r of rows.map(roomPostRow)) {
      const m = out.get(r.sessionId!) ?? {};
      if (r.kind === "working") m.working = r;
      else m.done = r;
      out.set(r.sessionId!, m);
    }
    return out;
  }
}

/** "Quill 2" is "Quill": a Duck name never shows a digit. */
export function stripNumberSuffix(name: string): string {
  const t = name.trim().replace(/\s+\d+$/, "");
  return t || name.trim();
}

function roomPostRow(r: Row): RoomPostRow {
  return {
    seq: r.seq as number,
    id: r.id as string,
    projectId: r.project_id as string,
    authorKind: r.author_kind as RoomAuthorKind,
    authorId: (r.author_id as string | null) ?? null,
    authorName: r.author_name as string,
    sessionId: (r.session_id as string | null) ?? null,
    kind: r.kind as RoomPostKind,
    level: r.level as RoomLevel,
    text: r.text as string,
    toSessionId: (r.to_session_id as string | null) ?? null,
    detail: (r.detail as string | null) ?? null,
    replyTo: (r.reply_to as string | null) ?? null,
    canvases: (r.canvases as string | null) ?? null,
    summary: (r.summary as string | null) ?? null,
    fullBody: (r.full_body as string | null) ?? null,
    card: (r.card as string | null) ?? null,
    threadOf: (r.thread_of as string | null) ?? null,
    editedAt: (r.edited_at as number | null) ?? null,
    deletedAt: (r.deleted_at as number | null) ?? null,
    streamRef: (r.stream_ref as string | null) ?? null,
    context: (r.context as string | null) ?? null,
    at: r.at as number,
  };
}

function duckRow(r: Row): DuckRow {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    name: (r.name as string | null) ?? null,
    lastName: (r.last_name as string | null) ?? null,
    role: (r.role as string | null) ?? null,
    colourSeed: r.colour_seed as string,
    notebook: (r.notebook as string | null) ?? "",
    currentSessionId: (r.current_session_id as string | null) ?? null,
    createdAt: r.created_at as string,
    openedAt: (r.opened_at as string | null) ?? (r.created_at as string),
    state: r.state === "closed" ? "closed" : "open",
    // Where the current chat runs (not membership: that is `duck_streams`). `ducks.workspace_id` is no longer read.
    workspaceId: (r.chat_workspace_id as string | null) ?? null,
    branch: (r.branch as string | null) ?? null,
  };
}

const JOB_STATUS_TO_STATE: Record<string, string> = {
  suggested: "waiting",
  handed: "working",
  running: "working",
  done: "done",
  failed: "blocked",
  dismissed: "dropped",
};

/**
 * A pre-Task job row's JSON as a Task's (status becomes state, outcomeText becomes result, a title and no discussion);
 * null when the row already is a Task. A suggested job stays a proposal until the person acts on it.
 */
export function taskFromJobData(data: string): string | null {
  let o: Record<string, unknown>;
  try {
    o = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (typeof o.status !== "string" || typeof o.state === "string") return null;
  const { status, outcomeText, ...rest } = o;
  const text = typeof rest.text === "string" ? rest.text : "";
  const title = [...(text.split(/\r?\n/).find((l) => l.trim()) ?? "").trim().replace(/[.!?]+$/, "")]
    .slice(0, 60)
    .join("");
  return JSON.stringify({
    ...rest,
    state: JOB_STATUS_TO_STATE[status as string] ?? "waiting",
    title: title || "New task",
    ...(status === "suggested" ? { proposed: true } : {}),
    ...(typeof outcomeText === "string" && outcomeText ? { result: outcomeText } : {}),
    discussion: [],
  });
}

function taskRow(r: Row): { id: string; projectId: string; messageId: string; data: string } {
  return {
    id: r.id as string,
    projectId: r.project_id as string,
    messageId: r.message_id as string,
    data: r.data as string,
  };
}
