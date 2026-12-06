// The Room documents of a Pond (`room` post, `rposts` inbox post, `rtasks` Task): their shapes, strict readers and the
// writers the Owner's Mac uses, Node-free so the daemon and the web read the same bytes. Must not import node:*,
// src/flotilla, src/native or src/remote; only src/shared. `flotilla/room-sync.ts` re-exports these.

import {
  legacyRoomCard,
  readEmoji,
  readMemberAct,
  readRoomCard,
  ROOM_CARD_LIMITS,
  type MemberAct,
  type RoomCard,
} from "./pond-documents.js";
import { DOC_ID, readKey, TASK_STATES, type TaskState } from "./pond-wire.js";
import { cardDocOf, readRefusals, readWorkCardDoc, type RoomRefusal, type WorkCardDoc } from "./room-card-documents.js";

export * from "./room-card-documents.js";

export type RoomPostKind = "working" | "done" | "needs" | "message" | "handoff" | "plan";
/** A Task's state: waiting (not taken up yet), working (a Duck has it), blocked (its turn did not finish), done, dropped. */
export type { TaskState };
/** What a person's posts say once they are out of a Pond: "left", or "former" once their account is gone. */
export type Standing = "left" | "former";
export const readStanding = (v: unknown): Standing | undefined => (v === "left" || v === "former" ? v : undefined);

export const ROOM_MAX_TEXT = 500;
export const ROOM_DETAIL_MAX = 4000;
/** The most of a Duck-to-Duck summary a document carries. */
export const ROOM_SUMMARY_MAX = 600;
/** Most canvas cards one done line carries. */
export const ROOM_CANVAS_CARDS_MAX = 6;

/** Most different emoji one post carries reactions in, and most people per emoji (a Pond is a small team). */
export const ROOM_REACTION_EMOJI_MAX = 12;
export const ROOM_REACTION_ACTORS_MAX = 50;

/** A post's reactions, `{ emoji: [actor id] }`: strictly shaped; a wrong emoji or actor is dropped, the rest read, bounded. */
export function readReactions(v: unknown): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  if (!rec(v)) return out;
  let n = 0;
  for (const [key, who] of Object.entries(v)) {
    const emoji = readEmoji(key);
    if (!emoji || !Array.isArray(who) || n >= ROOM_REACTION_EMOJI_MAX) continue;
    const ids = new Set<string>();
    for (const a of who) {
      if (ids.size >= ROOM_REACTION_ACTORS_MAX) break;
      if (typeof a === "string" && a.length > 0 && a.length <= 80) ids.add(a);
    }
    if (ids.size === 0) continue;
    Object.defineProperty(out, emoji, { value: [...ids], enumerable: true, writable: true, configurable: true });
    n++;
  }
  return out;
}

const stamp = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isInteger(v) && v > 0 && v < 1e15 ? v : undefined;

/** What a post carries for each picture or file: enough to lay it out before it loads. The bytes are not in the post. */
export interface BlobRef {
  id: string;
  kind: "image" | "file";
  name: string;
  mime: string;
  size: number;
  width?: number;
  height?: number;
}

/** A post's blob references, strictly shaped; a wrong entry is dropped and the rest read. At most 8 per post. */
export function readBlobRefs(v: unknown): BlobRef[] {
  if (!Array.isArray(v)) return [];
  const out: BlobRef[] = [];
  for (const b of v.slice(0, 8)) {
    if (!rec(b) || typeof b.id !== "string" || !/^[A-Za-z0-9_-]{16,64}$/.test(b.id)) continue;
    if (b.kind !== "image" && b.kind !== "file") continue;
    if (typeof b.name !== "string" || !b.name || b.name.length > 200) continue;
    if (typeof b.mime !== "string" || b.mime.length > 100) continue;
    if (typeof b.size !== "number" || !Number.isInteger(b.size) || b.size < 1 || b.size > 20_000_000) continue;
    const dim = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n < 100_000;
    out.push({
      id: b.id,
      kind: b.kind,
      name: b.name,
      mime: b.mime,
      size: b.size,
      ...(dim(b.width) && dim(b.height) ? { width: b.width, height: b.height } : {}),
    });
  }
  return out;
}

/** A canvas card as a Member sees it: no folder (that stays on the Owner's Mac), just what the card draws and the wire id. */
export interface RoomCanvasDoc {
  id: string;
  title: string;
  artboards: number;
}

