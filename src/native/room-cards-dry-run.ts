// Dry run of the Room card migrations on a COPY of native.db: `npx tsx scripts/dry-run-room-cards.ts <copy>`.
// It runs `traces-to-cards` and `duck-posts-to-cards` (the order the Room runs them in) on the copy and says what they
// did. It refuses the live database and anything under the Squeak support folders, so it can never be pointed at the
// owner's real data by mistake.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { migrateDuckPostsToCards, migrateTracesToCards } from "./room-duck-post-cards.js";
import { NativeStore } from "./store.js";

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

export interface DryRunReport {
  dbPath: string;
  /** Duck posts absorbed into a Task that already existed. */
  absorbedIntoTasks: number;
  /** New settled cards made from Duck posts. */
  newCards: number;
  /** Duck posts left as messages (replies, posts to another Duck, posts in a thread, posts with replies). */
  repliesLeft: number;
  /** Candidates left for another reason, by why. */
  otherLeft: Record<string, number>;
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
    const traces = migrateTracesToCards(store);
    const posts = migrateDuckPostsToCards(store, opts.now ?? Date.now());
    const { reply = 0, "replied-to": repliedTo = 0, ...other } = posts?.left ?? {};
    return {
      dbPath: resolved,
      absorbedIntoTasks: posts?.absorbed ?? 0,
      newCards: posts?.created ?? 0,
      repliesLeft: reply + repliedTo,
      otherLeft: other,
      tracesConverted: (traces?.created ?? 0) + (traces?.joined ?? 0),
      titles: [...(traces?.titles ?? []), ...(posts?.titles ?? [])],
    };
  } finally {
    store.close();
  }
}

export function formatDryRun(r: DryRunReport): string {
  return [
    `Dry run on ${r.dbPath}`,
    `  absorbed into existing Tasks: ${r.absorbedIntoTasks}`,
    `  new settled cards from Duck posts: ${r.newCards}`,
    `  replies left as messages: ${r.repliesLeft}`,
    ...(Object.keys(r.otherLeft).length ? [`  left for other reasons: ${JSON.stringify(r.otherLeft)}`] : []),
    `  traces converted: ${r.tracesConverted}`,
    `  titles of the new cards (${r.titles.length}):`,
    ...r.titles.map((t) => `    - ${t}`),
  ].join("\n");
}
