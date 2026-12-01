/**
 * Ponds (docs/ponds.md): the shapes that cross the wire or the host routes, with the checks every reader
 * applies to a document it opened. A document that fails its check is dropped, never repaired.
 */

import { memberIdOf as memberIdOfKey } from "./crypto.js";
import { MAX_PATHS, readNeedsYouOrder } from "../shared/pond-documents.js";
import { readPolicy, type PondPolicy } from "./permissions.js";

export {
  COMMAND_KINDS,
  MAX_DIFF_BYTES,
  MAX_PARTICIPANTS,
  MAX_PATHS,
  MAX_TEXT,
  readCommand,
  readHold,
  readMemberAct,
  readNeedsYouOrder,
  readThread,
  readThreadEvent,
  readThreadStatus,
  sortParticipants,
  type ChangedFiles,
  type CommandDoc,
  type CommandKind,
  type Hold,
  type MemberAct,
  type PondThread,
  type ThreadEvent,
  type ThreadEventBody,
  type ThreadNeedsYou,
  type ThreadParticipant,
  type ThreadStatus,
} from "../shared/pond-documents.js";

export type Role = "owner" | "member" | "viewer";
export const ROLES: readonly Role[] = ["owner", "member", "viewer"];

export type ThreadState = "idle" | "working" | "waiting" | "error";
export const THREAD_STATES: readonly ThreadState[] = ["idle", "working", "waiting", "error"];

/** `pond` / `meta`. The owner's public key is pinned by every invite, so nobody else can speak for the pond. */
export interface PondMeta {
  id: string;
  name: string;
  /** The owner's member id. */
  owner: string;
  ownerKey: string;
  gitRemote?: string;
  created: number;
  /** The Pond policy the Owner set (docs/adr/0006-pond-policy.md); absent on an older Pond, which reads as the defaults. */
  policy?: PondPolicy;
}

export interface MemberDoc {
  id: string;
  name: string;
  /** P-256, x963, base64. */
  publicKey: string;
  role: Role;
  /** The member's machine; null for a web guest, who has none and cannot start own threads. */
  nest: string | null;
  /** "mac" (default) or "web": a browser with WebCrypto. */
  client?: "mac" | "web";
  addedAt: number;
  /** The account's email: shown under the name and on hover, never a name by itself. Written by an owner's Mac. */
  email?: string;
  /** A seam for Catalyst sign-in; unused today. */
  accountId?: string;
  /**
   * The member's other devices (docs/ponds.md, "Members are accounts"): added by the owner's Mac for a device signed in to
   * the same account as `accountId`. `publicKey` above is device number one. Absent on every older document.
   */
  devices?: MemberDevice[];
  /** The primary key (`publicKey`) was removed on its own; the devices above carry on. Never set without `devices`. */
  primaryRetired?: true;
  /**
   * The Owner's document only (13.7c): the ids of the Duck documents and `access:<key>` asks that wait on the Owner, in the
   * one order (`now` before `whenever`, then newest first), written by the Owner's Mac from `Room.needsYouOrder`. Absent
   * when nothing waits and on every older document. A Member's document never carries it.
   */
  needsYouOrder?: string[];
}

/** One more device of a member: its own key, the same member (permissions, role and caps are the member's). */
export interface MemberDevice {
  /** `memberIdOf(publicKey)`: derived from the key, never claimed. */
  id: string;
  publicKey: string;
  /** The key a pond key is sealed to; equals `publicKey` for every client today. */
  boxKey: string;
  client: "mac" | "web" | "ios";
  nest?: string | null;
  addedAt: number;
}

export const MAX_DEVICES_PER_MEMBER = 8;

/** One device of a member as a flat list: the primary key first, then `devices`, minus a retired primary. */
export function devicesOf(member: MemberDoc): MemberDevice[] {
  const primary: MemberDevice[] = member.primaryRetired
    ? []
    : [
        {
          id: member.id,
          publicKey: member.publicKey,
          boxKey: member.publicKey,
          client: member.client ?? "mac",
          nest: member.nest,
          addedAt: member.addedAt,
        },
      ];
  return [...primary, ...(member.devices ?? [])];
}

