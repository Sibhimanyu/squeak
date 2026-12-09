import type { RoomPostRow } from "../native/store.js";
import { logger } from "../utils/logger.js";
import {
  DT_ASK_PREFIX,
  DuckThreadMirror,
  duckThreadMirrorForStore,
  type DuckThreadPort,
} from "./duck-thread-mirror.js";
import { OUTBOX_WINDOW_MS, type MirrorBinding, type MirrorStore } from "./mirror-store.js";
import { mirrorForStore, type RoomMirror } from "./room-mirror.js";

/** Maximum lookback for outbound reconcile: same 7-day window the outbox keeps sends for. */
export const OUTBOUND_RECONCILE_WINDOW_MS = OUTBOX_WINDOW_MS;

export interface OutboundTaskRef {
  id: string;
  /** Last update or creation timestamp (ms epoch), used to skip pre-bind un-mirrored Suggestions. */
  at?: number;
}

export interface OutboundReconcileOptions {
  platform: string;
  store: MirrorStore;
  /** The live mirror; defaults to the one registered for `store`. */
  mirror?: RoomMirror;
  /** Room posts of a Pond, oldest first (filtered by the mirror's live feed rule). */
  postsInPond(pondId: string): RoomPostRow[];
  /** Task / Suggestion ids in a Pond; merged with any already recorded in `store`. */
  tasksInPond?(pondId: string): Array<string | OutboundTaskRef>;
  /** Active Duck chat session ids in a Pond, for Duck-thread reconcile. */
  duckSessionsInPond?(pondId: string): string[];
  /** Duck-thread port; needed when Duck threads are mirrored. */
  duckThreads?: DuckThreadPort;
  /** Optional DuckThreadMirror; defaults to the live one registered for `store` or a temporary wrapper. */
  duckThreadMirror?: DuckThreadMirror;
  now?: () => number;
}

export interface OutboundReconcileReport {
  posts: number;
  threadEntries: number;
  cards: number;
}

/** Where outbound reconcile starts for a binding: when the Pond was bound, at most 7 days back. */
export function reconcileWindowStart(store: MirrorStore, platform: string, pondId: string, now: number): number {
  const floor = now - OUTBOUND_RECONCILE_WINDOW_MS;
  const at = store.boundAt(platform).get(pondId);
  const boundMs = at ? Date.parse(`${at.replace(" ", "T")}Z`) : NaN;
  return Number.isFinite(boundMs) ? Math.max(floor, boundMs) : floor;
}

/**
 * Reconciles one bound Pond from the Room's current projection into the mirror's normal outbox.
 * Never posts directly and never duplicates sends already recorded in `mirror_message` or waiting in `mirror_outbox`.
 */
export function reconcilePondOutbound(binding: MirrorBinding, opts: OutboundReconcileOptions): OutboundReconcileReport {
  const report: OutboundReconcileReport = { posts: 0, threadEntries: 0, cards: 0 };
  if (!binding.enabled) return report;
  const mirror = opts.mirror ?? mirrorForStore(opts.store);
  if (!mirror) return report;

  const now = (opts.now ?? Date.now)();
  const since = reconcileWindowStart(opts.store, binding.platform, binding.pondId, now);
  const rows = opts.postsInPond(binding.pondId).filter((r) => r.at >= since);

  // 1. Main-Room posts first, so any thread roots exist in the outbox before replies or Duck threads reference them.
  for (const row of rows) {
    if (mirror.isThreadReply(row)) continue;
    const kind = mirror.reconcilePost(binding.platform, row);
    if (kind === "post") report.posts += 1;
  }

  // 2. Task cards, Suggested cards and ask cards: mirrored ones whose state/version moved on, or missed ones in window.
  const taskAt = new Map<string, number | undefined>();
  for (const item of opts.tasksInPond?.(binding.pondId) ?? []) {
    if (typeof item === "string") {
      if (!taskAt.has(item)) taskAt.set(item, undefined);
    } else {
      taskAt.set(item.id, item.at);
    }
  }
  for (const id of opts.store.mirroredTaskIds(binding.platform, binding.pondId)) {
    if (!id.startsWith(DT_ASK_PREFIX) && !taskAt.has(id)) taskAt.set(id, undefined);
  }
  for (const [taskId, refAt] of taskAt) {
    if (taskId.startsWith(DT_ASK_PREFIX)) continue;
    const mirrored =
      opts.store.taskPhase(binding.platform, binding.pondId, taskId) !== null ||
      opts.store.taskStates(binding.platform, binding.pondId, taskId).length > 0;
    if (!mirrored && !mirror.taskInWindow(taskId, since, refAt)) continue;
    report.cards += mirror.reconcileTask(binding.platform, binding.pondId, taskId);
  }

  // 3. Room thread replies (after main-Room posts and Task roots, so `threadUnder` resolves missed roots in order).
  for (const row of rows) {
    if (!mirror.isThreadReply(row)) continue;
    const kind = mirror.reconcilePost(binding.platform, row);
    if (kind === "thread") report.threadEntries += 1;
    else if (kind === "post") report.posts += 1;
  }

  // 4. Duck-thread items and Duck-thread ask cards, through the same mirror sink and outbox.
  if (opts.duckThreads) {
    const dtMirror =
      opts.duckThreadMirror ??
      duckThreadMirrorForStore(opts.store) ??
      new DuckThreadMirror({ sink: mirror.sink(), store: opts.store, port: opts.duckThreads });
    for (const sessionId of opts.duckSessionsInPond?.(binding.pondId) ?? []) {
      const res = dtMirror.sync(sessionId, { platform: binding.platform, minSince: since });
      report.threadEntries += res.entries;
      report.cards += res.cards;
    }
  }

  return report;
}

/**
 * Outbound reconcile pass across every enabled binding of `platform`.
 * Logs one line per pass with counts only (never text or ids).
 */
export function reconcileOutbound(opts: OutboundReconcileOptions): OutboundReconcileReport {
  const report: OutboundReconcileReport = { posts: 0, threadEntries: 0, cards: 0 };
  const bound = opts.store.listBindings(opts.platform).filter((b) => b.enabled);
  if (bound.length === 0) return report;

  for (const binding of bound) {
    try {
      const r = reconcilePondOutbound(binding, opts);
      report.posts += r.posts;
      report.threadEntries += r.threadEntries;
      report.cards += r.cards;
    } catch (error) {
      logger.warn("mirror outbound reconcile failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  logger.info("mirror outbound reconcile", {
    posts: report.posts,
    threadEntries: report.threadEntries,
    cards: report.cards,
  });
  return report;
}
