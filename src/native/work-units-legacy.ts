// WorkUnits' owed legacy migrations (`WorkUnits.backfill` runs them, in this order, under their `host_migrations` keys):
//
// `duck-updates-to-cards`: the old Room's "Duck update" posts (a Duck's or Squeak's `working`, `plan`, `needs` and `done`
// lines about a chat) become settled work cards. A unit of work is the run of lines one chat wrote up to a `done`; it
// becomes ONE settled Task the Duck holds (the same Task an outside turn makes once it settled), whose card folds to an
// outcome line and zooms into the Duck's real chat. The old posts carry no turn link, so a unit is cut by time: see
// `planDuckUpdateCards`.
//
// `traces-to-cards`: the old Milestone cards (`fb:trace:<chat>:<turn>`) and their finish lines become the settled Task of
// that turn (or join the Task an `outside` turn opened for it (WorkState's origin rule)), their Milestones its milestones.
//
// (`duck-posts-to-cards`, a Duck's plain room messages, is the placement rule run over the history: `WorkUnits.backfill`.)
//
// Each: backup copy first (`native.db.backup-before-<key>`), one `TaskBook.commit` (Tasks, links and the key together), and
// the posts stay stored, linked to the card (`room_post_absorbed`); `RoomView` no longer serves them.

import type { RoomTask } from "./room-task-types.js";
import type { TaskBook } from "./room-task-book.js";
import { apply, newTask } from "./work-state/moves.js";
import { taskTitle } from "./room-task-text.js";
import { firstSentence } from "./room-turns.js";
import { cardTitle } from "./room-work-card.js";
import { readRoomCard, type RoomCard } from "../shared/pond-documents.js";
import { DONE_MERGE_MS, UNIT_GAP_MS, bodyOf } from "./work-units-rules.js";
import type { NativeStore, RoomPostRow } from "./store.js";

/** `host_migrations` key; the copy of native.db is `native.db.backup-before-duck-updates-to-cards`. */
export const DUCK_UPDATES_TO_CARDS = "duck-updates-to-cards";

/** The id prefix of a migrated Task (the id is that of its first post, so a rerun makes the same Task). */
export const DUCK_UPDATE_TASK_PREFIX = "task:duck-update:";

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
 * absorbed, all in one commit (a failure rolls back and the key is not recorded, so the next start retries).
 * Returns null when the copy failed (nothing touched) or the step already ran.
 */
export function migrateDuckUpdatesToCards(store: NativeStore, book: TaskBook): DuckUpdateReport | null {
  if (store.migrationDone(DUCK_UPDATES_TO_CARDS)) return null;
  if (!store.backupBeforeMigration(`backup-before-${DUCK_UPDATES_TO_CARDS}`)) return null;
  store.ensureRoomCardTables();
  const plan = planDuckUpdateCards(store.duckUpdatePosts());
  const perChat = new Map<string, number>();
  for (const u of plan.units) perChat.set(u.sessionId, (perChat.get(u.sessionId) ?? 0) + 1);
  const report: DuckUpdateReport = { perProject: {}, cards: 0, absorbed: 0, skipped: 0, left: { ...plan.left } };
  const tasks: Array<{ projectId: string; task: RoomTask }> = [];
  const link: Array<{ taskId: string; postIds: string[] }> = [];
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
    tasks.push({ projectId: unit.projectId, task });
    link.push({ taskId: task.id, postIds: unit.posts.map((p) => p.id) });
    row.cards += 1;
    report.cards += 1;
    report.absorbed += unit.posts.length;
  }
  book.commit({ tasks, link, within: () => store.recordMigration(DUCK_UPDATES_TO_CARDS) });
  return report;
}

// ---- traces-to-cards ----

/** `host_migrations` key; the copy of native.db is `native.db.backup-before-traces-to-cards`. */
export const TRACES_TO_CARDS = "traces-to-cards";

/** The id prefix of the Tasks `traces-to-cards` makes. */
export const TRACE_TASK_PREFIX = "task:trace:";

export interface TraceGroup {
  projectId: string;
  sessionId: string;
  /** `<chat>:<turn>`, the id an outside Task is bound to. */
  turnId: string;
  /** The Milestone cards (a second plan in one turn makes `:2`), oldest first. */
  cards: RoomPostRow[];
  /** The finish lines ("Mithu finished: A"), oldest first. */
  finishes: RoomPostRow[];
}

const TRACE_ID = /^fb:trace:(.+?):([^:]+)(?::(\d+))?(:done)?$/;

/** The trace cards of one turn together with their finish lines. */
export function groupTraces(posts: readonly RoomPostRow[]): TraceGroup[] {
  const groups = new Map<string, TraceGroup>();
  for (const p of [...posts].sort((a, b) => a.seq - b.seq)) {
    const m = TRACE_ID.exec(p.id);
    if (!m) continue;
    const [, sessionId, turn, , done] = m;
    const key = `${p.projectId}\u0000${sessionId}:${turn}`;
    const g = groups.get(key) ?? {
      projectId: p.projectId,
      sessionId: sessionId!,
      turnId: `${sessionId}:${turn}`,
      cards: [],
      finishes: [],
    };
    (done ? g.finishes : g.cards).push(p);
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.cards.length > 0);
}