/** The keys whose signature counts as this member (undefined member: none). */
export function keysOfMember(member: MemberDoc | undefined | null): string[] {
  return member ? devicesOf(member).map((d) => d.publicKey) : [];
}

/** The member a device key id belongs to: its own id, or one of its devices. */
export function memberOfDevice(members: Map<string, MemberDoc>, deviceId: string): MemberDoc | undefined {
  const direct = members.get(deviceId);
  if (direct && !direct.primaryRetired) return direct;
  for (const m of members.values()) if ((m.devices ?? []).some((d) => d.id === deviceId)) return m;
  return undefined;
}

/** What a Ripple is about, so a surface can filter without reading its words. Absent on older Ripples and unsorted ones. */
/** A ripple's `ref` that starts with this says the Owner allowed that request (the Room line id is `ln-ok-<key>`, not a decline). */
export const ALLOWED_REF = "ok:";
/** The same, for Allow once: the Member's Mac still hears it (`ln-ok-<key>`), but it is a quiet signal, never a line in the Room (13.6). */
export const ALLOWED_ONCE_REF = "ok1:";

export const RIPPLE_KINDS = [
  "finished",
  "failed",
  "needs_you",
  "joined",
  "question",
  "left",
  "invite",
  "archived",
  "created",
  "private",
  "other",
] as const;
export type RippleKind = (typeof RIPPLE_KINDS)[number];

export interface Ripple {
  id: string;
  at: number;
  /** The member whose key signed it. */
  actor: string;
  /** Never repeats the actor's name: a surface draws "<actorName or You> <text>". */
  text: string;
  /** Written by this Mac on another member's behalf (their answer, their joining): who it is about. */
  onBehalf?: { id: string; name: string };
  /** Optional: Ripples written before kinds existed have none. An unknown kind reads as absent. */
  kind?: RippleKind;
  /** The request this Ripple answers (a declined Duck start: the Member's Mac drops that request from its waiting list). */
  ref?: string;
}

export interface PresenceDoc {
  memberId: string;
  online: boolean;
  viewing?: string;
  typing?: string;
  /** When it was written (absent from an older writer: `until` minus PRESENCE_MS). */
  at?: number;
  until: number;
}

/** A Duck's messages and short step lines stay in the cloud this long (a Member can see what it did in the last 30 days). */
export const DUCK_HISTORY_MS = 30 * 24 * 3_600_000;
/** A safety ceiling on events kept per thread; the 30 days above is the rule. */
export const KEEP_EVENTS = 5000;

/** One answer to a `diff` command: written by the starter's Mac beside the thread's events, deleted after `DIFF_RESULT_TTL_MS`. */
export interface DiffResult {
  /** The command's id. */
  id: string;
  threadId: string;
  /** The member who asked (anyone in the pond can read the document; it says who it was for). */
  to: string;
  at: number;
  expiresAt: number;
  /** Always present: what changed, per file (up to 200). */
  files: Array<{ path: string; changes?: number }>;
  summary?: { files: number; added: number; removed: number };
  /** The one file's patch the member asked for, up to `MAX_DIFF_RESULT_BYTES` of text. */
  patch?: { path: string; text: string; truncated: boolean };
}

/**
 * The owner's artifacts for a member (`artifacts` lists, `artifact` fetches one file). Pond-level commands: no thread.
 * Answers are sealed, owner-signed documents in `tevents` (`art-r<command id>`, and `art-r<command id>-<n>` for a file's
 * chunks: a relay document holds under 900 KB, so a file travels in pieces). All of them live `ARTIFACT_RESULT_TTL_MS`.
 */
export const ARTIFACT_RESULT_TTL_MS = 10 * 60_000;
/** Largest file the owner's Mac hands to a member. */
export const MAX_ARTIFACT_BYTES = 25 * 1024 * 1024;
/** A chunk's raw bytes: base64 twice (the value, then the sealed box) must stay under the relay's 900 KB box. */
export const ARTIFACT_CHUNK_BYTES = 360 * 1024;
export const MAX_ARTIFACT_ITEMS = 150;
/** Files one member may ask for per pond per hour. */
export const ARTIFACT_FETCH_PER_HOUR = 30;
/** An artifact's id on the wire: a hash of its path on the owner's Mac, never the path itself. */
export const ARTIFACT_ID = /^[a-f0-9]{16}$/;

