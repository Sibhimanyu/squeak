// One-time migrations (and the rule that keeps them true): a Duck's room posts about its own work belong to that Duck's
// work card, not to the feed.
//
// `duck-posts-to-cards`: an agent's room message with no card of its own (the feed used to dress it up as a "Duck update"
// through `legacyRoomCard`) is absorbed into the Task the Duck held when it wrote it; with none, it becomes a settled Task
// the Duck holds (the Task an outside turn makes once it settled). A reply, a post to another Duck and a post inside a
// thread stay messages.
//
// `traces-to-cards`: the old Milestone cards (`fb:trace:<chat>:<turn>`) and their finish lines become the settled Task of
// that turn (or join the Task `fromOutside` already made for it), their Milestones its milestones.
//
// Both: backup copy first, one transaction, a `host_migrations` key, and the posts stay stored, linked to the card
// (`room_post_absorbed`); `Room.feedRows` no longer serves them. `absorbDuckPost` is the same rule for a post made now.

import type { RoomTask } from "./room-task-types.js";
import { apply, newTask } from "./room-task-lifecycle.js";
import { taskTitle } from "./room-task-text.js";
import { firstSentence } from "./room-turns.js";
import { cardTitle } from "./room-work-card.js";
import { readRoomCard, type RoomCard } from "../shared/pond-documents.js";
import { TRACE_POST_PREFIX } from "../shared/room-documents.js";
import { DONE_MERGE_MS, UNIT_GAP_MS } from "./room-duck-update-cards.js";
import type { NativeStore, RoomPostRow } from "./store.js";

/** `host_migrations` keys; the copies of native.db are `native.db.backup-before-<key>`. */
export const DUCK_POSTS_TO_CARDS = "duck-posts-to-cards";
export const TRACES_TO_CARDS = "traces-to-cards";

/** The id prefixes of the Tasks these make (the ids come from the first post, so a rerun makes the same Task). */
export const DUCK_POST_TASK_PREFIX = "task:duck-post:";
export const TRACE_TASK_PREFIX = "task:trace:";

type Holder = Pick<NativeStore, "getSession" | "duckBySession">;
type Saver = Pick<NativeStore, "saveRoomTask" | "absorbRoomPosts">;

/** The post's whole text: the long body when it has one. */
const bodyOf = (p: RoomPostRow): string => (p.fullBody?.trim() || p.text).trim();

/** A post is a reply or a message to someone: it stays a message. */
export const isDirected = (p: Pick<RoomPostRow, "replyTo" | "toSessionId" | "threadOf">): boolean =>
  !!(p.replyTo || p.toSessionId || p.threadOf);

/** What the migration and the forward rule treat as a Duck's own post about its work. */
export function isDuckWorkPost(p: RoomPostRow): boolean {
  return (
    p.authorKind === "agent" &&
    p.level === "room" &&
    p.kind === "message" &&
    !!p.sessionId &&
    p.card === null &&
    p.deletedAt === null &&
    !p.id.startsWith(TRACE_POST_PREFIX) &&
    !isDirected(p)
  );
}

// ---- which Task covers a post ----

/** What the planner needs to know of a Task. `settledAt` is null while it is open. */
export interface CoverTask {
  id: string;
  sessionId: string;
  createdAt: number;
  settledAt: number | null;
}

export function coverOf(task: RoomTask): CoverTask | null {
  const sessionId = task.handedTo?.sessionId;
  // A card this migration made covers by its own rule (a unit of one Duck's posts), not by a window.
  if (task.id.startsWith(DUCK_POST_TASK_PREFIX)) return null;
  if (!sessionId || task.proposed || task.state === "dropped" || task.state === "waiting") return null;
  return {
    id: task.id,
    sessionId,
    createdAt: task.createdAt,
    settledAt: task.state === "done" ? task.updatedAt : null,
  };
}

