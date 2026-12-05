// One-time migration: the old Room's "Duck update" posts (a Duck's or Squeak's `working`, `plan`, `needs` and `done`
// lines about a chat) become Room v3 settled work cards. A unit of work is the run of lines one chat wrote up to a
// `done`; it becomes ONE settled Task the Duck holds (the same Task an outside turn makes once it settled), whose card
// folds to an outcome line and zooms into the Duck's real chat. The lines stay stored: they are linked to the card
// (`room_post_absorbed`) and the feed no longer serves them (`Room.feedRows`).
//
// The old posts carry no turn link (no turn id in `detail`, `stream_ref` or `card`; the timeline of an old chat is pruned),
// so a unit is cut by time: see `planDuckUpdateCards`.

import type { RoomTask } from "./room-task-types.js";
import { apply, newTask } from "./room-task-lifecycle.js";
import { taskTitle } from "./room-task-text.js";
import { firstSentence } from "./room-turns.js";
import { cardTitle } from "./room-work-card.js";
import type { NativeStore, RoomPostRow } from "./store.js";

/** `host_migrations` key; the copy of native.db is `native.db.backup-before-duck-updates-to-cards`. */
export const DUCK_UPDATES_TO_CARDS = "duck-updates-to-cards";

/** The id prefix of a migrated Task (the id is that of its first post, so a rerun makes the same Task). */
export const DUCK_UPDATE_TASK_PREFIX = "task:duck-update:";

/** A Task the migration made: settled, served whatever its age. */
export const isDuckUpdateTask = (t: Pick<RoomTask, "id">): boolean => t.id.startsWith(DUCK_UPDATE_TASK_PREFIX);

/** A `done` line within this long of the unit it follows, with no new `working` line between, is the same unit's. */
export const DONE_MERGE_MS = 10 * 60_000;
/** Lines of one chat further apart than this, with no `done` between, are not one piece of work. */
export const UNIT_GAP_MS = 6 * 3_600_000;

/** One unit of work: the lines (oldest first) up to and including its last `done`. */
export interface DuckUpdateUnit {
  projectId: string;
  sessionId: string;
  posts: RoomPostRow[];
}

export interface DuckUpdatePlan {
  units: DuckUpdateUnit[];
  /** Candidate lines that no unit took, by `kind/author`, with why. */
  left: Record<string, number>;
}

/**
 * Groups the candidate lines by chat (and pond), in order. A unit closes at its first `done`; later `done` lines within
 * `DONE_MERGE_MS` (nothing else between) are the same unit's; a gap over `UNIT_GAP_MS` without a `done` ends the run.
 * A run without a `done` (a stale `working` line, a plan nothing finished, an unanswered `needs`) is not a unit: its
 * lines stay as they are.
 */
export function planDuckUpdateCards(posts: readonly RoomPostRow[]): DuckUpdatePlan {
  const bySession = new Map<string, RoomPostRow[]>();
  for (const p of posts) {
    const key = `${p.projectId}\u0000${p.sessionId}`;
    const list = bySession.get(key) ?? [];
    list.push(p);
    bySession.set(key, list);
  }
  const units: DuckUpdateUnit[] = [];
  const left: Record<string, number> = {};
  const leave = (run: readonly RoomPostRow[]): void => {
    for (const p of run) {
      const k = `${p.kind}/${p.authorKind}`;
      left[k] = (left[k] ?? 0) + 1;
    }
  };
  for (const list of bySession.values()) {
    let run: RoomPostRow[] = [];
    let closed = false;
    const flush = (): void => {
      if (run.length === 0) return;
      if (closed) units.push({ projectId: run[0]!.projectId, sessionId: run[0]!.sessionId!, posts: run });
      else leave(run);
      run = [];
      closed = false;
    };
    for (const p of list) {
      const last = run.at(-1);
      if (last) {
        const gap = p.at - last.at;
        if (closed) {
          if (!(p.kind === "done" && gap <= DONE_MERGE_MS)) flush();
        } else if (gap > UNIT_GAP_MS) flush();
      }
      run.push(p);
      if (p.kind === "done") closed = true;
    }
    flush();
  }
  units.sort((a, b) => a.posts[0]!.seq - b.posts[0]!.seq);
  return { units, left };
}

/** The post's whole text: the long body when it has one. */
const bodyOf = (p: RoomPostRow): string => (p.fullBody?.trim() || p.text).trim();

