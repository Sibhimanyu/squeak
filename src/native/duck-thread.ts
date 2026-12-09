// The Room's thread panel for one Duck: which items of the Duck's chat belong in it, oldest first. Pure: the route reads the
// timeline, the open and answered requests and the Room posts, and this decides. The Mac only draws what comes back.
//
// It reuses the chat's own timeline (ADR 0010: a thread and the Duck's chat are one conversation); it keeps no log of its own.
// Item ids are stable across reads and the list only grows (a tool run's count and an ask's `open` change in place), so a
// client can draw an id-stable feed.
import { describeClaudeTool } from "../fleet/activity.js";
import { askOfRequest, type RoomAsk } from "./room-turns.js";
import type { TimelineEvent } from "./timeline.js";

export type DuckThreadKind = "person" | "duck" | "room" | "tools" | "ask";

export interface DuckThreadAuthor {
  kind: "person" | "duck" | "squeak";
  name: string;
  /** The Owner wrote it, whatever its origin (Mac, web, Cliq): surfaces draw it as "You" and decide nothing. */
  me?: true;
}

export interface DuckThreadAsk {
  requestId: string;
  /** `question` is answered with `answers` of `{ [question]: option text }`; the others with an option's `decision`. */
  kind: "question" | "approval" | "plan";
  question: string;
  format: RoomAsk["format"];
  options: Array<{ letter: string; text: string; recommended: boolean; decision?: "allow" | "deny" }>;
  /** The letter of the recommended option, when there is one. */
  recommended?: string;
  /** false once somebody answered (here or in the chat). */
  open: boolean;
  /** What was answered, once it is. */
  answer?: string;
}

export interface DuckThreadItem {
  id: string;
  kind: DuckThreadKind;
  /** ISO. */
  at: string;
  author: DuckThreadAuthor;
  text?: string;
  quote?: { postId: string; text: string; author?: string };
  count?: number;
  ask?: DuckThreadAsk;
}

/** A Room post as the thread reads it (a quote's source, a delivery's original words, or one addressed to the Duck). */
export interface ThreadPost {
  id: string;
  /** ms epoch. */
  at: number;
  authorKind: "person" | "duck" | "squeak";
  authorName: string;
  /** The stored author id; a person's post with none, or "owner", is the Owner's. */
  authorId?: string | null;
  text: string;
  deleted?: boolean;
}

export interface ThreadRequest {
  id: string;
  kind: "tool" | "plan" | "question" | "command" | "file_change";
  payload: unknown;
  createdAt: string;
  resolvedAt: string | null;
  resolution?: { decision?: string; answers?: unknown } | null;
}

/** What a person quoted when they wrote to the Duck, remembered by the send's `clientNonce`. */
export interface ThreadQuote {
  postId: string;
  /** The excerpt shown on the quote. */
  text: string;
  author?: string;
  /** The person's own words, without the quoted block the Duck was given. */
  own: string;
}

export interface DuckThreadInput {
  /** The Duck's chat timeline, every event, oldest first. */
  events: readonly TimelineEvent[];
  requests: readonly ThreadRequest[];
  /** Posts a delivery or a quote names, by id. */
  posts: ReadonlyMap<string, ThreadPost>;
  /** Posts addressed to this Duck (they may have no turn of their own: a Closed or queued delivery). */
  addressed: readonly ThreadPost[];
  quotes: ReadonlyMap<string, ThreadQuote>;
  ownerName: string;
  duckName: string;
}

/** A person's item id: the turn's (or the steer step's) own id, so it is the same on every read. */
const personItemId = (turnOrStepId: string): string => `p-${turnOrStepId}`;

/**
 * The nonce each person's item was sent with, by item id: only the surface that sent a message knew it. Kept out of the
 * items (the Mac's decoder reads their shape); the Cliq mirror matches its own inbound by it.
 */
export function personItemNonces(events: readonly TimelineEvent[]): Map<string, string> {
  const out = new Map<string, string>();
  for (const e of events) {
    if (e.type === "turn.started" && e.clientNonce) out.set(personItemId(e.turnId), e.clientNonce);
    else if (e.type === "step.added" && e.kind === "steer") {
      const nonce = rec(e.detail)?.clientNonce;
      if (typeof nonce === "string") out.set(personItemId(e.stepId), nonce);
    }
  }
  return out;
}

