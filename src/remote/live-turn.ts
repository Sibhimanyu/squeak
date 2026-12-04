import crypto from "node:crypto";

import type { Activity } from "../fleet/activity.js";
import type { TranscriptMessage } from "../fleet/transcript.js";
import type { QueueItem } from "../fleet/reply-types.js";
import { logger } from "../utils/logger.js";

/**
 * The phone's verbose view: the whole current turn of the one session a
 * phone has open, thinking included, as it happens.
 *
 * The snapshot gives every session's newest six steps clipped to 200
 * characters (docs/remote-channel.md: what leaves the Mac is only what the
 * phone renders). Verbose is the exception the owner asks for on the phone,
 * and it is kept as narrow as it can be:
 *
 * - only while a phone is open, says it wants it, and is looking at that
 *   session (its sealed presence names it);
 * - one document per watched session, overwritten in place, never a history;
 * - deleted the moment nobody is watching, so a turn's thinking does not sit
 *   in the database afterwards;
 * - at most one write a second, and none when nothing changed.
 *
 * Like everything on the channel it is sealed with the channel key.
 *
 * It also carries the chat's Conductor queue (messages sent while the agent
 * works, waiting for the turn to end), so the phone can show them above its
 * composer with Steer now and Delete. Read over the loopback relay each tick.
 */

export const LIVE_STEPS = 50;
export const LIVE_STEP_CHARS = 4_000;
/** How much of the chat before this turn the phone is shown: about four exchanges. */
export const HISTORY_MESSAGES = 8;
export const HISTORY_CHARS = 6_000;
/** The transcript is read this often while watched; a write needs a change too. */
export const LIVE_INTERVAL_MS = 1_000;
/** After this many looks in a row that found an idle chat unchanged, the tick looks only every `QUIET_EVERY` seconds. */
export const QUIET_AFTER = 10;
export const QUIET_EVERY = 5;
export const LIVE_QUEUE_TEXT_CHARS = 2_000;
/** The presence cap of a phone that reads the live turn in parts (docs/remote-channel.md, "Live turn in parts"). */
export const LIVE_PARTS_CAP = "liveparts";
/** Steps per page; pages are cut by the step's global index, so a page never changes shape as the turn grows. */
export const LIVE_PART_STEPS = 10;
/** The relay is loopback; a read slower than this is treated as unreadable so the turn still publishes. */
const QUEUE_READ_TIMEOUT_MS = 4_000;
/** A queue that cannot be read for a moment (the relay reconnecting) keeps showing the last one read this long. */
const QUEUE_STALE_OK_MS = 30_000;

export interface LiveTurn {
  v: 1;
  key: string;
  working: boolean;
  /**
   * The session's state and current turn as the Mac saw them when this was
   * written, and `seq` from the same counter as the snapshot's: the phone
   * lets whichever of the two is newer say what the open chat is doing.
   * Optional: older phones ignore them.
   */
  state?: string;
  turnId?: string | null;
  seq?: number;
  /** History is in its own document (`<handle>-h`), written only when it changes. */
  split?: boolean;
  /** How many steps the turn has had; `steps` is the newest LIVE_STEPS of them. */
  total: number;
  steps: Array<{ kind: string; text: string; at: string | null }>;
  /**
   * The chat so far, oldest first: what you typed and the agent's last words
   * of each turn (its notes between tool calls left out), the newest
   * HISTORY_MESSAGES of them, each clipped. Absent for a chat the Mac cannot
   * read (not Conductor's). Only the chat on screen has one, like the rest of
   * this document.
   */
  history?: HistoryEntry[];
  /**
   * Conductor's queue for this chat, in order. Absent when the Mac cannot
   * read it (relay down, not a Conductor chat): the phone then keeps its own
   * list. `[]` means the queue is empty.
   */
  queue?: QueueItem[];
  /**
   * Present only for a phone with the `liveparts` cap: `steps` then holds just the open (newest) page, and the
   * earlier ones are their own documents (`liveTurnPartDoc`). `from` is the global index of `steps[0]`; `pages`
   * lists the closed pages in order with a hash of each page's steps, so a reader fetches only what changed.
   */
  parts?: { turn: string; size: number; from: number; pages: Array<{ k: number; h: string }> };
}

