import type { MirrorMessage } from "./mirror-types.js";
import type { SharedDb } from "../fleet/fleet-store.js";

/** `line`: a chat line, sent once with its own sender, never edited. `card`: a milestone card, edited in place. */
export type MirrorKind = "line" | "card";

/** A Room thread and the outside thread it became: the root post, its outside message, the thread's own chat once known. */
export interface MirrorThreadRow {
  rootPostId: string;
  externalRootId: string;
  /** Null until the outside platform has said which chat the thread is (its first inbound record). */
  threadChatId: string | null;
}

/** See `MirrorStore.taskPhase`. */
export interface TaskPhase {
  run: number;
  status: string;
  endedAt: number | null;
  holder: string | null;
  handoffs: number;
}

export interface MirrorBinding {
  pondId: string;
  platform: string;
  /** Where on the platform it goes (a channel's unique name). Never a secret. */
  target: string;
  enabled: boolean;
}

/** How long a queued send to the outside platform is retried before it is given up (the Mac may be offline that long). */
export const OUTBOX_WINDOW_MS = 7 * 24 * 60 * 60_000;

/** What a queued send does: a new post, an edit of a sent one, or the deletion of one. */
export type OutboxOp = "post" | "edit" | "delete" | "check";

/** One send waiting for the outside platform: a new post or an edit, kept across a restart. */
export interface DeliveryPart {
  part: number;
  id: string | null;
  msg: MirrorMessage;
  at: number;
  source?: MirrorMessage;
}
interface DeliveryPartRow {
  part: number;
  external_id: string | null;
  msg: string;
  sent_at: number;
  source: string | null;
}
const toDeliveryPart = (row: DeliveryPartRow): DeliveryPart => ({
  part: row.part,
  id: row.external_id,
  msg: JSON.parse(row.msg) as MirrorMessage,
  at: row.sent_at,
  ...(row.source ? { source: JSON.parse(row.source) as MirrorMessage } : {}),
});

export interface OutboxRow {
  id: number;
  platform: string;
  pondId: string;
  postId: string;
  op: OutboxOp;
  as: MirrorKind;
  /** The `MirrorMessage` as JSON. Room text and a sender name; never a key or a URL with one. */
  msg: string;
  queuedAt: number;
  attempts: number;
  nextAt: number;
  /** Set once the platform accepted the post: a retry then finishes the bookkeeping and never posts again. */
  posted: boolean;
  postedId: string | null;
}

interface OutboxDbRow {
  id: number;
  platform: string;
  pond_id: string;
  post_id: string;
  op: OutboxOp;
  as_kind: MirrorKind;
  msg: string;
  queued_at: number;
  attempts: number;
  next_at: number;
  posted: number;
  posted_id: string | null;
}

const toOutbox = (r: OutboxDbRow): OutboxRow => ({
  id: r.id,
  platform: r.platform,
  pondId: r.pond_id,
  postId: r.post_id,
  op: r.op,
  as: r.as_kind,
  msg: r.msg,
  queuedAt: r.queued_at,
  attempts: r.attempts,
  nextAt: r.next_at,
  posted: r.posted === 1,
  postedId: r.posted_id,
});

/** How long a post-id to external-id pair is kept: edits and replies older than this find nothing. */
export const MIRROR_KEEP_DAYS = 30;

interface BindingRow {
  pond_id: string;
  platform: string;
  target: string;
  enabled: number;
}

interface ThreadRow {
  root_post_id: string;
  external_root_id: string;
  external_thread_chat_id: string | null;
}

const toThread = (r: ThreadRow): MirrorThreadRow => ({
  rootPostId: r.root_post_id,
  externalRootId: r.external_root_id,
  threadChatId: r.external_thread_chat_id,
});

const toBinding = (r: BindingRow): MirrorBinding => ({
  pondId: r.pond_id,
  platform: r.platform,
  target: r.target,
  enabled: r.enabled === 1,
});

