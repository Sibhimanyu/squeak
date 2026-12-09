import type { SharedDb } from "../fleet/fleet-store.js";
import { logger } from "../utils/logger.js";
import type { CliqInboxRecord } from "./inbox.js";

/**
 * What handling a record can answer. Nothing (void) is done. `ignored` is a decision with a reason (the Room cannot accept
 * it, the sender is not allowed, too old): it is final, kept as a dead letter so it is never silent. A throw is a failure:
 * the record stays in the journal and is tried again.
 */
export type Disposition = void | { ignored: string };

/** How long an unhandled record is retried before it becomes a dead letter; the same window as the mirror's outbox. */
export const JOURNAL_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** Dead letters kept (the newest). */
export const DEAD_LETTER_KEEP = 200;
/** Dead letters the Pond popout still counts: older ones are history, not news. */
const DEAD_LETTER_SHOWN_MS = 7 * 24 * 60 * 60_000;
const BACKOFF_FIRST_MS = 5_000;
const BACKOFF_MAX_MS = 60 * 60_000;
const REASON_MAX = 120;

/**
 * Ignored reasons that are not a loss: Squeak's own post coming back. Logged, never kept as a dead letter (every Owner
 * post would otherwise show up as "not shown").
 */
const BENIGN = /^our own (post|message)$|^replayed$/;

/** What the Pond popout's Diagnostics row says. The daemon words it; the screen only draws it. */
export interface DeadLetterSummary {
  count: number;
  /** The reasons, most frequent first, with how many each. */
  reasons: Array<{ reason: string; count: number }>;
  /** "2 Cliq messages not shown · reason, other reason", or null when there are none. */
  label: string | null;
}

interface JournalRow {
  id: string;
  record: string;
  kind: string;
  sent_at: number;
  received_at: number;
  claimed: number;
  attempts: number;
  next_at: number;
}

/** The part of the relay inbox the journal drives. */
export interface JournalInbox {
  list(): Promise<CliqInboxRecord[]>;
  delete(id: string): Promise<void>;
}

/**
 * Inbound durability (ADR 0017): an inbound Cliq record is never lost and never silently dropped.
 *
 *   1. Process, then delete. A verified record is written to `cliq_journal` (in squeak.db) BEFORE it is deleted from the
 *      relay. It leaves the journal only when the handler answers (done, or ignored with a reason). A throw keeps it and
 *      it is retried with backoff inside a seven-day window; after that it is a dead letter. The table survives a restart:
 *      the next pass replays what is left.
 *   2. No silent drops. Every ignore or drop is one log line (kind and reason, never text or ids) and a row in
 *      `cliq_dead_letter` (the newest 200 are kept), which the Pond popout summarises.
 *
 * The journal keeps delivery state only. What a record means (who may speak, which post it becomes) is decided by the
 * handler against the Room; a Cliq id here is an address, nothing more.
 */
export class CliqInboundJournal {
  private readonly now: () => number;
  private readonly windowMs: number;

