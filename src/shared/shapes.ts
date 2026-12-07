// Message shapes the web app and the daemon agree on, with a reader for each that accepts only what it can draw. Only the
// shapes the web needs today are here; the daemon's channel documents move in as web screens need them (never copied twice).

import type { ChatRollup } from "./chat-status.js";

/** What `GET /me` says about a signed-in account (name and email come from sign-in and are not editable). */
export interface AccountInfo {
  userId: string;
  name: string;
  email: string;
}

export type InviteState = "pending" | "joined" | "declined" | "expired" | "withdrawn";
const INVITE_STATES: readonly string[] = ["pending", "joined", "declined", "expired", "withdrawn"];

/** What an invite link shows before sign-in: who invited you, to which Pond, who is in it, for which (masked) address. */
export interface InvitePreview {
  inviter: string;
  pond: string;
  /** First names of the Pond's members, at most 10. */
  members: string[];
  state: InviteState;
  /** The invited address masked ("a***@g***.com"); the full address is never sent. */
  masked: string;
  /** Epoch milliseconds. */
  expiresAt: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown, max = 200): string | null =>
  typeof value === "string" && value.length > 0 && value.length <= max ? value : null;

export function parseAccountInfo(value: unknown): AccountInfo | null {
  if (!isRecord(value)) return null;
  const userId = text(value["userId"] ?? value["id"], 100);
  const email = text(value["email"], 320);
  if (!userId || !email) return null;
  return { userId, email, name: text(value["name"]) ?? email };
}

export function parseInvitePreview(value: unknown): InvitePreview | null {
  if (!isRecord(value)) return null;
  const inviter = text(value["inviter"], 100);
  const pond = text(value["pond"], 100);
  const state = value["state"];
  const masked = typeof value["masked"] === "string" && value["masked"].length <= 320 ? value["masked"] : "";
  const expiresAt = value["expiresAt"];
  if (!inviter || !pond || typeof state !== "string" || !INVITE_STATES.includes(state)) return null;
  if (typeof expiresAt !== "number" || !Number.isFinite(expiresAt)) return null;
  const members = Array.isArray(value["members"])
    ? value["members"].flatMap((m) => text(m, 100) ?? []).slice(0, 10)
    : [];
  return { inviter, pond, members, state: state as InviteState, masked, expiresAt };
}

/** The room a person was in when they had to sign in: a path in the app, never a full URL (no open redirect). */
export function isAppRoute(value: unknown): value is string {
  return (
    typeof value === "string" && /^\/[A-Za-z0-9/_~.-]*$/.test(value) && !value.includes("//") && value.length <= 200
  );
}

// ---- The Pond list (issue #136, reshaped in #137): what the relay may say about an account's Ponds is metadata only. The cloud never
// reads content (ADR 0005), so a Pond's summary line, its working and waiting marks and Needs you are worked out in the browser from
// the Pond's decrypted documents; the relay sends ids, names, roles, the owner, invitations, how far the change feed has got and counts. ----

export type PondRole = "owner" | "member" | "viewer";

export interface PondSummary {
  pondId: string;
  name: string;
  /** Whose Pond it is (first name); the web draws their avatar on a Pond that is not yours. */
  ownerName: string;
  /** The Owner Mac's signing key (x963 base64) the Pond is pinned to: what the web checks a key grant's signature against. */
  ownerKey: string;
  /** True when this account owns it. */
  mine: boolean;
  role: PondRole;
  /** Other people are in it (the filter's "Shared"). */
  shared: boolean;
  /** Epoch ms of the Pond's newest change (the time of the last feed row, never its content); the list is newest first by it. */
  lastActivityAt: number;
  /** The newest `seq` in the Pond's change feed: unread is this beyond what this browser last opened. */
  seqHead: number;
  counts: { members: number; ducks: number };
  /** The Owner deleted the Pond (the relay keeps the row a week): the list drops it and an open one says "<name> was deleted." */
  deleted?: true;
}

/** An invitation waiting on this account: Join or Decline. */
export interface Invitation {
  inviteId: string;
  pondName: string;
  inviterName: string;
  /** Epoch ms the invitation was sent. */
  at: number;
}

export interface PondsOverview {
  ponds: PondSummary[];
  invitations: Invitation[];
}