/** `room`/<post id>: one Room post, written by the Owner's Mac. `seq` is the Owner's own, so every Mac orders alike. */
export interface RoomDoc {
  v: 1;
  seq: number;
  id: string;
  /** `standing`: the person is out of the Pond ("left", or "former" once their account is gone); the name is theirs as it was. */
  author: { kind: "person" | "agent"; id?: string; name: string; standing?: Standing };
  kind: RoomPostKind;
  level: "room";
  text: string;
  /** What a one-line post expands to (a `plan` card's spec and plan). Optional: older documents carry none. */
  detail?: string;
  /** 17.1b (flag `roomCards`): a Duck's post as a card; `text` is its plain rendering. Optional: older documents carry none. */
  card?: RoomCard;
  /** The canvases a Duck's Task made or changed (a `done` line); a Member views them, never edits. */
  canvases?: RoomCanvasDoc[];
  /** 16.5b: the Duck's turn the post came from (the host's bare turn id). Optional: older documents carry none. */
  turnId?: string;
  /** 16.5b: Squeak wrote the line for the Duck. The only such post that travels is a trace line (its id is hashed). */
  onBehalf?: true;
  /** 16.5b: the receiving Duck's name on a Duck-to-Duck post (never its chat id, which stays on the Owner's Mac). */
  toName?: string;
  /** 16.5b: a Duck-to-Duck message in one or two plain sentences; with `fullBody` it draws collapsed. */
  summary?: string;
  /** 16.5b: the whole Duck-to-Duck message, shown when the line is opened. */
  fullBody?: string;
  /** The `plan` card a person's comment is on. */
  replyTo?: string;
  /** 19.1: the post that starts the thread this post is in (a reply's is the root post's id; a Task's thread is its card post). */
  threadOf?: string;
  /** 19.1: who reacted with what, `{ emoji: [actor id] }`. The Owner's Mac merges every person's reaction and rewrites the document. */
  reactions?: Record<string, string[]>;
  /** 19.1: when the author last changed the text. */
  editedAt?: number;
  /** 19.1: when the author deleted it. The document stays as a tombstone with no text, detail, pictures or reactions. */
  deletedAt?: number;
  /** Pictures and files of a person's message: sealed blobs in the cloud, named by id (docs/cloud-layer.md); never the bytes. */
  blobs?: BlobRef[];
  at: number;
}

/** `rposts`/<time-ordered id>: a Member's message waiting for the Owner's Mac. Signed by the Member's key. */
export interface RoomInboxDoc {
  v: 1;
  id: string;
  text: string;
  at: number;
  /** Idempotency key, fresh per document (an invalid one is dropped on read). */
  key?: string;
  /** A comment on this `plan` card (a Room post id); the Owner's Mac delivers it to that Duck like the Owner's own comment. */
  replyTo?: string;
  /** The Member's pictures and files, sealed blobs in the cloud (`text` may then be empty). */
  blobs?: BlobRef[];
  /** Present for "Make task": the Room message to make a Task from (`text` is then empty). */
  task?: { messageId: string };
  /** Room v3: a Member's decision on a work card (`text` is then empty); the Owner's Mac applies it as that Member. */
  card?: {
    taskId: string;
    action: "answer" | "allow" | "deny" | "ship" | "changes" | "retry";
    requestId?: string;
    choice?: string;
    text?: string;
  };
  /** A Member's other asks, which wait in the same queue (`text` is empty): leaving, ending a device, a Duck. */
  act?: MemberAct;
}

/** 19.12 (flag `roomPostThreads`): one document a Task card lists. No body: it opens elsewhere. */
export interface TaskDocumentRef {
  kind: "plan" | "notes" | "pad" | "changes";
  id: string;
  title: string;
  updatedAt: number;
}
/** Spec 29: a Task card's Milestones as drawn: at most `ROOM_CARD_LIMITS.points` points (newest last, "Next: ..." last), older ones behind Details. */
export interface TaskMilestoneCard {
  points: string[];
  details?: string;
}
export const TASK_DOCUMENT_KINDS: readonly string[] = ["plan", "notes", "pad", "changes"];
export const TASK_DOCUMENTS_MAX = 20;

