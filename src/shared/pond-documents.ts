// The Duck documents of a Pond (thread, thread events, command, hold, member act): their shapes, strict readers and the
// command writer, Node-free so the daemon and the web read the same bytes. Must not import node:*, src/flotilla,
// src/native or src/remote; only src/shared. `flotilla/types.ts` re-exports these.

import {
  ASK_FORMATS,
  ASK_URGENCIES,
  DOC_ID,
  THREAD_STATES,
  readKey,
  type AskFormat,
  type AskUrgency,
  type ThreadState,
} from "./pond-wire.js";
import { readTimelineEvent, type TimelineEvent } from "./timeline-event.js";

const rec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const s = (v: unknown, max = 500): v is string => typeof v === "string" && v.length <= max;
const n = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

export interface PondThread {
  id: string;
  title: string;
  /** The starter's member id. */
  starter: string;
  starterName: string;
  /** The starter's machine name. */
  nest: string;
  agent: string;
  model: string;
  state: ThreadState;
  private: boolean;
  mode: "own" | "shared";
  /** Local only: never written to the cloud. */
  sessionId?: string;
  updatedAt: number;
  /** The session's permission mode, so a guest can see why a message is refused. */
  permissionMode?: string;
  /** The Duck's own name (08.4b); absent on older threads, which the web draws by `title`. */
  duckName?: string;
  /** The Duck's id on the Owner's Mac (a Member's work card carries the same `duckId`); absent on older threads. */
  duckId?: string;
  /** False while the Duck is Closed (resting, history kept); absent on older threads, which read as Open. */
  open?: boolean;
  /** The starter's workspace (worktree) name for this chat; absent on older threads and chats with no workspace. */
  workspace?: string;
  /** That workspace's branch. */
  branch?: string;
  /** Who has taken part: the starter and everyone whose message ran, newest activity first. */
  participants?: ThreadParticipant[];
  /** While `waiting`: what the chat waits on. Only a question can be answered by someone other than the starter. */
  waitingFor?: "approval" | "question";
  /**
   * Written by the Owner's Mac only, while the Duck waits on a person: the shared reason (`ChatNeedsYouReason`) it needs
   * them, and for a question how soon (`urgency`, 13.7c; absent reads as `now`). Additive and sealed like the rest;
   * `readThread` does not read it (older readers and Members' Macs ignore it); `readThreadStatus` does.
   */
  status?: ThreadStatus;
  /** A thread a member asked this (owner's) Mac to start: who, and the id their Mac made the request under. */
  requester?: { memberId: string; requestId: string };
  /** Made by the host when a thread is read, never stored in a document (docs/ponds.md, "Thread fields"). */
  asks?: boolean;
  /** What a waiting thread waits on (null when it is not waiting): the one field a surface needs for "needs you". */
  waitingOn?: "approval" | "question" | null;
  starterOnline?: boolean;
  nestName?: string;
  stateLine?: string;
}

export interface ThreadParticipant {
  memberId: string;
  name: string;
  /** ISO-8601 time of their latest message (the starter's start, until they write). */
  lastAt: string;
}

export const MAX_PARTICIPANTS = 50;

/** Newest activity first; a member appears once. */
export function sortParticipants(list: ThreadParticipant[]): ThreadParticipant[] {
  return [...list].sort((a, b) => (Date.parse(b.lastAt) || 0) - (Date.parse(a.lastAt) || 0));
}

export interface Hold {
  requestId: string;
  by: string;
  byName: string;
  until: number;
  /** The wire names for the same thing (`by` / `byName`), added when a view is made. */
  heldBy?: string;
  heldByName?: string;
}

export interface ChangedFiles {
  files: number;
  added: number;
  removed: number;
  /** Up to 200. */
  paths: string[];
  /** A file's diff, up to 64 KB, only when asked through a `diff` command. */
  diff?: { path: string; text: string };
  /** Lines changed per file (from the stat), for the starter's own answers; never put in an event. */
  fileStats?: Array<{ path: string; changes: number }>;
}

