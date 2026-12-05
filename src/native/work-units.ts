// WorkUnits: the one writer of work cards made of a Duck's own room posts. A Duck's message about its work belongs to its
// work card, not to the feed (ADR 0011): `place` puts posts there, `backfill` runs the legacy migrations still owed.
//
//   place(posts)  one post made now is `place([row])`, a whole history is one batch. Idempotent (a post already linked
//                 is left), never throws to the caller, the clock is `post.at`. One transaction through `TaskBook.commit`.
//   backfill()    the three one-time migrations (`duck-updates-to-cards`, `traces-to-cards`, `duck-posts-to-cards`), in
//                 that order, each under its `host_migrations` key and backup name. A completed key never runs again.
//
// The rule is `work-units-rules.ts`; what it reads of each chat's Tasks is the private ledger (`work-units-ledger.ts`),
// built once per Pond and kept current by `book.subscribe`, so a live post costs no Task-table read.

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import type { Room } from "./room.js";
import type { TaskBook } from "./room-task-book.js";
import type { RoomTasks } from "./room-tasks.js";
import type { RoomTask } from "./room-task-types.js";
import type { NativeStore, RoomPostRow } from "./store.js";
import { WorkLedger } from "./work-units-ledger.js";
import {
  DUCK_UPDATES_TO_CARDS,
  migrateDuckUpdatesToCards,
  migrateTracesToCards,
  TRACES_TO_CARDS,
  type DuckUpdateReport,
  type TraceReport,
} from "./work-units-legacy.js";
import {
  foldPostIntoTask,
  foldUnitPost,
  placeRule,
  settledTaskOfPost,
  type ChatFacts,
  type UnitCard,
} from "./work-units-rules.js";

/** `host_migrations` key; the copy of native.db is `native.db.backup-before-duck-posts-to-cards`. */
export const DUCK_POSTS_TO_CARDS = "duck-posts-to-cards";

/** Where one post went. A post the rule has nothing to say about (not a Duck's work post, already linked) has none. */
export interface Placement {
  postId: string;
  /** The card the post joined or made; null when it stayed a message. */
  taskId: string | null;
  how: "absorbed" | "grouped" | "created" | "left";
  /** The title of the card a post made (`created`). */
  title?: string;
  /** Why a post stayed a message: `reply`, `task-card`, `replied-to` or `gone` (its chat or Duck is gone). */
  why?: string;
}

export interface DuckPostReport {
  /** Posts absorbed into a Task that already existed. */
  absorbed: number;
  /** Posts that went into a new card (the first of a unit and the rest of it). */
  grouped: number;
  /** New settled cards made (one per unit of a Duck's work). */
  created: number;
  /** Titles of the cards made, oldest first. */
  titles: string[];
  /** Candidates left alone, by why. */
  left: Record<string, number>;
}

/** What `backfill` did, per step; null where the step was not owed (already recorded, or its backup failed). */
export interface BackfillReport {
  updates: DuckUpdateReport | null;
  traces: TraceReport | null;
  posts: DuckPostReport | null;
}

export interface WorkUnitsOptions {
  store: NativeStore;
  book: TaskBook;
}

export class WorkUnits {
  private readonly store: NativeStore;
  private readonly book: TaskBook;
  private readonly ledger: WorkLedger;

  constructor(o: WorkUnitsOptions) {
    this.store = o.store;
    this.book = o.book;
    this.ledger = new WorkLedger(o.store);
    // Subscribe first, then read: a Task saved in between is seen either way.
    o.book.subscribe((e) => this.ledger.note(e.projectId, e.task));
    try {
      for (const p of o.store.listProjects()) this.ledger.ensure(p.id);
    } catch (error) {
      logger.warn("work ledger could not be built", { error: String(error) });
    }
  }

  /** Puts these posts where they belong. See the file header. */
  place(posts: RoomPostRow[]): Placement[] {
    try {
      return this.placeWith(posts, {});
    } catch (error) {
      logger.warn("duck post card failed", { error: String(error) });
      return [];
    }
  }

  /** Runs the legacy migrations still owed. Never throws: a failure is logged and the rest waits for the next start. */
  backfill(): BackfillReport {
    const report: BackfillReport = { updates: null, traces: null, posts: null };
    try {
      report.updates = migrateDuckUpdatesToCards(this.store, this.book);
      if (report.updates) logger.info("duck updates became work cards", { ...report.updates });
      report.traces = migrateTracesToCards(this.store, this.book);
      if (report.traces) {
        logger.info("traces became work cards", { ...report.traces, titles: report.traces.titles.length });
      }
      report.posts = this.backfillPosts();
      if (report.posts) {
        logger.info("duck posts became work cards", { ...report.posts, titles: report.posts.titles.length });
      }
    } catch (error) {
      logger.warn("duck migration failed", { error: String(error) });
    }
    return report;
  }

  /**
   * Listens to a Room: each Duck post about to be announced is placed first (flag `roomCards`, an off switch). A post a
   * Task is made from (`taskSource`) stays a post. Returns the way to stop.
   */
  attach(room: Pick<Room, "on" | "off">): () => void {
    const onPosting = (row: RoomPostRow, info?: { taskSource?: boolean }): void => {
      if (info?.taskSource || !flag("roomCards")) return;
      this.place([row]);
    };
    room.on("posting", onPosting);
    return () => {
      room.off("posting", onPosting);
    };
  }

