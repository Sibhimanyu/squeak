// Threads and reactions on the web (19.9): what the Room's documents carry, read as a person reads it. Nothing here decides: the
// daemon writes `threadOf`, `reactions` and a Task's `replyCount` only with its flag on, so a document without them draws as it
// always did. Pure, so a test can pin each rule.

import type { PondData } from "./feed.js";
import { firstName } from "./derive.js";
import type { RoomPost, RoomTask } from "./room-format.js";

/** The post id of the thread a post is a reply in: its `threadOf`, or a Member's reply (`replyTo`) on a Task's card. */
export function threadRootOf(post: RoomPost, taskCards: ReadonlySet<string>): string | null {
  if (post.threadOf) return post.threadOf;
  return post.replyTo && taskCards.has(post.replyTo) ? post.replyTo : null;
}

const taskCardsOf = (tasks: readonly RoomTask[]): Set<string> => new Set(tasks.map((t) => t.messageId));

/** The replies in a thread, in the Room's order. */
export function threadReplies(data: Pick<PondData, "posts" | "tasks">, rootId: string): RoomPost[] {
  const cards = taskCardsOf(data.tasks);
  return data.posts.filter((p) => threadRootOf(p, cards) === rootId).sort((a, b) => a.seq - b.seq);
}

/** Every reply's id: they draw in the thread panel, not in the main Room. */
export function replyIds(data: Pick<PondData, "posts" | "tasks">): Set<string> {
  const cards = taskCardsOf(data.tasks);
  return new Set(data.posts.filter((p) => threadRootOf(p, cards) !== null).map((p) => p.id));
}

/** A person's or a Duck's name from an actor id; "Someone" for one the Pond does not list. */
export function actorName(data: Pick<PondData, "members" | "ducks">, id: string): string {
  const m = data.members.find((x) => x.id === id || x.deviceIds.includes(id));
  if (m) return m.name;
  const d = data.ducks.find((x) => x.id === id);
  return d ? (d.duckName ?? d.title) : "Someone";
}

export interface ThreadSummary {
  count: number;
  /** First names of who replied, newest replier last, no repeats. */
  names: string[];
}

/** The "n replies · names" under a post or Task card; null with no replies. A Task's own count wins when it is higher. */
export function threadSummary(
  data: Pick<PondData, "posts" | "tasks" | "members" | "ducks">,
  rootId: string,
): ThreadSummary | null {
  const replies = threadReplies(data, rootId);
  const task = data.tasks.find((t) => t.messageId === rootId);
  const count = Math.max(replies.length, task?.replyCount ?? 0);
  if (count === 0) return null;
  const names = replies.map((r) => firstName(r.author.name));
  if (task?.lastReply) names.push(firstName(actorName(data, task.lastReply.by)));
  return { count, names: [...new Set(names.filter((n) => n !== "Someone"))].slice(0, 3) };
}

export interface ReactionChip {
  emoji: string;
  names: string[];
  mine: boolean;
}

/** A post's reactions as chips in the order the document lists them; a deleted post carries none. */
export function reactionChips(
  data: Pick<PondData, "members" | "ducks">,
  post: Pick<RoomPost, "reactions" | "deletedAt">,
  selfIds: readonly string[],
): ReactionChip[] {
  if (post.deletedAt) return [];
  return Object.entries(post.reactions)
    .filter(([, actors]) => actors.length > 0)
    .map(([emoji, actors]) => ({
      emoji,
      names: actors.map((a) => firstName(actorName(data, a))),
      mine: actors.some((a) => selfIds.includes(a)),
    }));
}