/** The newest Task of this chat whose life, plus `DONE_MERGE_MS`, covers `at`. */
export function coveringTask(
  tasks: readonly CoverTask[],
  sessionId: string,
  at: number,
  now: number,
): CoverTask | null {
  let hit: CoverTask | null = null;
  for (const t of tasks) {
    if (t.sessionId !== sessionId || t.createdAt > at || at > (t.settledAt ?? now) + DONE_MERGE_MS) continue;
    if (!hit || t.createdAt > hit.createdAt) hit = t;
  }
  return hit;
}

// ---- duck-posts-to-cards: plan ----

export interface DuckPostStep {
  post: RoomPostRow;
  taskId: string;
  /** The post makes this Task (the first post of a unit: a settled card of its own). */
  create: boolean;
  /** The post belongs to a card this migration makes (it made it, or joined its unit), not to an existing Task. */
  unit: boolean;
}

export interface DuckPostPlan {
  steps: DuckPostStep[];
  /** Candidates left alone, by why: `reply` (to a person, a Duck, or in a thread), `replied-to`, `task-card`, `gone`. */
  left: Record<string, number>;
}

export interface DuckPostContext {
  now: number;
  tasks: readonly CoverTask[];
  /** The ids of posts something replies to (their card would orphan the replies). */
  repliedTo: ReadonlySet<string>;
  /** The ids of posts that are a Task's own card post. */
  taskMessages: ReadonlySet<string>;
  /** False when the post's chat or Duck is gone (a card could not open anything). */
  canHold(post: RoomPostRow): boolean;
}

/**
 * Walks the candidates oldest first. A post inside a Task's window is absorbed into that Task. Otherwise it belongs to a
 * UNIT of that Duck's work: its consecutive posts with no gap over `UNIT_GAP_MS`, ended where a Task of the Duck starts.
 * A unit is ONE settled card (id from its first post); every post of it is absorbed.
 */
export function planDuckPostCards(posts: readonly RoomPostRow[], ctx: DuckPostContext): DuckPostPlan {
  const steps: DuckPostStep[] = [];
  const left: Record<string, number> = {};
  const leave = (why: string): void => {
    left[why] = (left[why] ?? 0) + 1;
  };
  const open = new Map<string, { id: string; startAt: number; lastAt: number }>();
  const taskStartedBetween = (sessionId: string, from: number, to: number): boolean =>
    ctx.tasks.some((t) => t.sessionId === sessionId && t.createdAt > from && t.createdAt <= to);
  for (const p of [...posts].sort((a, b) => a.seq - b.seq)) {
    if (p.authorKind !== "agent" || p.level !== "room" || p.kind !== "message" || !p.sessionId || p.card !== null)
      continue;
    if (p.id.startsWith(TRACE_POST_PREFIX) || p.deletedAt !== null) continue;
    if (isDirected(p)) {
      leave("reply");
      continue;
    }
    if (ctx.taskMessages.has(p.id)) {
      leave("task-card");
      continue;
    }
    if (ctx.repliedTo.has(p.id)) {
      leave("replied-to");
      continue;
    }
    const cover = coveringTask(ctx.tasks, p.sessionId, p.at, ctx.now);
    if (cover) {
      steps.push({ post: p, taskId: cover.id, create: false, unit: false });
      continue;
    }
    const unit = open.get(p.sessionId);
    if (unit && p.at - unit.lastAt <= UNIT_GAP_MS && !taskStartedBetween(p.sessionId, unit.startAt, p.at)) {
      unit.lastAt = Math.max(unit.lastAt, p.at);
      steps.push({ post: p, taskId: unit.id, create: false, unit: true });
      continue;
    }
    if (!ctx.canHold(p)) {
      leave("gone");
      continue;
    }
    const id = `${DUCK_POST_TASK_PREFIX}${p.id}`;
    open.set(p.sessionId, { id, startAt: p.at, lastAt: p.at });
    steps.push({ post: p, taskId: id, create: true, unit: true });
  }
  return { steps, left };
}

// ---- building and folding into Tasks ----

