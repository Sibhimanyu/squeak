// The one rule for where a Duck's room post goes (WorkUnits' internal seam). A Duck's message about its own work
// belongs to that Duck's work card, not to the feed:
//   - a Task of that chat covers it (its life plus `DONE_MERGE_MS`): the post is absorbed into the Task's details;
//   - else it is one UNIT of that Duck's work: consecutive posts with no gap over `UNIT_GAP_MS`, ended where a Task of
//     the Duck starts. A unit is ONE settled card (id from its first post), every post of it absorbed.
// A reply, a post to another Duck, a post inside a thread, a post a Task was made from and a post people replied to
// stay messages. Pure: facts in, a verdict out. One copy, used for a post made now and for a whole history alike; the
// clock is `post.at`, never wall time.

import type { RoomTask } from "./room-task-types.js";
import { apply, newTask } from "./room-task-lifecycle.js";
import { taskTitle } from "./room-task-text.js";
import { firstSentence } from "./room-turns.js";
import { cardTitle } from "./room-work-card.js";
import { TRACE_POST_PREFIX } from "../shared/room-documents.js";
import type { NativeStore, RoomPostRow } from "./store.js";

/** A `done` line within this long of the unit it follows, with no new `working` line between, is the same unit's. */
export const DONE_MERGE_MS = 10 * 60_000;
/** Lines of one chat further apart than this, with no `done` between, are not one piece of work. */
export const UNIT_GAP_MS = 6 * 3_600_000;

/** The id prefix of the Tasks this makes (the id comes from the first post, so a rerun makes the same Task). */
export const DUCK_POST_TASK_PREFIX = "task:duck-post:";

type Holder = Pick<NativeStore, "getSession" | "duckBySession">;

/** The post's whole text: the long body when it has one. */
export const bodyOf = (p: RoomPostRow): string => (p.fullBody?.trim() || p.text).trim();

/** A post is a reply or a message to someone: it stays a message. */
export const isDirected = (p: Pick<RoomPostRow, "replyTo" | "toSessionId" | "threadOf">): boolean =>
  !!(p.replyTo || p.toSessionId || p.threadOf);

/** An agent's room-level message with no card of its own, not a trace card, not deleted: a candidate for a card. */
const isCandidate = (p: RoomPostRow): boolean =>
  p.authorKind === "agent" &&
  p.level === "room" &&
  p.kind === "message" &&
  !!p.sessionId &&
  p.card === null &&
  !p.id.startsWith(TRACE_POST_PREFIX) &&
  p.deletedAt === null;

// ---- the facts the rule reads ----

/** What the rule needs to know of a Task. `settledAt` is null while it is open. */
export interface CoverTask {
  id: string;
  sessionId: string;
  createdAt: number;
  settledAt: number | null;
}

/** A card made of a Duck's own posts: when it began and when its latest post was made. */
export interface UnitCard {
  id: string;
  createdAt: number;
  lastAt: number;
}

/** A Task as the rule sees it: null when it covers nothing (a unit card, proposed, dropped or waiting). */
export function coverOf(task: RoomTask): CoverTask | null {
  const sessionId = task.handedTo?.sessionId;
  // A card made of posts covers by its own rule (a unit of one Duck's posts), not by a window.
  if (task.id.startsWith(DUCK_POST_TASK_PREFIX)) return null;
  if (!sessionId || task.proposed || task.state === "dropped" || task.state === "waiting") return null;
  return {
    id: task.id,
    sessionId,
    createdAt: task.createdAt,
    settledAt: task.state === "done" ? task.updatedAt : null,
  };
}

/** A unit card as the rule sees it: null for any other Task. */
export function unitOf(task: RoomTask): { sessionId: string; unit: UnitCard } | null {
  const sessionId = task.handedTo?.sessionId;
  if (!sessionId || !task.id.startsWith(DUCK_POST_TASK_PREFIX) || task.state !== "done") return null;
  return { sessionId, unit: { id: task.id, createdAt: task.createdAt, lastAt: task.updatedAt } };
}

export interface ChatFacts {
  /** The Tasks of the post's chat that cover by a window. */
  covers: readonly CoverTask[];
  /** The unit cards of the post's chat. */
  units: readonly UnitCard[];
}

export interface Guards {
  /** The post is a Task's own card post. */
  isTaskMessage(postId: string): boolean;
  /** People replied to the post (their card would orphan the replies). Absent: a post made now has no replies. */
  repliedTo?(postId: string): boolean;
}

export type Verdict =
  | { kind: "skip" }
  | { kind: "left"; why: "reply" | "task-card" | "replied-to" }
  /** Absorb into this existing Task's details. */
  | { kind: "cover"; taskId: string }
  /** Absorb into this unit card (more of the same unit). */
  | { kind: "unit"; taskId: string }
  /** The post makes this settled card of its own (the first post of a unit). */
  | { kind: "make"; taskId: string };

/** The newest Task of this chat whose life, plus `DONE_MERGE_MS`, covers `at`. */
function covering(covers: readonly CoverTask[], at: number): CoverTask | null {
  let hit: CoverTask | null = null;
  for (const t of covers) {
    if (t.createdAt > at || at > (t.settledAt ?? at) + DONE_MERGE_MS) continue;
    if (!hit || t.createdAt > hit.createdAt) hit = t;
  }
  return hit;
}

/** The chat's newest unit card this post continues: within `UNIT_GAP_MS` of its last post, no Task of the chat started since. */
function continuing(f: ChatFacts, at: number): UnitCard | null {
  let hit: UnitCard | null = null;
  for (const u of f.units) {
    if (u.createdAt > at || at - u.lastAt > UNIT_GAP_MS) continue;
    if (f.covers.some((t) => t.createdAt > u.createdAt && t.createdAt <= at)) continue;
    if (!hit || u.createdAt > hit.createdAt) hit = u;
  }
  return hit;
}

export function placeRule(post: RoomPostRow, facts: ChatFacts, guards: Guards): Verdict {
  if (!isCandidate(post)) return { kind: "skip" };
  if (isDirected(post)) return { kind: "left", why: "reply" };
  if (guards.isTaskMessage(post.id)) return { kind: "left", why: "task-card" };
  if (guards.repliedTo?.(post.id)) return { kind: "left", why: "replied-to" };
  const cover = covering(facts.covers, post.at);
  if (cover) return { kind: "cover", taskId: cover.id };
  const unit = continuing(facts, post.at);
  if (unit) return { kind: "unit", taskId: unit.id };
  return { kind: "make", taskId: `${DUCK_POST_TASK_PREFIX}${post.id}` };
}

// ---- building and folding into Tasks ----

/** The words a Duck's post gives a Task: its first sentence, without a leading @mention. */
export function textOf(p: RoomPostRow): string {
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

/**
 * Adds a later post of the same unit to its card: the card's details keep every post, oldest first, and its outcome line
 * and settled time are the latest post's.
 */
export function foldUnitPost(task: RoomTask, post: RoomPostRow): void {
  const body = bodyOf(post);
  if (!(task.summary ?? "").includes(body)) task.summary = task.summary ? `${task.summary}\n\n${body}` : body;
  if (post.at >= task.updatedAt) {
    task.result = post.summary?.trim() || textOf(post);
    task.updatedAt = post.at;
  }
}
