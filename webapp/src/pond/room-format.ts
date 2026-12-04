// The Room's cloud format as the browser draws it (docs/ponds.md, "The Room reaches Members"). The document shapes, kinds,
// states and limits come from src/shared (`room-documents.ts`, `pond-wire.ts`); this file owns the web's own view types
// (`RoomPost`, `RoomTask`), the mappers that make them from the shared strict readers, and the three documents a Member's
// browser writes (`inboxDoc`, `taskRequestDoc`, `startDuckDoc`; the daemon never writes those, it only reads them with
// `readInboxDoc`). The web reads with the shared strict readers (03.2d): a document without `v`/`seq`/`level`, with text over
// 2000 characters, or an id off the URL-safe shape is not drawn, exactly as the Owner's Mac would not read it;
// `webapp/test/room-documents.test.ts` pins it.
//
// As of #122: the Room is kept whole in the cloud and ordered by the cloud's own `seq` (the feed row's, which replaces any `seq`
// inside a document). Kind `room`: the Owner's posts, Duck lines and Pond lines (a message from "Squeak"), signed by the Owner's
// Mac. Kind `rposts`: every Member's own signed document, readable by every Member at once: a message `{v, id, text, at, replyTo?}`,
// or an ask for the Owner's Mac (`task:{messageId}`, `start:{...}`, `leave`, `removeDevice`), which is not a post. Kind `rtasks`:
// Tasks. Kind `roomnote` (`trim`): the relay's plain note that it paged the oldest out (25 MB cap per Pond).

import {
  readInboxDoc,
  readRoomDoc,
  readRoomTaskDoc,
  type BlobRef,
  type RoomPostKind,
} from "../../../src/shared/room-documents.js";
import type { TaskState } from "../../../src/shared/pond-wire.js";
import type { AnswerChoice, MemberAsk, RoomCard } from "../../../src/shared/pond-documents.js";
import { newKey } from "./duck-format.js";

export type PostKind = RoomPostKind;
export type { TaskState };

/** The kind this module writes. */
export const ROOM_WRITE_KIND = "rposts";
/** What the Room says above its first post once the cloud has paged the oldest out (`EARLIER_LINE` in room-sync.ts). */
export const EARLIER_LINE = "Earlier messages are no longer kept in the cloud";

export interface RoomPost {
  id: string;
  /** The order the Room reads in. */
  seq: number;
  author: { kind: "person" | "agent"; id: string | null; name: string };
  kind: PostKind;
  text: string;
  detail: string | null;
  /** 17.6 (flag `roomCards`, served only with it on): a Duck's post as a card; absent, the post draws as its text. */
  card: RoomCard | null;
  /** Canvases a Duck made: the web names them and says "Open on your Mac". */
  canvases: { id: string; title: string }[];
  replyTo: string | null;
  /** 19.9 (daemon flag `roomPostThreads`): the card or post this one is a reply in; null on a document without it. */
  threadOf: string | null;
  /** 19.9: `{ emoji: [actor id] }` (a person's device id or a Duck's id); empty without any. */
  reactions: Record<string, string[]>;
  /** 19.9: when the author edited / deleted it (a deleted post is a tombstone with no text); null without. */
  editedAt: number | null;
  deletedAt: number | null;
  /** Pictures and files the post carries (sealed blobs in the cloud). The web names them; it does not open or send them yet. */
  blobs: BlobRef[];
  /** 16.5b: the Duck's turn the post came from; null on a post from an Owner Mac that does not send it. */
  turnId: string | null;
  /** 16.5b: Squeak wrote it for the Duck. Only a trace line ("Upma changed the timer for Sibhi") travels, so this is a trace. */
  onBehalf: boolean;
  /** 16.5b: Duck-to-Duck: the receiving Duck's name, a plain summary, and the whole message. All null on any other post. */
  toName: string | null;
  summary: string | null;
  fullBody: string | null;
  at: number;
}

