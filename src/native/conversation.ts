// The Conversation (spec 21, slices 21.1a/b): which Duck, or the decider, a Room post is for, and the Duck-to-Duck wake
// cap. The table is pure: it reads what the caller hands it and never touches the store, the host or a model itself.
import type { DuckState, RoomAuthorKind, RoomLevel, RoomPostKind } from "./store.js";
import { duckMentionTokens, mentionedToken } from "./room.js";
import { asksForTask, looksImperative, wordCount } from "./room-tasks.js";
import { DUCKS_PAUSED_LINE } from "./room-voice.js";

/** The words a message needs to be worth the work-like check (room-tasks' MIN_WORDS), unless it starts with a verb. */
const MIN_WORDS = 3;

/** Duck-to-Duck wakes in a row, with no person between, before the Ducks pause (16.6). */
const DUCK_WAKES_IN_A_ROW_MAX = 8;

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
  const known = routeByRules(post, ctx);
  if (known) return known;
  return (await ctx.isWorkLike(post.text.trim())) ? { to: "decider", why: "work" } : NOBODY;
}

/**
 * The table without the model: the route the rules settle, or null when only `isWorkLike` can tell. Synchronous on
 * purpose: the Task watcher and the wake both run inside the Room's `post` event, and the wake must see a hand-off the
 * watcher made a moment earlier.
 */
export function routeByRules(post: RoutePost, ctx: RouteCtx): Route | null {
  if (post.replyTo && ctx.threadHolder && post.authorKind === "person") return { to: ctx.threadHolder, why: "thread" };
  const mention = mentionRoutes(post, ctx, false)[0];
  if (mention) return mention;
  if (post.authorKind !== "person" || post.kind !== "message" || post.level !== "room") return NOBODY;
  if (asksForTask(post.text)) return { to: "decider", why: "work" };
  const text = post.text.trim();
  if (wordCount(text) < MIN_WORDS && !looksImperative(text)) return NOBODY;
  return null;
}

/**
 * Everything a post wakes: the card's holder for a person's thread comment, and every mentioned Duck that has a chat
 * (not just the longest name: the Room has always woken each one named), the holder's own chat left out. Squeak's own
 * lines wake nobody.
 */
export function routeWakes(post: RoutePost, ctx: RouteCtx): Route[] {
  const out: Route[] = [];
  const holder = post.replyTo && ctx.threadHolder && post.authorKind === "person" ? ctx.threadHolder : null;
  if (holder) out.push({ to: holder, why: "thread" });
  for (const m of mentionRoutes(post, ctx, true)) {
    const sid = ctx.ducks.find((d) => d.id === m.to)?.currentSessionId;
    if (!sid || sid === holder) continue;
    out.push(m);
  }
  return out;
}

/** The mentioned Ducks the post may go to: longest name first (ties in the Ducks' order), or all in the Ducks' order. */
function mentionRoutes(post: RoutePost, ctx: RouteCtx, inOrder: boolean): Array<Route & { why: "mention" }> {
  // Squeak's own lines (a Stream line, a status) never wake anyone, open or closed.
  if (!post.text || post.kind !== "message" || post.authorKind === "squeak") return [];
  const hits: Array<{ duck: RouteDuck; len: number }> = [];
  for (const duck of ctx.ducks) {
    if (duck.currentSessionId && duck.currentSessionId === post.sessionId) continue;
    const token = mentionedToken(post.text, duckMentionTokens(duck, duck.title));
    if (!token || ctx.routedTo(duck.id)) continue;
    hits.push({ duck, len: token.length });
  }
  const ranked = inOrder ? hits : [...hits].sort((a, b) => b.len - a.len);
  return ranked.map(({ duck }) =>
    duck.state === "closed"
      ? { to: duck.id, why: "mention" as const, reopen: true as const }
      : { to: duck.id, why: "mention" as const },
  );
}

/** What a Duck reads for a person's reply in a Task's thread (21.2): the sender's name, then the text. */
export function inThreadLine(name: string, text: string): string {
  return `${name} (in the thread): ${text.trim()}`;
}

/** Owns delivery's stateful rules: the Ducks-waking-Ducks cap (16.6) and which thread a Duck's turn is in (21.2). One per Room. */
export class Conversation {
  /**
   * Ducks waking each other (an @mention or a hand-off) in a row since a person last posted, per Pond, in memory (a
   * restart resets it). Hand-offs count; the decider's pick and a person's mention do not (16.6).
   */
  private readonly duckWakes = new Map<string, { n: number; said: boolean }>();

  /**
   * The Task card (the thread's id) each Duck chat's current turn belongs to: set when a thread reply is delivered, so
   * what the Duck posts back (a card, a question, an answer) joins that thread. In memory; a restart forgets it.
   */
  private readonly threads = new Map<string, string>();

  /** `say` posts the one "Ducks paused" line into the Room. */
  constructor(private readonly say: (projectId: string, text: string) => void) {}

  /** A thread reply was delivered to this chat: its turn is in `threadId`. */
  enterThread(sessionId: string, threadId: string): void {
    this.threads.set(sessionId, threadId);
  }

  /** The thread this chat's turn is in, if a thread reply started it. */
  threadOfSession(sessionId: string): string | undefined {
    return this.threads.get(sessionId);
  }

  /** The chat's turn ended: what it says next is no longer for that thread. */
  leaveThread(sessionId: string): void {
    this.threads.delete(sessionId);
  }

  /** A person's post ends the run of Duck-to-Duck wakes. */
  personPosted(projectId: string): void {
    this.duckWakes.delete(projectId);
  }

  /** Count one Duck-to-Duck wake; false (and the one Room line, once) when the cap of 8 in a row is reached. */
  countDuckWake(projectId: string): boolean {
    const w = this.duckWakes.get(projectId) ?? { n: 0, said: false };
    this.duckWakes.set(projectId, w);
    if (w.n < DUCK_WAKES_IN_A_ROW_MAX) {
      w.n += 1;
      return true;
    }
    if (!w.said) {
      w.said = true;
      this.say(projectId, DUCKS_PAUSED_LINE);
    }
    return false;
  }

  /** The deliveries a post makes (`routeWakes`), past the cap a Duck's mention of another Duck is dropped. */
  wakes(projectId: string, post: RoutePost, ctx: RouteCtx): Route[] {
    return routeWakes(post, ctx).filter(
      (r) => r.why !== "mention" || post.authorKind !== "agent" || this.countDuckWake(projectId),
    );
  }
}