/** The card a post stores, or null when it has none or it does not read. */
function storedCard(p: RoomPostRow): RoomCard | null {
  try {
    return p.card ? readRoomCard(JSON.parse(p.card) as unknown) : null;
  } catch {
    return null;
  }
}

/** The Milestones a trace card holds: its Details (the older ones) then its points, without the open step's "Next:" line. */
export function milestonesOfTraceCard(post: RoomPostRow): string[] {
  const card = storedCard(post);
  if (!card) return [];
  const lines = [...(card.details ? card.details.split("\n") : []), ...card.points];
  return lines.map((l) => l.trim()).filter((l) => l && !l.startsWith("Next:"));
}

const readStatus = (p: RoomPostRow): string | null => storedCard(p)?.status ?? null;

/** `have` plus the Milestones of these cards, each once, the latest 20 (the Task's own cap). */
function mergeMilestones(have: readonly string[], cards: readonly RoomPostRow[]): string[] {
  const out = [...have];
  for (const c of cards) for (const m of milestonesOfTraceCard(c)) if (!out.includes(m)) out.push(m);
  return out.slice(-20);
}

/** The settled Task of one turn's traces. Null when the chat or Duck is gone. */
export function settledTaskOfTrace(
  g: TraceGroup,
  store: Pick<NativeStore, "getSession" | "duckBySession">,
): RoomTask | null {
  const session = store.getSession(g.sessionId);
  const duck = session ? store.duckBySession(g.sessionId) : null;
  if (!session || !duck) return null;
  const first = g.cards[0]!;
  const card = storedCard(first);
  const text = (card?.headline ?? first.text).trim();
  const last = [...g.cards, ...g.finishes].reduce((m, p) => Math.max(m, p.at), first.at);
  const task = newTask({
    id: `${TRACE_TASK_PREFIX}${g.turnId}`,
    messageId: first.id,
    text,
    title: cardTitle({ title: taskTitle(text), text, sessionTitle: session.title, outside: true }),
    discussion: [],
    createdAt: first.at,
    at: first.at,
  });
  apply(task, {
    type: "hand",
    to: {
      sessionId: g.sessionId,
      duckId: duck.id,
      title: duck.name?.trim() || "Duck",
      turnId: g.turnId,
      newThread: false,
    },
  });
  const blocked = g.finishes.length === 0 && g.cards.some((c) => readStatus(c) === "Blocked");
  apply(task, {
    type: "turn-ended",
    outcome: blocked ? "error" : "finished",
    reply: card?.points.filter((x) => !x.startsWith("Next:")).at(-1) ?? "",
    taskPause: false,
    now: last,
  });
  task.milestones = mergeMilestones([], g.cards);
  task.updatedAt = last;
  return task;
}

export interface TraceReport {
  /** Turns whose trace cards became a new settled Task. */
  created: number;
  /** Turns whose cards joined the Task its `outside` turn opened (WorkState's origin rule). */
  joined: number;
  /** Posts absorbed (cards and finish lines). */
  absorbed: number;
  /** Titles of the cards made. */
  titles: string[];
  /** Turns left, by why. */
  left: Record<string, number>;
}

/** Runs once (`traces-to-cards`), after a copy of `native.db`, in one commit. Null when the copy failed or it already ran. */
export function migrateTracesToCards(store: NativeStore, book: TaskBook): TraceReport | null {
  if (store.migrationDone(TRACES_TO_CARDS)) return null;
  if (!store.backupBeforeMigration(`backup-before-${TRACES_TO_CARDS}`)) return null;
  store.ensureRoomCardTables();
  const groups = groupTraces(store.tracePosts());
  const report: TraceReport = { created: 0, joined: 0, absorbed: 0, titles: [], left: {} };
  // The Tasks of each pond with traces, read once; a Task joined or made is written back once.
  const loaded = new Map<string, RoomTask[]>();
  const tasksOf = (projectId: string): RoomTask[] => {
    let list = loaded.get(projectId);
    if (!list) {
      list = store.roomTaskRows(projectId).map((r) => JSON.parse(r.data) as RoomTask);
      loaded.set(projectId, list);
    }
    return list;
  };
  const dirty = new Map<string, { projectId: string; task: RoomTask }>();
  const link: Array<{ taskId: string; postIds: string[] }> = [];
  for (const g of groups) {
    const existing = tasksOf(g.projectId).find((t) => t.handedTo?.turnId === g.turnId);
    const all = [...g.cards, ...g.finishes];
    let taskId: string;
    if (existing) {
      existing.milestones = mergeMilestones(existing.milestones ?? [], g.cards);
      dirty.set(existing.id, { projectId: g.projectId, task: existing });
      taskId = existing.id;
      report.joined += 1;
    } else {
      const task = settledTaskOfTrace(g, store);
      if (!task) {
        report.left.gone = (report.left.gone ?? 0) + 1;
        continue;
      }
      tasksOf(g.projectId).push(task);
      dirty.set(task.id, { projectId: g.projectId, task });
      taskId = task.id;
      report.created += 1;
      report.titles.push(task.title);
    }
    link.push({ taskId, postIds: all.map((p) => p.id) });
    report.absorbed += all.length;
  }
  book.commit({ tasks: [...dirty.values()], link, within: () => store.recordMigration(TRACES_TO_CARDS) });
  return report;
}