export interface SharedArtifact {
  /** The wire id (see `ARTIFACT_ID`). */
  path: string;
  name: string;
  kind: string;
  duckName?: string;
  branch?: string;
  source: "shown" | "found";
  modifiedAt: number;
  size: number;
}

export interface ArtifactsResult {
  /** The command's id. */
  id: string;
  /** The member who asked. */
  to: string;
  at: number;
  expiresAt: number;
  ownerName?: string;
  items: SharedArtifact[];
  /** A plain sentence when the owner's Mac refused the request (a file gone, too large). */
  error?: string;
  /** Present for an `artifact` command: the file sent, in `chunks` documents. */
  file?: { path: string; name: string; kind: string; size: number; chunks: number; sha256: string };
}

export function readArtifactsResult(v: unknown): ArtifactsResult | null {
  if (!rec(v) || !rec(v.artifacts)) return null;
  const r = v.artifacts;
  if (!s(r.id, 80) || !s(r.to, 64) || !n(r.at) || !n(r.expiresAt) || !Array.isArray(r.items)) return null;
  const items: SharedArtifact[] = [];
  for (const i of r.items.slice(0, MAX_ARTIFACT_ITEMS)) {
    if (!rec(i) || !s(i.path, 16) || !ARTIFACT_ID.test(i.path) || !s(i.name, 300) || !s(i.kind, 20)) continue;
    if (!n(i.modifiedAt) || !n(i.size) || (i.source !== "shown" && i.source !== "found")) continue;
    items.push({
      path: i.path,
      name: i.name,
      kind: i.kind,
      source: i.source,
      modifiedAt: i.modifiedAt,
      size: i.size,
      ...(s(i.duckName, 120) ? { duckName: i.duckName } : {}),
      ...(s(i.branch, 200) ? { branch: i.branch } : {}),
    });
  }
  const f = r.file;
  const file =
    rec(f) &&
    s(f.path, 16) &&
    ARTIFACT_ID.test(f.path) &&
    s(f.name, 300) &&
    s(f.kind, 20) &&
    n(f.size) &&
    n(f.chunks) &&
    f.size <= MAX_ARTIFACT_BYTES &&
    f.chunks >= 0 &&
    f.chunks <= Math.ceil(MAX_ARTIFACT_BYTES / ARTIFACT_CHUNK_BYTES) &&
    s(f.sha256, 64)
      ? { path: f.path, name: f.name, kind: f.kind, size: f.size, chunks: f.chunks, sha256: f.sha256 }
      : undefined;
  return {
    id: r.id,
    to: r.to,
    at: r.at,
    expiresAt: r.expiresAt,
    ...(s(r.ownerName, 120) ? { ownerName: r.ownerName } : {}),
    items,
    ...(s(r.error, 200) ? { error: r.error } : {}),
    ...(file ? { file } : {}),
  };
}

/** One piece of a file: `{ chunk: { id, n, data } }`, `data` base64 of up to `ARTIFACT_CHUNK_BYTES` bytes. */
export function readArtifactChunk(v: unknown): { id: string; n: number; data: string } | null {
  if (!rec(v) || !rec(v.chunk)) return null;
  const c = v.chunk;
  if (!s(c.id, 80) || !n(c.n) || !s(c.data, 700_000)) return null;
  return { id: c.id, n: c.n, data: c.data };
}

export const MAX_DIFF_RESULT_BYTES = 1024 * 1024;
export const DIFF_RESULT_TTL_MS = 10 * 60_000;
/** Threads one member may ask an owner's Mac to start in an hour. */
export const START_PER_HOUR = 10;