/** `rtasks`/<task id>: a Task as Members see it (no discussion, no place, no Duck's chat). Written by the Owner's Mac. */
export interface RoomTaskDoc {
  v: 1;
  id: string;
  messageId: string;
  title: string;
  text: string;
  state: TaskState;
  /** Set while the Task waits for the Owner's approval (a Member made it without the start permission). */
  needsApproval?: { name: string };
  /** A person stopped the Duck holding it (08.5): still `working`, held until continued or dropped. */
  stopped?: { by: string; at: number };
  /** 19.2 (flag `roomPostThreads`): replies in the Task's thread and the newest one. Additive; absent with none. */
  replyCount?: number;
  lastReply?: { at: number; by: string };
  /** 19.12 (flag `roomPostThreads`): the card's documents, newest first. Additive; absent with none. */
  documents?: TaskDocumentRef[];
  /** 19.18 (flags `taskPause`, `taskFolder`, `planFirst`): all additive and absent when not set. */
  paused?: { at: number };
  /** Failures in a row, a positive integer; absent at 0. */
  failures?: number;
  needsYou?: { reason: string; at: number };
  files?: TaskFileDoc[];
  /** Never carries the chat's internal `priorMode`. */
  plan?: { state: "proposed" | "approved" };
  planMode?: { first: boolean; by: "decider" | "person"; reason: string };
  parentTaskId?: string;
  result?: string;
  /** Spec 29 (additive; absent with no Milestones). */
  milestoneCard?: TaskMilestoneCard;
  /** Member Room parity (additive; absent from an older Owner's Mac): the work card, as a Member may see it (`memberCardOf`). */
  card?: WorkCardDoc;
  /** Member Room parity (additive): why the Owner's Mac refused a Member's decisions on this Task, last 20, one per `key`. */
  refusals?: RoomRefusal[];
  createdAt: number;
  updatedAt: number;
}

/** 19.18: one file of a Task's folder, by name (no body). */
export interface TaskFileDoc {
  name: string;
  bytes: number;
  by: string;
}
export const TASK_FILES_MAX = 30;
export const TASK_FILE_NAME_MAX = 60;
const TASK_TEXT_MAX = 300;

const rec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max;
const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** The post kinds a Room document may carry (the web reads the same list). */
export const ROOM_POST_KINDS: readonly string[] = ["working", "done", "needs", "message", "handoff", "plan"];