/** Who wrote a user event (21.9b). `kind` is additive: absent (an older Mac) reads as a person. */
export const THREAD_AUTHOR_KINDS = ["person", "duck", "room", "owner"] as const;
export type ThreadAuthorKind = (typeof THREAD_AUTHOR_KINDS)[number];
export interface ThreadAuthor {
  id: string;
  name: string;
  kind?: ThreadAuthorKind;
}

export type ThreadEventBody =
  | { type: "user"; by: string; byName?: string; author?: ThreadAuthor; text: string }
  | { type: "agent"; text: string }
  | { type: "thinking"; text: string }
  | { type: "tool"; label: string; state: "running" | "done" | "error"; id?: string }
  | {
      type: "question";
      requestId: string;
      text: string;
      /** The option labels exactly as the agent wrote them: an answer is one of these strings, so they are never edited. */
      options: string[];
      /** How it is answered (13.7a/13.7c): `choices` when it has options, else `text`. Absent on older events. */
      format?: AskFormat;
      /** How soon the person is needed; absent reads as `now`. */
      urgency?: AskUrgency;
      /** The index in `options` the agent recommended (its label ends "(recommended)"); absent when none. */
      recommended?: number;
    }
  | { type: "approval"; requestId: string; label: string }
  | { type: "resolved"; requestId: string }
  | { type: "state"; state: ThreadState }
  | ({ type: "changed" } & ChangedFiles)
  /**
   * One event of the starter's chat timeline, with the host's own `seq` inside (`ev.seq`): a member's Mac reduces
   * these with the same reducer the starter's Mac uses, and a copy it saw twice or out of order changes nothing.
   * The other kinds above stay for Macs that do not know this one.
   */
  | { type: "timeline"; ev: TimelineEvent };

export type ThreadEvent = ThreadEventBody & { seq: number; at: number };

export const MAX_PATHS = 200;
export const MAX_DIFF_BYTES = 64 * 1024;
export const MAX_TEXT = 20_000;

/** The only things a member can ask of a thread's starter. Approving and stopping are not among them. */
export const COMMAND_KINDS = [
  "message",
  "steer",
  "answer",
  "diff",
  "start",
  "artifacts",
  "artifact",
  "stop",
  "withdraw",
  "edit-queued",
  "steer-queued",
] as const;
export type CommandKind = (typeof COMMAND_KINDS)[number];

export interface CommandDoc {
  id: string;
  kind: CommandKind;
  threadId: string;
  issuedAt: number;
  expiresAt: number;
  nonce: string;
  /** Idempotency key (8-80 chars `[A-Za-z0-9_.:-]`), fresh per document. Nobody reads it yet (21.6b dedupes by it). */
  key?: string;
  text?: string;
  requestId?: string;
  answer?: string;
  path?: string;
  /** 21.12b: `withdraw`, `edit-queued` (with `text`) and `steer-queued` name the queued message by its `prompt.queued` id. */
  queuedId?: string;
  /** `start` only (a new thread on the owner's Mac): its title, agent and model. `threadId` is empty. No permission mode. */
  title?: string;
  agent?: string;
  model?: string;
}

/** The reasons a Duck document says it waits on a person: the waiting ones of `ChatNeedsYouReason`. */
export type ThreadNeedsYou = "approval" | "question" | "plan";

/** A Duck document's sealed `status` (13.7c: `urgency` added, optional). */
export interface ThreadStatus {
  needsYou: { reason: ThreadNeedsYou; urgency?: AskUrgency };
}

/**
 * The `status` of a raw Duck document: null when there is none. An unknown reason (a newer Mac) reads as `question`, an
 * unknown urgency is left out (`now` by default), the same as the Mac's own decoder.
 */
export function readThreadStatus(v: unknown): ThreadStatus | null {
  const need = rec(v) ? v.needsYou : null;
  if (!rec(need)) return null;
  const r = need.reason;
  const reason: ThreadNeedsYou = r === "approval" || r === "plan" ? r : "question";
  const urgency = ASK_URGENCIES.find((u) => u === need.urgency);
  return { needsYou: { reason, ...(urgency ? { urgency } : {}) } };
}