/**
 * The Room mirror's two tables in Squeak's state db, beside the Cliq ones: which Ponds are switched on for which
 * platform (keyed by pond id, never name), and which external message each Room post became. Same shape as `CliqStore`:
 * `IF NOT EXISTS` on the shared connection, so an install that already has rows keeps them.
 */
export class MirrorStore {
  constructor(private readonly db: SharedDb) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS mirror_binding (
        pond_id TEXT NOT NULL,
        platform TEXT NOT NULL,
        target TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (pond_id, platform)
      );

      CREATE TABLE IF NOT EXISTS mirror_message (
        platform TEXT NOT NULL,
        pond_id TEXT NOT NULL,
        post_id TEXT NOT NULL,
        external_id TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'line',
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (platform, pond_id, post_id)
      );
      CREATE INDEX IF NOT EXISTS mirror_message_external ON mirror_message (platform, pond_id, external_id);

      CREATE TABLE IF NOT EXISTS mirror_delivery_part (
        platform TEXT NOT NULL,
        pond_id TEXT NOT NULL,
        post_id TEXT NOT NULL,
        part INTEGER NOT NULL,
        external_id TEXT,
        msg TEXT NOT NULL,
        sent_at INTEGER NOT NULL,
        source TEXT,
        PRIMARY KEY (platform, pond_id, post_id, part)
      );
      CREATE INDEX IF NOT EXISTS mirror_delivery_external ON mirror_delivery_part (platform, pond_id, external_id);

      CREATE TABLE IF NOT EXISTS mirror_thread (
        platform TEXT NOT NULL,
        pond_id TEXT NOT NULL,
        root_post_id TEXT NOT NULL,
        external_root_id TEXT NOT NULL,
        external_thread_chat_id TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (platform, pond_id, root_post_id)
      );
      CREATE INDEX IF NOT EXISTS mirror_thread_chat ON mirror_thread (platform, external_thread_chat_id);

      -- Which Duck (and person) a mirrored thread is the conversation of: the Duck's thread in Squeak and this outside thread
      -- are one conversation (ADR 0010). root_post_id is a Room post the thread hangs from, or dt-root:<duck>:<person>.
      CREATE TABLE IF NOT EXISTS mirror_duck_thread (
        platform TEXT NOT NULL,
        pond_id TEXT NOT NULL,
        duck_id TEXT NOT NULL,
        person TEXT NOT NULL,
        root_post_id TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (platform, pond_id, duck_id, person)
      );
      CREATE INDEX IF NOT EXISTS mirror_duck_thread_root ON mirror_duck_thread (platform, pond_id, root_post_id);

      CREATE TABLE IF NOT EXISTS mirror_task_state (
        platform TEXT NOT NULL,
        pond_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (platform, pond_id, task_id, state)
      );

      CREATE TABLE IF NOT EXISTS mirror_outbox (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT NOT NULL,
        pond_id TEXT NOT NULL,
        post_id TEXT NOT NULL,
        op TEXT NOT NULL,
        as_kind TEXT NOT NULL,
        msg TEXT NOT NULL,
        queued_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_at INTEGER NOT NULL DEFAULT 0,
        posted INTEGER NOT NULL DEFAULT 0,
        posted_id TEXT
      );
      CREATE INDEX IF NOT EXISTS mirror_outbox_lane ON mirror_outbox (platform, pond_id, id);

