// The Conversation's one routing table (spec 21, slice 21.1a): which Duck, or the decider, a Room post is for.
// Pure: it reads what the caller hands it and never touches the store, the host or a model itself.
import type { DuckState, RoomAuthorKind, RoomLevel, RoomPostKind } from "./store.js";
import { duckMentionTokens, mentionedToken } from "./room.js";
import { asksForTask, looksImperative, wordCount } from "./room-tasks.js";

/** The words a message needs to be worth the work-like check (room-tasks' MIN_WORDS), unless it starts with a verb. */
const MIN_WORDS = 3;

/** The fields of a Room post the table reads. */
export interface RoutePost {
  authorKind: RoomAuthorKind;
  kind: RoomPostKind;
  level: RoomLevel;
  text: string;
  /** The author's own chat, when an agent wrote it: it is never woken by its own post. */
  sessionId: string | null;
  /** The card (a `plan` post) this post comments on. */
  replyTo: string | null;
}

export interface RouteDuck {
  id: string;
  name: string | null;
  state: DuckState;
  currentSessionId: string | null;
  /** The title of its current chat; a Duck can be @mentioned by it, open or closed. */
  title: string | null;
}

export interface RouteCtx {
  /** The pond's Ducks. */
  ducks: RouteDuck[];
  /** Who holds the card `post.replyTo` names (resolved by the caller); null when it has no holder or no card. */
  threadHolder: string | null;
  /** True when the post is already a Task routed straight to this Duck (it reaches it as the Task, not a nudge). */
  routedTo: (duckId: string) => boolean;
  /** The model's yes/no: does this message ask for work on the code? Only asked when the rules cannot tell. */
  isWorkLike: (text: string) => boolean | Promise<boolean>;
}

export type Route =
  | { to: string; why: "thread" }
  | { to: string; why: "mention"; reopen?: true }
  | { to: "decider"; why: "work" }
  | { to: null; why: "none" };

const NOBODY: Route = { to: null, why: "none" };

/**
 * Thread reply (a person's comment on a card) → the card's holder; an @mention → the named Duck (the longest name
 * wins; anyone's mention gives a closed Duck work and reopens it, only Squeak's own lines never do, ADR 0007); a person's Room message that reads like work → the decider;
 * otherwise nobody.
 */
export async function routeRoomPost(post: RoutePost, ctx: RouteCtx): Promise<Route> {
  if (post.replyTo && ctx.threadHolder && post.authorKind === "person") return { to: ctx.threadHolder, why: "thread" };
  const mention = mentionRoute(post, ctx);
  if (mention) return mention;
  if (await readsAsWork(post, ctx)) return { to: "decider", why: "work" };
  return NOBODY;
}

function mentionRoute(post: RoutePost, ctx: RouteCtx): Route | null {
  if (!post.text || post.kind !== "message") return null;
  let best: { duck: RouteDuck; len: number } | null = null;
  for (const duck of ctx.ducks) {
    const sid = duck.currentSessionId;
    if (!sid || sid === post.sessionId) continue;
    const token = mentionedToken(post.text, duckMentionTokens(duck, duck.title));
    if (!token || ctx.routedTo(duck.id)) continue;
    if (duck.state === "closed" && post.authorKind === "squeak") continue;
    if (!best || token.length > best.len) best = { duck, len: token.length };
  }
  if (!best) return null;
  return best.duck.state === "closed"
    ? { to: best.duck.id, why: "mention", reopen: true }
    : { to: best.duck.id, why: "mention" };
}

async function readsAsWork(post: RoutePost, ctx: RouteCtx): Promise<boolean> {
  if (post.authorKind !== "person" || post.kind !== "message" || post.level !== "room") return false;
  if (asksForTask(post.text)) return true;
  const text = post.text.trim();
  if (wordCount(text) < MIN_WORDS && !looksImperative(text)) return false;
  return await ctx.isWorkLike(text);
}