/** The words a Duck's post gives a Task: its first sentence, without a leading @mention. */
function textOf(p: RoomPostRow): string {
  const body = bodyOf(p).replace(/^@\S+(?: \d+)?\s+/, "");
  return firstSentence(body) || body;
}

/** A settled Task the Duck holds, from one post (the outside-turn Task a finished turn leaves). Null when the chat or Duck is gone. */
export function settledTaskOfPost(post: RoomPostRow, store: Holder): RoomTask | null {
  const session = post.sessionId ? store.getSession(post.sessionId) : null;
  const duck = session ? store.duckBySession(session.id) : null;
  if (!session || !duck) return null;
  const text = textOf(post);
  const task = newTask({
    id: `${DUCK_POST_TASK_PREFIX}${post.id}`,
    messageId: post.id,
    text,
    title: cardTitle({ title: taskTitle(text), text, sessionTitle: session.title, outside: true }),
    discussion: [],
    createdAt: post.at,
    at: post.at,
  });
  apply(task, {
    type: "hand",
    to: { sessionId: session.id, duckId: duck.id, title: duck.name?.trim() || "Duck", newThread: false },
  });
  // The outcome line: the post's own summary, else its first sentence.
  apply(task, {
    type: "turn-ended",
    outcome: "finished",
    reply: post.summary?.trim() || textOf(post),
    taskPause: false,
    now: post.at,
  });
  task.summary = bodyOf(post);
  task.updatedAt = post.at;
  return task;
}

/** Adds a post's words to an existing Task: its details (once), and its outcome line when a settled Task has none. */
export function foldPostIntoTask(task: RoomTask, post: RoomPostRow): void {
  const body = bodyOf(post);
  if (!(task.summary ?? "").includes(body)) task.summary = task.summary ? `${task.summary}\n\n${body}` : body;
  if (task.state === "done" && !task.result) task.result = post.summary?.trim() || textOf(post);
}

/** The outcome line a post gives a card: its own summary, else its first sentence. */
const outcomeOf = (p: RoomPostRow): string => p.summary?.trim() || textOf(p);

/**
 * Adds a later post of the same unit to its card: the card's details keep every post, oldest first, and its outcome line
 * and settled time are the latest post's.
 */
export function foldUnitPost(task: RoomTask, post: RoomPostRow): void {
  const body = bodyOf(post);
  if (!(task.summary ?? "").includes(body)) task.summary = task.summary ? `${task.summary}\n\n${body}` : body;
  if (post.at >= task.updatedAt) {
    task.result = outcomeOf(post);
    task.updatedAt = post.at;
  }
}

/** The Tasks of a pond, loaded once and written back only when changed. */
class TaskSet {
  private readonly byId = new Map<string, RoomTask>();
  private readonly project = new Map<string, string>();
  private readonly dirty = new Set<string>();
  private readonly loaded = new Set<string>();

  constructor(private readonly store: Pick<NativeStore, "roomTaskRows" | "roomTaskRow">) {}

  load(projectId: string): RoomTask[] {
    if (!this.loaded.has(projectId)) {
      this.loaded.add(projectId);
      for (const r of this.store.roomTaskRows(projectId)) {
        const t = JSON.parse(r.data) as RoomTask;
        this.byId.set(t.id, t);
        this.project.set(t.id, projectId);
      }
    }
    return [...this.byId.values()].filter((t) => this.project.get(t.id) === projectId);
  }

  get(id: string): RoomTask | undefined {
    return this.byId.get(id);
  }

  add(projectId: string, task: RoomTask): void {
    this.byId.set(task.id, task);
    this.project.set(task.id, projectId);
    this.dirty.add(task.id);
  }

  touch(id: string): void {
    this.dirty.add(id);
  }

  save(store: Saver): void {
    for (const id of this.dirty) {
      const task = this.byId.get(id)!;
      store.saveRoomTask({
        id,
        projectId: this.project.get(id)!,
        messageId: task.messageId,
        data: JSON.stringify(task),
        updatedAt: task.updatedAt,
      });
    }
    this.dirty.clear();
  }
}