      CREATE TABLE IF NOT EXISTS mirror_dead_letter (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        platform TEXT NOT NULL,
        pond_id TEXT NOT NULL,
        post_id TEXT NOT NULL,
        op TEXT NOT NULL,
        reason TEXT NOT NULL,
        msg TEXT NOT NULL,
        queued_at INTEGER NOT NULL,
        dead_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mirror_task_phase (
        platform TEXT NOT NULL,
        pond_id TEXT NOT NULL,
        task_id TEXT NOT NULL,
        run INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL,
        ended_at INTEGER,
        holder TEXT,
        handoffs INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (platform, pond_id, task_id)
      );
    `);
    // A table made before `kind` existed: add it once. Its rows were chat lines.
    const cols = this.db
      .prepare(`SELECT COUNT(*) AS n FROM pragma_table_info('mirror_message') WHERE name = 'kind'`)
      .get() as {
      n: number;
    };
    if (cols.n === 0) this.db.exec(`ALTER TABLE mirror_message ADD COLUMN kind TEXT NOT NULL DEFAULT 'line'`);
  }

  setBinding(b: MirrorBinding): void {
    this.db
      .prepare(
        `INSERT INTO mirror_binding (pond_id, platform, target, enabled) VALUES (?, ?, ?, ?)
         ON CONFLICT(pond_id, platform) DO UPDATE SET target = excluded.target, enabled = excluded.enabled`,
      )
      .run(b.pondId, b.platform, b.target, b.enabled ? 1 : 0);
  }

  /** The binding of a Pond on a platform, or null. */
  getBinding(pondId: string, platform: string): MirrorBinding | null {
    const row = this.db
      .prepare(`SELECT pond_id, platform, target, enabled FROM mirror_binding WHERE pond_id = ? AND platform = ?`)
      .get(pondId, platform) as BindingRow | undefined;
    return row ? toBinding(row) : null;
  }

  /** Every switched-on binding of a Pond (at most one per platform). */
  enabledBindings(pondId: string): MirrorBinding[] {
    // `SharedDb.prepare` exposes run and get only; the real statement also has `all`.
    const stmt = this.db.prepare(
      `SELECT pond_id, platform, target, enabled FROM mirror_binding WHERE pond_id = ? AND enabled = 1`,
    ) as unknown as { all(...a: unknown[]): BindingRow[] };
    return stmt.all(pondId).map(toBinding);
  }

  /** Every binding on a platform, switched on or off. */
  listBindings(platform: string): MirrorBinding[] {
    const stmt = this.db.prepare(
      `SELECT pond_id, platform, target, enabled FROM mirror_binding WHERE platform = ?`,
    ) as unknown as { all(...a: unknown[]): BindingRow[] };
    return stmt.all(platform).map(toBinding);
  }

  /** When each Pond's binding on a platform was made, as SQLite wrote it (UTC `YYYY-MM-DD HH:MM:SS`). */
  boundAt(platform: string): Map<string, string> {
    const stmt = this.db.prepare(`SELECT pond_id, created_at FROM mirror_binding WHERE platform = ?`) as unknown as {
      all(...a: unknown[]): Array<{ pond_id: string; created_at: string }>;
    };
    return new Map(stmt.all(platform).map((r) => [r.pond_id, r.created_at]));
  }

  removeBinding(pondId: string, platform: string): void {
    this.db.prepare(`DELETE FROM mirror_binding WHERE pond_id = ? AND platform = ?`).run(pondId, platform);
  }

  /**
   * Records that a post was sent, and what kind it was sent as: decided once, at the first send, and kept. An empty
   * `externalId` (the platform gave none and none was found) records the kind without an id and never erases a known id.
   */
  setMessage(platform: string, pondId: string, postId: string, externalId: string, kind: MirrorKind = "line"): void {
    this.db
      .prepare(
        `INSERT INTO mirror_message (platform, pond_id, post_id, external_id, kind) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(platform, pond_id, post_id) DO UPDATE SET
           external_id = CASE WHEN excluded.external_id <> '' THEN excluded.external_id ELSE mirror_message.external_id END`,
      )
      .run(platform, pondId, postId, externalId, kind);
    this.db
      .prepare(`DELETE FROM mirror_message WHERE created_at < datetime('now', ?)`)
      .run(`-${MIRROR_KEEP_DAYS} days`);
  }

  /** The kind a post was first sent as, or null when it was never sent. */
  kindOf(platform: string, pondId: string, postId: string): MirrorKind | null {
    const row = this.db
      .prepare(`SELECT kind FROM mirror_message WHERE platform = ? AND pond_id = ? AND post_id = ?`)
      .get(platform, pondId, postId) as { kind: MirrorKind } | undefined;
    return row?.kind ?? null;
  }

  externalIdOf(platform: string, pondId: string, postId: string): string | null {
    const row = this.db
      .prepare(`SELECT external_id FROM mirror_message WHERE platform = ? AND pond_id = ? AND post_id = ?`)
      .get(platform, pondId, postId) as { external_id: string } | undefined;
    return row?.external_id || null;
  }

  postIdOf(platform: string, pondId: string, externalId: string): string | null {
    const row = this.db
      .prepare(`SELECT post_id FROM mirror_message WHERE platform = ? AND pond_id = ? AND external_id = ?`)
      .get(platform, pondId, externalId) as { post_id: string } | undefined;
    if (row) return row.post_id;
    const part = this.db
      .prepare(`SELECT post_id FROM mirror_delivery_part WHERE platform = ? AND pond_id = ? AND external_id = ?`)
      .get(platform, pondId, externalId) as { post_id: string } | undefined;
    return part?.post_id ?? null;
  }

  forgetMessage(platform: string, pondId: string, postId: string): void {
    this.db
      .prepare(`DELETE FROM mirror_message WHERE platform = ? AND pond_id = ? AND post_id = ?`)
      .run(platform, pondId, postId);
  }

  deliveryParts(platform: string, pondId: string, postId: string): DeliveryPart[] {
    const query = this.db.prepare(
      `SELECT * FROM mirror_delivery_part WHERE platform = ? AND pond_id = ? AND post_id = ? ORDER BY part`,
    ) as unknown as { all(...args: string[]): DeliveryPartRow[] };
    return query.all(platform, pondId, postId).map(toDeliveryPart);
  }

  recordDelivery(platform: string, msg: MirrorMessage, parts: DeliveryPart[]): void {
    const db = this.db as SharedDb & { transaction(fn: () => void): () => void };
    db.transaction(() => {
      this.db
        .prepare(`DELETE FROM mirror_delivery_part WHERE platform = ? AND pond_id = ? AND post_id = ?`)
        .run(platform, msg.pondId, msg.postId);
      const put = this.db.prepare(
        `INSERT INTO mirror_delivery_part (platform, pond_id, post_id, part, external_id, msg, sent_at, source)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const part of parts)
        put.run(
          platform,
          msg.pondId,
          msg.postId,
          part.part,
          part.id,
          JSON.stringify(part.msg),
          part.at,
          part.part === 0 ? JSON.stringify(msg) : null,
        );
      this.db
        .prepare(
          `DELETE FROM mirror_delivery_part WHERE NOT EXISTS (
        SELECT 1 FROM mirror_message AS m WHERE m.platform = mirror_delivery_part.platform
          AND m.pond_id = mirror_delivery_part.pond_id AND m.post_id = mirror_delivery_part.post_id
      )`,
        )
        .run();
    })();
  }

  deliveredPosts(platform: string, pondId: string, since: number): string[] {
    const query = this.db.prepare(
      `SELECT post_id FROM mirror_delivery_part WHERE platform = ? AND pond_id = ? AND part = 0 AND sent_at >= ?
       ORDER BY sent_at`,
    ) as unknown as { all(platform: string, pondId: string, since: number): Array<{ post_id: string }> };
    return query.all(platform, pondId, since).map((r) => r.post_id);
  }

  /** The post a platform message was sent as, and its Pond, when a card's own message is all that is known of it. */
  cardOfMessage(platform: string, externalId: string): { pondId: string; postId: string } | null {
    if (!externalId) return null;
    const row = this.db
      .prepare(`SELECT pond_id, post_id FROM mirror_message WHERE platform = ? AND external_id = ?`)
      .get(platform, externalId) as { pond_id: string; post_id: string } | undefined;
    return row ? { pondId: row.pond_id, postId: row.post_id } : null;
  }

  /**
   * Records (or completes) a thread: a Room root post and the outside message it hangs from. A known thread chat id is
   * never erased by a later call that does not have it.
   */
  setThread(platform: string, pondId: string, rootPostId: string, externalRootId: string, threadChatId?: string): void {
    this.db
      .prepare(
        `INSERT INTO mirror_thread (platform, pond_id, root_post_id, external_root_id, external_thread_chat_id)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(platform, pond_id, root_post_id) DO UPDATE SET
           external_root_id = excluded.external_root_id,
           external_thread_chat_id = COALESCE(excluded.external_thread_chat_id,
             CASE WHEN excluded.external_root_id = mirror_thread.external_root_id THEN mirror_thread.external_thread_chat_id END)`,
      )
      .run(platform, pondId, rootPostId, externalRootId, threadChatId ?? null);
    this.db.prepare(`DELETE FROM mirror_thread WHERE created_at < datetime('now', ?)`).run(`-${MIRROR_KEEP_DAYS} days`);
  }

  threadByRoot(platform: string, pondId: string, rootPostId: string): MirrorThreadRow | null {
    const row = this.db
      .prepare(
        `SELECT root_post_id, external_root_id, external_thread_chat_id FROM mirror_thread
         WHERE platform = ? AND pond_id = ? AND root_post_id = ?`,
      )
      .get(platform, pondId, rootPostId) as ThreadRow | undefined;
    return row ? toThread(row) : null;
  }

  /** The thread an outside thread chat id belongs to, in a Pond. */
  threadByChat(platform: string, pondId: string, threadChatId: string): MirrorThreadRow | null {
    const row = this.db
      .prepare(
        `SELECT root_post_id, external_root_id, external_thread_chat_id FROM mirror_thread
         WHERE platform = ? AND pond_id = ? AND external_thread_chat_id = ?`,
      )
      .get(platform, pondId, threadChatId) as ThreadRow | undefined;
    return row ? toThread(row) : null;
  }

  /** The thread whose outside root message is this one (a thread opened outside is told by its parent message's id). */
  threadByExternalRoot(platform: string, pondId: string, externalRootId: string): MirrorThreadRow | null {
    const row = this.db
      .prepare(
        `SELECT root_post_id, external_root_id, external_thread_chat_id FROM mirror_thread
         WHERE platform = ? AND pond_id = ? AND external_root_id = ? ORDER BY rowid DESC LIMIT 1`,
      )
      .get(platform, pondId, externalRootId) as ThreadRow | undefined;
    return row ? toThread(row) : null;
  }

  /** Every thread of a Pond whose own chat is known: what reconcile reads the history of. */
  threadsWithChat(platform: string, pondId: string): Array<MirrorThreadRow> {
    const stmt = this.db.prepare(
      `SELECT root_post_id, external_root_id, external_thread_chat_id FROM mirror_thread
       WHERE platform = ? AND pond_id = ? AND external_thread_chat_id IS NOT NULL`,
    ) as unknown as { all(...a: unknown[]): ThreadRow[] };
    return stmt.all(platform, pondId).map(toThread);
  }

  /** The Duck's thread root for a person, once chosen (a Room post, or the Duck's own `dt-root:` line). Kept. */
  setDuckThread(platform: string, pondId: string, duckId: string, person: string, rootPostId: string): void {
    this.db
      .prepare(
        `INSERT INTO mirror_duck_thread (platform, pond_id, duck_id, person, root_post_id) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(platform, pond_id, duck_id, person) DO UPDATE SET root_post_id = excluded.root_post_id`,
      )
      .run(platform, pondId, duckId, person, rootPostId);
  }

  duckThreadRoot(platform: string, pondId: string, duckId: string, person: string): string | null {
    const row = this.db
      .prepare(
        `SELECT root_post_id FROM mirror_duck_thread WHERE platform = ? AND pond_id = ? AND duck_id = ? AND person = ?`,
      )
      .get(platform, pondId, duckId, person) as { root_post_id: string } | undefined;
    return row?.root_post_id ?? null;
  }

  /** The Duck and person a thread root is the conversation of, or null: it is an ordinary Room thread. */
  duckThreadOfRoot(platform: string, pondId: string, rootPostId: string): { duckId: string; person: string } | null {
    const row = this.db
      .prepare(
        `SELECT duck_id, person FROM mirror_duck_thread WHERE platform = ? AND pond_id = ? AND root_post_id = ? LIMIT 1`,
      )
      .get(platform, pondId, rootPostId) as { duck_id: string; person: string } | undefined;
    return row ? { duckId: row.duck_id, person: row.person } : null;
  }

  /** Whether a send for this post is still waiting in the queue (not yet taken by the platform). */
  outboxPending(platform: string, pondId: string, postId: string): boolean {
    return (
      this.db
        .prepare(`SELECT 1 AS n FROM mirror_outbox WHERE platform = ? AND pond_id = ? AND post_id = ? LIMIT 1`)
        .get(platform, pondId, postId) !== undefined
    );
  }

  outboxKind(platform: string, pondId: string, postId: string): MirrorKind | null {
    const row = this.db
      .prepare(
        `SELECT as_kind FROM mirror_outbox WHERE platform = ? AND pond_id = ? AND post_id = ? ORDER BY id LIMIT 1`,
      )
      .get(platform, pondId, postId) as { as_kind: MirrorKind } | undefined;
    return row?.as_kind ?? null;
  }

  /** When the newest sent message of a Pond was recorded (ms epoch), or null: where reconcile starts reading. */
  newestMessageAt(platform: string, pondId: string): number | null {
    const row = this.db
      .prepare(`SELECT MAX(created_at) AS t FROM mirror_message WHERE platform = ? AND pond_id = ?`)
      .get(platform, pondId) as { t: string | null } | undefined;
    if (!row?.t) return null;
    const ms = Date.parse(`${row.t.replace(" ", "T")}Z`);
    return Number.isFinite(ms) ? ms : null;
  }

  /** The newest sent posts of a Pond with their outside ids, newest first: where a thread opened outside finds its root. */
  recentMessages(platform: string, pondId: string, limit: number): Array<{ postId: string; externalId: string }> {
    const stmt = this.db.prepare(
      `SELECT post_id, external_id FROM mirror_message
       WHERE platform = ? AND pond_id = ? AND external_id <> '' ORDER BY rowid DESC LIMIT ?`,
    ) as unknown as { all(...a: unknown[]): Array<{ post_id: string; external_id: string }> };
    return stmt.all(platform, pondId, limit).map((r) => ({ postId: r.post_id, externalId: r.external_id }));
  }

  /**
   * Marks a Task state as sent (queued) on a binding. True the first time, false when it was marked before: each state
   * of a Task goes out at most once, across restarts.
   */
  markTaskState(platform: string, pondId: string, taskId: string, state: string): boolean {
    const seen = this.db
      .prepare(`SELECT 1 AS n FROM mirror_task_state WHERE platform = ? AND pond_id = ? AND task_id = ? AND state = ?`)
      .get(platform, pondId, taskId, state);
    if (seen) return false;
    this.db
      .prepare(`INSERT INTO mirror_task_state (platform, pond_id, task_id, state) VALUES (?, ?, ?, ?)`)
      .run(platform, pondId, taskId, state);
    this.db
      .prepare(`DELETE FROM mirror_task_state WHERE created_at < datetime('now', ?)`)
      .run(`-${MIRROR_KEEP_DAYS} days`);
    return true;
  }

  /** The states marked for a Task on a binding (`markTaskState`), for a family that keeps one per version. */
  taskStates(platform: string, pondId: string, taskId: string): string[] {
    const stmt = this.db.prepare(
      `SELECT state FROM mirror_task_state WHERE platform = ? AND pond_id = ? AND task_id = ?`,
    ) as unknown as { all(...a: unknown[]): Array<{ state: string }> };
    return stmt.all(platform, pondId, taskId).map((r) => r.state);
  }

  /** Every Task id the mirror has recorded a phase or state for on a binding. */
  mirroredTaskIds(platform: string, pondId: string): string[] {
    const stmt = this.db.prepare(
      `SELECT task_id FROM mirror_task_phase WHERE platform = ? AND pond_id = ?
       UNION
       SELECT task_id FROM mirror_task_state WHERE platform = ? AND pond_id = ?`,
    ) as unknown as { all(...a: unknown[]): Array<{ task_id: string }> };
    return stmt.all(platform, pondId, platform, pondId).map((r) => r.task_id);
  }

  /**
   * Where a Task is in its life on a binding: which round of work it is on (`run`, 1 for the first), the status last
   * announced, when that round ended, who holds it and how many hand-offs were announced. Each new round (a re-run, a
   * "changes" round: it left done or failed, or ended again) is a new `run`, so its Started/Done/Failed announce again.
   */
  taskPhase(platform: string, pondId: string, taskId: string): TaskPhase | null {
    const row = this.db
      .prepare(
        `SELECT run, status, ended_at, holder, handoffs FROM mirror_task_phase
         WHERE platform = ? AND pond_id = ? AND task_id = ?`,
      )
      .get(platform, pondId, taskId) as
      | { run: number; status: string; ended_at: number | null; holder: string | null; handoffs: number }
      | undefined;
    return row
      ? { run: row.run, status: row.status, endedAt: row.ended_at, holder: row.holder, handoffs: row.handoffs }
      : null;
  }

  setTaskPhase(platform: string, pondId: string, taskId: string, p: TaskPhase): void {
    this.db
      .prepare(
        `INSERT INTO mirror_task_phase (platform, pond_id, task_id, run, status, ended_at, holder, handoffs)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(platform, pond_id, task_id) DO UPDATE SET
           run = excluded.run, status = excluded.status, ended_at = excluded.ended_at,
           holder = excluded.holder, handoffs = excluded.handoffs`,
      )
      .run(platform, pondId, taskId, p.run, p.status, p.endedAt, p.holder, p.handoffs);
  }

  // ---- the durable outbound queue --------------------------------------------------------------------------------

  /** A send the platform refused for good: kept with its reason (never retried), out of the lane so the next one goes. */
  outboxDead(row: OutboxRow, reason: string, now: number): void {
    this.db
      .prepare(
        `INSERT INTO mirror_dead_letter (platform, pond_id, post_id, op, reason, msg, queued_at, dead_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(row.platform, row.pondId, row.postId, row.op, reason.slice(0, 300), row.msg, row.queuedAt, now);
    this.db.prepare(`DELETE FROM mirror_outbox WHERE id = ?`).run(row.id);
    this.db.prepare(`DELETE FROM mirror_dead_letter WHERE dead_at < ?`).run(now - MIRROR_KEEP_DAYS * 86_400_000);
  }

  /** The dead letters of a lane, newest first (a status page, tests). */
  deadLetters(platform: string, pondId: string): Array<{ postId: string; op: string; reason: string; msg: string }> {
    const stmt = this.db.prepare(
      `SELECT post_id, op, reason, msg FROM mirror_dead_letter WHERE platform = ? AND pond_id = ? ORDER BY id DESC`,
    ) as unknown as { all(...a: unknown[]): Array<{ post_id: string; op: string; reason: string; msg: string }> };
    return stmt.all(platform, pondId).map((r) => ({ postId: r.post_id, op: r.op, reason: r.reason, msg: r.msg }));
  }

  /**
   * Queues a send. A send for the same post that is still waiting (not posted, not the one running) takes the newer
   * message instead: one waiting op per post, which keeps its kind. True when it merged.
   */
  outboxEnqueue(
    o: { platform: string; pondId: string; postId: string; op: OutboxOp; as: MirrorKind; msg: string },
    now: number,
    running: number | readonly number[] | null,
  ): boolean {
    // The sends going out now: a change to the same post never merges into one of them.
    const ids = running === null ? [] : typeof running === "number" ? [running] : [...running];
    const except = ids.length ? ids.map(() => "?").join(",") : "?";
    const exceptArgs = ids.length ? ids : [-1];
    if (o.op === "delete") {
      // A deletion supersedes what still waits for the post: an unsent post or edit is never sent, then the delete goes in.
      this.db
        .prepare(
          `DELETE FROM mirror_outbox WHERE platform = ? AND pond_id = ? AND post_id = ? AND posted = 0 AND id NOT IN (${except})`,
        )
        .run(o.platform, o.pondId, o.postId, ...exceptArgs);
      this.db
        .prepare(
          `INSERT INTO mirror_outbox (platform, pond_id, post_id, op, as_kind, msg, queued_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(o.platform, o.pondId, o.postId, o.op, o.as, o.msg, now);
      return false;
    }
    const waiting = this.db
      .prepare(
        `SELECT id, op FROM mirror_outbox WHERE platform = ? AND pond_id = ? AND post_id = ? AND posted = 0 AND id NOT IN (${except})
         ORDER BY id DESC LIMIT 1`,
      )
      .get(o.platform, o.pondId, o.postId, ...exceptArgs) as { id: number; op: OutboxOp } | undefined;
    if (waiting) {
      if (waiting.op === "delete" || o.op === "check") return true;
      const op = waiting.op === "post" ? "post" : o.op;
      this.db.prepare(`UPDATE mirror_outbox SET msg = ?, op = ? WHERE id = ?`).run(o.msg, op, waiting.id);
      return true;
    }
    this.db
      .prepare(
        `INSERT INTO mirror_outbox (platform, pond_id, post_id, op, as_kind, msg, queued_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(o.platform, o.pondId, o.postId, o.op, o.as, o.msg, now);
    return false;
  }

  /** The oldest waiting send of a lane (one platform, one Pond): the order the Room made them in. */
  outboxHead(platform: string, pondId: string): OutboxRow | null {
    return this.outboxFront(platform, pondId, 1)[0] ?? null;
  }

  /** The oldest `limit` waiting sends of a lane, in the order the Room made them (a batch is taken from here). */
  outboxFront(platform: string, pondId: string, limit: number): OutboxRow[] {
    const stmt = this.db.prepare(
      `SELECT * FROM mirror_outbox WHERE platform = ? AND pond_id = ? ORDER BY id LIMIT ?`,
    ) as unknown as { all(...a: unknown[]): OutboxDbRow[] };
    return stmt.all(platform, pondId, limit).map(toOutbox);
  }

  /** Every platform message id the mirror knows in a Pond (a post's, a part's): a message not among them is new to it. */
  knownExternalIds(platform: string, pondId: string): Set<string> {
    const ids = new Set<string>();
    for (const table of ["mirror_message", "mirror_delivery_part"]) {
      const stmt = this.db.prepare(
        `SELECT external_id FROM ${table} WHERE platform = ? AND pond_id = ? AND external_id IS NOT NULL AND external_id <> ''`,
      ) as unknown as { all(...a: string[]): Array<{ external_id: string }> };
      for (const r of stmt.all(platform, pondId)) ids.add(r.external_id);
    }
    return ids;
  }

  /** Every lane that has something waiting. */
  outboxLanes(): Array<{ platform: string; pondId: string }> {
    const stmt = this.db.prepare(`SELECT DISTINCT platform, pond_id FROM mirror_outbox`) as unknown as {
      all(): Array<{ platform: string; pond_id: string }>;
    };
    return stmt.all().map((r) => ({ platform: r.platform, pondId: r.pond_id }));
  }

  outboxCount(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM mirror_outbox`).get() as { n: number }).n;
  }

  outboxDone(id: number): void {
    this.db.prepare(`DELETE FROM mirror_outbox WHERE id = ?`).run(id);
  }

  outboxFailed(id: number, attempts: number, nextAt: number): void {
    this.db.prepare(`UPDATE mirror_outbox SET attempts = ?, next_at = ? WHERE id = ?`).run(attempts, nextAt, id);
  }

  /** The platform accepted the post (with this id, or none): kept at once, so no retry posts it a second time. */
  outboxPosted(id: number, externalId: string | null): void {
    this.db.prepare(`UPDATE mirror_outbox SET posted = 1, posted_id = ? WHERE id = ?`).run(externalId, id);
  }
}