const plural = (n: number): string => (n === 1 ? "ran 1 tool" : `ran ${n} tools`);
const clipText = (s: string, max: number): string => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** A delivery's text is "[Room] <who> mentioned you:\n<post>": the post's own words. */
function unwrapDelivery(text: string): string {
  const m = /^\[Room\][^\n]*:\n([\s\S]*)$/.exec(text);
  return (m ? m[1]! : text).trim();
}

function authorOfEvent(
  a: { name: string; kind?: "person" | "duck" | "room" } | undefined,
  ownerName: string,
): DuckThreadAuthor {
  if (!a) return { kind: "person", name: ownerName, me: true };
  return { kind: a.kind === "duck" ? "duck" : a.kind === "room" ? "squeak" : "person", name: a.name };
}

function postAuthor(p: ThreadPost): DuckThreadAuthor {
  const owner = p.authorKind === "person" && (p.authorId == null || p.authorId === "owner");
  return { kind: p.authorKind, name: p.authorName, ...(owner ? { me: true as const } : {}) };
}

const rec = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** What an approval says, in plain words: the request's own title, else the tool in words, else the kind. */
function approvalQuestion(r: ThreadRequest): string {
  const p = rec(r.payload);
  const title = typeof p?.title === "string" ? p.title.trim() : "";
  if (title) return title;
  const tool = typeof p?.toolName === "string" ? p.toolName : "";
  const input = rec(p?.input) ?? {};
  if (tool) return `Allow: ${describeClaudeTool(tool, input)}?`;
  if (typeof p?.command === "string" && p.command.trim()) return `Allow: ${clipText(p.command.trim(), 120)}?`;
  return r.kind === "file_change" ? "Allow this file change?" : "Allow this?";
}

const APPROVAL_OPTIONS: DuckThreadAsk["options"] = [
  { letter: "A", text: "Allow once", recommended: false, decision: "allow" },
  { letter: "B", text: "Decline", recommended: false, decision: "deny" },
];

/** The ask a request is, or null when it holds nothing a person can answer. */
export function askOfThreadRequest(r: ThreadRequest): DuckThreadAsk | null {
  const open = r.resolvedAt === null;
  const decision = r.resolution?.decision;
  if (r.kind === "question") {
    const ask = askOfRequest(r.id, r.payload);
    if (!ask) return null;
    const rec_ = ask.options.find((o) => o.recommended);
    const answers = rec(r.resolution?.answers);
    const given = answers ? Object.values(answers).find((v) => typeof v === "string") : undefined;
    return {
      requestId: r.id,
      kind: "question",
      question: ask.question,
      format: ask.format,
      options: ask.options.map((o) => ({ ...o })),
      ...(rec_ ? { recommended: rec_.letter } : {}),
      open,
      ...(!open && typeof given === "string" ? { answer: given } : {}),
    };
  }
  const plan = r.kind === "plan";
  return {
    requestId: r.id,
    kind: plan ? "plan" : "approval",
    question: plan ? "Go ahead with this plan?" : approvalQuestion(r),
    format: "choices",
    options: APPROVAL_OPTIONS.map((o) => ({ ...o })),
    open,
    ...(!open ? { answer: decision === "allow" ? "Allowed" : "Declined" } : {}),
  };
}