  constructor(
    private readonly db: SharedDb,
    options: { now?: () => number; windowMs?: number } = {},
  ) {
    this.now = options.now ?? Date.now;
    this.windowMs = options.windowMs ?? JOURNAL_WINDOW_MS;
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cliq_journal (
        id TEXT PRIMARY KEY,
        record TEXT NOT NULL,
        kind TEXT NOT NULL,
        sent_at INTEGER NOT NULL DEFAULT 0,
        received_at INTEGER NOT NULL,
        claimed INTEGER NOT NULL DEFAULT 0,
        attempts INTEGER NOT NULL DEFAULT 0,
        next_at INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS cliq_dead_letter (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at INTEGER NOT NULL,
        kind TEXT NOT NULL,
        reason TEXT NOT NULL
      );
    `);
  }

  /**
   * One pass: journal every record the inbox lists, claim it (delete it from the relay), then handle what is due. A record
   * whose delete failed is left unclaimed and not handled yet, so a retry of the delete can never make it run twice.
   */
  async drain(inbox: JournalInbox, handle: (record: CliqInboxRecord) => Promise<Disposition>): Promise<void> {
    const listed = await inbox.list();
    for (const record of listed) {
      this.add(record);
      try {
        await inbox.delete(record.id);
        this.claim(record.id);
      } catch (error) {
        logger.warn("cliq inbox delete failed; will retry", { error: String(error) });
      }
    }
    await this.run(handle);
  }

  /** Handles every claimed entry that is due, oldest first; a failing entry holds back later ones from the same sender or chat. */
  async run(handle: (record: CliqInboxRecord) => Promise<Disposition>): Promise<void> {
    const t = this.now();
    const held = new Set<string>();
    for (const row of this.claimed()) {
      let record: CliqInboxRecord;
      try {
        record = JSON.parse(row.record) as CliqInboxRecord;
      } catch {
        this.deadLetter(row.kind, "unreadable journal entry");
        this.remove(row.id);
        continue;
      }
      if (t - row.received_at > this.windowMs) {
        this.deadLetter(row.kind, "not handled within 7 days");
        this.remove(row.id);
        continue;
      }
      const lane = record.room?.chatId ?? record.userId;
      if (row.next_at > t || held.has(lane)) continue;
      try {
        const done = await handle(record);
        if (done && typeof done === "object") this.deadLetter(row.kind, done.ignored);
        this.remove(row.id);
      } catch (error) {
        held.add(lane);
        const attempts = row.attempts + 1;
        const wait = Math.min(BACKOFF_FIRST_MS * 2 ** (attempts - 1), BACKOFF_MAX_MS);
        this.db
          .prepare(`UPDATE cliq_journal SET attempts = ?, next_at = ? WHERE id = ?`)
          .run(attempts, this.now() + wait, row.id);
        logger.warn("cliq inbound failed; kept to retry", { kind: row.kind, attempts, error: clip(String(error)) });
      }
    }
  }

  /** A record or part of one dropped before it could be journaled (a bad signature): a dead letter, never silent. */
  drop(kind: string, reason: string): void {
    this.deadLetter(kind, reason);
  }

  /** Records waiting to be handled (the journal's size). */
  pending(): number {
    return (this.db.prepare(`SELECT COUNT(*) AS n FROM cliq_journal`).get() as { n: number }).n;
  }

  /** When the next waiting entry is due, or null when nothing waits: the channel schedules its next pass for it. */
  nextDueAt(): number | null {
    const row = this.db
      .prepare(`SELECT MIN(next_at) AS at FROM cliq_journal WHERE claimed = 1 AND attempts > 0`)
      .get() as {
      at: number | null;
    };
    return row.at;
  }

  deadLetters(): DeadLetterSummary {
    const since = this.now() - DEAD_LETTER_SHOWN_MS;
    const rows = this.all<{ reason: string; n: number }>(
      `SELECT reason, COUNT(*) AS n FROM cliq_dead_letter WHERE at >= ? GROUP BY reason ORDER BY n DESC, MAX(id) DESC`,
      since,
    );
    const count = rows.reduce((sum, r) => sum + r.n, 0);
    const reasons = rows.map((r) => ({ reason: r.reason, count: r.n }));
    const label =
      count === 0
        ? null
        : `${count} Cliq message${count === 1 ? "" : "s"} not shown · ${reasons
            .slice(0, 3)
            .map((r) => r.reason)
            .join(", ")}`;
    return { count, reasons, label };
  }

  // ---- storage ----------------------------------------------------------------------------------------------------

  private add(record: CliqInboxRecord): void {
    this.db
      .prepare(`INSERT OR IGNORE INTO cliq_journal (id, record, kind, sent_at, received_at) VALUES (?, ?, ?, ?, ?)`)
      .run(record.id, JSON.stringify(record), record.kind, record.sentAt ?? 0, this.now());
  }

  private claim(id: string): void {
    this.db.prepare(`UPDATE cliq_journal SET claimed = 1 WHERE id = ?`).run(id);
  }

  private remove(id: string): void {
    this.db.prepare(`DELETE FROM cliq_journal WHERE id = ?`).run(id);
  }

  private claimed(): JournalRow[] {
    return this.all<JournalRow>(`SELECT * FROM cliq_journal WHERE claimed = 1 ORDER BY sent_at, rowid`);
  }

  private deadLetter(kind: string, reason: string): void {
    const why = clip(reason);
    // One line per ignore or drop: the kind and the reason, never the text or an id.
    logger.info("cliq inbound not shown", { kind, reason: why });
    if (BENIGN.test(why)) return;
    this.db.prepare(`INSERT INTO cliq_dead_letter (at, kind, reason) VALUES (?, ?, ?)`).run(this.now(), kind, why);
    this.db
      .prepare(
        `DELETE FROM cliq_dead_letter WHERE id <= (SELECT id FROM cliq_dead_letter ORDER BY id DESC LIMIT 1 OFFSET ?)`,
      )
      .run(DEAD_LETTER_KEEP);
  }

  private all<T>(sql: string, ...args: unknown[]): T[] {
    const stmt = this.db.prepare(sql) as unknown as { all(...a: unknown[]): T[] };
    return stmt.all(...args);
  }
}

function clip(text: string): string {
  const one = text.replace(/\s+/g, " ").trim();
  return one.length > REASON_MAX ? `${one.slice(0, REASON_MAX - 1)}…` : one;
}