export interface RoomTask {
  id: string;
  messageId: string;
  title: string;
  state: TaskState;
  /** Set while the Task waits for the Owner's approval (a Member made it). */
  approver: string | null;
  /** Who stopped the Duck holding it (08.5); null on a Task from an Owner Mac that does not send the field. */
  stoppedBy: string | null;
  result: string | null;
  updatedAt: number;
  /** 19.2 (flag `roomPostThreads`): how many replies the card's thread holds and the latest (`by` is an actor id); 0 / null without. */
  replyCount: number;
  lastReply: { at: number; by: string } | null;
  /** 19.18: a person paused it; failures in a row (0 none); the reason once it needs a person; file names. */
  paused: boolean;
  failures: number;
  needsYou: string | null;
  files: string[];
  /** 21.15: `proposed` while the Duck's plan waits for approval; null when the Task is not plan-first. */
  planState: "proposed" | "approved" | null;
  /** 29.1: the Task card's Milestones as the daemon decided them (newest last, "Next: ..." last, older ones in `details`); null with none. */
  milestones: { points: string[]; details: string | null } | null;
}

/** One `room` document. `feedSeq` is the cloud's order, which replaces the document's own `seq`. */
export function readRoomPost(value: unknown, feedSeq: number): RoomPost | null {
  const doc = readRoomDoc(value);
  if (!doc) return null;
  return {
    id: doc.id,
    // The cloud's number is the one order everyone draws; the document's own `seq` is only the Owner's.
    seq: feedSeq,
    author: { kind: doc.author.kind, id: doc.author.id ?? null, name: doc.author.name },
    kind: doc.kind,
    text: doc.text,
    detail: doc.detail ?? null,
    card: doc.card ?? null,
    canvases: (doc.canvases ?? []).map((c) => ({ id: c.id, title: c.title })),
    replyTo: doc.replyTo ?? null,
    threadOf: doc.threadOf ?? null,
    reactions: doc.reactions ?? {},
    editedAt: doc.editedAt ?? null,
    deletedAt: doc.deletedAt ?? null,
    blobs: doc.blobs ?? [],
    turnId: doc.turnId ?? null,
    onBehalf: doc.onBehalf === true,
    toName: doc.toName ?? null,
    summary: doc.summary ?? null,
    fullBody: doc.fullBody ?? null,
    at: doc.at,
  };
}

/**
 * A Member's `rposts` message as a Room post (`from` is the member the document's signature names). An ask (Make task, a Duck,
 * leaving, ending a device) is not a post: null.
 */
export function readMemberPost(value: unknown, feedSeq: number, from: { id: string; name: string }): RoomPost | null {
  const doc = readInboxDoc(value);
  if (!doc || doc.act || doc.task || !doc.text.trim()) return null;
  // An ask the shared reader could not parse reads there as a plain message; here it is still not a post.
  const raw = value as Record<string, unknown>;
  for (const ask of ["task", "start", "leave", "removeDevice", "ask", "withdraw", "answer"])
    if (raw[ask] !== undefined) return null;
  return {
    id: doc.id,
    seq: feedSeq,
    author: { kind: "person", id: from.id, name: from.name },
    kind: "message",
    text: doc.text,
    detail: null,
    card: null,
    canvases: [],
    replyTo: doc.replyTo ?? null,
    threadOf: null,
    reactions: {},
    editedAt: null,
    deletedAt: null,
    blobs: doc.blobs ?? [],
    turnId: null,
    onBehalf: false,
    toName: null,
    summary: null,
    fullBody: null,
    at: doc.at,
  };
}

export function readRoomTask(value: unknown): RoomTask | null {
  const doc = readRoomTaskDoc(value);
  if (!doc) return null;
  return {
    id: doc.id,
    messageId: doc.messageId,
    title: doc.title,
    state: doc.state,
    approver: doc.needsApproval?.name ?? null,
    stoppedBy: doc.state === "working" ? (doc.stopped?.by ?? null) : null,
    result: doc.result ?? null,
    updatedAt: doc.updatedAt,
    replyCount: doc.replyCount ?? 0,
    lastReply: doc.lastReply ?? null,
    paused: doc.paused !== undefined,
    failures: doc.failures ?? 0,
    needsYou: doc.needsYou?.reason.trim() ? doc.needsYou.reason : null,
    files: (doc.files ?? []).map((f) => f.name),
    planState: doc.plan?.state ?? null,
    milestones: doc.milestoneCard
      ? { points: doc.milestoneCard.points, details: doc.milestoneCard.details ?? null }
      : null,
  };
}

