// Dry run of the Room card migrations on a COPY of native.db: `npx tsx scripts/dry-run-room-cards.ts <copy>`.
// It runs `traces-to-cards` and `duck-posts-to-cards` (the order `WorkUnits.backfill` runs them in) on the copy and says what they
// did. It refuses the live database and anything under the Squeak support folders, so it can never be pointed at the
// owner's real data by mistake.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TaskBook } from "./room-task-book.js";
import { NativeStore } from "./store.js";
import { WorkUnits } from "./work-units.js";
import { DUCK_UPDATES_TO_CARDS } from "./work-units-legacy.js";

/** The folders the live daemon and app keep their data in, under a home directory (any letter case: the Mac's disk ignores it). */
export function liveSupportDirs(home: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const base = path.join(home, "Library", "Application Support");
  const dirs = [path.join(base, "Squeak"), path.join(base, "Squeak Mac")];
  const own = env.SQUEAK_SUPPORT_DIR?.trim();
  if (own) dirs.push(path.resolve(own));
  return dirs;
}

/** The real path of `p`, following symlinks as far as the path exists (the rest is appended as written). */
function realish(p: string): string {
  const abs = path.resolve(p);
  const rest: string[] = [];
  let at = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync(at), ...rest.reverse());
    } catch {
      const up = path.dirname(at);
      if (up === at) return abs;
      rest.push(path.basename(at));
      at = up;
    }
  }
}

/**
 * The resolved path of the copy to run on. Throws when it is the live native.db or lies under a Squeak support folder
 * of `home` (the real HOME by default), or when there is no file there (opening it would make an empty database).
 */
export function assertNotLiveDb(dbPath: string, opts: { home?: string; env?: NodeJS.ProcessEnv } = {}): string {
  const resolved = realish(dbPath);
  const home = opts.home ?? os.userInfo().homedir;
  const lower = resolved.toLowerCase();
  for (const dir of liveSupportDirs(home, opts.env)) {
    const live = realish(dir).toLowerCase();
    if (lower === live || lower.startsWith(`${live}${path.sep}`)) {
      throw new Error(
        `Refusing to run on ${resolved}: it is inside ${dir}, the live Squeak data. Copy native.db elsewhere first.`,
      );
    }
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) throw new Error(`No database file at ${resolved}.`);
  return resolved;
}

/** Where every agent `message` row of the database went. The counts add up to `total`. */
export interface RowAccounts {
  total: number;
  /** Already linked to a card before this run. */
  alreadyAbsorbed: number;
  /** Deleted (a tombstone). */
  deleted: number;
  /** Not at room level (the agents level). */
  notRoomLevel: number;
  /** Trace cards and their finish lines (`fb:trace:`), turned into one card per turn (or left when the chat is gone). */
  traces: number;
  /** Kept: it has a card of its own stored. */
  ownCard: number;
  /** Kept: a reply, a post to another Duck, or a post in a thread. */
  replyToOrThread: number;
  /** Kept: it is a Task's source post. */
  taskSource: number;
  /** Kept: people replied to it. */
  repliedTo: number;
  /** Kept: it has no chat. */
  noChat: number;
  /** Kept: its chat or Duck is gone. */
  gone: number;
  /** Absorbed into a Task that already existed. */
  absorbedIntoTasks: number;
  /** Grouped into new cards. */
  groupedPosts: number;
  /** The new cards those were grouped into. */
  groupedCards: number;
  /** Rows no category took (always 0 when the accounting is right). */
  unaccounted: number;
}

export interface DryRunReport {
  dbPath: string;
  accounts: RowAccounts;
  /** Turns whose trace cards became (or joined) a card. */
  tracesConverted: number;
  /** Titles of every new card, traces first. */
  titles: string[];
}

