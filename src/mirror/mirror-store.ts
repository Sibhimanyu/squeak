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

export interface MirrorBinding {
  pondId: string;
  platform: string;
  /** Where on the platform it goes (a channel's unique name). Never a secret. */
  target: string;
  enabled: boolean;
}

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
    return row?.post_id ?? null;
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
           external_thread_chat_id = COALESCE(excluded.external_thread_chat_id, mirror_thread.external_thread_chat_id)`,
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

  /** The newest sent posts of a Pond with their outside ids, newest first: where a thread opened outside finds its root. */
  recentMessages(platform: string, pondId: string, limit: number): Array<{ postId: string; externalId: string }> {
    const stmt = this.db.prepare(
      `SELECT post_id, external_id FROM mirror_message
       WHERE platform = ? AND pond_id = ? AND external_id <> '' ORDER BY rowid DESC LIMIT ?`,
    ) as unknown as { all(...a: unknown[]): Array<{ post_id: string; external_id: string }> };
    return stmt.all(platform, pondId, limit).map((r) => ({ postId: r.post_id, externalId: r.external_id }));
  }
}
