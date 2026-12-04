// The one definition of the Pond wire constants (roles, states, id shapes, relay document kinds), Node-free: the daemon,
// the web app and (through scripts/gen-relay-wire.ts) the relay read these. Must not import node:* or hold behaviour.

export type Role = "owner" | "member" | "viewer";
export const ROLES: readonly Role[] = ["owner", "member", "viewer"];

/** One spelling per state: the declined state is `declined` (never `denied`). */
export type InviteState = "pending" | "joined" | "declined" | "expired" | "withdrawn";
export const INVITE_STATES: readonly InviteState[] = ["pending", "joined", "declined", "expired", "withdrawn"];

/** Later spec: `paused` joins this list when Tasks can be paused (not on the wire yet). */
export type TaskState = "waiting" | "working" | "blocked" | "done" | "dropped";
export const TASK_STATES: readonly TaskState[] = ["waiting", "working", "blocked", "done", "dropped"];

export type ThreadState = "idle" | "working" | "waiting" | "error";
export const THREAD_STATES: readonly ThreadState[] = ["idle", "working", "waiting", "error"];

/** A Pond (channel) id: 22-64 URL-safe characters (the daemon makes 22). */
export const POND_ID = /^[A-Za-z0-9_-]{22,64}$/;
/** A member, user or device id: 1-64 URL-safe characters. */
export const MEMBER_ID = /^[A-Za-z0-9_-]{1,64}$/;
/** A document id inside a channel kind: 1-80 URL-safe characters. */
export const DOC_ID = /^[A-Za-z0-9_-]{1,80}$/;
/** How an ask is answered (13.7a): one of two buttons, one of several, or typed words. */
export type AskFormat = "yesno" | "choices" | "text";
export const ASK_FORMATS: readonly AskFormat[] = ["yesno", "choices", "text"];
/** How soon the person is needed (13.7a): `now` blocks the duck and notifies; `whenever` can wait. */
export type AskUrgency = "now" | "whenever";
export const ASK_URGENCIES: readonly AskUrgency[] = ["now", "whenever"];
/** What an ask carries when nobody said (13.7a). */
export const ASK_DEFAULT_URGENCY: AskUrgency = "now";
/** The fewest and most options a `choices` ask takes. */
export const ASK_CHOICES_MIN = 2;
export const ASK_CHOICES_MAX = 8;

/** An optional idempotency key on a command, a Member's ask, an inbox document or a Room post: 8-80 URL-safe characters. */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{8,80}$/;
/** A valid key, or undefined: a missing, mistyped or odd key is dropped and the document it rides on still reads. */
export const readKey = (v: unknown): string | undefined =>
  typeof v === "string" && IDEMPOTENCY_KEY.test(v) ? v : undefined;

/** The loose address shape the relay checks (no spaces, one @); `EMAIL_STRICT` is the deliverable check mail.js adds. */
export const EMAIL_SHAPE = /^[^\s@]{1,64}@[^\s@]{1,255}$/;
/** The stricter deliverable address check the invitation mail uses. */
export const EMAIL_STRICT =
  /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** Trim and lower-case an address; null and undefined give "" (the null-safe form people.js has). */
export const normEmail = (e: unknown): string =>
  String(e ?? "")
    .trim()
    .toLowerCase();

/**
 * Tags on a relay document kind. `feed`: stamped into the Pond feed. `pond`: belongs to Ponds (every other kind is the
 * iPhone's, the voice add-on's or history). `write-scope`: a guest's token may write it. `relay-owned`: no Pond token
 * may touch it. `room-content`: the Room's posts (blob references and the Room byte cap count these). `no-key-put`: the
 * relay key itself never PUTs it.
 * `channel-feed`: a write in the Mac's own channel is stamped with the channel's seq (metadata only, never the document) and
 * announced on `squeak-live` as `{channel, seq, kind}` (ADR 0011, "What moves" 1).
 */
export type KindTag = "feed" | "pond" | "write-scope" | "relay-owned" | "room-content" | "no-key-put" | "channel-feed";

/**
 * Every relay document kind, in kinds.json order (the generated file keeps this order byte for byte).
 *
 * Later specs, not here yet: kinds `access-request` / `access-answer` (a person asks for access; the Owner answers),
 * a document `key` and `author` field (who wrote it), and the Task state `paused`.
 */
export const RELAY_KINDS: ReadonlyArray<{ kind: string; tags: readonly KindTag[] }> = [
  { kind: "state", tags: ["channel-feed"] },
  { kind: "commands", tags: ["channel-feed"] },
  { kind: "results", tags: ["channel-feed"] },
  { kind: "live", tags: ["channel-feed"] },
  { kind: "media", tags: [] },
  { kind: "voice", tags: [] },
  { kind: "voiceresult", tags: [] },
  { kind: "voicedir", tags: [] },
  { kind: "voiceup", tags: [] },
  { kind: "voicedown", tags: [] },
  { kind: "voicepair", tags: [] },
  { kind: "pond", tags: ["feed", "pond"] },
  { kind: "members", tags: ["feed", "pond"] },
  { kind: "joins", tags: ["feed", "pond", "write-scope"] },
  { kind: "threads", tags: ["feed", "pond"] },
  { kind: "tevents", tags: ["feed", "pond"] },
  { kind: "holds", tags: ["feed", "pond", "write-scope"] },
  { kind: "tcmds", tags: ["feed", "pond", "write-scope"] },
  { kind: "keys", tags: ["feed", "pond"] },
  { kind: "room", tags: ["feed", "pond", "room-content"] },
  { kind: "rposts", tags: ["feed", "pond", "write-scope", "room-content"] },
  { kind: "rtasks", tags: ["feed", "pond"] },
  { kind: "memory", tags: ["feed", "pond"] },
  { kind: "roomnote", tags: ["feed", "pond", "no-key-put"] },
  { kind: "devreqs", tags: ["relay-owned", "no-key-put"] },
  { kind: "devresults", tags: ["relay-owned"] },
  { kind: "cliq", tags: [] },
  { kind: "hist", tags: ["channel-feed"] },
];

export const kindsWith = (tag: KindTag): string[] => RELAY_KINDS.filter((k) => k.tags.includes(tag)).map((k) => k.kind);