export function readDiffResult(v: unknown): DiffResult | null {
  if (!rec(v) || !rec(v.result)) return null;
  const r = v.result;
  if (!s(r.id, 80) || !s(r.threadId, 80) || !s(r.to, 64) || !n(r.at) || !n(r.expiresAt) || !Array.isArray(r.files))
    return null;
  const files: DiffResult["files"] = [];
  for (const f of r.files.slice(0, MAX_PATHS)) {
    if (rec(f) && s(f.path, 500)) files.push({ path: f.path, ...(n(f.changes) ? { changes: f.changes } : {}) });
  }
  const sum = r.summary;
  const patch = r.patch;
  return {
    id: r.id,
    threadId: r.threadId,
    to: r.to,
    at: r.at,
    expiresAt: r.expiresAt,
    files,
    ...(rec(sum) && n(sum.files) && n(sum.added) && n(sum.removed)
      ? { summary: { files: sum.files, added: sum.added, removed: sum.removed } }
      : {}),
    ...(rec(patch) && s(patch.path, 500) && s(patch.text, MAX_DIFF_RESULT_BYTES)
      ? { patch: { path: patch.path, text: patch.text, truncated: patch.truncated === true } }
      : {}),
  };
}

export const MAX_COMMAND_LIFE_MS = 10 * 60_000;
export const MAX_SKEW_MS = 2 * 60_000;
/** A hold on a question lapses this long after its last renewal. */
export const HOLD_MS = 2 * 60_000;
export const PRESENCE_MS = 60_000;
/** A member is online while their presence heartbeat is younger than this. */
export const ONLINE_MS = 45_000;

const rec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const s = (v: unknown, max = 500): v is string => typeof v === "string" && v.length <= max;
const n = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** Document ids the stores accept (`[A-Za-z0-9_-]{1,80}`). */
export const DOC_ID = /^[A-Za-z0-9_-]{1,80}$/;
export const POND_ID = /^[A-Za-z0-9_-]{22,64}$/;

export const isRole = (v: unknown): v is Role => typeof v === "string" && (ROLES as readonly string[]).includes(v);

export function readMeta(v: unknown): PondMeta | null {
  if (!rec(v) || !s(v.id, 64) || !s(v.name, 200) || !s(v.owner, 64) || !s(v.ownerKey, 200) || !n(v.created))
    return null;
  if (v.gitRemote !== undefined && !s(v.gitRemote, 500)) return null;
  return {
    id: v.id,
    name: v.name,
    owner: v.owner,
    ownerKey: v.ownerKey,
    created: v.created,
    ...(v.gitRemote ? { gitRemote: v.gitRemote as string } : {}),
    ...(v.policy !== undefined ? { policy: readPolicy(v.policy) } : {}),
  };
}

export function readMember(v: unknown): MemberDoc | null {
  if (!rec(v) || !s(v.id, 64) || !s(v.name, 100) || !s(v.publicKey, 200) || !isRole(v.role)) return null;
  if (!(v.nest === null || s(v.nest, 100)) || (v.client !== undefined && v.client !== "mac" && v.client !== "web"))
    return null;
  if (!n(v.addedAt)) return null;
  return {
    id: v.id,
    name: v.name,
    publicKey: v.publicKey,
    role: v.role,
    nest: v.nest,
    ...(v.client ? { client: v.client } : {}),
    addedAt: v.addedAt,
    ...(typeof v.accountId === "string" ? { accountId: v.accountId } : {}),
    ...(s(v.email, 200) ? { email: v.email as string } : {}),
    ...(Array.isArray(v.devices) && v.devices.length > 0 ? { devices: readDevices(v.devices) } : {}),
    ...(v.primaryRetired === true && Array.isArray(v.devices) && v.devices.length > 0
      ? { primaryRetired: true as const }
      : {}),
    ...(v.role === "owner" && readNeedsYouOrder(v.needsYouOrder).length > 0
      ? { needsYouOrder: readNeedsYouOrder(v.needsYouOrder) }
      : {}),
  };
}

function readDevices(list: unknown[]): MemberDevice[] {
  const out: MemberDevice[] = [];
  const seen = new Set<string>();
  for (const d of list.slice(0, MAX_DEVICES_PER_MEMBER)) {
    if (!rec(d) || !s(d.id, 64) || !s(d.publicKey, 200) || !s(d.boxKey, 200) || !n(d.addedAt)) continue;
    if (d.client !== "mac" && d.client !== "web" && d.client !== "ios") continue;
    if (!(d.nest === undefined || d.nest === null || s(d.nest, 100))) continue;
    // An id is derived from the key: a document that claims another is not trusted.
    if (memberIdOfKey(d.publicKey) !== d.id || seen.has(d.id)) continue;
    seen.add(d.id);
    out.push({
      id: d.id,
      publicKey: d.publicKey,
      boxKey: d.boxKey,
      client: d.client,
      ...(d.nest !== undefined ? { nest: d.nest } : {}),
      addedAt: d.addedAt,
    });
  }
  return out;
}

