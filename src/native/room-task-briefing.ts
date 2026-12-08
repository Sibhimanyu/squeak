// What a Duck is sent for a Task, and the Room discussion a Task carries: pure functions over the store (05.5, moved out of
// room-tasks.ts). The briefing's first line is always the Task's own text; the turn is matched to the Task by it.

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { mentions } from "./room.js";
import { postContextLine, readPostContext } from "./post-context.js";
import { RULE } from "./room-voice.js";
import {
  DISCUSSION_MAX_MESSAGES,
  TASK_DISCUSSION_WINDOW_MS,
  type RoomTask,
  type RoomTasksOptions,
  type TaskDiscussionMessage,
} from "./room-task-types.js";
import type { DuckRow, NativeStore, RoomPostRow } from "./store.js";

/** What the briefing reads: the store, the Pond's Notebook hook and the clock. */
export interface BriefingDeps {
  store: NativeStore;
  notebook?: RoomTasksOptions["notebook"];
  /** Spec 30: the Pond's Board, for the section naming the other working Ducks and any overlap. */
  board?: Pick<NonNullable<RoomTasksOptions["board"]>, "briefing"> | undefined;
  now(): number;
}

/**
 * The Room messages since the previous Task in this pond (a suggestion nobody took up does not count), no older than
 * 2 h before `post`, up to and including `post`. `selfId` is a Task being made again, never its own boundary.
 */
export function discussionFor(
  deps: BriefingDeps,
  projectId: string,
  post: RoomPostRow,
  selfId?: string,
): TaskDiscussionMessage[] {
  let boundary = 0;
  for (const r of deps.store.roomTaskRows(projectId)) {
    const t = JSON.parse(r.data) as RoomTask;
    if (t.id === selfId || t.proposed || t.state === "dropped") continue;
    const seq = deps.store.roomPostById(t.messageId)?.seq ?? 0;
    if (seq < post.seq && seq > boundary) boundary = seq;
  }
  const floor = post.at - TASK_DISCUSSION_WINDOW_MS;
  return deps.store
    .roomPosts(projectId, { before: post.seq + 1, limit: 300 })
    .filter(
      (p) =>
        p.seq > boundary &&
        p.kind === "message" &&
        p.level === "room" &&
        (p.authorKind === "person" || p.authorKind === "agent") &&
        p.at >= floor &&
        p.text.trim() !== "",
    )
    .slice(-DISCUSSION_MAX_MESSAGES)
    .map((p) => ({
      id: p.id,
      author: p.authorName,
      authorKind: p.authorKind as "person" | "agent",
      ...(p.authorKind === "person" && (p.authorId ?? "owner") === "owner" ? { byOwner: true as const } : {}),
      text: p.text,
      at: p.at,
    }));
}

/** What a Duck is sent: the Task, then the discussion the person kept (never the message that made the Task). */
export function promptOf(task: RoomTask): string {
  const rest = task.discussion.filter((m) => m.id !== task.messageId);
  if (rest.length === 0) return task.text;
  const lines = rest.map((m) => `${m.author}: ${m.text.replace(/\s+/g, " ").trim().slice(0, 600)}`);
  return `${task.text}\n\nRoom discussion before this, oldest first:\n${lines.join("\n")}`;
}

/**
 * What a Duck is sent when it takes a Task: the Task and its discussion (`promptOf`), then the hand-off note a
 * previous Duck left for it, the Pond's Notebook, and how to work: post only state changes, a spec+plan card only
 * for more than a small Task, and (in a solo pond) skip Room status lines. The first line is always the Task's own
 * text: the turn is matched to the Task by it.
 */