export function readRoomDoc(v: unknown): RoomDoc | null {
  if (!rec(v) || v.v !== 1 || !num(v.seq) || !Number.isInteger(v.seq) || v.seq < 1) return null;
  if (!str(v.id, 80) || !DOC_ID.test(v.id) || !str(v.text, ROOM_MAX_TEXT * 4) || !num(v.at)) return null;
  if (typeof v.kind !== "string" || !ROOM_POST_KINDS.includes(v.kind) || v.level !== "room") return null;
  const a = v.author;
  if (!rec(a) || (a.kind !== "person" && a.kind !== "agent") || !str(a.name, 100) || !a.name) return null;
  if (a.id !== undefined && !str(a.id, 80)) return null;
  // The newer fields are optional, and a wrong one drops only itself: the post still reads.
  const detail =
    typeof v.detail === "string" && v.detail.trim() && v.detail.length <= ROOM_DETAIL_MAX * 2 ? v.detail : "";
  const replyTo = typeof v.replyTo === "string" && DOC_ID.test(v.replyTo) && v.replyTo.length <= 80 ? v.replyTo : "";
  const card = readRoomCard(v.card);
  const canvases = readCanvasDocs(v.canvases);
  const blobs = readBlobRefs(v.blobs);
  const threadOf = typeof v.threadOf === "string" && DOC_ID.test(v.threadOf) ? v.threadOf : "";
  const reactions = readReactions(v.reactions);
  const editedAt = stamp(v.editedAt);
  const deletedAt = stamp(v.deletedAt);
  const turnId = typeof v.turnId === "string" && v.turnId && v.turnId.length <= 200 ? v.turnId : "";
  const toName = typeof v.toName === "string" && v.toName.trim() && v.toName.length <= 100 ? v.toName : "";
  const summary =
    typeof v.summary === "string" && v.summary.trim() && v.summary.length <= ROOM_SUMMARY_MAX ? v.summary : "";
  const fullBody =
    typeof v.fullBody === "string" && v.fullBody.trim() && v.fullBody.length <= ROOM_DETAIL_MAX * 2 ? v.fullBody : "";
  return {
    v: 1,
    seq: v.seq,
    id: v.id,
    author: {
      kind: a.kind,
      ...(typeof a.id === "string" ? { id: a.id } : {}),
      name: a.name,
      ...(readStanding(a.standing) ? { standing: readStanding(a.standing)! } : {}),
    },
    kind: v.kind as RoomPostKind,
    level: "room",
    text: v.text,
    ...(detail ? { detail } : {}),
    ...(card ? { card } : {}),
    ...(canvases.length > 0 ? { canvases } : {}),
    ...(turnId ? { turnId } : {}),
    ...(v.onBehalf === true ? { onBehalf: true as const } : {}),
    ...(toName ? { toName } : {}),
    ...(summary ? { summary } : {}),
    ...(fullBody ? { fullBody } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(threadOf ? { threadOf } : {}),
    ...(Object.keys(reactions).length > 0 ? { reactions } : {}),
    ...(editedAt ? { editedAt } : {}),
    ...(deletedAt ? { deletedAt } : {}),
    ...(blobs.length > 0 ? { blobs } : {}),
    at: v.at,
  };
}

function readCanvasDocs(v: unknown): RoomCanvasDoc[] {
  if (!Array.isArray(v)) return [];
  const out: RoomCanvasDoc[] = [];
  for (const c of v) {
    if (!rec(c) || !str(c.id, 80) || !c.id || !str(c.title, 200)) continue;
    if (!num(c.artboards) || !Number.isInteger(c.artboards) || c.artboards < 0) continue;
    out.push({ id: c.id, title: c.title, artboards: c.artboards });
    if (out.length >= ROOM_CANVAS_CARDS_MAX) break;
  }
  return out;
}

export function readInboxDoc(v: unknown): RoomInboxDoc | null {
  if (!rec(v) || v.v !== 1 || !str(v.id, 80) || !DOC_ID.test(v.id) || !str(v.text, ROOM_MAX_TEXT * 4) || !num(v.at)) {
    return null;
  }
  const key = readKey(v.key);
  const k = key ? { key } : {};
  const act = readMemberAct(v);
  if (act) return { v: 1, id: v.id, text: "", at: v.at, ...k, act };
  if (v.card !== undefined) {
    const c = v.card;
    const actions = ["answer", "allow", "deny", "ship", "changes", "retry"];
    if (!rec(c) || !str(c.taskId, 120) || !c.taskId || !str(c.action, 20) || !actions.includes(c.action)) return null;
    for (const k of ["requestId", "choice", "text"] as const) {
      if (c[k] !== undefined && !str(c[k], k === "requestId" ? 120 : 4000)) return null;
    }
    // A Member's allow, deny and answer are decisions on a request: without a requestId they would read as the claim's own.
    if (["answer", "allow", "deny"].includes(c.action) && (typeof c.requestId !== "string" || !c.requestId))
      return null;
    const card: NonNullable<RoomInboxDoc["card"]> = {
      taskId: c.taskId,
      action: c.action as NonNullable<RoomInboxDoc["card"]>["action"],
      ...(typeof c.requestId === "string" ? { requestId: c.requestId } : {}),
      ...(typeof c.choice === "string" ? { choice: c.choice } : {}),
      ...(typeof c.text === "string" ? { text: c.text } : {}),
    };
    return { v: 1, id: v.id, text: "", at: v.at, ...k, card };
  }
  if (v.task !== undefined) {
    if (!rec(v.task) || !str(v.task.messageId, 80) || !v.task.messageId) return null;
    return { v: 1, id: v.id, text: "", at: v.at, ...k, task: { messageId: v.task.messageId } };
  }
  const replyTo = typeof v.replyTo === "string" && DOC_ID.test(v.replyTo) && v.replyTo.length <= 80 ? v.replyTo : "";
  const blobs = readBlobRefs(v.blobs);
  return {
    v: 1,
    id: v.id,
    text: v.text,
    at: v.at,
    ...k,
    ...(replyTo ? { replyTo } : {}),
    ...(blobs.length > 0 ? { blobs } : {}),
  };
}

/** A Task's id is `task:<uuid>` on the Owner's Mac; the document id is the same with every character a path cannot hold made a dash. */
export const taskDocId = (id: string): string => id.replace(/[^A-Za-z0-9_-]/g, "-");

/** The documents a Task doc lists: each wrong entry drops itself, newest first, capped. */
function readTaskDocuments(v: unknown): TaskDocumentRef[] {
  if (!Array.isArray(v)) return [];
  const out: TaskDocumentRef[] = [];
  for (const d of v) {
    if (!rec(d) || typeof d.kind !== "string" || !TASK_DOCUMENT_KINDS.includes(d.kind)) continue;
    if (!str(d.id, 200) || !d.id || !str(d.title, 200) || !num(d.updatedAt)) continue;
    out.push({ kind: d.kind as TaskDocumentRef["kind"], id: d.id, title: d.title, updatedAt: d.updatedAt });
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, TASK_DOCUMENTS_MAX);
}

function readTaskFiles(v: unknown): TaskFileDoc[] {
  if (!Array.isArray(v)) return [];
  const out: TaskFileDoc[] = [];
  for (const f of v) {
    if (!rec(f) || !str(f.name, TASK_FILE_NAME_MAX) || !f.name || !str(f.by, 100)) continue;
    if (!num(f.bytes) || !Number.isInteger(f.bytes) || f.bytes < 0) continue;
    out.push({ name: f.name, bytes: f.bytes, by: f.by });
    if (out.length >= TASK_FILES_MAX) break;
  }
  return out;
}

export function readRoomTaskDoc(v: unknown): RoomTaskDoc | null {
  if (!rec(v) || v.v !== 1 || !str(v.id, 80) || !v.id || !str(v.messageId, 80)) return null;
  if (
    !str(v.title, 300) ||
    !str(v.text, 4000) ||
    typeof v.state !== "string" ||
    !(TASK_STATES as readonly string[]).includes(v.state)
  ) {
    return null;
  }
  if (!num(v.createdAt) || !num(v.updatedAt)) return null;
  if (v.parentTaskId !== undefined && !str(v.parentTaskId, 80)) return null;
  const na = v.needsApproval;
  if (na !== undefined && (!rec(na) || !str(na.name, 100))) return null;
  if (v.result !== undefined && !str(v.result, 1000)) return null;
  // The newer field is optional, and a wrong one drops only itself: the Task still reads.
  const st = v.stopped;
  const stopped = rec(st) && str(st.by, 100) && st.by && num(st.at) ? { by: st.by, at: st.at } : null;
  const lr = v.lastReply;
  const lastReply = rec(lr) && str(lr.by, 100) && num(lr.at) ? { at: lr.at, by: lr.by } : null;
  const replyCount = num(v.replyCount) && Number.isInteger(v.replyCount) && v.replyCount > 0 ? v.replyCount : 0;
  const documents = readTaskDocuments(v.documents);
  const pa = v.paused;
  const paused = rec(pa) && num(pa.at) ? { at: pa.at } : null;
  const failures = num(v.failures) && Number.isInteger(v.failures) && v.failures > 0 ? v.failures : 0;
  const ny = v.needsYou;
  const needsYou =
    rec(ny) && str(ny.reason, TASK_TEXT_MAX) && ny.reason && num(ny.at) ? { reason: ny.reason, at: ny.at } : null;
  const files = readTaskFiles(v.files);
  const pl = v.plan;
  const plan: RoomTaskDoc["plan"] | null =
    rec(pl) && (pl.state === "proposed" || pl.state === "approved") ? { state: pl.state } : null;
  const pm = v.planMode;
  const planMode: RoomTaskDoc["planMode"] | null =
    rec(pm) &&
    typeof pm.first === "boolean" &&
    (pm.by === "decider" || pm.by === "person") &&
    str(pm.reason, TASK_TEXT_MAX)
      ? { first: pm.first, by: pm.by, reason: pm.reason }
      : null;
  const milestoneCard = readTaskMilestoneCard(v.milestoneCard);
  const card = readWorkCardDoc(v.card);
  const refusals = readRefusals(v.refusals);
  return {
    v: 1,
    id: v.id,
    messageId: v.messageId,
    title: v.title,
    text: v.text,
    state: v.state as TaskState,
    ...(rec(na) && typeof na.name === "string" ? { needsApproval: { name: na.name } } : {}),
    ...(stopped ? { stopped } : {}),
    ...(replyCount ? { replyCount, ...(lastReply ? { lastReply } : {}) } : {}),
    ...(documents.length > 0 ? { documents } : {}),
    ...(paused ? { paused } : {}),
    ...(failures ? { failures } : {}),
    ...(needsYou ? { needsYou } : {}),
    ...(files.length > 0 ? { files } : {}),
    ...(plan ? { plan } : {}),
    ...(planMode ? { planMode } : {}),
    ...(typeof v.parentTaskId === "string" && v.parentTaskId ? { parentTaskId: v.parentTaskId } : {}),
    ...(typeof v.result === "string" && v.result ? { result: v.result } : {}),
    ...(milestoneCard ? { milestoneCard } : {}),
    ...(card ? { card } : {}),
    ...(refusals.length > 0 ? { refusals } : {}),
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
}

/**
 * 16.2b: a trace line's post id ("fb:trace:<chat>:<turn>"); its colons are not a document id, so its document takes a safe
 * one (`traceDocId`). Other `fb:` posts (Task finish lines) still stay on the Owner's Mac.
 */
export const TRACE_POST_PREFIX = "fb:trace:";

/** cyrb53: a small stable string hash (no Node crypto here: this file is shared with the web). */
function hash53(text: string, seed: number): number {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return 4294967296 * (2097151 & h2) + (h1 >>> 0);
}

/**
 * A trace line's document id: a hash of its post id. The id holds the Duck's chat id, which never leaves the Owner's Mac, and
 * has colons a document id cannot. Stable, so the line is the same document each time it grows.
 */
export function traceDocId(id: string): string {
  return `t-${hash53(id, 1).toString(36)}${hash53(id, 2).toString(36)}`;
}

/**
 * 17.7: the lines Squeak used to post when a Duck set up, joined or left a Stream ("set up a separate place to work: X",
 * "joined the separate work on X", "left the separate work on X"; older: "created Stream X"). They no longer leave the host
 * (17.4); the ones already stored stay out of the Room, whoever they were stored as.
 */
export function isStreamSetupLine(row: { authorKind: string; kind: string; text: string }): boolean {
  if (row.kind !== "message" || (row.authorKind !== "squeak" && row.authorKind !== "agent")) return false;
  const text = row.text.trim();
  if (
    ["set up a separate place to work: ", "joined the separate work on ", "left the separate work on "].some(
      (p) => text.startsWith(p) && text.length > p.length,
    )
  )
    return true;
  return (
    row.authorKind === "squeak" &&
    ["created Stream ", "joined Stream ", "left Stream "].some((p) => text.startsWith(p) && text.length > p.length)
  );
}

/** The Owner's Mac: a Room post as a document, or null for one Members do not see (Squeak's own lines, Duck-to-Duck talk). */
export function roomDocOf(
  row: {
    seq: number;
    id: string;
    authorKind: string;
    authorId: string | null;
    authorName: string;
    kind: RoomPostKind;
    level: string;
    text: string;
    at: number;
    detail?: string | null;
    /** 17.1b: JSON, `RoomCard`; carried only when `opts.cards` is on. */
    card?: string | null;
    replyTo?: string | null;
    /** JSON, `RoomCanvasCard[]`. */
    canvases?: string | null;
    threadOf?: string | null;
    editedAt?: number | null;
    deletedAt?: number | null;
    /** 16.5b: a Duck-to-Duck message in plain sentences, and its whole text. */
    summary?: string | null;
    fullBody?: string | null;
  },
  ownerId?: string,
  /** `attached`: the post has pictures or files (a post of only a picture has no text); `blobs`: their cloud references, once uploaded. */
  opts: {
    attached?: boolean;
    blobs?: BlobRef[];
    standing?: ((authorId: string) => Standing | undefined) | undefined;
    /** 19.1 (flag `roomPostThreads`): carry threadOf, editedAt, deletedAt and `reactions`; off, the document is what it was before. */
    threads?: boolean;
    reactions?: Record<string, string[]>;
    /** 17.1b (flag `roomCards`): carry the post's `card`; off, the document is what it was before. */
    cards?: boolean;
    /** 16.5b: what the Owner's Mac knows about the post beyond the row: the receiving Duck's name and the Duck's turn. */
    extra?: { toName?: string | undefined; turnId?: string | undefined } | undefined;
  } = {},
): RoomDoc | null {
  // A line Squeak says about the Pond (someone joined, left, was removed) travels as a message from Squeak.
  const line = row.authorKind === "squeak" && row.id.startsWith("ln-");
  if (isStreamSetupLine(row)) return null;
  if (row.level !== "room" || (row.authorKind !== "person" && row.authorKind !== "agent" && !line)) return null;
  const tombstone = opts.threads === true && stamp(row.deletedAt) !== undefined;
  const blobs = tombstone ? [] : (opts.blobs ?? []);
  const docId = row.id.startsWith(TRACE_POST_PREFIX) ? traceDocId(row.id) : row.id;
  if (!DOC_ID.test(docId) || (!tombstone && !row.text && !opts.attached && blobs.length === 0)) return null;
  const gone = tombstone;
  const canvases = gone ? [] : canvasDocsOf(row.canvases);
  const reactions = opts.threads === true && !gone ? readReactions(opts.reactions) : {};
  const threadOf = opts.threads === true && row.threadOf && DOC_ID.test(row.threadOf) ? row.threadOf : "";
  const editedAt = opts.threads === true && !gone ? stamp(row.editedAt) : undefined;
  const card = opts.cards === true && !gone ? (cardOfJson(row.card) ?? legacyRoomCard(row)) : null;
  return {
    v: 1,
    seq: row.seq,
    id: docId,
    author: {
      kind: line ? "agent" : (row.authorKind as "person" | "agent"),
      // A Duck's id is its chat's id on the Owner's Mac: it stays there. A person's is their member id.
      // The Owner's own posts are stored as "owner" (this Mac's room); everyone else knows them by their member id.
      ...(row.authorId && row.authorKind === "person"
        ? { id: row.authorId === "owner" && ownerId ? ownerId : row.authorId }
        : {}),
      name: row.authorName.slice(0, 100),
      // A person who left or was removed: their post stays, and every reader marks it.
      ...(row.authorKind === "person" && row.authorId && opts.standing?.(row.authorId)
        ? { standing: opts.standing(row.authorId)! }
        : {}),
    },
    kind: row.kind,
    level: "room",
    text: gone ? "" : row.text.slice(0, ROOM_MAX_TEXT * 4),
    ...(row.detail && !gone ? { detail: row.detail.slice(0, ROOM_DETAIL_MAX * 2) } : {}),
    ...(card ? { card } : {}),
    ...(canvases.length > 0 ? { canvases } : {}),
    ...(!gone && opts.extra?.turnId ? { turnId: opts.extra.turnId.slice(0, 200) } : {}),
    ...(row.id.startsWith(TRACE_POST_PREFIX) ? { onBehalf: true as const } : {}),
    ...(!gone && opts.extra?.toName ? { toName: opts.extra.toName.slice(0, 100) } : {}),
    ...(!gone && row.summary?.trim() ? { summary: row.summary.slice(0, ROOM_SUMMARY_MAX) } : {}),
    ...(!gone && row.fullBody?.trim() ? { fullBody: row.fullBody.slice(0, ROOM_DETAIL_MAX * 2) } : {}),
    ...(row.replyTo && DOC_ID.test(row.replyTo) ? { replyTo: row.replyTo } : {}),
    ...(threadOf ? { threadOf } : {}),
    ...(Object.keys(reactions).length > 0 ? { reactions } : {}),
    ...(editedAt ? { editedAt } : {}),
    ...(gone ? { deletedAt: stamp(row.deletedAt)! } : {}),
    ...(blobs.length > 0 ? { blobs } : {}),
    at: row.at,
  };
}

function cardOfJson(raw: string | null | undefined): RoomCard | null {
  if (!raw) return null;
  try {
    return readRoomCard(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** A done line's canvas cards for the cloud: the folder is dropped, the wire id stays. */
function canvasDocsOf(raw: string | null | undefined): RoomCanvasDoc[] {
  if (!raw) return [];
  try {
    return readCanvasDocs(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

/** The part of a Task on the Owner's Mac that `taskDocOf` reads (`native/room-tasks.ts` `RoomTask` satisfies it). */
export interface RoomTaskSource {
  id: string;
  messageId: string;
  text: string;
  title: string;
  state: TaskState;
  proposed?: boolean;
  parentTaskId?: string;
  result?: string;
  approval?: { name: string };
  stopped?: { by: string; at: number };
  replyCount?: number;
  lastReply?: { at: number; by: string };
  documents?: TaskDocumentRef[];
  paused?: { at: number };
  failures?: number;
  needsYou?: { reason: string; at: number };
  files?: TaskFileDoc[];
  /** `priorMode` is the chat's own and is never copied. */
  plan?: { state: "proposed" | "approved"; priorMode?: string };
  planMode?: { first: boolean; by: "decider" | "person"; reason: string };
  milestoneCard?: TaskMilestoneCard;
  /** The Task's work card (`RoomTaskItem.card`); a Member's document carries it projected by `memberCardOf`. */
  card?: WorkCardDoc | undefined;
  refusals?: RoomRefusal[] | undefined;
  createdAt: number;
  updatedAt: number;
}

/** Strict: up to `ROOM_CARD_LIMITS.points` non-empty points within the point limit; details within the details limit. Else null (the Task still reads). */
export function readTaskMilestoneCard(v: unknown): TaskMilestoneCard | null {
  if (!rec(v) || !Array.isArray(v.points) || v.points.length === 0 || v.points.length > ROOM_CARD_LIMITS.points) {
    return null;
  }
  const points: string[] = [];
  for (const p of v.points) {
    if (!str(p, ROOM_CARD_LIMITS.point) || !p.trim()) return null;
    points.push(p.trim());
  }
  if (v.details !== undefined && !str(v.details, ROOM_CARD_LIMITS.details)) return null;
  const details = typeof v.details === "string" && v.details.trim() ? v.details.trim() : undefined;
  return { points, ...(details ? { details } : {}) };
}

export function taskDocOf(t: RoomTaskSource): RoomTaskDoc | null {
  if (t.proposed || !t.id || t.id.length > 80) return null;
  return {
    v: 1,
    id: t.id,
    messageId: t.messageId.slice(0, 80),
    title: t.title.slice(0, 300),
    text: t.text.slice(0, 4000),
    state: t.state,
    ...(t.approval && t.state === "waiting" ? { needsApproval: { name: t.approval.name } } : {}),
    ...(t.stopped && t.state === "working" ? { stopped: { by: t.stopped.by.slice(0, 100), at: t.stopped.at } } : {}),
    ...(t.replyCount && t.replyCount > 0
      ? {
          replyCount: t.replyCount,
          ...(t.lastReply ? { lastReply: { at: t.lastReply.at, by: t.lastReply.by.slice(0, 100) } } : {}),
        }
      : {}),
    ...(t.documents && t.documents.length > 0
      ? {
          documents: t.documents.slice(0, TASK_DOCUMENTS_MAX).map((d) => ({
            kind: d.kind,
            id: d.id.slice(0, 200),
            title: d.title.slice(0, 200),
            updatedAt: d.updatedAt,
          })),
        }
      : {}),
    ...(t.paused ? { paused: { at: t.paused.at } } : {}),
    ...(t.failures && t.failures > 0 ? { failures: t.failures } : {}),
    ...(t.needsYou ? { needsYou: { reason: t.needsYou.reason.slice(0, TASK_TEXT_MAX), at: t.needsYou.at } } : {}),
    ...(t.files && t.files.length > 0
      ? {
          files: t.files.slice(0, TASK_FILES_MAX).map((f) => ({
            name: f.name.slice(0, TASK_FILE_NAME_MAX),
            bytes: f.bytes,
            by: f.by.slice(0, 100),
          })),
        }
      : {}),
    ...(t.plan ? { plan: { state: t.plan.state } } : {}),
    ...(t.planMode
      ? { planMode: { first: t.planMode.first, by: t.planMode.by, reason: t.planMode.reason.slice(0, TASK_TEXT_MAX) } }
      : {}),
    ...(t.parentTaskId ? { parentTaskId: t.parentTaskId.slice(0, 80) } : {}),
    ...(t.result ? { result: t.result.slice(0, 1000) } : {}),
    ...(readTaskMilestoneCard(t.milestoneCard) ? { milestoneCard: readTaskMilestoneCard(t.milestoneCard)! } : {}),
    ...(cardDocOf(t.card) ? { card: cardDocOf(t.card)! } : {}),
    ...(readRefusals(t.refusals).length > 0 ? { refusals: readRefusals(t.refusals) } : {}),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}