/** One closed page of the live turn's steps, its own sealed `live` document. */
export interface LiveTurnPart {
  v: 1;
  key: string;
  turn: string;
  k: number;
  steps: LiveTurn["steps"];
}

/** The live turn's history on its own, for a phone that reads it apart (`split`). */
export interface LiveHistory {
  v: 1;
  key: string;
  seq?: number;
  history: HistoryEntry[];
}

export interface HistoryEntry {
  /** The chat row's rowid as a string: a stable id for the entry (the last message of a run). Absent when unknown. */
  id?: string;
  role: "user" | "assistant";
  text: string;
  at: string | null;
  /** Tool calls the agent made since the entry before this one (the work between two messages). Absent when none. */
  workBefore?: number;
}

/**
 * A chat's readable transcript cut down to what a phone shows above the turn:
 * every user message, and of each run of agent messages only the last (the
 * answer; the rest are its running commentary), newest `max` kept, each clipped.
 */
export function condenseHistory(
  messages: TranscriptMessage[],
  max = HISTORY_MESSAGES,
  chars = HISTORY_CHARS,
): HistoryEntry[] {
  return condenseRuns(messages, chars).entries.slice(-max);
}

/**
 * The same condensing, for one page of an earlier history: the newest `max` entries, and the cursor of the
 * first message behind the oldest of them, so the next page starts exactly before it. `hasMore` is true when
 * entries were cut here.
 */
export function condenseHistoryPage(
  messages: TranscriptMessage[],
  max: number,
  chars = HISTORY_CHARS,
): { entries: HistoryEntry[]; oldestCursor: string | null; hasMore: boolean } {
  const { entries, firsts } = condenseRuns(messages, chars);
  const start = Math.max(0, entries.length - max);
  return { entries: entries.slice(start), oldestCursor: firsts[start] ?? null, hasMore: start > 0 };
}

function condenseRuns(
  messages: TranscriptMessage[],
  chars: number,
): { entries: HistoryEntry[]; firsts: Array<string | null> } {
  const kept: HistoryEntry[] = [];
  // The cursor of the first message of each entry's run, parallel to `kept`.
  const firsts: Array<string | null> = [];
  for (const message of messages) {
    const entry: HistoryEntry = {
      ...(message.cursor ? { id: message.cursor } : {}),
      role: message.role,
      text: message.text.length > chars ? `${message.text.slice(0, chars - 1).trimEnd()}…` : message.text,
      at: message.at,
    };
    const work = message.workBefore ?? 0;
    if (work > 0) {
      entry.workBefore = work;
    }
    // Every agent message stays its own entry: the notes between steps are part of the conversation.
    kept.push(entry);
    firsts.push(message.cursor ?? null);
  }
  return { entries: kept, firsts };
}