/**
 * The settled Task of one unit, or null when its chat or Duck is gone (the card could not open anything). `titleFromChat`:
 * the chat has this one unit, so its title names the work (the outside-turn rule); otherwise the Duck's own words in the unit
 * do and the chat's title only backs up a title that is just an answer.
 */
export function cardTaskOf(
  unit: DuckUpdateUnit,
  store: Pick<NativeStore, "getSession" | "duckBySession">,
  titleFromChat: boolean,
): RoomTask | null {
  const session = store.getSession(unit.sessionId);
  const duck = session ? store.duckBySession(unit.sessionId) : null;
  if (!session || !duck) return null;
  const dones = unit.posts.filter((p) => p.kind === "done");
  const finalDone = dones.at(-1)!;
  const first = unit.posts[0]!;
  // What the Duck itself said it was starting, else its plan, else what it reported. Squeak's own lines ("Loading tools
  // before starting", "X finished") name nothing: a unit made only of them is titled by its chat.
  const own = (kind: RoomPostRow["kind"]) => unit.posts.find((p) => p.kind === kind && p.authorKind === "agent");
  const intent = own("working") ?? own("plan") ?? own("done");
  const said = intent ?? unit.posts.find((p) => p.kind === "working") ?? finalDone;
  const text = firstSentence(said.text) || said.text.trim();
  const settledAt = finalDone.at;
  const task = newTask({
    id: `${DUCK_UPDATE_TASK_PREFIX}${first.id}`,
    messageId: first.id,
    text,
    title: cardTitle({
      title: taskTitle(text),
      text,
      sessionTitle: session.title,
      outside: titleFromChat || !intent,
    }),
    discussion: [],
    createdAt: first.at,
    at: first.at,
  });
  apply(task, {
    type: "hand",
    to: { sessionId: unit.sessionId, duckId: duck.id, title: duck.name?.trim() || "Duck", newThread: false },
  });
  apply(task, { type: "turn-ended", outcome: "finished", reply: bodyOf(finalDone), taskPause: false, now: settledAt });
  // The old text stays the card's details ("full update"): every `done` line, oldest first.
  task.summary = dones.map(bodyOf).join("\n\n");
  task.updatedAt = settledAt;
  return task;
}

export interface DuckUpdateReport {
  /** Units found and cards made, per pond. */
  perProject: Record<string, { units: number; cards: number }>;
  cards: number;
  absorbed: number;
  /** Units whose chat or Duck is gone: their lines are left, by `kind/author`. */
  skipped: number;
  left: Record<string, number>;
}

/**
 * Runs once (`duck-updates-to-cards`), after a copy of `native.db`: every unit becomes a settled Task and its lines are
 * absorbed, all in one transaction (a failure rolls back and the key is not recorded, so the next start retries).
 * Returns null when the copy failed (nothing touched) or the step already ran.
 */
export function migrateDuckUpdatesToCards(store: NativeStore): DuckUpdateReport | null {
  if (store.migrationDone(DUCK_UPDATES_TO_CARDS)) return null;
  if (!store.backupBeforeMigration(`backup-before-${DUCK_UPDATES_TO_CARDS}`)) return null;
  store.ensureRoomCardTables();
  const plan = planDuckUpdateCards(store.duckUpdatePosts());
  const perChat = new Map<string, number>();
  for (const u of plan.units) perChat.set(u.sessionId, (perChat.get(u.sessionId) ?? 0) + 1);
  const report: DuckUpdateReport = { perProject: {}, cards: 0, absorbed: 0, skipped: 0, left: { ...plan.left } };
  store.transaction(() => {
    for (const unit of plan.units) {
      const row = (report.perProject[unit.projectId] ??= { units: 0, cards: 0 });
      row.units += 1;
      const task = cardTaskOf(unit, store, perChat.get(unit.sessionId) === 1);
      if (!task) {
        report.skipped += 1;
        for (const p of unit.posts) {
          const k = `${p.kind}/${p.authorKind}`;
          report.left[k] = (report.left[k] ?? 0) + 1;
        }
        continue;
      }
      store.saveRoomTask({
        id: task.id,
        projectId: unit.projectId,
        messageId: task.messageId,
        data: JSON.stringify(task),
        updatedAt: task.updatedAt,
      });
      store.absorbRoomPosts(
        task.id,
        unit.posts.map((p) => p.id),
      );
      row.cards += 1;
      report.cards += 1;
      report.absorbed += unit.posts.length;
    }
    store.recordMigration(DUCK_UPDATES_TO_CARDS);
  });
  return report;
}
