// The Room documents of a Pond (`room` post, `rposts` inbox post, `rtasks` Task): their shapes, strict readers and the
// writers the Owner's Mac uses, Node-free so the daemon and the web read the same bytes. Must not import node:*,
// src/flotilla, src/native or src/remote; only src/shared. `flotilla/room-sync.ts` re-exports these.

import { readMemberAct, type MemberAct } from "./pond-documents.js";
import { DOC_ID, readKey, TASK_STATES, type TaskState } from "./pond-wire.js";

export type RoomPostKind = "working" | "done" | "needs" | "message" | "handoff" | "plan";
/** A Task's state: waiting (not taken up yet), working (a Duck has it), blocked (its turn did not finish), done, dropped. */
export type { TaskState };
/** What a person's posts say once they are out of a Pond: "left", or "former" once their account is gone. */
export type Standing = "left" | "former";
export const readStanding = (v: unknown): Standing | undefined => (v === "left" || v === "former" ? v : undefined);

export const ROOM_MAX_TEXT = 500;
export const ROOM_DETAIL_MAX = 4000;
/** Most canvas cards one done line carries. */
export const ROOM_CANVAS_CARDS_MAX = 6;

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
  kind: string;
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
  /** The canvases a Duck's Task made or changed (a `done` line); a Member views them, never edits. */
  canvases?: RoomCanvasDoc[];
  /** The `plan` card a person's comment is on. */
  replyTo?: string;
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
  /** A Member's other asks, which wait in the same queue (`text` is empty): leaving, ending a device, a Duck. */
  act?: MemberAct;
}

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
  parentTaskId?: string;
  result?: string;
  createdAt: number;
  updatedAt: number;
}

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
  const canvases = readCanvasDocs(v.canvases);
  const blobs = readBlobRefs(v.blobs);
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
    ...(canvases.length > 0 ? { canvases } : {}),
    ...(replyTo ? { replyTo } : {}),
    ...(blobs.length > 0 ? { blobs } : {}),
    at: v.at,
  };
}

function readCanvasDocs(v: unknown): RoomCanvasDoc[] {
  if (!Array.isArray(v)) return [];
  const out: RoomCanvasDoc[] = [];
  for (const c of v) {
    if (!rec(c) || !str(c.id, 80) || !c.id || !str(c.title, 200) || !str(c.kind, 40)) continue;
    if (!num(c.artboards) || !Number.isInteger(c.artboards) || c.artboards < 0) continue;
    out.push({ id: c.id, title: c.title, kind: c.kind, artboards: c.artboards });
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
  return {
    v: 1,
    id: v.id,
    messageId: v.messageId,
    title: v.title,
    text: v.text,
    state: v.state as TaskState,
    ...(rec(na) && typeof na.name === "string" ? { needsApproval: { name: na.name } } : {}),
    ...(stopped ? { stopped } : {}),
    ...(typeof v.parentTaskId === "string" && v.parentTaskId ? { parentTaskId: v.parentTaskId } : {}),
    ...(typeof v.result === "string" && v.result ? { result: v.result } : {}),
    createdAt: v.createdAt,
    updatedAt: v.updatedAt,
  };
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
    replyTo?: string | null;
    /** JSON, `RoomCanvasCard[]`. */
    canvases?: string | null;
  },
  ownerId?: string,
  /** `attached`: the post has pictures or files (a post of only a picture has no text); `blobs`: their cloud references, once uploaded. */
  opts: {
    attached?: boolean;
    blobs?: BlobRef[];
    standing?: ((authorId: string) => Standing | undefined) | undefined;
  } = {},
): RoomDoc | null {
  // A line Squeak says about the Pond (someone joined, left, was removed) travels as a message from Squeak.
  const line = row.authorKind === "squeak" && row.id.startsWith("ln-");
  if (row.level !== "room" || (row.authorKind !== "person" && row.authorKind !== "agent" && !line)) return null;
  const blobs = opts.blobs ?? [];
  if (!DOC_ID.test(row.id) || (!row.text && !opts.attached && blobs.length === 0)) return null;
  const canvases = canvasDocsOf(row.canvases);
  return {
    v: 1,
    seq: row.seq,
    id: row.id,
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
    text: row.text.slice(0, ROOM_MAX_TEXT * 4),
    ...(row.detail ? { detail: row.detail.slice(0, ROOM_DETAIL_MAX * 2) } : {}),
    ...(canvases.length > 0 ? { canvases } : {}),
    ...(row.replyTo && DOC_ID.test(row.replyTo) ? { replyTo: row.replyTo } : {}),
    ...(blobs.length > 0 ? { blobs } : {}),
    at: row.at,
  };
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
  createdAt: number;
  updatedAt: number;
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
    ...(t.parentTaskId ? { parentTaskId: t.parentTaskId.slice(0, 80) } : {}),
    ...(t.result ? { result: t.result.slice(0, 1000) } : {}),
    createdAt: t.createdAt,
    updatedAt: t.updatedAt,
  };
}