/** Runs both migrations on the copy at `dbPath` (a backup is written beside the copy) and returns what they did. */
export function dryRunRoomCards(
  dbPath: string,
  opts: { home?: string; env?: NodeJS.ProcessEnv; now?: number } = {},
): DryRunReport {
  const resolved = assertNotLiveDb(dbPath, opts);
  const store = new NativeStore(resolved);
  try {
    // Classify the rows by what they are BEFORE the migrations touch them.
    const rows = store.agentMessagePosts();
    const absorbedBefore = store.absorbedPostIds(rows.map((r) => r.id));
    const tasks = new Map<string, string>();
    for (const r of rows) for (const t of store.roomTaskRows(r.projectId)) tasks.set(t.messageId, t.id);
    const replied = store.repliedToPostIds();
    const a: RowAccounts = {
      total: rows.length,
      alreadyAbsorbed: 0,
      deleted: 0,
      notRoomLevel: 0,
      traces: 0,
      ownCard: 0,
      replyToOrThread: 0,
      taskSource: 0,
      repliedTo: 0,
      noChat: 0,
      gone: 0,
      absorbedIntoTasks: 0,
      groupedPosts: 0,
      groupedCards: 0,
      unaccounted: 0,
    };
    for (const r of rows) {
      if (absorbedBefore.has(r.id)) a.alreadyAbsorbed += 1;
      else if (r.deletedAt !== null) a.deleted += 1;
      else if (r.level !== "room") a.notRoomLevel += 1;
      else if (r.id.startsWith("fb:trace:")) a.traces += 1;
      else if (r.card !== null) a.ownCard += 1;
      else if (!r.sessionId) a.noChat += 1;
      else if (r.replyTo || r.toSessionId || r.threadOf) a.replyToOrThread += 1;
      else if (tasks.has(r.id)) a.taskSource += 1;
      else if (replied.has(r.id)) a.repliedTo += 1;
    }
    // This reports the two post migrations; the old update lines' one-shot is marked done on the copy so it is left out.
    store.recordMigration(DUCK_UPDATES_TO_CARDS);
    const { traces, posts } = new WorkUnits({
      store,
      book: new TaskBook({ store }, opts.now ? () => opts.now! : Date.now),
    }).backfill();
    a.gone = posts?.left.gone ?? 0;
    a.absorbedIntoTasks = posts?.absorbed ?? 0;
    a.groupedPosts = posts?.grouped ?? 0;
    a.groupedCards = posts?.created ?? 0;
    a.unaccounted =
      a.total -
      (a.alreadyAbsorbed +
        a.deleted +
        a.notRoomLevel +
        a.traces +
        a.ownCard +
        a.replyToOrThread +
        a.taskSource +
        a.repliedTo +
        a.noChat +
        a.gone +
        a.absorbedIntoTasks +
        a.groupedPosts);
    return {
      dbPath: resolved,
      accounts: a,
      tracesConverted: (traces?.created ?? 0) + (traces?.joined ?? 0),
      titles: [...(traces?.titles ?? []), ...(posts?.titles ?? [])],
    };
  } finally {
    store.close();
  }
}

export function formatDryRun(r: DryRunReport): string {
  const a = r.accounts;
  return [
    `Dry run on ${r.dbPath}`,
    `Where the ${a.total} agent message rows went:`,
    `  absorbed into an existing Task: ${a.absorbedIntoTasks}`,
    `  grouped into new cards: ${a.groupedPosts} posts into ${a.groupedCards} cards`,
    `  trace cards and finish lines (${r.tracesConverted} turns converted): ${a.traces}`,
    `  kept, a reply / to another Duck / in a thread: ${a.replyToOrThread}`,
    `  kept, it has its own stored card: ${a.ownCard}`,
    `  kept, it is a Task's source post: ${a.taskSource}`,
    `  kept, people replied to it: ${a.repliedTo}`,
    `  kept, no chat or its Duck is gone: ${a.noChat + a.gone}`,
    `  not room level: ${a.notRoomLevel}`,
    `  deleted: ${a.deleted}`,
    `  already linked to a card before: ${a.alreadyAbsorbed}`,
    `  not accounted for: ${a.unaccounted}`,
    `Titles of the new cards (${r.titles.length}):`,
    ...r.titles.map((t) => `  - ${t}`),
  ].join("\n");
}