/** The most ids a `needsYouOrder` carries (a Pond's Needs-you list is never longer in practice). */
export const MAX_NEEDS_YOU_ORDER = 200;

/**
 * The Owner's Needs-you order (13.7c): the ids of the Duck documents (and `access:<key>` asks) that wait on the Owner,
 * in the one order the Owner's Mac computed (`needsYouOrder` in `chat-status.ts`). Not an array, or entries that are not
 * ids, read as none; surfaces draw it as it is and never rank on their own.
 */
export function readNeedsYouOrder(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  const out: string[] = [];
  for (const id of v.slice(0, MAX_NEEDS_YOU_ORDER)) if (s(id, 100) && id.length > 0 && !out.includes(id)) out.push(id);
  return out;
}

export function readThread(v: unknown): PondThread | null {
  if (
    !rec(v) ||
    !s(v.id, 80) ||
    !s(v.title, 300) ||
    !s(v.starter, 64) ||
    !s(v.starterName, 100) ||
    !s(v.nest, 100) ||
    !s(v.agent, 40) ||
    !s(v.model, 100) ||
    !THREAD_STATES.includes(v.state as ThreadState) ||
    typeof v.private !== "boolean" ||
    (v.mode !== "own" && v.mode !== "shared") ||
    !n(v.updatedAt)
  ) {
    return null;
  }
  return {
    id: v.id,
    title: v.title,
    starter: v.starter,
    starterName: v.starterName,
    nest: v.nest,
    agent: v.agent,
    model: v.model,
    state: v.state as ThreadState,
    private: v.private,
    mode: v.mode,
    updatedAt: v.updatedAt,
    ...(typeof v.permissionMode === "string" ? { permissionMode: v.permissionMode } : {}),
    ...(s(v.duckName, 100) && v.duckName.length > 0 ? { duckName: v.duckName } : {}),
    ...(s(v.duckId, 80) && v.duckId.length > 0 ? { duckId: v.duckId } : {}),
    ...(typeof v.open === "boolean" ? { open: v.open } : {}),
    ...(s(v.workspace, 200) ? { workspace: v.workspace } : {}),
    ...(s(v.branch, 250) ? { branch: v.branch } : {}),
    ...(Array.isArray(v.participants) ? { participants: readParticipants(v.participants) } : {}),
    ...(v.waitingFor === "approval" || v.waitingFor === "question" ? { waitingFor: v.waitingFor } : {}),
    ...(rec(v.requester) && s(v.requester.memberId, 64) && s(v.requester.requestId, 80)
      ? { requester: { memberId: v.requester.memberId, requestId: v.requester.requestId } }
      : {}),
  };
}

function readParticipants(list: unknown[]): ThreadParticipant[] {
  const out: ThreadParticipant[] = [];
  for (const p of list.slice(0, MAX_PARTICIPANTS)) {
    if (rec(p) && s(p.memberId, 64) && s(p.name, 100) && s(p.lastAt, 40))
      out.push({ memberId: p.memberId, name: p.name, lastAt: p.lastAt });
  }
  return sortParticipants(out);
}

export function readHold(v: unknown): Hold | null {
  if (!rec(v) || !s(v.requestId, 80) || !s(v.by, 64) || !s(v.byName, 100) || !n(v.until)) return null;
  return { requestId: v.requestId, by: v.by, byName: v.byName, until: v.until };
}

/** A user event's author: the document's own `author` when well formed, else the `by`/`byName` pair (no kind). */
function authorOf(v: Record<string, unknown>): { author?: ThreadAuthor } {
  const a = v.author;
  if (rec(a) && s(a.id, 64) && s(a.name, 100) && a.name !== "") {
    const kind = THREAD_AUTHOR_KINDS.find((k) => k === a.kind);
    return { author: { id: a.id, name: a.name, ...(kind ? { kind } : {}) } };
  }
  return s(v.byName, 100) && typeof v.by === "string" ? { author: { id: v.by, name: v.byName } } : {};
}