export function briefingOf(deps: BriefingDeps, projectId: string, task: RoomTask, duck: DuckRow): string {
  const parts = [promptOf(task)];
  // What the person had open in the Stage when they wrote the message (the artifact the words are about).
  const open = postContextLine(readPostContext(deps.store.roomPostById(task.messageId)?.context ?? null));
  if (open) parts.push(open);
  const note = handoffNoteFor(deps, projectId, duck);
  if (note) {
    parts.push(`Hand-off note from ${note.from}, who worked on this before you:\n${note.text}`);
  }
  let notebook: string | null | undefined;
  try {
    notebook = deps.notebook?.(projectId);
  } catch (error) {
    logger.warn("notebook hook failed", { error: String(error) });
  }
  if (notebook?.trim()) parts.push(`Pond Notebook (lessons earlier ducks left for everyone):\n${notebook.trim()}`);
  const onBoard = boardSection(deps, projectId, task, duck);
  if (onBoard) parts.push(onBoard);
  parts.push(
    [
      "How to work this task:",
      "- When you finish this task, write one message in the room (post_to_room kind message): two or three plain sentences saying what you did, what you found and what you need from the reader, starting with the substance, with no greeting or preamble and no copied tool output; the details stay in your own thread. " +
        RULE +
        ' Skip "took it" and "finished" lines. If you get blocked, post kind needs saying what you need; to pass work on, handoff.',
      "- To give work to another duck, call hand_off: with toDuck it goes straight to that duck (shown as an @mention), without it Squeak decides who takes it and may hatch a new duck. A plain @mention only nudges.",
      "- The shared Memory is for things that will last past this task (a command that must run, a trap, a convention), never a log of what you did. Only when you are finishing this task, save at most a few with remember (taskDone true); the host refuses it before then.",
      ...(flag("taskFolder")
        ? [
            "- This task has a folder of small text files every duck on it shares: look with task_files, read with task_file_read and save a plan, note, finding or finished piece with task_file_add (never a secret; people can read it).",
          ]
        : []),
      "- Judge the size first. A small task: just do it. More than small (several steps, files or decisions): post a spec and plan card first (post_to_room kind plan, the title as text and the spec and plan as detail) and keep going; comments on it reach you at your next turn.",
    ].join("\n"),
  );
  if (planFirstOn(task)) parts.push(PLAN_FIRST_BRIEF);
  return parts.join("\n\n");
}

/** Spec 30: the Board's section (the other working Ducks, notices for this Duck) with this Task's own overlap warnings. */
function boardSection(deps: BriefingDeps, projectId: string, task: RoomTask, duck: DuckRow): string | null {
  let text: string | null = null;
  try {
    text = deps.board?.briefing(projectId, duck.id) ?? null;
  } catch (error) {
    logger.warn("board hook failed", { error: String(error) });
  }
  const lines = text ? text.split("\n") : [];
  for (const o of task.overlaps ?? []) if (!lines.includes(o.line)) lines.push(o.line);
  return lines.length > 0 ? lines.join("\n") : null;
}

/** 21.14: the Task is plan-first (flag `planFirst` on, and the decider or a person chose it). */
export function planFirstOn(task: RoomTask): boolean {
  return flag("planFirst") && task.planMode?.first === true;
}

/** What a plan-first Duck is told on top of the usual briefing: plan in the Task's thread, then stop and wait. */
export const PLAN_FIRST_BRIEF = [
  "This task is plan-first. Do not start the work yet: your chat is in plan mode, so do not edit files or run commands.",
  "- First post one short plan for the task (post_to_room kind message, so it lands in this task's thread): a headline, then at most four points saying in plain words what you will do and what it touches. " +
    RULE,
  '- Then end your turn and wait. A person reads the plan and approves it; you are then told "Plan approved. Go ahead." Only after that do the work.',
].join("\n");

/** The newest hand-off note addressed to `duck` (to one of its chats, or @mentioning it) in the last 24 h. */
function handoffNoteFor(deps: BriefingDeps, projectId: string, duck: DuckRow): { from: string; text: string } | null {
  const mine = new Set(deps.store.duckSessionIds(duck.id));
  const floor = deps.now() - 24 * 3_600_000;
  const posts = deps.store.roomPosts(projectId, { limit: 200 });
  for (let i = posts.length - 1; i >= 0; i--) {
    const p = posts[i]!;
    if (p.kind !== "handoff" || p.at < floor || (p.sessionId && mine.has(p.sessionId))) continue;
    const to = p.toSessionId ? mine.has(p.toSessionId) : false;
    if (to || deps.store.duckNames(duck).some((n) => mentions(p.text, n))) {
      return { from: p.authorName, text: [p.text, p.detail].filter(Boolean).join("\n\n") };
    }
  }
  return null;
}