const ROLES: readonly string[] = ["owner", "member", "viewer"];
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) ? value : null);
const count = (value: unknown): number | null => {
  const n = num(value);
  return n !== null && n >= 0 && Number.isInteger(n) ? n : null;
};
const list = <T>(value: unknown, read: (item: unknown) => T | null): T[] =>
  Array.isArray(value) ? value.flatMap((item) => read(item) ?? []) : [];

function parsePondSummary(value: unknown): PondSummary | null {
  if (!isRecord(value)) return null;
  const pondId = text(value["pondId"], 100);
  const name = text(value["name"]);
  const ownerName = text(value["ownerName"], 100);
  const ownerKey = text(value["ownerKey"], 200);
  const lastActivityAt = num(value["lastActivityAt"]);
  const seqHead = count(value["seqHead"]);
  const counts = isRecord(value["counts"]) ? value["counts"] : {};
  const role = value["role"];
  if (!pondId || !name || !ownerName || !ownerKey || lastActivityAt === null || seqHead === null) return null;
  if (typeof role !== "string" || !ROLES.includes(role)) return null;
  return {
    pondId,
    name,
    ownerName,
    ownerKey,
    mine: value["mine"] === true,
    role: role as PondRole,
    shared: value["shared"] === true,
    lastActivityAt,
    seqHead,
    counts: { members: count(counts["members"]) ?? 0, ducks: count(counts["ducks"]) ?? 0 },
    ...(value["deleted"] === true ? { deleted: true as const } : {}),
  };
}

function parseInvitation(value: unknown): Invitation | null {
  if (!isRecord(value)) return null;
  const inviteId = text(value["inviteId"], 100);
  const pondName = text(value["pondName"]);
  const inviterName = text(value["inviterName"], 100);
  const at = num(value["at"]);
  return inviteId && pondName && inviterName && at !== null ? { inviteId, pondName, inviterName, at } : null;
}

/** `GET /account/overview`: anything that cannot be drawn is dropped, never a half row; any content field is ignored. */
export function parsePondsOverview(value: unknown): PondsOverview | null {
  if (!isRecord(value)) return null;
  return {
    ponds: list(value["ponds"], parsePondSummary).slice(0, 200),
    invitations: list(value["invitations"], parseInvitation).slice(0, 50),
  };
}

/** A Pond's Memory as `/state.pondMemory[pondId]` carries it (spec 10): Duck-added entries since this person last opened it. */
export interface PondMemoryWire {
  unseen: number;
}

/**
 * One Duck's row on a Pond's Board as `/state.pondBoard[pondId]` carries it (spec 30): what it is on, where it works and
 * whether it is working, blocked or idle. The daemon computes it; surfaces only draw. Private Ducks have no row.
 */
export interface PondBoardRowWire {
  duckId: string;
  goal: string;
  stream: string;
  paths: string[];
  status: "working" | "blocked" | "idle";
  blockedOn?: string;
  taskId?: string;
  updatedAt: number;
}

/** What one Duck of a Stream is doing: working, waiting on a person, open and idle, or Closed (`ducks.state`). */
export type StreamDuckState = "working" | "needs_you" | "open" | "closed";

/** One Duck of a Stream with its state, so a surface draws the count, the avatars and the click from one list. */
export interface StreamDuckWire {
  id: string;
  name: string;
  colourSeed: string;
  state: StreamDuckState;
  /** Host-written: "Working", "Needs you", "Idle 4m", "Closed 3d ago". */
  statusLine: string | null;
  /** Epoch ms. */
  lastActiveAt: number | null;
  currentSessionId: string | null;
  /** The Duck's current task one-liner (work-state's `now`); null when it has none. */
  now: string | null;
  /** The Task it holds; null when none. */
  taskId: string | null;
}

/** Active: a Duck is open, work is uncommitted, or unmerged commits are recent (or it is Main). Everything else is Finished. */
export type StreamPhase = "active" | "finished";

/**
 * One Stream of a Pond as `/state.pondStreams[pondId]` carries it (spec 11): Main first (id "main"), then Streams by
 * activity. `ducks` are Duck ids (a Duck in several Streams is in each); the surface draws, it groups nothing itself.
 */