export function readThreadEvent(v: unknown): ThreadEvent | null {
  if (!rec(v) || !n(v.seq) || !n(v.at) || typeof v.type !== "string") return null;
  const base = { seq: v.seq, at: v.at };
  switch (v.type) {
    case "user":
      return s(v.by, 64) && s(v.text, MAX_TEXT)
        ? {
            ...base,
            type: "user",
            by: v.by,
            text: v.text,
            ...(s(v.byName, 100) ? { byName: v.byName } : {}),
            ...authorOf(v),
          }
        : null;
    case "agent":
    case "thinking":
      return s(v.text, MAX_TEXT) ? { ...base, type: v.type, text: v.text } : null;
    case "tool":
      return s(v.label, 300) && (v.state === "running" || v.state === "done" || v.state === "error")
        ? { ...base, type: "tool", label: v.label, state: v.state, ...(s(v.id, 100) ? { id: v.id } : {}) }
        : null;
    case "question":
      if (!(s(v.requestId, 80) && s(v.text, MAX_TEXT) && Array.isArray(v.options) && v.options.every((o) => s(o, 300))))
        return null;
      {
        // The typed-ask fields are optional and never refuse the event: a value this reader does not know is left out.
        const format = ASK_FORMATS.find((f) => f === v.format);
        const urgency = ASK_URGENCIES.find((u) => u === v.urgency);
        const pick = v.recommended;
        const recommended =
          typeof pick === "number" && Number.isInteger(pick) && pick >= 0 && pick < v.options.length ? pick : undefined;
        return {
          ...base,
          type: "question",
          requestId: v.requestId,
          text: v.text,
          options: v.options as string[],
          ...(format ? { format } : {}),
          ...(urgency ? { urgency } : {}),
          ...(recommended !== undefined ? { recommended } : {}),
        };
      }
    case "approval":
      return s(v.requestId, 80) && s(v.label, 300)
        ? { ...base, type: "approval", requestId: v.requestId, label: v.label }
        : null;
    case "resolved":
      return s(v.requestId, 80) ? { ...base, type: "resolved", requestId: v.requestId } : null;
    case "state":
      return THREAD_STATES.includes(v.state as ThreadState)
        ? { ...base, type: "state", state: v.state as ThreadState }
        : null;
    case "timeline": {
      const ev = readTimelineEvent(v.ev);
      return ev ? { ...base, type: "timeline", ev } : null;
    }
    case "changed": {
      if (!n(v.files) || !n(v.added) || !n(v.removed) || !Array.isArray(v.paths)) return null;
      if (!v.paths.every((p) => s(p, 500)) || v.paths.length > MAX_PATHS) return null;
      const diff =
        rec(v.diff) && s(v.diff.path, 500) && s(v.diff.text, MAX_DIFF_BYTES)
          ? { path: v.diff.path, text: v.diff.text }
          : undefined;
      return {
        ...base,
        type: "changed",
        files: v.files,
        added: v.added,
        removed: v.removed,
        paths: v.paths as string[],
        ...(diff ? { diff } : {}),
      };
    }
    default:
      return null;
  }
}