export interface LiveTurnDependencies {
  /** The session's current turn, read with whole steps; null when it is gone. */
  read: (
    sessionKey: string,
  ) => { activity: Activity | null; working: boolean; state?: string; turnId?: string | null } | null;
  /** The chat's condensed history; null when it cannot be read. */
  history?: ((sessionKey: string) => HistoryEntry[] | null) | null;
  write: (handle: string, turn: LiveTurn) => Promise<void>;
  /** Writes the history document (`liveHistoryHandle`); needed for `split`. */
  writeHistory?: ((handle: string, history: LiveHistory) => Promise<void>) | null;
  /** Clears whatever was written for this handle: the turn and, if any, its history. */
  clear: (handle: string) => Promise<void>;
  /** Whether the phone reads history apart (split). Absent: inline, as before. */
  split?: (() => boolean) | null;
  /** Whether the phone reads the turn in parts (`liveparts`). Absent: one document, as before. */
  parts?: (() => boolean) | null;
  /** Writes one closed page (`liveTurnPartDoc`); needed for `parts`. */
  writePart?: ((doc: string, part: LiveTurnPart) => Promise<void>) | null;
  /** Deletes one page document. */
  deletePart?: ((doc: string) => Promise<void>) | null;
  /** The ids of the page documents stored for this handle (`<handle>-p...`), to sweep what a restart left behind. */
  listParts?: ((handle: string) => Promise<string[]>) | null;
  /** The next number from the counter the snapshot uses. */
  seq?: (() => number) | null;
  /** The chat's Conductor queue; null when it cannot be read. */
  queue?: ((sessionKey: string) => Promise<QueueItem[] | null>) | null;
}

/** A short url-safe tag of a turn id: pages of an earlier turn are told apart by it. "0" when there is none. */
export function liveTurnTag(turnId: string | null | undefined): string {
  return turnId ? crypto.createHash("sha256").update(turnId).digest("base64url").slice(0, 6) : "0";
}

/** The `live` document id of one closed page of a turn. */
export function liveTurnPartDoc(handle: string, turnTag: string, k: number): string {
  return `${handle}-p${turnTag}-${k}`;
}

function shortHash(text: string): string {
  return crypto.createHash("sha256").update(text).digest("base64url").slice(0, 8);
}

/** The history document's id beside the turn's. */
export function liveHistoryHandle(handle: string): string {
  return `${handle}-h`;
}

/** The `live` document id of one page of earlier history: the chat's handle, `-h`, then the page's cursor or `latest`. */
export function historyPageDoc(sessionKey: string, before: string | null): string {
  return `${liveHandle(sessionKey)}-h${before ?? "latest"}`;
}

/** A session key as a document id: fixed length, no `:` or `/`, and not the key itself. */
export function liveHandle(sessionKey: string): string {
  return crypto.createHash("sha256").update(sessionKey).digest("base64url").slice(0, 22);
}

export class LiveTurnPublisher {
  private readonly deps: LiveTurnDependencies;
  private watched: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private last = "";
  private lastHistory = "";
  private running = false;
  /** A nudge arrived while a publish was running: run exactly one more right after it. */
  private again = false;
  /** Looks in a row that found the chat idle and nothing to write; any change, nudge or new watch resets it. */
  private quiet = 0;
  private skipped = 0;
  /** Page documents written for the watched chat: id to the hash last written ("" forces a rewrite). */
  private parts = new Map<string, string>();
  /** Whether this watch has already swept page documents a restart left behind. */
  private sweptParts = false;
  private lastQueue: { key: string; items: QueueItem[]; at: number } | null = null;

  constructor(deps: LiveTurnDependencies) {
    this.deps = deps;
  }

  /** Which session a phone is watching in verbose mode, or null for none. Idempotent. */
  watch(sessionKey: string | null): void {
    if (sessionKey === this.watched) {
      return;
    }
    const previous = this.watched;
    this.watched = sessionKey;
    this.invalidate();
    const orphaned = [...this.parts.keys()];
    this.parts = new Map();
    this.sweptParts = false;
    for (const doc of orphaned) void this.dropPart(doc);
    if (previous) {
      void this.deps.clear(liveHandle(previous)).catch((error: unknown) => {
        logger.warn("live turn clear failed", { error: error instanceof Error ? error.message : String(error) });
      });
    }
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (sessionKey) {
      void this.publish();
      this.timer = setInterval(() => {
        // An idle, unchanged chat is looked at every few seconds, not every second (a nudge or a change ends that).
        if (this.quiet >= QUIET_AFTER && ++this.skipped % QUIET_EVERY !== 0) return;
        void this.publish();
      }, LIVE_INTERVAL_MS);
      this.timer.unref?.();
    }
  }