/** A Member's Room message as the Owner's Mac reads it (`RoomInboxDoc`). `id` is time ordered so the inbox drains oldest first. */
export function inboxDoc(id: string, text: string, at: number, replyTo?: string): Record<string, unknown> {
  return { v: 1, id, text, at, key: newKey(), ...(replyTo ? { replyTo } : {}) };
}

/** "Make task" from a Room message (`RoomInboxDoc.task`): the Owner's Mac makes the Task, with approval for a Member. */
export function taskRequestDoc(
  id: string,
  messageId: string,
  at: number,
  key: string = newKey(),
): Record<string, unknown> {
  return { v: 1, id, text: "", at, key, task: { messageId } };
}

/** A Duck a person asks the Owner's Mac to start: one `rposts` ask that waits for it (`MemberAct.start`). */
export function startDuckDoc(
  id: string,
  at: number,
  start: { requestId: string; text: string; agent: "claude" | "codex"; model: string },
  key: string = newKey(),
): Record<string, unknown> {
  return { v: 1, id, text: "", at, key, start };
}

/** A Member asks the Owner for what their role is refused (spec 13): one `rposts` ask, named by its `key` (`MemberAct.ask`). */
export function askDoc(id: string, at: number, key: string, ask: MemberAsk): Record<string, unknown> {
  return { v: 1, id, text: "", at, key, ask };
}

/** A Member withdraws their own open request, by the key it was asked under (`MemberAct.withdraw`). */
export function withdrawDoc(id: string, at: number, target: string, key: string = newKey()): Record<string, unknown> {
  return { v: 1, id, text: "", at, key, withdraw: { key: target } };
}

/**
 * The Owner's browser answers a request (`MemberAct.answer`). The Owner's Mac applies it only from the Owner's own signed
 * device, once; the browser never writes policy or a grant itself.
 */
export function answerDoc(
  id: string,
  at: number,
  target: string,
  choice: AnswerChoice,
  reason?: string,
  key: string = newKey(),
): Record<string, unknown> {
  return { v: 1, id, text: "", at, key, answer: { key: target, choice, ...(reason ? { reason } : {}) } };
}

/** A person adds (`on`) or takes back their reaction to a Room post (`MemberAct.react`): the Owner's Mac applies it, once per key. */
export function reactDoc(
  id: string,
  at: number,
  react: { postId: string; emoji: string; on: boolean },
  key: string = newKey(),
): Record<string, unknown> {
  return { v: 1, id, text: "", at, key, react };
}

/** The author rewrites their own post's words (`MemberAct.editPost`). */
export function editPostDoc(
  id: string,
  at: number,
  postId: string,
  text: string,
  key: string = newKey(),
): Record<string, unknown> {
  return { v: 1, id, text: "", at, key, editPost: { postId, text } };
}

/** The author deletes their own post (`MemberAct.deletePost`); it stays as a tombstone. */
export function deletePostDoc(id: string, at: number, postId: string, key: string = newKey()): Record<string, unknown> {
  return { v: 1, id, text: "", at, key, deletePost: { postId } };
}

/** The reactions a person may pick from (a free emoji input is not offered). */
export const REACTION_EMOJI = ["👍", "❤️", "😂", "🎉", "👀", "✅"] as const;

/** A Member's message is its own `rposts` document and is never published a second time: its Room post id is the document id. */
export const roomPostIdOf = (inboxId: string): string => inboxId;

/** Whether Make task applies to a post: someone's words, not a Duck's state line. */
export const canMakeTask = (post: RoomPost): boolean => post.kind === "message" && post.author.kind === "person";