/** Unknown kinds (`approve`, `stop`, anything) are not commands: null. */
export function readCommand(v: unknown): CommandDoc | null {
  if (!rec(v) || !s(v.id, 80) || !(COMMAND_KINDS as readonly unknown[]).includes(v.kind) || !s(v.threadId, 80))
    return null;
  if (!n(v.issuedAt) || !n(v.expiresAt) || !s(v.nonce, 80) || v.nonce.length < 8) return null;
  for (const key of ["text", "requestId", "answer", "path", "title", "agent", "model"] as const) {
    if (v[key] !== undefined && !s(v[key], MAX_TEXT)) return null;
  }
  const queuing = v.kind === "withdraw" || v.kind === "edit-queued" || v.kind === "steer-queued";
  if (v.queuedId !== undefined && !s(v.queuedId, 100)) return null;
  if (queuing && (typeof v.queuedId !== "string" || !v.queuedId)) return null;
  if (v.kind === "edit-queued" && (typeof v.text !== "string" || !v.text.trim())) return null;
  const cmd: CommandDoc = {
    id: v.id,
    kind: v.kind as CommandKind,
    threadId: v.threadId,
    issuedAt: v.issuedAt,
    expiresAt: v.expiresAt,
    nonce: v.nonce,
  };
  const key = readKey(v.key);
  if (key) cmd.key = key;
  if (typeof v.text === "string") cmd.text = v.text;
  if (typeof v.requestId === "string") cmd.requestId = v.requestId;
  if (typeof v.answer === "string") cmd.answer = v.answer;
  if (typeof v.path === "string") cmd.path = v.path;
  if (queuing) cmd.queuedId = v.queuedId as string;
  if (typeof v.title === "string") cmd.title = v.title.slice(0, 200);
  if (typeof v.agent === "string") cmd.agent = v.agent.slice(0, 40);
  if (typeof v.model === "string") cmd.model = v.model.slice(0, 100);
  return cmd;
}

/** What a Member's queued ask can be besides a message or a Task (the `rposts` document's extra field): exactly one of these. */
export interface MemberAct {
  /** The idempotency key of the document that carried the ask (an invalid one is dropped). */
  key?: string;
  leave?: true;
  removeDevice?: string;
  start?: { requestId: string; text: string; agent: "claude" | "codex"; model: string; title?: string };
  /** A Member asks the Owner for something their role is refused but a per-request grant could lift (spec 13). Carries `key`. */
  ask?: MemberAsk;
  /** A Member withdraws their own open request, by the key it was asked under. */
  withdraw?: { key: string };
  /** The Owner's own device (their browser) answers an access request, by the key it was asked under (13.2b). */
  answer?: { key: string; choice: AnswerChoice; reason?: string };
  /** 19.1: a person adds (`on`) or takes back their reaction to a Room post. The Owner's Mac applies it and rewrites the post's document. */
  react?: { postId: string; emoji: string; on: boolean };
  /** 19.1: the author rewrites their own post's text. */
  editPost?: { postId: string; text: string };
  /** 19.1: the author deletes their own post (it stays as a tombstone). */
  deletePost?: { postId: string };
}

/** One reaction is a short emoji sequence (at most 16 UTF-16 units: skin tones and joined emoji fit) and holds a pictograph or keycap. */
export const REACTION_EMOJI_MAX = 16;
const EMOJI_SHAPE = /^(?=.*[\p{Extended_Pictographic}\u20e3])[\p{Extended_Pictographic}\p{Emoji_Component}]+$/u;
export const readEmoji = (v: unknown): string | null =>
  typeof v === "string" && v.length <= REACTION_EMOJI_MAX && EMOJI_SHAPE.test(v) ? v : null;

/** How the Owner answers an access request (spec 13): a one-time grant, a lasting one, or a no with a reason. */
export const ANSWER_CHOICES = ["allow-once", "always-allow", "decline"] as const;
export type AnswerChoice = (typeof ANSWER_CHOICES)[number];
/** A decline's reason is cut to this many characters (it is said to the Member in the Room). */
export const DECLINE_REASON_MAX = 200;

/** The actions a Member may ask the Owner for (the policy-grantable ones: `askable` in pond-policy). */
export const ASKABLE_ACTIONS = ["start-duck", "message-duck"] as const;
export type AskableAction = (typeof ASKABLE_ACTIONS)[number];

/** What a Member asks for. A `start-duck` also names the Duck (agent, model); a `message-duck` names the thread. */
export interface MemberAsk {
  action: AskableAction;
  text: string;
  agent?: "claude" | "codex";
  model?: string;
  title?: string;
  threadId?: string;
}