  stop(): void {
    this.watch(null);
  }

  /** Write the next look in full: the phone's format changed. */
  invalidate(): void {
    this.quiet = 0;
    this.last = "";
    this.lastHistory = "";
    // The pages are rewritten too (the seal's format may have changed); their ids stay known for deletion.
    for (const doc of this.parts.keys()) this.parts.set(doc, "");
  }

  private dropPart(doc: string): Promise<void> {
    return (this.deps.deletePart?.(doc) ?? Promise.resolve()).catch((error: unknown) => {
      logger.warn("live turn page delete failed", { error: error instanceof Error ? error.message : String(error) });
    });
  }

  /** One look at the watched session; writes only what changed. Never throws. */
  /** Never throws: a chat whose history cannot be read just goes without it. */
  private readHistory(key: string): HistoryEntry[] | null {
    try {
      return this.deps.history?.(key) ?? null;
    } catch {
      return null;
    }
  }

  /**
   * Publish now, not at the next tick: a message was just sent or the queue changed. Coalesced: during a
   * publish, any number of nudges cost exactly one more run right after it.
   */
  nudge(): void {
    if (!this.watched) {
      return;
    }
    this.quiet = 0;
    if (this.running) {
      this.again = true;
      return;
    }
    void this.publish();
  }

  async publish(): Promise<void> {
    const key = this.watched;
    if (!key || this.running) {
      return;
    }
    this.running = true;
    try {
      const read = this.deps.read(key);
      const activity = read?.activity;
      const turn: LiveTurn = {
        v: 1,
        key,
        working: read?.working ?? false,
        ...(read?.state ? { state: read.state } : {}),
        ...(read?.turnId !== undefined ? { turnId: read.turnId } : {}),
        total: activity?.total ?? 0,
        steps: (activity?.steps ?? []).slice(-LIVE_STEPS).map((step) => ({
          kind: step.kind,
          text: clipText(step.text, LIVE_STEP_CHARS),
          at: step.at,
        })),
      };
      const history = this.readHistory(key);
      const split = Boolean(this.deps.split?.() && this.deps.writeHistory);
      if (history && !split) {
        turn.history = history;
      }
      if (split) {
        turn.split = true;
        // History changes once a turn; the turn every second. Apart, a step does not resend it.
        const serializedHistory = JSON.stringify(history ?? []);
        if (history && serializedHistory !== this.lastHistory) {
          const doc: LiveHistory = { v: 1, key, history };
          const seq = this.deps.seq?.();
          if (seq !== undefined) doc.seq = seq;
          await this.deps.writeHistory!(liveHandle(key), doc);
          this.lastHistory = serializedHistory;
        }
      }
      const queue = await this.readQueue(key);
      if (queue) {
        turn.queue = queue.map((item) => ({
          id: item.id,
          text: clipText(item.text, LIVE_QUEUE_TEXT_CHARS),
          mode: item.mode,
          position: item.position,
          ...(item.author ? { author: item.author } : {}),
        }));
      }
      const pages = this.deps.parts?.() && this.deps.writePart ? paginate(turn) : null;
      const wanted = new Map<string, { part: LiveTurnPart; h: string }>();
      if (pages) {
        const handle = liveHandle(key);
        const tag = liveTurnTag(read?.turnId);
        for (const [k, steps] of pages.closed) {
          const h = shortHash(JSON.stringify(steps));
          wanted.set(liveTurnPartDoc(handle, tag, k), { part: { v: 1, key, turn: tag, k, steps }, h });
        }
        turn.steps = pages.open;
        turn.parts = {
          turn: tag,
          size: LIVE_PART_STEPS,
          from: pages.from,
          pages: [...wanted.values()].map(({ part, h }) => ({ k: part.k, h })),
        };
      }
      const serialized = JSON.stringify(turn);
      if (serialized === this.last) {
        if (!turn.working && !turn.queue?.length) this.quiet++;
        else this.quiet = 0;
        return;
      }
      this.quiet = 0;
      // Pages first: the head must never name a page that is not there. A failed write throws, so the head
      // is not written and the next tick tries again.
      for (const [doc, { part, h }] of wanted) {
        if (this.parts.get(doc) !== h) {
          await this.deps.writePart!(doc, part);
          this.parts.set(doc, h);
        }
      }
      const seq = this.deps.seq?.();
      await this.deps.write(liveHandle(key), seq === undefined ? turn : { ...turn, seq });
      // A watch that moved on while this was writing must not leave this behind.
      if (this.watched !== key) {
        const written = [...this.parts.keys()];
        this.parts = new Map();
        await Promise.all(written.map((doc) => this.dropPart(doc)));
        await this.deps.clear(liveHandle(key));
        return;
      }
      this.last = serialized;
      // Then the pages the head no longer names (and, once per watch, any a restart left in the store).
      let stale = [...this.parts.keys()].filter((doc) => !wanted.has(doc));
      if (pages && !this.sweptParts && this.deps.listParts) {
        this.sweptParts = true;
        const listed = await this.deps.listParts(liveHandle(key)).catch(() => [] as string[]);
        stale = [...new Set([...stale, ...listed.filter((doc) => !wanted.has(doc))])];
      }
      for (const doc of stale) {
        try {
          await this.deps.deletePart?.(doc);
          this.parts.delete(doc);
        } catch (error) {
          logger.warn("live turn page delete failed", {
            error: error instanceof Error ? error.message : String(error),
          });
          this.last = ""; // look again next tick
        }
      }
    } catch (error) {
      logger.warn("live turn publish failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      this.running = false;
      if (this.again) {
        this.again = false;
        void this.publish();
      }
    }
  }

  /** Never throws and never hangs the tick: a failed or slow read is "can't read". */
  private async readQueue(key: string): Promise<QueueItem[] | null> {
    const read = this.deps.queue;
    if (!read) {
      return null;
    }
    let timer: NodeJS.Timeout | undefined;
    let items: QueueItem[] | null = null;
    try {
      items = await Promise.race([
        read(key),
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), QUEUE_READ_TIMEOUT_MS);
          timer.unref?.();
        }),
      ]);
    } catch (error) {
      logger.debug("live turn queue read failed", { error: error instanceof Error ? error.message : String(error) });
    } finally {
      clearTimeout(timer);
    }
    const now = Date.now();
    if (items) {
      this.lastQueue = { key, items, at: now };
      return items;
    }
    // One failed read must not take Steer and Delete off the phone's card: keep the last good list for a while.
    return this.lastQueue && this.lastQueue.key === key && now - this.lastQueue.at < QUEUE_STALE_OK_MS
      ? this.lastQueue.items
      : null;
  }
}

function clipText(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/**
 * The newest window's steps cut into pages of LIVE_PART_STEPS by global index (`total - steps.length + i`):
 * the closed pages by number, and the open one (the page holding the newest step) as `open`, from index `from`.
 */
function paginate(turn: LiveTurn): { closed: Map<number, LiveTurn["steps"]>; open: LiveTurn["steps"]; from: number } {
  const first = turn.total - turn.steps.length;
  const closed = new Map<number, LiveTurn["steps"]>();
  if (turn.steps.length === 0) {
    return { closed, open: [], from: turn.total };
  }
  const openK = Math.floor((turn.total - 1) / LIVE_PART_STEPS);
  let from = first;
  turn.steps.forEach((step, i) => {
    const k = Math.floor((first + i) / LIVE_PART_STEPS);
    if (k === openK) {
      return;
    }
    const page = closed.get(k) ?? [];
    page.push(step);
    closed.set(k, page);
    from = first + i + 1;
  });
  return { closed, open: turn.steps.slice(from - first), from };
}