export interface PondStreamWire {
  id: string;
  name: string;
  branch: string;
  main: boolean;
  ducks: string[];
  status: ChatRollup;
  /** Changed lines against HEAD; 0 until the host's background Git read has run. */
  added: number;
  removed: number;
  /** False for a working copy only Git knows about (made outside Squeak): joining it gives it a row. */
  hasRow: boolean;
  /** The working copy's folder (so a surface can open it); null for Main. */
  path: string | null;
  /** Newest chat activity of its Ducks (epoch ms). */
  lastActiveAt: number;
  /** Commits ahead of / behind origin/<default branch>; null until the host's background Git read has run, or with no base to compare. Optional: an older daemon omits it. */
  aheadOfBase?: number | null;
  behindBase?: number | null;
  /** Files with uncommitted changes in the working copy (0 until read). */
  dirtyFiles?: number;
  /** The branch's pull request, when GitHub gave one; absent when none is known. */
  pr?: StreamPrWire;
  /** Main's entry only (the payload is an array, so a Pond-level count rides on Main): how many merged, clean, chat-free copies `POST /native/ponds/<id>/streams/clean-landed` would remove. */
  landedLeftovers?: number;
  /** EVERY Duck of the Stream: open ones (working, needs_you, open) newest first, then Closed ones newest first. `ducks` has the same ids in the same order. Optional: an older daemon omits it. */
  duckList?: StreamDuckWire[];
  /** `duckList` not Closed / Closed. */
  openDucks?: number;
  closedDucks?: number;
  /** Main is always "active". */
  phase?: StreamPhase;
  /** Why it is Active or Finished (`stream-lifecycle.ts`); absent while Git has not been read. */
  phaseReason?:
    | "main"
    | "open-duck"
    | "uncommitted"
    | "recent-unmerged"
    | "merged"
    | "stale"
    | "no-commits"
    | "missing";
  /** Finished AND the folder exists (with a working Git link) AND no running Duck AND a clean tree: what "Clean up" would remove. */
  canCleanUp?: boolean;
  /** Main's entry only: how many Streams are in phase finished (what `POST /native/ponds/<id>/streams/clean-finished` works on). */
  finishedCount?: number;
}

/** A Stream's pull request as `PondStreamWire.pr` carries it. */
export interface StreamPrWire {
  number: number;
  state: "open" | "merged" | "closed";
  checks: "passing" | "failing" | "running" | "none";
  /** The pull request's page on GitHub, from the same cached `gh pr view` as the state; absent when GitHub gave none. */
  url?: string;
}

/**
 * What the desk's duck is doing (spec 27, slice 27.1): the one mood value `/state.deskGlance.mood` carries. `offline`
 * is the daemon's own session host being unreachable; `idle` is awake with nothing running, `asleep` nothing open at all; a Mac that cannot reach the daemon at all draws offline itself.
 */
export type DeskMood = "asleep" | "idle" | "working" | "needs_you" | "offline" | "finished";

/** One Duck waiting on the person, in the daemon's Needs-you order (`needsYouOrder`). */
export interface DeskNeedsYouWire {
  /** The chat's key, to open it. */
  key: string;
  title: string | null;
  duckName: string | null;
  /** The directory's Pond id; null for a chat in no Pond. */
  pondId: string | null;
  reason: "approval" | "question" | "plan" | "looping" | "stalled" | "failed" | "access";
  urgency: "now" | "whenever";
  since: string | null;
  /** The question the chat closes on, when it asked one. */
  ask: string | null;
}

/** One Duck working now. */
export interface DeskWorkingDuckWire {
  key: string;
  title: string | null;
  duckName: string | null;
  /** The one-line status the row already carries. */
  line: string | null;
}

/** The Ducks working in one Pond, newest first; `pondId` null groups chats in no Pond. */
export interface DeskWorkingPondWire {
  pondId: string | null;
  ducks: DeskWorkingDuckWire[];
}

/** A Pond's Room with something unread; Ponds with nothing unread are not listed. */
export interface DeskRoomWire {
  pondId: string;
  unread: number;
  mentions: number;
}

/** A Duck's reply that just landed: the floating duck's bubble shows it when it follows a Quick message (27.11). */
export interface DeskReplyWire {
  key: string;
  title: string | null;
  duckName: string | null;
  /** The reply's own words, clipped; the daemon decides what to show. */
  text: string;
  /** When the turn ended. */
  at: string;
}

/** `/state.deskGlance`: everything the menu bar popout and the floating duck draw. Surfaces group and sort nothing. */
export interface DeskGlanceWire {
  mood: DeskMood;
  needsYou: DeskNeedsYouWire[];
  working: DeskWorkingPondWire[];
  rooms: DeskRoomWire[];
  /** Replies that landed in the last minute, newest first; the Mac matches one to the Quick message it just sent. */
  replies: DeskReplyWire[];
}