/** The ask a queued `rposts` value carries (leave, end a device, a Duck), strictly shaped, or null when it carries none. */
export function readMemberAct(v: unknown): MemberAct | null {
  if (!rec(v)) return null;
  const key = readKey(v.key);
  const k = key ? { key } : {};
  if (v.leave === true) return { leave: true, ...k };
  if (rec(v.withdraw)) {
    const target = readKey(v.withdraw.key);
    return target ? { withdraw: { key: target }, ...k } : null;
  }
  const given = v.answer;
  if (rec(given)) {
    const target = readKey(given.key);
    const choice = ANSWER_CHOICES.find((c) => c === given.choice);
    const reason = given.reason;
    if (!target || !choice || (reason !== undefined && typeof reason !== "string")) return null;
    const text = typeof reason === "string" ? reason.trim().slice(0, DECLINE_REASON_MAX) : "";
    return { answer: { key: target, choice, ...(text ? { reason: text } : {}) }, ...k };
  }
  if (rec(v.react)) {
    const emoji = readEmoji(v.react.emoji);
    const postId = typeof v.react.postId === "string" && DOC_ID.test(v.react.postId) ? v.react.postId : null;
    return emoji && postId && typeof v.react.on === "boolean"
      ? { react: { postId, emoji, on: v.react.on }, ...k }
      : null;
  }
  if (rec(v.editPost)) {
    const e = v.editPost;
    const postId = typeof e.postId === "string" && DOC_ID.test(e.postId) ? e.postId : null;
    return postId && s(e.text, 2000) && e.text.trim() ? { editPost: { postId, text: e.text }, ...k } : null;
  }
  if (rec(v.deletePost)) {
    const postId =
      typeof v.deletePost.postId === "string" && DOC_ID.test(v.deletePost.postId) ? v.deletePost.postId : null;
    return postId ? { deletePost: { postId }, ...k } : null;
  }
  if (rec(v.ask)) {
    // An ask is nothing without its key: the key is its identity (one open request per person per action, the ledger).
    const ask = key ? readMemberAsk(v.ask) : null;
    return ask ? { ask, ...k } : null;
  }
  if (typeof v.removeDevice === "string" && v.removeDevice.length > 0 && v.removeDevice.length <= 80)
    return { removeDevice: v.removeDevice, ...k };
  const st = v.start;
  if (rec(st) && s(st.requestId, 80) && st.requestId && s(st.text, 4000) && st.text.trim()) {
    if ((st.agent !== "claude" && st.agent !== "codex") || !s(st.model, 100) || !st.model) return null;
    if (st.title !== undefined && !s(st.title, 200)) return null;
    return {
      ...k,
      start: {
        requestId: st.requestId,
        text: st.text,
        agent: st.agent,
        model: st.model,
        ...(typeof st.title === "string" && st.title ? { title: st.title } : {}),
      },
    };
  }
  return null;
}

function readMemberAsk(a: Record<string, unknown>): MemberAsk | null {
  const action = ASKABLE_ACTIONS.find((x) => x === a.action);
  if (!action || !s(a.text, 4000) || !a.text.trim()) return null;
  if (a.title !== undefined && !s(a.title, 200)) return null;
  const title = typeof a.title === "string" && a.title ? { title: a.title } : {};
  if (action === "start-duck") {
    if ((a.agent !== "claude" && a.agent !== "codex") || !s(a.model, 100) || !a.model) return null;
    return { action, text: a.text, agent: a.agent, model: a.model, ...title };
  }
  if (!s(a.threadId, 80) || !a.threadId) return null;
  return { action, text: a.text, threadId: a.threadId, ...title };
}

/** The wire document of a command: only the fields it carries (an undefined one is left out, an odd key is dropped). */
export function commandDoc(cmd: CommandDoc): Record<string, unknown> {
  const { key, ...rest } = cmd;
  const doc: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(rest)) if (value !== undefined) doc[name] = value;
  const k = readKey(key);
  if (k) doc.key = k;
  return doc;
}

// MARK: Room card (17.1)

/** The status words of a Room card, in the words a person reads. */
export const ROOM_CARD_STATUSES = ["Ready to try", "Done", "In progress", "Blocked", "Needs you"] as const;
export type RoomCardStatus = (typeof ROOM_CARD_STATUSES)[number];