/** The items of one Duck's thread, oldest first. */
export function duckThread(input: DuckThreadInput): DuckThreadItem[] {
  const out: DuckThreadItem[] = [];
  const byId = new Map<string, DuckThreadItem>();
  const roomSeen = new Set<string>();
  const duck: DuckThreadAuthor = { kind: "duck", name: input.duckName };
  const add = (item: DuckThreadItem): void => {
    if (byId.has(item.id)) return;
    byId.set(item.id, item);
    out.push(item);
  };

  // A Room post becomes one `room` item, however many deliveries (the mention, an edit) it produced.
  const addRoom = (postId: string, at: string, fallbackText: string, fallbackAuthor: DuckThreadAuthor): void => {
    if (roomSeen.has(postId)) return;
    roomSeen.add(postId);
    const post = input.posts.get(postId);
    if (post?.deleted) return;
    add({
      id: `room-${postId}`,
      kind: "room",
      at,
      author: post ? postAuthor(post) : fallbackAuthor,
      text: post ? post.text.trim() : unwrapDelivery(fallbackText),
    });
  };

  // A run of tool steps inside a turn is one item: its id is its first step's, its count grows in place.
  let run: { item: DuckThreadItem; steps: Set<string> } | null = null;
  const closeRun = (): void => {
    run = null;
  };

  for (const e of input.events) {
    switch (e.type) {
      case "turn.started": {
        closeRun();
        if (e.auto) break;
        if (e.fromRoom) {
          addRoom(e.fromRoom.postId, e.at, e.text, authorOfEvent(e.author, input.ownerName));
          break;
        }
        const q = e.clientNonce ? input.quotes.get(e.clientNonce) : undefined;
        add({
          id: personItemId(e.turnId),
          kind: "person",
          at: e.at,
          author: authorOfEvent(e.author, input.ownerName),
          text: (q ? q.own : e.text).trim(),
          ...(q ? { quote: { postId: q.postId, text: q.text, ...(q.author ? { author: q.author } : {}) } } : {}),
        });
        break;
      }
      case "step.added":
      case "step.updated": {
        if (e.kind === "steer" && e.type === "step.added") {
          closeRun();
          const detail = rec(e.detail);
          const text = typeof detail?.text === "string" ? detail.text : e.label;
          const from = rec(detail?.fromRoom);
          if (typeof from?.postId === "string") {
            addRoom(from.postId, e.at, text, authorOfEvent(e.author, input.ownerName));
            break;
          }
          const nonce = typeof detail?.clientNonce === "string" ? detail.clientNonce : undefined;
          const q = nonce ? input.quotes.get(nonce) : undefined;
          add({
            id: personItemId(e.stepId),
            kind: "person",
            at: e.at,
            author: authorOfEvent(e.author, input.ownerName),
            text: (q ? q.own : text).trim(),
            ...(q ? { quote: { postId: q.postId, text: q.text, ...(q.author ? { author: q.author } : {}) } } : {}),
          });
        } else if (e.kind === "tool") {
          if (!run) {
            const item: DuckThreadItem = { id: `tools-${e.stepId}`, kind: "tools", at: e.at, author: duck };
            run = { item, steps: new Set() };
            add(item);
          }
          const r: { item: DuckThreadItem; steps: Set<string> } = run;
          r.steps.add(e.stepId);
          r.item.count = r.steps.size;
          r.item.text = plural(r.steps.size);
        }
        break;
      }
      case "reply.done": {
        closeRun();
        const id = `d-${e.messageId}`;
        const have = byId.get(id);
        if (have) have.text = e.text;
        else add({ id, kind: "duck", at: e.at, author: duck, text: e.text });
        break;
      }
      case "turn.ended":
        closeRun();
        break;
      default:
        break;
    }
  }

  for (const p of input.addressed) {
    if (p.deleted || roomSeen.has(p.id)) continue;
    roomSeen.add(p.id);
    add({
      id: `room-${p.id}`,
      kind: "room",
      at: new Date(p.at).toISOString(),
      author: postAuthor(p),
      text: p.text.trim(),
    });
  }

  for (const r of input.requests) {
    const ask = askOfThreadRequest(r);
    if (!ask) continue;
    add({ id: `ask-${r.id}`, kind: "ask", at: r.createdAt, author: duck, text: ask.question, ask });
  }

  // Time order, ties keeping the order they were added in (events by seq, then posts, then asks).
  return out
    .map((item, i) => ({ item, i, t: Date.parse(item.at) }))
    .sort((a, b) => (Number.isFinite(a.t) && Number.isFinite(b.t) && a.t !== b.t ? a.t - b.t : a.i - b.i))
    .map((x) => x.item);
}

/** The Markdown the Duck is given for a message that quotes a Room post: the excerpt, who wrote it, then the person's words. */
export function quotedMessage(quote: { author: string; text: string }, own: string): string {
  const excerpt = clipText(quote.text.replace(/\s+/g, " ").trim(), 280);
  return `> ${excerpt}\n> — ${quote.author}\n\n${own}`;
}