// ---- duck-posts-to-cards: run ----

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

/**
 * Runs once (`duck-posts-to-cards`), after a copy of `native.db`, in one transaction: a failure rolls back and the key is
 * not recorded, so the next start retries. Null when the copy failed (nothing touched) or the step already ran.
 */
export function migrateDuckPostsToCards(store: NativeStore, now = Date.now()): DuckPostReport | null {
  if (store.migrationDone(DUCK_POSTS_TO_CARDS)) return null;
  if (!store.backupBeforeMigration(`backup-before-${DUCK_POSTS_TO_CARDS}`)) return null;
  store.ensureRoomCardTables();
  const posts = store.duckMessagePosts();
  const set = new TaskSet(store);
  const covers: CoverTask[] = [];
  const taskMessages = new Set<string>();
  for (const projectId of new Set(posts.map((p) => p.projectId))) {
    for (const t of set.load(projectId)) {
      taskMessages.add(t.messageId);
      const c = coverOf(t);
      if (c) covers.push(c);
    }
  }
  const plan = planDuckPostCards(posts, {
    now,
    tasks: covers,
    repliedTo: store.repliedToPostIds(),
    taskMessages,
    canHold: (p) => !!p.sessionId && !!store.getSession(p.sessionId) && !!store.duckBySession(p.sessionId),
  });
  const report: DuckPostReport = { absorbed: 0, grouped: 0, created: 0, titles: [], left: { ...plan.left } };
  store.transaction(() => {
    for (const step of plan.steps) {
      let task = set.get(step.taskId);
      if (step.create) {
        task = settledTaskOfPost(step.post, store) ?? undefined;
        if (!task) {
          report.left.gone = (report.left.gone ?? 0) + 1;
          continue;
        }
        set.add(step.post.projectId, task);
        report.created += 1;
        report.grouped += 1;
        report.titles.push(task.title);
      } else if (task && step.unit) {
        foldUnitPost(task, step.post);
        set.touch(task.id);
        report.grouped += 1;
      } else if (task) {
        foldPostIntoTask(task, step.post);
        set.touch(task.id);
        report.absorbed += 1;
      } else continue;
      store.absorbRoomPosts(step.taskId, [step.post.id]);
    }
    set.save(store);
    store.recordMigration(DUCK_POSTS_TO_CARDS);
  });
  return report;
}

// ---- traces-to-cards ----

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