/** The most a card holds: a headline, up to four short points, one line for the reader, a write-up behind Details. */
export const ROOM_CARD_LIMITS = { headline: 80, point: 90, points: 4, forYou: 120, details: 2000 } as const;

/** A Duck's Room post as fields, not prose (spec 17). `details` is the longer write-up (`full_body`), shown behind Details. */
export interface RoomCard {
  headline: string;
  status: RoomCardStatus;
  points: string[];
  forYou?: string;
  details?: string;
}

/** Strict: an unknown status, an empty or over-long headline or point, or more than four points is not a card (null). */
export function readRoomCard(v: unknown): RoomCard | null {
  if (!rec(v)) return null;
  const status = ROOM_CARD_STATUSES.find((x) => x === v.status);
  if (!status || !s(v.headline, ROOM_CARD_LIMITS.headline) || !v.headline.trim()) return null;
  if (!Array.isArray(v.points) || v.points.length > ROOM_CARD_LIMITS.points) return null;
  const points: string[] = [];
  for (const p of v.points) {
    if (!s(p, ROOM_CARD_LIMITS.point) || !p.trim()) return null;
    points.push(p.trim());
  }
  if (v.forYou !== undefined && !s(v.forYou, ROOM_CARD_LIMITS.forYou)) return null;
  if (v.details !== undefined && !s(v.details, ROOM_CARD_LIMITS.details)) return null;
  const card: RoomCard = { headline: v.headline.trim(), status, points };
  if (typeof v.forYou === "string" && v.forYou.trim()) card.forYou = v.forYou.trim();
  if (typeof v.details === "string" && v.details.trim()) card.details = v.details.trim();
  return card;
}

/** A plain line as a legacy card's headline: one line, at most `ROOM_CARD_LIMITS.headline` characters, cut at a word end. */
function clipHeadline(line: string): string {
  const flat = line.replace(/\s+/g, " ").trim();
  if (flat.length <= ROOM_CARD_LIMITS.headline) return flat;
  const room = flat.slice(0, ROOM_CARD_LIMITS.headline - 1);
  const cut = room.lastIndexOf(" ");
  return `${(cut > 40 ? room.slice(0, cut) : room).replace(/[\s.,;:!?-]+$/, "")}…`;
}

/**
 * 17.7: an old Duck post (written before cards, so it has none stored) as a card. Only the Members' document
 * (`room-documents.ts`) still uses it: this Mac's own Room serves a post's stored card and nothing else (a Duck's plain
 * post belongs to its work card, `work-units.ts`). The headline is the post's summary (else its first sentence), Details is its `full_body` (else the whole text when
 * the headline cut it short). Points and For you stay empty: nothing is invented. Null for anything that is not a Duck's
 * own message or hand-off in the Room, or has no words.
 */
export function legacyRoomCard(post: {
  authorKind: string;
  level: string;
  kind: string;
  text: string;
  summary?: string | null | undefined;
  fullBody?: string | null | undefined;
}): RoomCard | null {
  if (post.authorKind !== "agent" || post.level !== "room" || (post.kind !== "message" && post.kind !== "handoff"))
    return null;
  const text = post.text.trim();
  const summary = post.summary?.trim() ?? "";
  const source =
    summary ||
    text
      .replace(/^@\S+(?: \d+)?\s+/, "")
      .split(/(?<=[.!?])\s|\n/)[0]
      ?.trim() ||
    "";
  const headline = clipHeadline(source);
  if (!headline) return null;
  const whole = post.fullBody?.trim() || (text !== headline ? text : "");
  const card: RoomCard = { headline, status: text.endsWith("?") ? "Needs you" : "Done", points: [] };
  // Over the limit, the post's own `full_body` is what Details opens (the card keeps no clipped copy).
  if (whole && whole !== headline && whole.length <= ROOM_CARD_LIMITS.details) card.details = whole;
  return readRoomCard(card);
}
