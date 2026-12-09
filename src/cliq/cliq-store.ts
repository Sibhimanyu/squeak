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

      CREATE TABLE IF NOT EXISTS cliq_duck_entry (
        pond_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        duck_id TEXT NOT NULL,
        PRIMARY KEY (pond_id, item_id)
      );

      CREATE TABLE IF NOT EXISTS cliq_reconcile_cursor (
        pond_id TEXT NOT NULL,
        chat_id TEXT NOT NULL,
        through_at INTEGER NOT NULL,
        PRIMARY KEY (pond_id, chat_id)
      );

      CREATE TABLE IF NOT EXISTS cliq_people (
        k TEXT PRIMARY KEY,
        people TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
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

  /** A person heard in the Cliq channel (name lower-cased is the key): kept so @mentions survive a restart. */
  setCliqPerson(name: string, cliqUserId: string): void {
    const people = this.listCliqPeople().filter((p) => p.name.toLowerCase() !== name.trim().toLowerCase());
    people.push({ name: name.trim(), id: cliqUserId });
    this.db
      .prepare(
        `INSERT INTO cliq_people (k, people) VALUES ('book', ?)
         ON CONFLICT(k) DO UPDATE SET people = excluded.people, updated_at = datetime('now')`,
      )
      .run(JSON.stringify(people));
  }

  listCliqPeople(): Array<{ name: string; id: string }> {
    const row = this.db.prepare(`SELECT people FROM cliq_people WHERE k = 'book'`).get() as
      | { people: string }
      | undefined;
    try {
      const parsed: unknown = row ? JSON.parse(row.people) : [];
      return Array.isArray(parsed)
        ? parsed.filter(
            (p): p is { name: string; id: string } =>
              typeof p?.name === "string" && typeof p?.id === "string" && p.name !== "" && p.id !== "",
          )
        : [];
    } catch {
      return [];
    }
  }

  /** Remember addresses outside the Duck panel's bounded history. Only the mirror's message map permits a quote. */
  indexDuckEntries(pondId: string, duckId: string, itemIds: string[]): void {
    if (itemIds.length === 0) return;
    this.db
      .prepare(`INSERT OR IGNORE INTO cliq_duck_entry (pond_id, duck_id, item_id) SELECT ?, ?, value FROM json_each(?)`)
      .run(pondId, duckId, JSON.stringify(itemIds));
  }

  duckOfEntry(pondId: string, itemId: string): string | null {
    const row = this.db
      .prepare(`SELECT duck_id FROM cliq_duck_entry WHERE pond_id = ? AND item_id = ?`)
      .get(pondId, itemId) as { duck_id: string } | undefined;
    return row?.duck_id ?? null;
  }

  /** Last time fully covered by history, independent of newer messages heard live. */
  cursor(pondId: string, chatId: string): number | null {
    const row = this.db
      .prepare(`SELECT through_at FROM cliq_reconcile_cursor WHERE pond_id = ? AND chat_id = ?`)
      .get(pondId, chatId) as { through_at: number } | undefined;
    return row?.through_at ?? null;
  }

  advance(pondId: string, chatId: string, through: number): void {
    this.db
      .prepare(
        `INSERT INTO cliq_reconcile_cursor (pond_id, chat_id, through_at) VALUES (?, ?, ?)
       ON CONFLICT(pond_id, chat_id) DO UPDATE SET through_at = MAX(through_at, excluded.through_at)`,
      )
      .run(pondId, chatId, through);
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