/** The settled Task of one turn's traces. Null when the chat or Duck is gone. */
export function settledTaskOfTrace(g: TraceGroup, store: Holder): RoomTask | null {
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

const readStatus = (p: RoomPostRow): string | null => storedCard(p)?.status ?? null;

/** `have` plus the Milestones of these cards, each once, the latest 20 (the Task's own cap). */
function mergeMilestones(have: readonly string[], cards: readonly RoomPostRow[]): string[] {
  const out = [...have];
  for (const c of cards) for (const m of milestonesOfTraceCard(c)) if (!out.includes(m)) out.push(m);
  return out.slice(-20);
}

export interface TraceReport {
  /** Turns whose trace cards became a new settled Task. */
  created: number;
  /** Turns whose cards joined the Task `fromOutside` made. */
  joined: number;
  /** Posts absorbed (cards and finish lines). */
  absorbed: number;
  /** Titles of the cards made. */
  titles: string[];
  /** Turns left, by why. */
  left: Record<string, number>;
}

/** Runs once (`traces-to-cards`), after a copy of `native.db`, in one transaction. Null when the copy failed or it already ran. */
export function migrateTracesToCards(store: NativeStore): TraceReport | null {
  if (store.migrationDone(TRACES_TO_CARDS)) return null;
  if (!store.backupBeforeMigration(`backup-before-${TRACES_TO_CARDS}`)) return null;
  store.ensureRoomCardTables();
  const groups = groupTraces(store.tracePosts());
  const set = new TaskSet(store);
  const report: TraceReport = { created: 0, joined: 0, absorbed: 0, titles: [], left: {} };
  store.transaction(() => {
    for (const g of groups) {
      const existing = set.load(g.projectId).find((t) => t.handedTo?.turnId === g.turnId);
      const all = [...g.cards, ...g.finishes];
      let taskId: string;
      if (existing) {
        existing.milestones = mergeMilestones(existing.milestones ?? [], g.cards);
        set.touch(existing.id);
        taskId = existing.id;
        report.joined += 1;
      } else {
        const task = settledTaskOfTrace(g, store);
        if (!task) {
          report.left.gone = (report.left.gone ?? 0) + 1;
          continue;
        }
        set.add(g.projectId, task);
        taskId = task.id;
        report.created += 1;
        report.titles.push(task.title);
      }
      store.absorbRoomPosts(
        taskId,
        all.map((p) => p.id),
      );
      report.absorbed += all.length;
    }
    set.save(store);
    store.recordMigration(TRACES_TO_CARDS);
  });
  return report;
}

// ---- the forward rule ----

/** The Duck's newest `task:duck-post:` card that this post continues: within `UNIT_GAP_MS` of its last post, no Task of the Duck started since. */
function latestUnitCard(tasks: readonly RoomTask[], post: RoomPostRow): RoomTask | undefined {
  const mine = (t: RoomTask): boolean => t.handedTo?.sessionId === post.sessionId;
  const unit = tasks
    .filter(
      (t) =>
        t.id.startsWith(DUCK_POST_TASK_PREFIX) &&
        mine(t) &&
        t.state === "done" &&
        t.createdAt <= post.at &&
        post.at - t.updatedAt <= UNIT_GAP_MS,
    )
    .sort((a, b) => b.createdAt - a.createdAt)[0];
  if (!unit) return undefined;
  const taskSince = tasks.some(
    (t) =>
      !t.id.startsWith(DUCK_POST_TASK_PREFIX) &&
      !t.proposed &&
      mine(t) &&
      t.createdAt > unit.createdAt &&
      t.createdAt <= post.at,
  );
  return taskSince ? undefined : unit;
}

/**
 * A Duck's room post, made now: absorbed into the Duck's current Task card (its details and, once settled, its outcome),
 * or a settled card of its own. The post stays stored, linked to the card; the feed does not serve it. Returns the Task
 * (to announce), or null when the post is not a Duck's own work post, its chat or Duck is gone, or it is already linked.
 */
export function absorbDuckPost(
  store: NativeStore,
  post: RoomPostRow,
  now: number,
): { projectId: string; task: RoomTask } | null {
  if (!isDuckWorkPost(post) || store.absorbedPostIds([post.id]).has(post.id)) return null;
  if (store.repliedToPostIds().has(post.id) || store.roomTaskRowByMessage(post.id)) return null;
  const tasks = store.roomTaskRows(post.projectId).map((r) => JSON.parse(r.data) as RoomTask);
  const covers = tasks.flatMap((t) => coverOf(t) ?? []);
  const cover = coveringTask(covers, post.sessionId!, post.at, now);
  let task = cover ? tasks.find((t) => t.id === cover.id) : undefined;
  if (task) foldPostIntoTask(task, post);
  else {
    // The Duck's latest card of its own posts, still within one unit: this post is more of it.
    task = latestUnitCard(tasks, post);
    if (task) foldUnitPost(task, post);
    else {
      task = settledTaskOfPost(post, store) ?? undefined;
      if (!task) return null;
    }
  }
  store.transaction(() => {
    store.saveRoomTask({
      id: task!.id,
      projectId: post.projectId,
      messageId: task!.messageId,
      data: JSON.stringify(task),
      updatedAt: task!.updatedAt,
    });
    store.absorbRoomPosts(task!.id, [post.id]);
  });
  return { projectId: post.projectId, task };
}