  // ---- internals ----

  /** `duck-posts-to-cards`: the rule over every Duck message not yet linked, with the real replied-to set. */
  private backfillPosts(): DuckPostReport | null {
    const store = this.store;
    if (store.migrationDone(DUCK_POSTS_TO_CARDS)) return null;
    if (!store.backupBeforeMigration(`backup-before-${DUCK_POSTS_TO_CARDS}`)) return null;
    store.ensureRoomCardTables();
    const repliedTo = store.repliedToPostIds();
    const placed = this.placeWith(store.duckMessagePosts(), {
      repliedTo,
      within: () => store.recordMigration(DUCK_POSTS_TO_CARDS),
    });
    const report: DuckPostReport = { absorbed: 0, grouped: 0, created: 0, titles: [], left: {} };
    for (const p of placed) {
      if (p.how === "absorbed") report.absorbed += 1;
      else if (p.how === "grouped") report.grouped += 1;
      else if (p.how === "created") {
        report.created += 1;
        report.grouped += 1;
        report.titles.push(p.title ?? "");
      } else report.left[p.why ?? "left"] = (report.left[p.why ?? "left"] ?? 0) + 1;
    }
    return report;
  }

  private placeWith(
    posts: readonly RoomPostRow[],
    o: { repliedTo?: ReadonlySet<string>; within?: () => void },
  ): Placement[] {
    const sorted = [...posts].sort((a, b) => a.seq - b.seq);
    const linked = this.store.absorbedPostIds(sorted.map((p) => p.id));
    const placements: Placement[] = [];
    const touched = new Map<string, { projectId: string; task: RoomTask }>();
    const links = new Map<string, string[]>();
    // What this pass has made or moved, which the ledger learns only once it commits.
    const added = new Map<string, UnitCard[]>();
    const moved = new Map<string, UnitCard>();
    const factsOf = (sessionId: string): ChatFacts => ({
      covers: this.ledger.covers(sessionId),
      units: [...this.ledger.units(sessionId), ...(added.get(sessionId) ?? [])].map((u) => moved.get(u.id) ?? u),
    });
    const taskOf = (id: string, projectId: string): RoomTask | null => {
      const have = touched.get(id);
      if (have) return have.task;
      const hit = this.book.get(id);
      if (!hit) return null;
      touched.set(id, { projectId, task: hit.task });
      return hit.task;
    };
    const link = (taskId: string, postId: string): void => {
      links.set(taskId, [...(links.get(taskId) ?? []), postId]);
    };

    for (const p of sorted) {
      if (linked.has(p.id) || !p.sessionId) continue;
      this.ledger.ensure(p.projectId);
      const verdict = placeRule(p, factsOf(p.sessionId), {
        isTaskMessage: (id) => this.ledger.isTaskMessage(id),
        ...(o.repliedTo ? { repliedTo: (id: string) => o.repliedTo!.has(id) } : {}),
      });
      if (verdict.kind === "skip") continue;
      if (verdict.kind === "left") {
        placements.push({ postId: p.id, taskId: null, how: "left", why: verdict.why });
      } else if (verdict.kind === "make") {
        const task = settledTaskOfPost(p, this.store);
        if (!task) {
          placements.push({ postId: p.id, taskId: null, how: "left", why: "gone" });
          continue;
        }
        touched.set(task.id, { projectId: p.projectId, task });
        const unit = { id: task.id, createdAt: p.at, lastAt: p.at };
        added.set(p.sessionId, [...(added.get(p.sessionId) ?? []), unit]);
        link(task.id, p.id);
        placements.push({ postId: p.id, taskId: task.id, how: "created", title: task.title });
      } else {
        const task = taskOf(verdict.taskId, p.projectId);
        if (!task) continue;
        if (verdict.kind === "unit") {
          foldUnitPost(task, p);
          const known = factsOf(p.sessionId).units.find((u) => u.id === task.id);
          if (known) moved.set(task.id, { ...known, lastAt: task.updatedAt });
        } else foldPostIntoTask(task, p);
        link(task.id, p.id);
        placements.push({ postId: p.id, taskId: task.id, how: verdict.kind === "unit" ? "grouped" : "absorbed" });
      }
    }

    if (touched.size > 0 || links.size > 0 || o.within) {
      this.book.commit({
        tasks: [...touched.values()],
        link: [...links].map(([taskId, postIds]) => ({ taskId, postIds })),
        ...(o.within ? { within: o.within } : {}),
      });
    }
    return placements;
  }
}

/** Builds WorkUnits over a RoomTasks' book, listens to its Room, and runs the backfill owed: the composition's one call. */
export function startWorkUnits(o: { store: NativeStore; room: Room; tasks: RoomTasks }): WorkUnits {
  const units = new WorkUnits({ store: o.store, book: o.tasks.taskBook });
  units.attach(o.room);
  units.backfill();
  return units;
}

export { DUCK_UPDATES_TO_CARDS, TRACES_TO_CARDS };