/** What the relay writes beside a pond when a device of a member's account asks to be added (relay-owned, plain JSON). */
export interface DeviceRequestDoc {
  reqId: string;
  userId: string;
  email: string;
  name: string;
  publicKey: string;
  boxKey: string;
  client: "mac" | "web" | "ios";
  nest: string | null;
  at: number;
}

/** The relay's note that an account removed a device (relay-owned, plain JSON, in the Pond's `devreqs`). */
export function readDeviceGone(v: unknown): { deviceId: string; userId: string } | null {
  if (!rec(v) || v.v !== 1 || v.gone !== true || !s(v.reqId, 64) || !s(v.userId, 64)) return null;
  return { deviceId: v.reqId, userId: v.userId };
}

/** The relay's note that the Owner (or a leaving Member) changed a Pond's People from the web (relay-owned, in `devreqs`). */
export interface PeopleNote {
  reqId: string;
  userId: string;
  act: "remove" | "leave" | "role" | "delete";
  role?: "member" | "viewer";
}

export function readPeopleNote(v: unknown): PeopleNote | null {
  if (!rec(v) || v.v !== 1 || !s(v.reqId, 64) || !s(v.userId, 64)) return null;
  if (v.act !== "remove" && v.act !== "leave" && v.act !== "role" && v.act !== "delete") return null;
  if (v.act === "role" && v.role !== "member" && v.role !== "viewer") return null;
  return {
    reqId: v.reqId,
    userId: v.userId,
    act: v.act,
    ...(v.act === "role" ? { role: v.role as "member" | "viewer" } : {}),
  };
}

export function readDeviceRequest(v: unknown): DeviceRequestDoc | null {
  if (!rec(v) || v.v !== 1 || !s(v.reqId, 64) || !s(v.userId, 64) || !s(v.publicKey, 200) || !s(v.boxKey, 200))
    return null;
  if (!n(v.at) || (v.client !== "mac" && v.client !== "web" && v.client !== "ios")) return null;
  if (!(v.nest === null || s(v.nest, 100))) return null;
  return {
    reqId: v.reqId,
    userId: v.userId,
    email: typeof v.email === "string" ? v.email.slice(0, 200) : "",
    name: typeof v.name === "string" ? v.name.slice(0, 100) : "",
    publicKey: v.publicKey,
    boxKey: v.boxKey,
    client: v.client,
    nest: v.nest,
    at: v.at,
  };
}

export function readRipple(v: unknown): Ripple | null {
  if (!rec(v) || !s(v.id, 80) || !n(v.at) || !s(v.actor, 64) || !s(v.text, 500)) return null;
  const who = v.onBehalf;
  const onBehalf = rec(who) && s(who.id, 64) && s(who.name, 100) ? { id: who.id, name: who.name } : null;
  const kind = (RIPPLE_KINDS as readonly unknown[]).includes(v.kind) ? (v.kind as RippleKind) : null;
  return {
    id: v.id,
    at: v.at,
    actor: v.actor,
    text: v.text,
    ...(onBehalf ? { onBehalf } : {}),
    ...(kind ? { kind } : {}),
    ...(s(v.ref, 80) ? { ref: v.ref as string } : {}),
  };
}

export function readPresence(v: unknown): PresenceDoc | null {
  if (!rec(v) || !s(v.memberId, 64) || typeof v.online !== "boolean" || !n(v.until)) return null;
  return {
    memberId: v.memberId,
    online: v.online,
    until: v.until,
    ...(n(v.at) ? { at: v.at } : {}),
    ...(s(v.viewing, 80) && v.viewing ? { viewing: v.viewing } : {}),
    ...(s(v.typing, 80) && v.typing ? { typing: v.typing } : {}),
  };
}

export class FlotillaError extends Error {
  constructor(
    message: string,
    readonly status = 400,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
