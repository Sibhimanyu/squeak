import type { SharedDb } from "../fleet/fleet-store.js";

export type CliqCard = { target: string; label: string; turn: string };

/**
 * The tables Cliq keeps in Squeak's state db (05.16): the card each message id answers, text waiting on a Send tap, and
 * the relay signatures already acted on. It runs on the fleet store's own connection (one file, one writer) and
 * creates its tables itself, `IF NOT EXISTS`, so an install that already has rows keeps them.
 */
export class CliqStore {
  constructor(private readonly db: SharedDb) {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cliq_card (
        message_id TEXT PRIMARY KEY,
        target TEXT NOT NULL,
        label TEXT NOT NULL,
        turn TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS cliq_pending (
        message_id TEXT PRIMARY KEY,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE TABLE IF NOT EXISTS cliq_seen (
        sig TEXT PRIMARY KEY,
        seen_at TEXT NOT NULL DEFAULT (datetime('now'))
      );
    `);
  }

  /**
   * A card posted to Cliq, by its message id: which session it answers and
   * which turn it was about. Cliq ids are strings, hence a table of its own
   * rather than `fleet_reply_target`.
   */
  setCliqCard(messageId: string, card: CliqCard): void {
    this.db
      .prepare(
        `INSERT INTO cliq_card (message_id, target, label, turn) VALUES (?, ?, ?, ?)
         ON CONFLICT(message_id) DO UPDATE SET target = excluded.target, label = excluded.label, turn = excluded.turn`,
      )
      .run(messageId, card.target, card.label, card.turn);
    this.db.prepare(`DELETE FROM cliq_card WHERE created_at < datetime('now', '-30 days')`).run();
  }

  getCliqCard(messageId: string): CliqCard | null {
    const row = this.db.prepare(`SELECT target, label, turn FROM cliq_card WHERE message_id = ?`).get(messageId) as
      | CliqCard
      | undefined;
    return row ?? null;
  }

  /** Text waiting on a Send tap, keyed by its confirmation card. */
  setCliqPending(messageId: string, text: string): void {
    this.db
      .prepare(
        `INSERT INTO cliq_pending (message_id, text) VALUES (?, ?)
         ON CONFLICT(message_id) DO UPDATE SET text = excluded.text`,
      )
      .run(messageId, text);
    this.db.prepare(`DELETE FROM cliq_pending WHERE created_at < datetime('now', '-1 day')`).run();
  }

  /** Read and forget in one step, so a second Send tap finds nothing to send. */
  takeCliqPending(messageId: string): string | null {
    const row = this.db.prepare(`DELETE FROM cliq_pending WHERE message_id = ? RETURNING text`).get(messageId) as
      | { text: string }
      | undefined;
    return row?.text ?? null;
  }

  hasSeenCliqSignature(sig: string): boolean {
    return this.db.prepare(`SELECT 1 FROM cliq_seen WHERE sig = ?`).get(sig) !== undefined;
  }

  /**
   * Kept eight days: a Room record is accepted up to seven days old (a Mac that was offline catches up), so a
   * copy must stay refused as a replay for longer than that. A tap or a card reply is refused after ten minutes
   * anyway, so a copy older than that fails the age check even once its signature is forgotten.
   */
  markCliqSignatureSeen(sig: string): void {
    this.db.prepare(`INSERT OR IGNORE INTO cliq_seen (sig) VALUES (?)`).run(sig);
    this.db.prepare(`DELETE FROM cliq_seen WHERE seen_at < datetime('now', '-8 days')`).run();
  }
}
