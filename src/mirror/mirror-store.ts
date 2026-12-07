import type { SharedDb } from "../fleet/fleet-store.js";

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
        created_at TEXT NOT NULL DEFAULT (datetime('now')),
        PRIMARY KEY (platform, pond_id, post_id)
      );
      CREATE INDEX IF NOT EXISTS mirror_message_external ON mirror_message (platform, pond_id, external_id);
    `);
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

  removeBinding(pondId: string, platform: string): void {
    this.db.prepare(`DELETE FROM mirror_binding WHERE pond_id = ? AND platform = ?`).run(pondId, platform);
  }

  setMessage(platform: string, pondId: string, postId: string, externalId: string): void {
    this.db
      .prepare(
        `INSERT INTO mirror_message (platform, pond_id, post_id, external_id) VALUES (?, ?, ?, ?)
         ON CONFLICT(platform, pond_id, post_id) DO UPDATE SET external_id = excluded.external_id`,
      )
      .run(platform, pondId, postId, externalId);
    this.db
      .prepare(`DELETE FROM mirror_message WHERE created_at < datetime('now', ?)`)
      .run(`-${MIRROR_KEEP_DAYS} days`);
  }

  externalIdOf(platform: string, pondId: string, postId: string): string | null {
    const row = this.db
      .prepare(`SELECT external_id FROM mirror_message WHERE platform = ? AND pond_id = ? AND post_id = ?`)
      .get(platform, pondId, postId) as { external_id: string } | undefined;
    return row?.external_id ?? null;
  }

  postIdOf(platform: string, pondId: string, externalId: string): string | null {
    const row = this.db
      .prepare(`SELECT post_id FROM mirror_message WHERE platform = ? AND pond_id = ? AND external_id = ?`)
      .get(platform, pondId, externalId) as { post_id: string } | undefined;
    return row?.post_id ?? null;
  }
}
