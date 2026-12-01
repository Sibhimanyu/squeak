import { joinedAccess, type DirRecord } from "./directory.js";

import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { BlobRefused, type CloudStore, type WatchSource } from "../cloud/store.js";
import { newBlobId, openBlob, sealBlob } from "./blobs.js";
import { logger } from "../utils/logger.js";
import { Quota } from "../utils/quota.js";
import { flag } from "../squeak/flags.js";
import { hasRole, isOwnerMember, isOwnerRole, type PondStanding, standingOf } from "./pond-standing.js";
import type { ChannelDoc } from "../cloud/store.js";
import { type CloudLocation } from "../cloud/location.js";
import { type AskUrgency } from "../shared/pond-wire.js";
import { type AnswerChoice, type AskableAction, type MemberAsk } from "../shared/pond-documents.js";
import {
  generateMemberKey,
  memberIdOf,
  openAt,
  openFromMember,
  randomId,
  randomKey,
  sealAt,
  SecretFile,
  signedText,
  signText,
  verifyText,
} from "./crypto.js";
import {
  DEFAULT_POLICY,
  isReachDucks,
  isStartDucks,
  readPolicy,
  START_FROM_ROOM,
  VIEWERS_CANT_START,
  TALK_IN_ROOM,
  type Action,
  type CanMap,
  type Context,
  type MemberPolicyView,
  type PolicySettings,
  type PondPolicy,
} from "./permissions.js";
import { PondRegistry, readPondLocation, type PondLocation, type PondSnapshot } from "./pond-registry.js";
import { connectionOf, overallConnection, type Connection } from "./connection.js";
import { type PeopleView } from "./pond-people.js";
import { INVITATIONS_TTL_MS, Invites, type InvitesHost } from "./invites.js";
import { LOCAL_ONLY, Membership, type MembershipHost } from "./membership.js";
import { StartQueue, type StartQueueHost } from "./start-queue.js";
import { ACCESS_ENDED, CLOUD_DOWN, OFFLINE_WRITE, OWN_THREADS_OFF } from "./sentences.js";
export { CLOUD_DOWN, OFFLINE_WRITE, OWN_THREADS_OFF } from "./sentences.js";
import { ThreadHub, type ThreadHubHost } from "./thread-hub.js";
export { REMOTE_NO_CODE, VIEWERS_READ, noMessageWithoutAsking } from "./thread-hub.js";
import {
  PondEnding,
  type EndKind,
  type EndOffer,
  type EndStep,
  type EndingPort,
  type EndingRecord,
  type EndingView,
  type Sharing,
} from "./pond-ending.js";
import { type Invitation, type InviteRecord, type InviteResult, type PondInvites } from "./invites-port.js";
import { RelayRefused, type AccountDevice, type AccountNames, type PondRelay, type TokenScope } from "./relay.js";
import { personName } from "../native/room-voice.js";
import { planStart, type StartAnswer } from "../native/chat-starter.js";
import type { RoomPort, RoomSignedDoc } from "./room-sync.js";
import { IdempotencyLedger, memoryKeys, type KeyBackend } from "./idempotency.js";
import type { Standing } from "./standing.js";
import {
  COMMAND_KINDS,
  type ArtifactsResult,
  type SharedArtifact,
  FlotillaError,
  type DiffResult,
  HOLD_MS,
  POND_ID,
  readHold,
  readMember,
  readMeta,
  keysOfMember,
  memberOfDevice,
  type MemberDevice,
  type MemberAct,
  type CommandDoc,
  type Hold,
  type MemberDoc,
  type PondMeta,
  type PondThread,
  type ThreadNeedsYou,
  type ThreadParticipant,
  type PresenceDoc,
  type Ripple,
  type RippleKind,
  type Role,
  type ThreadEvent,
} from "./types.js";

/** A caller's own sentence stands in for a refusal, except the Pond policy's: those say what to do instead. */
const refusalSentence = (reason: string, message?: string): string =>
  message === undefined || reason === TALK_IN_ROOM || reason === START_FROM_ROOM ? reason : message;

/** What a Mac keeps about one thread it starts: the session behind it never leaves this file. */
export interface LocalThread {
  sessionId: string;
  private: boolean;
  mode: "own" | "shared";
  title: string;
  agent: string;
  model: string;
  /** The chat's permission mode as last seen, so a state-only update keeps it on the thread document. */
  permissionMode?: string;
  /** The Duck's name and whether it is Open (08.4b), kept so every republish carries them; absent until the host says. */
  duckName?: string;
  open?: boolean;
  /** The chat's workspace name and branch when it was shared; kept so every republish carries them. */
  workspace?: string;
  branch?: string;
  /** The starter and every member whose message ran here, with their latest time. Never read back from events. */
  participants?: ThreadParticipant[];
  /** The thread's last state, so a private thread (never in the cloud) still says what it is doing. */
  state?: PondThread["state"];
  /** What a waiting chat waits on, kept so a state-only update keeps it on the thread document. */
  waitingFor?: "approval" | "question";
  /** Why a waiting chat needs the person (approval, question or plan), written to the Duck document's `status`. */
  needsYou?: ThreadNeedsYou;
  /** How soon the person is needed (13.7c), for a question; written to the Duck document's `status.needsYou.urgency`. */
  needsUrgency?: AskUrgency;
  /** A thread a member asked this Mac to start: who, and the id their Mac made the request under. */
  requester?: { memberId: string; requestId: string };
  /** The "shared <title>" Ripple, so making the thread private can take it away again (a title must not linger). */
  rippleId?: string;
  /** The last seq handed out. */
  seq: number;
  /** [first, last] seq of each batch in the cloud, oldest first. */
  batches: Array<[number, number]>;
  /** When each batch's last event happened (ms), aligned with `batches`; older records have none. */
  batchAt?: number[];
}

const NO_CLOUD = "Connect to the relay before inviting someone to a pond.";

/** A pond-scoped relay token a member holds (docs/ponds.md, "Scoped tokens"). */
export interface HeldToken {
  value: string;
  /** Unix milliseconds. */
  expiresAt: number;
}

/** A pond's state as every surface says it (docs/ponds.md, "States"). `denied` is the stored spelling of `declined`. */
export type PondStatus = "local" | "pending" | "active" | "declined" | "expired" | "revoked" | "removed";
type StoredStatus = "pending" | "active" | "removed" | "denied" | "revoked" | "expired";
/** Statuses that end a membership: the row stays until the person presses Remove. */
const NEEDS_PROJECT = "A pond is made from a project. Choose a project; names are not ponds.";
const ONE_PER_PROJECT = "That project already has a pond.";
const TERMINAL: readonly StoredStatus[] = ["removed", "denied", "revoked", "expired"];

export { readPondLocation, type PondLocation, type PondSnapshot };

export interface LocalPond {
  id: string;
  name: string;
  status: StoredStatus;
  /** The owner's name when this Mac has read it (the owner's member document), for the sentences about them. */
  ownerName?: string;
  /** A later device waiting to be let in: when its read token lapses, and when the request went out. */
  inviteExpiresAt?: number;
  requestedAt?: number;
  /** When a terminal status was reached. */
  endedAt?: number;
  /** A member's device: the Pond ended because the Owner deleted it (not because this person was removed). */
  deleted?: true;
  /** The Owner's Mac: what happened lately in the pond, newest first (the Room says the same as lines). */
  recent?: Ripple[];
  /**
   * The Owner's Mac: people who left or were removed, by member id: their name then, every id their posts carry (the member's
   * and each device's), and whether their account is gone. Their posts stay and read "<name> (left)" until they come back.
   */
  departed?: Record<string, { name: string; at: number; ids: string[]; former?: boolean }>;
  /** The Owner's Mac: the highest cloud seq of a Member's queued ask (`rposts`) it has applied; the queue is read from there. */
  ingestedSeq?: number;
  /** The Owner's Mac: the same for the asks the service applies itself (leave, end a device, a Duck). */
  actsSeq?: number;
  /** A Member's Mac: start requests the Owner has answered (declined), by request id. */
  answered?: string[];
  /** The owner's first invite has been made: Ducks shared before it were set Private then; later ones are visible. */
  invited?: true;
  /** An end (delete, leave, remove) that has not finished: the step that runs next, and why the last try failed (PondEnding). */
  ending?: EndingRecord;
  /** A share was started and has not finished (PondEnding.share): the Pond reads `sharing`. */
  sharingStarted?: true;
  /** The Owner's Mac: accounts removed from this Pond that the relay's account index still lists; settled on the next try. */
  unindexed?: string[];
  /** The Pond policy (docs/adr/0006-pond-policy.md): the Owner's own setting, or a Member's last read of the meta document. */
  policy?: PondPolicy;
  role: Role;
  ownerKey: string;
  location: PondLocation | null;
  /** Pond keys by version. The newest is `current`. */
  keys: Record<string, string>;
  current: number;
  /** The relay's id of this device's request to be let in. */
  requestId?: string;
  gitRemote?: string;
  /** The Squeak project this Mac made the pond from. Local only: never written to the cloud or an invite. */
  projectId?: string;
  /**
   * "joined": a published pond that follows no project on this Mac (someone else's, or one kept by the repair). Every
   * other owned record has a `projectId`; the directory keys a joined pond by its own id.
   */
  kind?: "joined";
  /**
   * A local pond: exists only on this Mac. No cloud document, no key published, until the first invite publishes it
   * (`publish`). Absent on every pond made before local ponds: those are published.
   */
  local?: boolean;
  /**
   * This Mac is a device of a member who joined elsewhere (docs/ponds.md, "Members are accounts"): there is only the
   * relay's device request, and `joinToken` is the device's read token until the key arrives.
   */
  joinToken?: string;
  deviceJoin?: true;
  /** The member id this Mac acts as in this pond when it is a later device of someone; absent = its own key's id. */
  memberId?: string;
  /** A member on a Catalyst relay: the pond-scoped token the owner sent sealed to this key. */
  token?: HeldToken;
  /** An owner on a Catalyst relay: who holds a token, and until when, so it is renewed before it lapses. */
  issued?: Record<string, { expiresAt: number; scope: TokenScope }>;
  /** A member was removed but the new pond key did not finish going out: done on the next retry or view. */
  rotationPending?: boolean;
  threads: Record<string, LocalThread>;
  /** Answers to `diff` commands this Mac wrote (a `tevents` document each), until they are deleted. */
  results?: Array<{ doc: string; until: number }>;
  /** Nonce -> its command's expiry, kept until then. */
  nonces: Record<string, number>;
  /**
   * The Owner's Mac: what Members asked for (a Duck, a word with one), waiting for the Owner's answer, and the declines
   * that still block a new ask for 24 h (never in the cloud). `open`, `declined` and `allowed` (an answered request, kept a
   * day so a second answer is a 409 and a replay runs once) are kept; a withdrawn request is removed when it settles.
   */
  requests?: AccessRequest[];
  /**
   * The Owner's Mac: one-time grants (Allow once) not yet used. A grant is for one person, one action and one request key, and
   * is removed by the replay of that request (`replayRequest`); never in the cloud, never a policy change.
   */
  grants?: OneTimeGrant[];
  /** A Member's Mac: what this person asked for that the Owner has not answered yet. */
  asked?: AskedStart[];
}

/** What the bridge runs for an allowed request (`FlotillaService.replayRequest`). */
export interface RequestReplayer {
  start(pondId: string, request: StartRequest): Promise<unknown>;
  message(pondId: string, request: AccessRequest): Promise<void>;
}

/** What Allow once leaves on the Owner's Mac until the request is replayed. */
export interface OneTimeGrant {
  memberId: string;
  action: AskableAction;
  key: string;
}

export type AccessRequestState = "open" | "allowed" | "declined" | "withdrawn";

/**
 * A Member's request for something the policy refuses them but an Owner grant could lift (spec 13), held on the Owner's
 * Mac until the Owner answers. A start request is one with `action: "start-duck"` (it also names the Duck). `key` is the
 * idempotency key it was asked under and its identity; `requestId` is what the Member's Mac and the Duck carry (the key
 * for an ask, the Member's own id for an older `start`).
 */
export interface AccessRequest {
  key: string;
  memberId: string;
  action: AskableAction;
  text: string;
  at: number;
  state: AccessRequestState;
  requestId: string;
  /** The Member's name when they asked; the view reads the current one. */
  name: string;
  agent?: "claude" | "codex";
  model?: string;
  title?: string;
  threadId?: string;
  /** When it was declined: a decline blocks asking the same action again for 24 h. */
  settledAt?: number;
  /** The Owner's reason for a decline (bounded), said to the Member in the Room. */
  reason?: string;
  /** An allowed request has been replayed: the action ran once and never runs again for this request. */
  replayed?: true;
}

/** An access request for a Duck: the Duck's agent and model are named. */
export type StartRequest = AccessRequest & { agent: "claude" | "codex"; model: string };

/** What a Member's Mac remembers of its own request, to say "Asked Sibhi, waiting". */
export interface AskedStart {
  requestId: string;
  title: string;
  at: number;
  /** An ask (not an older start request): what it asked for. Absent on a start request made before access requests. */
  action?: AskableAction;
}

/** One Duck waiting for the Owner, as a surface draws it. `mine` is true on the Member's own Mac. */
export interface AccessRequestView {
  key: string;
  requestId: string;
  memberId: string;
  name: string;
  action: AskableAction;
  title: string;
  /** What was asked (the Owner sees what they are answering); absent on a Member's Mac. */
  text?: string;
  at: number;
  state: AccessRequestState;
  mine: boolean;
}

export interface PendingStartView {
  requestId: string;
  memberId: string;
  name: string;
  title: string;
  /** The first message (the Owner sees what they are approving); absent on a Member's Mac. */
  text?: string;
  at: number;
  mine: boolean;
}

export interface Identity {
  name: string;
  nest: string | null;
  client?: "mac" | "web";
  privateKey: string;
  publicKey: string;
}

/** Who is online in a pond, from the live connections (cloud-layer.md, "Live notices"); `lastSeenAt` is ms. */
export interface LivePresence {
  memberId: string;
  online: boolean;
  lastSeenAt?: number;
}

export interface FlotillaOptions {
  /** Who is online in a pond now. Absent until the daemon wires the live client: then only this Mac shows as online. */
  presenceOf?: (pondId: string) => Promise<LivePresence[]>;
  /** null when no cloud is set up: ponds are then local only and no network call is ever made. */
  store?: CloudStore | null;
  /** Key files live in `<supportDir>/flotilla/`, mode 0600. */
  supportDir: string;
  /** Ignored: a name is the Squeak account's (name, else email), never a label from the Mac. Kept so callers still compile. */
  displayName?: string;
  /** The Squeak account this Mac is signed in to: names come from it (see `AccountPort`). */
  account?: AccountPort | null;
  /** null for a web-style member with no machine of its own (tests; the browser app does this in its own code). */
  nest: string | null;
  /** How long list() and view() wait on the relay before they answer with the last good read (default 6 s). */
  budgetMs?: number;
  /** Where this Mac's store is: a Firebase database address, or a Catalyst relay's URL and key. */
  location?: CloudLocation;
  /**
   * Opens a store: with `pondToken` for a member (they never hold the relay key), without it for the location this
   * Mac owns.
   */
  storeFor?: (location: PondLocation, pondToken?: string | null) => CloudStore;
  /** Catalyst only: how an owner's Mac asks the relay for pond-scoped tokens. Absent with Firebase. */
  relay?: PondRelay | null;
  /** Catalyst only: the relay's invite record (one per address, the only source of an invite's state). Absent with Firebase. */
  invites?: PondInvites | null;
  /** Where the idempotency keys live (the daemon's `native.db`); memory when absent. */
  idempotency?: KeyBackend;
  now?: () => number;
  /**
   * The device's live stream to the cloud (`LiveClient.state`, docs/cloud-layer.md "Live notices"): "live", "reconnecting", or
   * null when `squeak-live` is not configured (the old notice path; the state then follows what the cloud answered).
   */
  liveState?: () => "live" | "reconnecting" | null;
  /** The relay has refused this app as too old for shared Ponds (client-version.ts `updateGate`). */
  updateRequired?: () => boolean;
  /** A stream notice waits this long for company before it starts a read (default 1 s); 0 in tests. */
  wakeDebounceMs?: number;
  /** Deleting a Pond tells each Member first, then waits this long for them to read it before their access ends (default 2 s; 0 in tests). */
  deleteGraceMs?: number;
  /** The host's "Remove from Squeak" for a project (busy chats refuse with a 409 sentence): a local Pond's Delete runs it. */
  removeProject?: (projectId: string) => Promise<void>;
  /** At least this long between two reads of one pond that a notice started (default 3 s). */
  wakeMinIntervalMs?: number;
  /** 0..1, for the back-off's jitter (default Math.random). */
  random?: () => number;
}

/**
 * The Squeak account behind this Mac (Catalyst sign-in). A name comes only from here (docs/ponds.md, "Names"): the person
 * cannot type one.
 */
export interface AccountPort {
  /** The signed-in account's display name, or null when signed out. */
  name(): string | null;
  email(): string | null;
  /** The display names the relay holds for these account ids (an owner's Mac, to keep member names fresh). */
  names(ids: string[]): Promise<AccountNames>;
}

/** What the sync did since the last line in the log (one line per 5 minutes; `SyncStats`). */
export interface SyncStats {
  /** Reads of a pond (refresh + pass) that a notice, a poll or a start began. */
  refreshes: number;
  /** Calls to the relay (get, set, list, delete) made for ponds. */
  relayCalls: number;
  /** Data Streams notices that reached a pond's watch. */
  streamEvents: number;
  /** Notices skipped as the echo of this Mac's own write. */
  skippedOwnEcho: number;
  /** Notices folded into a read already waiting. */
  coalesced: number;
  /** Safety polls. */
  polls: number;
  /** Times a 429 put a pond into back-off. */
  backoffs: number;
  /** Presence writes made / left out because nothing changed. */
  presenceWrites: number;
  presenceSkipped: number;
}

export interface PondSummary {
  id: string;
  name: string;
  role: Role;
  memberCount: number;
  threadCount: number;
  needsYou: number;
  gitRemote?: string;
  /** Local only: the project on this Mac the pond was made from, so the app finds it without matching names. */
  projectId?: string;
  tint: string;
  status: PondStatus;
  /** One plain sentence for the current state, made here so no surface words it (docs/ponds.md, "States"). */
  statusLine: string;
  /** The Owner deleted this Pond (status `removed`): "<name> was deleted." */
  deleted?: true;
  ownerName?: string;
  /** True until the first invite publishes it: only this Mac can see it. */
  local?: boolean;
  /** `local` until the Pond is shared, `sharing` while a share is unfinished, `shared` after (PondEnding). */
  sharing?: Sharing;
  /** What this person may do to end it: Delete, Leave or Remove, in the words to draw (PondEnding.offer). */
  endOffer: EndOffer;
  /** Present while a delete, leave or remove is unfinished: "Deleting…", or what failed and Try again. */
  ending?: EndingView;
  /** A new device of an account already in the Pond, waiting for the Owner's Mac to seal the key: "Connecting", no button. */
  connecting?: true;
  /** True when the relay could not be reached and this is the last known state (docs/ponds.md, "Offline"). */
  offline?: true;
  /** Unix ms of the last good read this came from; present only with `offline`. */
  asOf?: number;
  offlineLine?: string;
  /**
   * The one connection state every surface draws (connection.ts): Live, Reconnecting… or the Owner's Mac offline. Absent
   * for a Pond that is only on this Mac or not active, and from an older host.
   */
  connection?: Connection;
}

export interface MemberView {
  id: string;
  name: string;
  /** The account's email, shown under the name and on hover. Absent from an older host or a member with none on file. */
  email?: string;
  role: Role;
  nest: string | null;
  /** The member's machine's name (null for a browser). */
  nestName: string | null;
  client: "mac" | "web";
  /** This person's effective policy (the Pond's setting with their own override laid over it), for the People page. */
  policy?: MemberPolicyView;
  /** What the policy lets this person do here: action to true, or the sentence that says why not. */
  can?: CanMap;
  /** Presence heartbeat younger than 45 s. */
  online: boolean;
  /** Not sent any more (no device appears in a pond); kept so an older client's shape still type-checks. */
  devices?: number;
  /** Not sent any more; see `devices`. */
  ownDevices?: Array<{
    id: string;
    client: "mac" | "web" | "ios";
    nestName: string | null;
    addedAt: number;
    current: boolean;
  }>;
  /** Unix ms of the last heartbeat, when there is one. */
  lastSeenAt?: number;
  you: boolean;
}

/** An owner's Mac re-reads its members' account names at most this often per pond (one relay call per 50 members). */
const NAME_REFRESH_MS = 30 * 60_000;
/** An owner's Mac adds at most this many devices a minute to one pond: a stolen account token cannot spray keys. */
const DEVICE_ADDS_PER_MINUTE = 5;
/** A Mac asks the relay for its account's ponds at most this often (and at sign-in). */
const ACCOUNT_SYNC_MS = 5 * 60_000;
/** After this device leaves a pond, the account sync leaves it alone this long. */
const LEFT_SKIP_MS = 24 * 60 * 60_000;
/** What a member without a verified Squeak account is called. */
export const SIGNED_OUT_MEMBER = "Signed-out member";

export interface PondView {
  pond: PondSummary;
  /** Whether this Mac has a cloud store an invite could publish to. */
  cloud?: boolean;
  members: MemberView[];
  /** The Pond policy as the Owner set it (the defaults on a Pond that never set one). Overrides are per person. */
  policy?: PondPolicy;
  threads: PondThread[];
  ripples: Array<Ripple & { actorName?: string }>;
  /** Ducks waiting for the Owner's approval: all of them on the Owner's Mac, a Member's own on theirs. */
  starts?: PendingStartView[];
  /** Every open request: all of them on the Owner's Mac, a Member's own (with its state) on theirs. `starts` is its start-duck part. */
  requests?: AccessRequestView[];
  presence: PresenceDoc[];
  holds: Hold[];
  me: {
    id: string;
    name: string;
    role: Role;
    nest: string | null;
    /** Every action this person may do here: true, or the sentence that says why not. Surfaces draw from it, never from the role. */
    can: CanMap;
    /** The actions in `can` that are refused but that a per-request Owner grant could lift. */
    askable?: string[];
    /** This person's effective policy settings. */
    policy?: MemberPolicyView;
  };
  /** The relay could not be reached: this is the last known pond, read-only. */
  offline?: true;
  /** Unix ms of the last good read; present only with `offline`. */
  asOf?: number;
  offlineLine?: string;
  connection?: Connection;
}

/** A leave the cloud did not confirm stays a Member's: the Mac shows this and Try again (issue #130). */
export const LEAVE_NOT_CONFIRMED =
  "Squeak couldn't confirm leaving with the cloud. You're still in the Pond. Try again.";
/** A pond list or view answers within this long, from the last good read when the relay is slower. */
const DEFAULT_BUDGET_MS = 6_000;
/** The host's own heartbeat keeps a running Mac online in every pond it is in. */

export interface CommandOutcome {
  id: string;
  ok: boolean;
  kind?: string;
  reason?: string;
}

/** What a verified command hands the host side. */
export interface VerifiedCommand {
  cmd: CommandDoc;
  from: MemberDoc;
  /** Null for `start`, `artifacts` and `artifact`: they name no thread. */
  thread: LocalThread | null;
  /** The same sender's same idempotency key already ran: acknowledged, not run again. */
  duplicate?: true;
}

const TINTS = ["#E8A33D", "#4C8DF6", "#3FB68B", "#E5604D", "#8E6CEF", "#D9588F", "#3AA7C9", "#7DA33B"];
const RIPPLE_KEEP = 100;
/** The host's own heartbeat: a running Mac is online in every pond it is in. A write only when this old (or changed). */
/** Our own write's notice comes back within seconds; one that long after is someone else's. */
const ECHO_WINDOW_MS = 5_000;
const BACKOFF_FIRST_MS = 30_000;
const BACKOFF_MAX_MS = 10 * 60_000;
/** The safety poll: only a net under the stream. */
const POLL_ALONE_MS = 5 * 60_000;
const POLL_SHARED_MS = 2 * 60_000;
const STATS_MS = 5 * 60_000;
/** A summary row reused this long (a list asks again every few seconds). */
const SUMMARY_TTL_MS = 20_000;

/**
 * The coordination layer over a `CloudStore` (docs/ponds.md). It trusts keys, not the server: every document is
 * sealed with the pond key, signed by the member who wrote it, and checked against the members the owner signed.
 * It knows nothing of the session host; `bridge.ts` joins the two.
 */
/** Said when a member's own-Mac thread is asked for while the stashed mode is off (docs/ponds.md). */
/** The answer to "may this person start a Duck here" (`FlotillaService.startAnswer`). */
export interface StartDecision {
  where: "this-mac" | "owner" | "refuse";
  /** The sentence, when refused. */
  reason?: string;
  plan: StartAnswer;
}

/** A store's one-feed-read of several collections and plain documents (`CatalystStore.readMany`). */
type ReadMany = (
  collections: string[],
  rawPaths: string[],
) => Promise<{ lists: Array<Array<{ id: string; doc: ChannelDoc }>>; raws: unknown[] } | null>;

export class FlotillaService extends EventEmitter {
  private readonly now: () => number;
  private readonly identityFile: SecretFile<{ identity: Identity | null }>;
  /** This Mac's own Ponds (ponds.json) and the last good read of each (snapshot.json) (pond-registry.ts). */
  private readonly registry: PondRegistry;
  /** Keys of commands, asks and inbox documents already done, by pond and sender (`idempotency.ts`). */
  private readonly ledger: IdempotencyLedger;
  private readonly watches = new Map<string, () => void>();
  private readonly running = new Set<string>();
  private readonly dirty = new Set<string>();
  private readonly stores = new Map<string, CloudStore>();
  private readonly nameChecks = new Map<string, number>();
  private readonly indexChecks = new Map<string, number>();
  private readonly deviceAdds = new Quota(DEVICE_ADDS_PER_MINUTE, 60_000, () => this.now());
  /** Ponds whose device request the relay refused or could not take: not asked again until then. */
  private readonly deviceSkips = new Map<string, number>();
  private accountSyncAt = 0;
  private accountSyncing = false;
  private readonly budgetMs: number;
  private statsTimer: NodeJS.Timeout | null = null;
  private stats: SyncStats = FlotillaService.emptyStats();
  /** When this Mac's own writes that echo (presence, thread events) were made, newest last. */
  private readonly echoes = new Map<string, number[]>();
  private readonly wakeTimers = new Map<string, { timer: NodeJS.Timeout; quiet: boolean }>();
  private readonly lastRunAt = new Map<string, number>();
  private readonly backoffs = new Map<string, { ms: number; until: number }>();
  private readonly summaryCache = new Map<string, { at: number; row: PondSummary }>();
  /** Whether the Owner's Mac was online at the last presence read of each Pond (connection.ts); not stored. */
  private readonly ownerSeen = new Map<string, boolean>();
  private readonly lastPresence = new Map<string, { viewing?: string; typing?: string; at: number }>();
  private readonly pendingWake = new Map<string, number>();
  /** Every way a Pond ends, and how it becomes shared (pond-ending.ts). It alone decides local versus shared. */
  private readonly endings: PondEnding;
  /** The relay's invite record, both sides: the owner's invites and the invited person's invitations (invites.ts). */
  private readonly invites: Invites;
  /** Removals, roles, key rotation, device requests and a member's leave (membership.ts). */
  private readonly membership: Membership;
  /** The Members' asks to the Owner's Mac, their queue and the Owner's open requests (start-queue.ts). */
  private readonly startQueue: StartQueue;
  /** The thread read model, the thread and event documents, commands, diffs and files (thread-hub.ts). */
  private readonly threadHub: ThreadHub;

  constructor(private readonly options: FlotillaOptions) {
    super();
    this.endings = new PondEnding(this.endingPort());
    this.now = options.now ?? Date.now;
    this.ledger = new IdempotencyLedger(options.idempotency ?? memoryKeys(), this.now);
    this.budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
    const dir = path.join(options.supportDir, "flotilla");
    this.identityFile = new SecretFile(path.join(dir, "identity.json"), () => ({ identity: null }));
    this.registry = new PondRegistry(dir, this.now);
    this.invites = new Invites(this.invitesHost());
    this.membership = new Membership(this.membershipHost());
    this.startQueue = new StartQueue(this.startQueueHost());
    this.threadHub = new ThreadHub(this.threadHubHost());
    this.on("changed", (pondId: string) => this.summaryCache.delete(pondId));
  }

  private static emptyStats(): SyncStats {
    return {
      refreshes: 0,
      relayCalls: 0,
      streamEvents: 0,
      skippedOwnEcho: 0,
      coalesced: 0,
      polls: 0,
      backoffs: 0,
      presenceWrites: 0,
      presenceSkipped: 0,
    };
  }

  /** The counters since the last call (and resets them): what the five-minute log line prints. */
  takeStats(): SyncStats {
    const out = this.stats;
    this.stats = FlotillaService.emptyStats();
    return out;
  }

  /** Back-off for a pond the relay rate-limited, if any (ms left). */
  backoffLeft(pondId: string): number {
    const b = this.backoffs.get(pondId);
    return b ? Math.max(0, b.until - this.now()) : 0;
  }

  /** A relay failure, not an answer: a refusal the relay gave (403, 404) is never served from the cache. */
  private static isOutage(error: unknown): boolean {
    if (error instanceof FlotillaError) return error.status >= 500;
    // The stores say the status in the message; 401/403/404 is the relay refusing, and a revoked member must see that.
    return !/\b40[134]\b/.test(error instanceof Error ? error.message : "");
  }

  /** The relay said this member's token or key is no longer good (401/403), as opposed to not answering. */
  private static isAccessEnded(error: unknown): boolean {
    return error instanceof FlotillaError && error.extra.access === "ended";
  }

  /**
   * The store's raw failures (`catalyst list failed: 401`, `fetch failed`, a timeout) as fixed sentences: a refusal
   * becomes an access error the service can act on, anything else is the cloud being out of reach. Nothing raw leaves.
   */
  private static relayError(error: unknown): FlotillaError {
    if (error instanceof FlotillaError) return error;
    // A refused picture or file already carries its own plain sentence (too big, the Pond is full, not in the cloud yet).
    if (error instanceof BlobRefused)
      return new FlotillaError(error.message, error.status === 413 ? 413 : 503, { blob: "refused" });
    const message = error instanceof Error ? error.message : "";
    if (/\b(401|403)\b/.test(message)) return new FlotillaError(ACCESS_ENDED, 403, { access: "ended" });
    if (/\b404\b/.test(message)) return new FlotillaError("That pond isn't there any more.", 404, { access: "gone" });
    if (/\b429\b/.test(message)) return new FlotillaError(CLOUD_DOWN, 503, { rateLimited: true });
    return new FlotillaError(CLOUD_DOWN, 503);
  }

  /** A store whose failures are sentences and whose successes say the relay is reachable. */
  private guard(pondId: string, store: CloudStore): CloudStore {
    const run = async <T>(call: () => Promise<T>): Promise<T> => {
      this.stats.relayCalls += 1;
      try {
        const out = await call();
        return out;
      } catch (error) {
        this.summaryCache.delete(pondId);
        throw FlotillaService.relayError(error);
      }
    };
    const raw = (store as CloudStore & { getRaw?: (path: string) => Promise<unknown | null> }).getRaw;
    const rawList = (store as CloudStore & { listRaw?: (c: string) => Promise<Array<{ id: string; doc: unknown }>> })
      .listRaw;
    const many = (store as unknown as { readMany?: ReadMany }).readMany;
    return {
      get: (path) => run(() => store.get(path)),
      set: (path, doc, options) => run(() => store.set(path, doc, options)),
      list: (collection) => run(() => store.list(collection)),
      delete: (path) => run(() => store.delete(path)),
      watch: (path, onChange, options) => store.watch(path, onChange, options),
      ...(typeof raw === "function" ? { getRaw: (path: string) => raw.call(store, path) } : {}),
      ...(typeof rawList === "function" ? { listRaw: (c: string) => rawList.call(store, c) } : {}),
      ...(typeof many === "function"
        ? { readMany: (c: string[], r: string[]) => run(() => many.call(store, c, r)) }
        : {}),
      ...(store.putBlob
        ? { putBlob: (...a: Parameters<NonNullable<CloudStore["putBlob"]>>) => run(() => store.putBlob!(...a)) }
        : {}),
      ...(store.getBlob
        ? { getBlob: (...a: Parameters<NonNullable<CloudStore["getBlob"]>>) => run(() => store.getBlob!(...a)) }
        : {}),
    } as CloudStore;
  }

  /** Answers with `work`'s result, or with `fallback()` once `ms` have passed (a failure of `work` is passed on); `work` keeps running to refresh the cache. */
  private within<T>(work: Promise<T>, ms: number, fallback: () => T | Promise<T>): Promise<T> {
    const fall = async (): Promise<T> => fallback();
    return new Promise<T>((resolve, reject) => {
      let done = false;
      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        fall().then(resolve, reject);
      }, ms);
      timer.unref?.();
      work.then(
        (value) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve(value);
        },
        (error: unknown) => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          reject(error);
        },
      );
    });
  }

  // identity and local state

  get identity(): Identity & { id: string } {
    const file = this.identityFile.data;
    if (!file.identity) {
      file.identity = {
        name: this.accountLabel(),
        nest: this.options.nest,
        ...(this.options.nest === null ? { client: "web" as const } : {}),
        ...generateMemberKey(),
      };
      this.identityFile.save();
    }
    // The name is the account's, always (name, else email); whatever the identity file saved is never read.
    return { ...file.identity, name: this.accountLabel(), id: memberIdOf(file.identity.publicKey) };
  }

  /** The one name a person has: their Squeak account's name, else the part of its email before the @ (never the address), else (signed out) a neutral label. */
  private accountLabel(): string {
    const account = this.options.account;
    const email = account?.email()?.trim();
    return (account?.name()?.trim() || (email ? personName(null, email) : "Squeak member")).slice(0, 100);
  }

  /** The signed-in account's email, shown under the name; null when signed out. */
  private accountEmail(): string | null {
    return this.options.account?.email()?.trim() || null;
  }

  /** `{ email }` for this account's own member document, or nothing when signed out. */
  private emailField(): { email?: string } {
    const email = this.accountEmail();
    return email ? { email: email.slice(0, 200) } : {};
  }

  /**
   * The Mac's computer name replaces what an older install saved from the hostname: only a value still equal to that
   * old default changes, and the owner's own member document in every published pond is rewritten (only an owner signs
   * members documents). A name is never part of this: it is the account's. Returns whether anything changed.
   */
  async updateOwnProfile(next: { nest: string | null }, was: { nest: string | null }): Promise<boolean> {
    const file = this.identityFile.data;
    if (!file.identity) return false;
    let changed = false;
    if (next.nest && file.identity.nest !== null && file.identity.nest === was.nest && next.nest !== was.nest) {
      file.identity.nest = next.nest;
      changed = true;
    }
    if (!changed) return false;
    this.identityFile.save();
    const me = this.identity;
    for (const pond of this.registry.all()) {
      if (!this.standing(pond).owner || pond.local || pond.status !== "active") continue;
      try {
        const mine = (await this.members(pond)).get(me.id);
        if (mine) await this.writeMember(pond, { ...mine, name: me.name, ...this.emailField(), nest: me.nest });
      } catch {
        // Offline: the identity is already saved; the member document is not rewritten until a later run. Never blocks start.
      }
    }
    return true;
  }

  /** The public part, for tests and the Mac's "this is you". */
  get me(): { id: string; name: string; nest: string | null; publicKey: string } {
    const { id, name, nest, publicKey } = this.identity;
    return { id, name, nest, publicKey };
  }

  private pond(id: string): LocalPond {
    const pond = this.registry.get(id);
    if (!pond) throw new FlotillaError("no such pond", 404);
    return pond;
  }

  /** The member id this Mac acts as in a pond: its own key's id, or the member it joined as a later device of. */
  private selfId(pond: LocalPond): string {
    return pond.memberId ?? this.identity.id;
  }

  private meIn(pond: LocalPond): Identity & { id: string } {
    return { ...this.identity, id: this.selfId(pond) };
  }

  private activePond(id: string): LocalPond {
    const pond = this.pond(id);
    if (pond.status === "pending") throw new FlotillaError("that join is waiting for an owner to approve it", 409);
    if (pond.status !== "active") throw new FlotillaError(this.statusLineOf(pond, 0), 403);
    return pond;
  }

  /** The ponds file, for the tests that write or read a stored record. */
  private get pondsFile(): PondRegistry["file"] {
    return this.registry.file;
  }

  private save(): void {
    this.registry.save();
  }

  private storeOf(pond: LocalPond): CloudStore {
    if (pond.local) throw new FlotillaError(LOCAL_ONLY, 409);
    if (pond.location && this.options.storeFor) {
      const credential = pond.token?.value ?? pond.joinToken ?? null;
      const key = JSON.stringify([pond.location, credential]);
      let store = this.stores.get(key);
      if (!store) {
        try {
          store = this.options.storeFor(pond.location, credential);
        } catch {
          throw new FlotillaError(CLOUD_DOWN, 503);
        }
        this.stores.set(key, store);
      }
      return this.guard(pond.id, store);
    }
    if (!this.options.store) throw new FlotillaError(NO_CLOUD, 503);
    return this.guard(pond.id, this.options.store);
  }

  /** The thread this Mac recorded for a chat it started (what a start answers with when a later step failed). */
  threadOfSession(pondId: string, sessionId: string): PondThread | null {
    const pond = this.registry.get(pondId);
    const found = pond && Object.entries(pond.threads).find(([, t]) => t.sessionId === sessionId);
    if (!pond || !found) return null;
    const [id, local] = found;
    return {
      ...this.threadDoc(pond, id, local.state ?? "idle"),
      ...(local.private ? { private: true } : {}),
      sessionId,
    };
  }

  localThread(pondId: string, threadId: string): LocalThread | null {
    return this.registry.get(pondId)?.threads[threadId] ?? null;
  }

  /** Every thread this Mac started, in every pond, for the bridge to resume after a restart. */
  ownThreads(): Array<{ pondId: string; threadId: string; thread: LocalThread }> {
    return this.registry
      .all()
      .filter((p) => p.status === "active" && !p.local)
      .flatMap((p) => Object.entries(p.threads).map(([threadId, thread]) => ({ pondId: p.id, threadId, thread })));
  }

  pondIds(): string[] {
    return this.registry
      .all()
      .filter((p) => (p.status === "active" || p.status === "pending") && !p.local)
      .map((p) => p.id);
  }

  /**
   * "Remove from Squeak" on a project whose Pond is shared: the Pond would stay in the cloud with its people, and adding the
   * folder back would make a second one. It is ended first, the right way (PondEnding): the Owner's delete for everyone. The
   * caller asks with `endPond` once the person has been told in these words; without it this answers the sentence that says so.
   * A local Pond has no one in it and goes with the project.
   */
  projectRemovalBlock(projectId: string): string | null {
    const pond = this.registry.findOfProject(projectId, (p) => p.status === "active" && !p.local);
    if (!pond) return null;
    const others = Math.max(0, (this.registry.snapshot(pond.id)?.counts.members ?? 1) - 1);
    const who = others > 0 ? `It is shared with ${others} ${others === 1 ? "person" : "people"}. ` : "It is shared. ";
    return `${who}Removing ${pond.name} from Squeak deletes the Pond for everyone.`;
  }

  /** Ends the project's shared Pond the way PondEnding offers (delete for everyone), before the project is removed. */
  async endProjectPond(projectId: string): Promise<void> {
    const pond = this.registry.findOfProject(
      projectId,
      (p) => (p.status === "active" || p.status === "pending") && !p.local,
    );
    if (!pond) return;
    const offer = this.endings.offer(pond.id);
    if (!offer) return;
    await this.endings.end(pond.id, offer.primary);
  }

  /** The records the directory is built from; a shared pond's members come from its page. */
  async directoryRecords(): Promise<DirRecord[]> {
    const summaries = await this.list();
    // Members of shared ponds are cloud reads: all at once, never one after another (each may take the whole budget).
    const memberLists = await Promise.all(
      summaries.map(async (summary): Promise<DirRecord["members"]> => {
        if (summary.local || summary.memberCount <= 1) return undefined;
        try {
          return (await this.view(summary.id)).members.map((m) => ({ name: m.name, online: m.online }));
        } catch {
          // Members unknown: the pond is still shared.
          return undefined;
        }
      }),
    );
    return summaries.map((summary, i) => {
      const members = memberLists[i];
      const stored = this.registry.get(summary.id);
      return {
        id: summary.id,
        name: summary.name,
        role: summary.role,
        status: stored?.status ?? summary.status,
        projectId: summary.projectId ?? null,
        ...(summary.local ? { local: true } : {}),
        ...(stored?.kind ? { kind: stored.kind } : {}),
        ...(stored?.gitRemote ? { gitRemote: stored.gitRemote } : {}),
        memberCount: summary.memberCount,
        ...(members ? { members } : {}),
      };
    });
  }

  projectRemoved(projectId: string): void {
    for (const pond of this.registry.all()) {
      if (pond.projectId === projectId && pond.local) this.forgetPond(pond.id);
    }
  }

  projectIdOf(pondId: string): string | null {
    return this.pond(pondId).projectId ?? null;
  }

  /** What this Mac's person may do in the pond: the same answer the directory gives (`joinedAccess`). */
  accessOf(pondId: string): "owner" | "remote" | "git" {
    const pond = this.pond(pondId);
    return this.standing(pond).owner ? "owner" : joinedAccess(flag("pondOwnThreads"), pond.gitRemote);
  }

  /** Whether this Mac starts the person's own Ducks for the pond (the Owner's Mac, a local pond, or the stashed own-Mac mode). */
  startsOnThisMac(pondId: string): boolean {
    return this.standing(this.pond(pondId)).hostMac;
  }

  /**
   * What this Mac's person is to the Pond, asked once (`standingOf`): `.hostMac` gates who starts Ducks here, `.owner` says
   * this person holds the Pond's keys, `.can(action)` is every "may this person" check. `live` is the member list read now:
   * the role it says wins over the one this Mac cached at its last refresh, so the Owner's change (a Member made a Viewer, or
   * back) holds on the very next thing someone does.
   */
  private standing(pond: LocalPond, live?: Map<string, MemberDoc>): PondStanding {
    return standingOf({
      role: live?.get(this.selfId(pond))?.role ?? pond.role,
      local: pond.local === true,
      memberId: this.selfId(pond),
      policy: this.policyOf(pond),
      ownThreads: flag("pondOwnThreads"),
    });
  }

  /** What ANOTHER member (a signed sender, a row of the member list) is to the Pond; this Mac's own Owner document is the Owner. */
  private standingOfMember(pond: LocalPond, m: { id: string; role: Role }): PondStanding {
    return standingOf({
      role: m.id === this.identity.id && this.standing(pond).owner ? "owner" : m.role,
      local: pond.local === true,
      memberId: m.id,
      policy: this.policyOf(pond),
      ownThreads: flag("pondOwnThreads"),
    });
  }

  /**
   * The one answer to "may this person start a Duck here" (spec 02 `ThreadStart.plan`): the Pond's standing for the person,
   * decided by `planStart` (spec 22). The Ponds list's `canStartHere`, the start queue (`applyMemberAct`, `receiveStart`),
   * the command refusal for a `start` and `assertCanStart` all read this and nothing else.
   *
   * `this-mac` runs on this Mac; `owner` is a signed request the Owner's Mac runs at once; `refuse` carries the calm sentence. `requester` is another member (a signed sender); without it, this
   * Mac's own person. `opts.ask` is the Owner's Mac answering a request: a Member's Duck never runs there as "this-mac".
   * `plan` is the full `StartAnswer` (defaults, refusal reason) the Ponds list draws.
   */
  startAnswer(
    pondId: string,
    requester?: { id: string; role: Role },
    opts: {
      heldHere?: boolean;
      kind?: "git" | "folder" | null;
      defaults?: () => StartAnswer["defaults"];
      ask?: boolean;
    } = {},
  ): StartDecision {
    const pond = this.pond(pondId);
    const who = requester ? this.standingOfMember(pond, requester) : this.standing(pond);
    const plan = planStart(
      {
        role: who.role,
        startDucks: who.policy.startDucks,
        shared: pond.local !== true,
        // Callers that do not know what this Mac holds (the queue, assertCanStart) never gate on it.
        heldHere: opts.heldHere ?? true,
        kind: opts.kind ?? null,
        remote: Boolean(pond.gitRemote),
        ownThreads: opts.ask ? false : flag("pondOwnThreads"),
      },
      opts.defaults ?? (() => null),
    );
    if (!plan.may) return { where: "refuse", reason: plan.refusal!.sentence, plan };
    if (plan.runsOn === "here" && !opts.ask) return { where: "this-mac", plan };
    return { where: "owner", plan };
  }

  /**
   * May a Duck (an agent, its `start_chat` tool) start another Duck in this project's Pond? The Pond policy answers, as
   * `start-duck` asked directly (spec 22.4). An agent acts with its starter's role: the Owner's own Duck as the Owner, a
   * Duck a Member asked for (its thread's `requester`) as that Member. A project with no Pond record is the Owner's own.
   */
  duckMayStart(projectId: string, sessionId: string): { ok: true } | { ok: false; sentence: string } {
    const pond = this.pondOfProject({ projectId });
    if (!pond) return { ok: true };
    const requester = Object.values(pond.threads).find((t) => t.sessionId === sessionId)?.requester;
    const standing = standingOf({
      kind: "agent",
      role: requester ? "member" : pond.role,
      memberId: requester ? requester.memberId : this.selfId(pond),
      policy: this.policyOf(pond),
    });
    const verdict = standing.verdict("start-duck", { via: "direct" });
    if (verdict.ok) return { ok: true };
    return { ok: false, sentence: standing.viewer ? VIEWERS_CANT_START : verdict.reason };
  }

  gitRemoteOf(pondId: string): string | null {
    return this.pond(pondId).gitRemote ?? null;
  }

  // permissions (permissions.ts: the one place a role, a grant or an authority is decided)

  /** The Pond policy as this Mac knows it: the Owner's own setting, or a Member's last read of the meta document. */
  private policyOf(pond: LocalPond): PondPolicy {
    return pond.policy ?? DEFAULT_POLICY;
  }

  /**
   * Throws the refusal standing gives (or `message` when the caller keeps an older sentence); 404 for "no such thread". With
   * `live` (the member list just read) the role it says now decides, not the one cached at the last refresh.
   */
  private allow(pond: LocalPond, action: Action, ctx: Context, message?: string, live?: Map<string, MemberDoc>): void {
    const verdict = this.standing(pond, live).can(action, ctx);
    if (verdict === true) return;
    throw new FlotillaError(refusalSentence(verdict, message), verdict === "no such thread" ? 404 : 403);
  }

  // sealed, signed documents

  private docPath = (pondId: string, kind: string, doc: string): string => `channels/${pondId}/${kind}/${doc}`;

  private async put(pond: LocalPond, kind: string, docId: string, value: unknown): Promise<void> {
    const docPath = this.docPath(pond.id, kind, docId);
    const key = pond.keys[String(pond.current)];
    if (!key) throw new FlotillaError("This Mac has no key for that pond yet.", 403);
    const box = `${pond.current}.${sealAt(key, docPath, value)}`;
    const id = this.identity;
    // No pre-check here: a write that cannot go says so itself (below), and a pre-check built on an earlier failed read
    // refused writes that would have worked once the relay was back.
    try {
      await this.storeOf(pond).set(docPath, {
        box,
        sig: signText(id.privateKey, signedText(docPath, box)),
        // A later device of a member signs as that member (its key is in the member document's `devices`).
        device: this.selfId(pond),
        at: this.now(),
      });
      // The relay tells every watcher of the channel, this Mac included; that notice is not news.
      if (kind === "tevents") this.expectEcho(pond.id);
    } catch (error) {
      if (FlotillaService.isOutage(error)) throw new FlotillaError(OFFLINE_WRITE, 503);
      throw error;
    }
  }

  /**
   * A thread's document or events: cloud-only. A Pond that is only on this Mac has no cloud to write to, so the write is
   * skipped (never thrown): the local bookkeeping the caller already did is the thread, and the Pond lists it from there.
   */
  private async putShared(pond: LocalPond, kind: string, docId: string, value: unknown): Promise<void> {
    if (pond.local) return;
    await this.put(pond, kind, docId, value);
  }

  private expectEcho(pondId: string): void {
    const list = this.echoes.get(pondId) ?? [];
    list.push(this.now());
    this.echoes.set(pondId, list.slice(-20));
  }

  /** True (and used up) when a notice is the echo of a write this Mac made in the last few seconds. */
  private takeEcho(pondId: string): boolean {
    const now = this.now();
    const list = (this.echoes.get(pondId) ?? []).filter((t) => now - t < ECHO_WINDOW_MS);
    const mine = list.shift() !== undefined;
    if (list.length > 0) this.echoes.set(pondId, list);
    else this.echoes.delete(pondId);
    return mine;
  }

  private openDoc(pond: LocalPond, docPath: string, doc: ChannelDoc): unknown {
    const dot = doc.box.indexOf(".");
    const key = pond.keys[doc.box.slice(0, dot)];
    if (dot < 1 || !key) throw new FlotillaError("a document is sealed with a key this Mac does not have", 403);
    return openAt(key, docPath, doc.box.slice(dot + 1));
  }

  /** The value if the box opens and the signature is by `expectedKey` (or, as `signer`, by the id it names). */
  private readSigned(
    pond: LocalPond,
    kind: string,
    docId: string,
    doc: ChannelDoc,
    keyOf: (device: string) => string | string[] | null,
  ): { value: unknown; device: string } | null {
    try {
      const docPath = this.docPath(pond.id, kind, docId);
      const sig = doc.sig;
      if (!sig || !doc.device) return null;
      const keys = keyOf(doc.device);
      const text = signedText(docPath, doc.box);
      // A member's signature is any of its devices' (docs/ponds.md, "Members are accounts"); `device` stays the member id.
      if (!keys || ![keys].flat().some((k) => verifyText(k, text, sig))) return null;
      return { value: this.openDoc(pond, docPath, doc), device: doc.device };
    } catch {
      return null;
    }
  }

  /** The members this key can read, and how many documents there were at all (none = the pond is gone). */
  private async membersRead(pond: LocalPond): Promise<{ members: Map<string, MemberDoc>; raw: number }> {
    const found = new Map<string, MemberDoc>();
    const ownerOnly = (device: string): string | null => (device === memberIdOf(pond.ownerKey) ? pond.ownerKey : null);
    const rows = await this.storeOf(pond).list(`channels/${pond.id}/members`);
    for (const { id, doc } of rows) {
      const read = this.readSigned(pond, "members", id, doc, ownerOnly);
      const member = read ? readMember(read.value) : null;
      if (member && member.id === id && memberIdOf(member.publicKey) === id) found.set(id, member);
    }
    return { members: found, raw: rows.length };
  }

  private async members(pond: LocalPond): Promise<Map<string, MemberDoc>> {
    return (await this.membersRead(pond)).members;
  }

  // ponds

  /** True when this Mac has a cloud store a pond can be published to. */
  hasCloud(): boolean {
    return !!this.options.store && !!this.options.location;
  }

  private newPond(input: { name: string; gitRemote?: string; projectId?: string }, local: boolean): LocalPond {
    const name = input.name.trim();
    if (!name || name.length > 200) throw new FlotillaError("A pond needs a name.");
    // A pond is a project's sharing state: nothing makes one from a name, and a project has at most one.
    if (!input.projectId) throw new FlotillaError(NEEDS_PROJECT, 400);
    if (this.pondOfProject({ projectId: input.projectId })) throw new FlotillaError(ONE_PER_PROJECT, 409);
    const id = randomId(16);
    const me = this.identity;
    const pond: LocalPond = {
      id,
      name,
      status: "active",
      role: "owner",
      ownerKey: me.publicKey,
      location: local ? null : (this.options.location ?? null),
      keys: { "1": randomKey() },
      current: 1,
      ...(local ? { local: true } : {}),
      ...(input.gitRemote ? { gitRemote: input.gitRemote } : {}),
      ...(input.projectId ? { projectId: input.projectId } : {}),
      threads: {},
      nonces: {},
    };
    this.registry.set(pond);
    this.save();
    return pond;
  }

  /** The pond a project already has, local or published. By project id only: a name never finds or makes a pond. */
  private pondOfProject(input: { projectId?: string }): LocalPond | null {
    return input.projectId ? this.registry.ofProject(input.projectId) : null;
  }

  /** Whether a project already has a pond here, local or published (by project id). */
  hasPondForProject(input: { projectId?: string }): boolean {
    return this.pondOfProject(input) !== null;
  }

  /**
   * Every project is a pond from the moment it exists: this makes the project's local pond (nothing leaves the Mac)
   * or returns the one it already has, so a project tied to a published pond never gets a second. Takes a project id
   * only (a name alone is refused). Synchronous, so two calls cannot both create.
   */
  ensureLocalPond(input: { name: string; gitRemote?: string; projectId?: string }): PondSummary {
    if (!input.projectId) throw new FlotillaError(NEEDS_PROJECT, 400);
    const found = this.pondOfProject(input);
    if (found) return this.summary(found, 1, 0, 0);
    return this.summary(this.newPond(input, true), 1, 0, 0);
  }

  private readonly publishing = new Map<string, Promise<void>>();
  /** Per pond: the Needs-you order last written to the Owner's member document (13.7c); in memory, rebuilt by the Room. */
  private readonly needsOrders = new Map<string, string[]>();

  /**
   * Publishes a local pond: its meta, its owner and a first Ripple go to the cloud. One run per pond (a double click
   * shares it); a failure halfway leaves it local with the same id and key, so a retry finishes it and no second pond
   * is ever made. No cloud: a plain sentence and nothing changed.
   */
  publish(pondId: string): Promise<void> {
    const pond = this.pond(pondId);
    if (!pond.local) return Promise.resolve();
    const running = this.publishing.get(pondId);
    if (running) return running;
    if (!this.hasCloud()) return Promise.reject(new FlotillaError(NO_CLOUD, 503));
    const run = (async () => {
      const me = this.identity;
      const target = { ...pond, local: false, location: this.options.location ?? null };
      const meta: PondMeta = {
        id: pond.id,
        name: pond.name,
        owner: me.id,
        ownerKey: me.publicKey,
        created: this.now(),
        ...(pond.gitRemote ? { gitRemote: pond.gitRemote } : {}),
        ...(pond.policy ? { policy: pond.policy } : {}),
      };
      try {
        await this.put(target, "pond", "meta", meta);
        await this.writeMember(target, {
          id: me.id,
          name: me.name,
          ...this.emailField(),
          publicKey: me.publicKey,
          role: "owner",
          nest: me.nest,
          addedAt: this.now(),
        });
      } catch {
        throw new FlotillaError("Squeak could not reach the cloud to make the invite; try again.", 503);
      }
      pond.location = target.location;
      delete pond.local;
      this.save();
      this.watch(pond.id);
      // Published already; the ripple is only the pond's first line of history, so a miss is logged, not fatal.
      await this.ripple(pond.id, "made the pond", undefined, "created").catch((error) =>
        logger.warn("pond published but its first ripple failed", { pond: pond.id, error: String(error) }),
      );
    })().finally(() => this.publishing.delete(pondId));
    this.publishing.set(pondId, run);
    return run;
  }

  async createPond(input: { name: string; gitRemote?: string; projectId?: string }): Promise<PondSummary> {
    const existing = input.projectId ? this.pondOfProject({ projectId: input.projectId }) : null;
    if (existing?.local) {
      await this.publish(existing.id);
      return this.summary(existing, 1, 0, 0);
    }
    const pond = this.newPond(input, false);
    const { id, name } = pond;
    const me = this.identity;
    const meta: PondMeta = {
      id,
      name,
      owner: me.id,
      ownerKey: me.publicKey,
      created: this.now(),
      ...(input.gitRemote ? { gitRemote: input.gitRemote } : {}),
    };
    await this.put(pond, "pond", "meta", meta);
    await this.writeMember(pond, {
      id: me.id,
      name: me.name,
      ...this.emailField(),
      publicKey: me.publicKey,
      role: "owner",
      nest: me.nest,
      addedAt: this.now(),
    });
    await this.ripple(id, "made the pond", undefined, "created");
    return this.summary(pond, 1, 0, 0);
  }

  private async writeMember(pond: LocalPond, member: MemberDoc): Promise<void> {
    // The Needs-you order rides on the Owner's own document only, always the current one (13.7c), whoever wrote it last.
    const plain: MemberDoc = { ...member };
    delete plain.needsYouOrder;
    const order =
      member.id === this.identity.id && this.standing(pond).owner ? this.needsOrders.get(pond.id) : undefined;
    await this.put(pond, "members", member.id, order?.length ? { ...plain, needsYouOrder: order } : plain);
    // Someone who left and is written again is the same person back: their posts lose "(left)".
    if (pond.departed?.[member.id]) {
      delete pond.departed[member.id];
      if (Object.keys(pond.departed).length === 0) delete pond.departed;
      this.save();
      this.emit("departed", pond.id);
    }
  }

  /**
   * The Owner's Needs-you order (13.7c), from `Room.needsYouOrder`: session ids and `access:<key>` ids, in the one order.
   * A session id becomes its Duck document's id (a chat that is private, or in no thread of this pond, is left out), and
   * the Owner's member document is written again only when the list changed. A Member's Mac and a local pond write nothing.
   */
  async setNeedsYouOrder(pondId: string, ids: readonly string[]): Promise<void> {
    const pond = this.registry.get(pondId);
    if (!pond || pond.local || pond.status !== "active" || !this.standing(pond).owner) return;
    const bySession = new Map<string, string>();
    for (const [threadId, local] of Object.entries(pond.threads)) {
      if (!local.private && local.sessionId) bySession.set(local.sessionId, threadId);
    }
    const order: string[] = [];
    for (const id of ids) {
      const doc = id.startsWith("access:") ? id : bySession.get(id);
      if (doc && !order.includes(doc)) order.push(doc);
    }
    const had = this.needsOrders.get(pondId) ?? [];
    if (order.length === had.length && order.every((id, i) => id === had[i])) return;
    this.needsOrders.set(pondId, order);
    const mine = (await this.members(pond)).get(this.identity.id);
    if (mine) await this.writeMember(pond, mine);
  }

  /**
   * How one author of a Pond's Room stands, for the Owner's Mac (a project's pond): "left" or "former" for a person who is out,
   * nothing for everyone else. Synchronous: it is read for every post served.
   */
  authorStanding(projectId: string, authorId: string): Standing | undefined {
    const pondId = this.sharedPondOfProject(projectId);
    const departed = pondId ? this.registry.get(pondId)?.departed : undefined;
    if (!departed) return undefined;
    for (const d of Object.values(departed)) if (d.ids.includes(authorId)) return d.former ? "former" : "left";
    return undefined;
  }

  /** The name this Mac goes by in one pond: what was typed at joining, else its own. */
  private nameIn(): string {
    return this.accountLabel();
  }

  private ownerLabel(pond: LocalPond): string {
    return pond.ownerName || "The owner";
  }

  /** The one sentence for a pond's state. Surfaces draw it and decide nothing. */
  private statusLineOf(pond: LocalPond, members: number): string {
    const owner = this.ownerLabel(pond);
    switch (pond.status) {
      case "pending":
        // Another device of an account that is already in: it is let in by the Owner's Mac itself, never by a click.
        return `Connecting: waiting for ${pond.ownerName || "the Owner"}’s Mac`;
      case "denied":
        return `${owner} declined your request.`;
      case "expired":
        return `This invite expired before ${owner} answered.`;
      case "revoked":
        return `${owner} withdrew this invite.`;
      case "removed":
        return pond.deleted ? `${pond.name} was deleted.` : `You were removed from ${pond.name}.`;
      case "active":
        break;
    }
    if (pond.local) return "Only on this Mac. Invite someone to share it.";
    if (this.standing(pond).owner) {
      const others = Math.max(0, members - 1);
      return others === 0
        ? "Shared, and nobody has joined yet."
        : `Shared with ${others} ${others === 1 ? "person" : "people"}.`;
    }
    return `You're ${this.standing(pond).viewer ? "a viewer" : "a member"} of ${pond.name}.`;
  }

  /** "Can't reach Squeak's cloud. Showing what was here at 10:42." */
  private offlineLineOf(asOf: number): string {
    const d = new Date(asOf);
    const at = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    return `Can't reach Squeak's cloud. Showing what was here at ${at}.`;
  }

  private summary(pond: LocalPond, members: number, threads: number, needsYou: number): PondSummary {
    const hash = [...pond.id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
    const status: PondStatus =
      pond.status === "denied" ? "declined" : pond.status === "active" && pond.local ? "local" : pond.status;
    return {
      id: pond.id,
      name: pond.name,
      role: pond.role,
      memberCount: members,
      threadCount: threads,
      needsYou,
      ...(pond.gitRemote ? { gitRemote: pond.gitRemote } : {}),
      ...(pond.projectId ? { projectId: pond.projectId } : {}),
      tint: TINTS[hash % TINTS.length]!,
      status,
      statusLine: this.statusLineOf(pond, members),
      ...(pond.deleted ? { deleted: true as const } : {}),
      ...(pond.ownerName ? { ownerName: pond.ownerName } : {}),
      ...(pond.status === "pending" && pond.deviceJoin ? { connecting: true as const } : {}),
      ...(pond.local ? { local: true } : {}),
      ...this.endings.view(pond.id, pond.name),
    };
  }

  /** What needs this person: a question anyone but a viewer may answer, or an approval on their own thread. */
  private needsCount(pond: LocalPond, threads: PondThread[]): number {
    const me = this.selfId(pond);
    const mayAnswer = this.standing(pond).can("answer-question", { thread: { starter: "", private: false } }) === true;
    return threads.filter((t) => {
      if (t.state !== "waiting") return false;
      if (t.starter === me) return true;
      return t.waitingFor === "question" && mayAnswer;
    }).length;
  }

  private staleSummary(pond: LocalPond): PondSummary {
    const snap = this.registry.snapshot(pond.id);
    if (!snap) return this.summary(pond, 0, 0, 0);
    return {
      ...this.summary(pond, snap.counts.members, snap.counts.threads, snap.counts.needsYou),
      offline: true,
      asOf: snap.asOf,
      offlineLine: this.offlineLineOf(snap.asOf),
    };
  }

  /** One pond's row. Never rejects: a relay that does not answer is the last good read, flagged offline. */
  private async summaryOf(pond: LocalPond): Promise<PondSummary> {
    if (pond.local) return this.summary(pond, 1, 0, 0);
    if (pond.status !== "active") {
      // A join still waiting is checked in the background (an answer, a lapse, a withdrawal); the row never waits on it.
      if (pond.status === "pending") this.refreshSoon(pond.id);
      return this.summary(pond, 0, 0, 0);
    }
    try {
      const members = await this.members(pond);
      if (members.size === 0 || (!this.standing(pond).owner && !memberOfDevice(members, this.identity.id))) {
        throw new FlotillaError(ACCESS_ENDED, 403, { access: "ended" });
      }
      const threads = await this.threadsOf(pond, members);
      const needsYou = this.needsCount(pond, threads);
      const view = this.registry.snapshot(pond.id)?.view;
      this.registry.remember(pond.id, {
        counts: { members: members.size, threads: threads.length, needsYou },
        ...(view ? { view } : {}),
      });
      this.rememberOwnerName(pond, members);
      return this.summary(pond, members.size, threads.length, needsYou);
    } catch (error) {
      if (FlotillaService.isAccessEnded(error)) {
        const verdict = await this.onAccessEnded(pond);
        if (verdict === "removed") return this.summary(pond, 0, 0, 0);
        const snap = this.registry.snapshot(pond.id);
        if (verdict === "ok") return this.staleSummary(pond);
        // Waiting for a new key: not offline, not removed. The last counts stand.
        return snap
          ? this.summary(pond, snap.counts.members, snap.counts.threads, snap.counts.needsYou)
          : this.summary(pond, 0, 0, 0);
      }
      return this.staleSummary(pond);
    }
  }

  async list(): Promise<PondSummary[]> {
    this.syncAccountPondsSoon();
    const ponds = this.registry.all().filter(
      // A declined, lapsed, withdrawn or removed pond stays listed until its person presses Remove, so the app can say so.
      (p) => p.status === "active" || p.status === "pending" || TERMINAL.includes(p.status),
    );
    const live = new Set(ponds.map((p) => p.id));
    const out = await Promise.all(
      ponds.map((pond) => {
        // A list is asked for often (the app, the phone); a pond's row is read again only when it may have changed.
        const cached = this.summaryCache.get(pond.id);
        if (cached && pond.status === "active" && this.now() - cached.at < SUMMARY_TTL_MS) return cached.row;
        return this.within(this.summaryOf(pond), this.budgetMs, () => this.staleSummary(pond)).then((row) => {
          if (pond.status === "active" && !pond.local && !row.offline)
            this.summaryCache.set(pond.id, { at: this.now(), row });
          return row;
        });
      }),
    );
    // A pond that is gone (forgotten, left) is gone from the cache too.
    for (const id of this.registry.snapshotIds()) if (!live.has(id)) this.registry.forgetSnapshot(id);
    // Joined in the cloud, not let in yet: a Connecting row from the relay's record, replaced by the real Pond once it arrives.
    void this.invitations().catch(() => undefined);
    return [
      ...out.map((row) => this.withConnection(row)),
      ...this.invites.connectingRows().filter((r) => !live.has(r.id)),
    ];
  }

  /** The one connection state of a row (connection.ts): from the live stream, the last read and the Owner's presence. */
  private withConnection(row: PondSummary): PondSummary {
    const rest = { ...row };
    delete rest.connection;
    if (row.status !== "active" || row.local) return rest;
    const connection = connectionOf({
      stream: this.options.liveState?.() ?? null,
      updateRequired: this.options.updateRequired?.() ?? false,
      reachable: row.offline !== true,
      owner: isOwnerRole(row.role),
      ...(this.ownerSeen.has(row.id) ? { ownerOnline: this.ownerSeen.get(row.id)! } : {}),
      ...(row.ownerName ? { ownerName: row.ownerName } : {}),
    });
    return { ...rest, connection };
  }

  /** The whole Mac in one word, for the list's header (the Ponds that have a connection of their own). */
  overallConnection(rows: PondSummary[]): Connection {
    return overallConnection(
      rows.map((r) => ({ owner: isOwnerRole(r.role), ...(r.connection ? { connection: r.connection } : {}) })),
    );
  }

  /** The live stream changed state: every row's word is stale, so the next list and view say the new one. */
  connectionChanged(): void {
    this.summaryCache.clear();
    for (const id of this.pondIds()) this.emit("connection", id);
  }

  /** Runs a refresh in the background at most every 15 s per pond: what a list or view wants answered, not waited on. */
  private refreshSoon(pondId: string): void {
    const last = this.pendingWake.get(pondId) ?? 0;
    if (this.now() - last < 15_000) return;
    this.pendingWake.set(pondId, this.now());
    // Quiet: a list that asks again must not, by this read alone, tell the app to read again (that was a loop).
    this.wake(pondId, { quiet: true });
  }

  private rememberOwnerName(pond: LocalPond, members: Map<string, MemberDoc>): void {
    const owner = members.get(memberIdOf(pond.ownerKey));
    if (owner && owner.name && pond.ownerName !== owner.name) {
      pond.ownerName = owner.name;
      this.save();
    }
  }

  /**
   * A read of an active pond was refused (401/403), or came back with nobody in it. A rotated pond key looks the same to a
   * member who has not picked it up yet, so: pick it up and read again before saying anything. Only then is it final:
   * `removed` when the relay still refuses, or the members are readable and this key is not among them.
   */
  private async onAccessEnded(pond: LocalPond): Promise<"ok" | "removed" | "waiting" | "offline"> {
    if (this.standing(pond).owner || pond.status !== "active") return "ok";
    const me = this.meIn(pond);
    try {
      await this.syncKeys(pond);
    } catch (error) {
      if (FlotillaService.isAccessEnded(error)) return this.markEnded(pond, "removed");
      return "offline";
    }
    try {
      const read = await this.membersRead(pond);
      const mine = memberOfDevice(read.members, this.identity.id);
      void me;
      if (mine) {
        if (!hasRole(pond, mine.role)) {
          pond.role = mine.role;
          this.save();
        }
        return "ok";
      }
      if (read.members.size > 0) return this.markEnded(pond, "removed");
      if (read.raw === 0) return this.markEnded(pond, "removed");
      return "waiting";
    } catch (error) {
      if (FlotillaService.isAccessEnded(error)) return this.markEnded(pond, "removed");
      return "offline";
    }
  }

  /** Records a terminal status once: the row stays, the watch stops, what was remembered goes. */
  private markEnded(pond: LocalPond, status: "removed" | "denied" | "revoked" | "expired", deleted = false): "removed" {
    if (pond.status === status) return "removed";
    pond.status = status;
    if (deleted) pond.deleted = true;
    pond.endedAt = this.now();
    delete pond.token;
    delete pond.joinToken;
    this.watches.get(pond.id)?.();
    this.watches.delete(pond.id);
    // This device's copy of the Pond goes the next time it learns of the end (issue #128): the row stays to say why.
    pond.keys = {};
    this.save();
    this.wipeLocalCopy(pond.id);
    this.emit("changed", pond.id);
    this.emit("ended", pond.id, status);
    return "removed";
  }

  // invites and joining: Invites (invites.ts) holds the relay's record; these keep the names every caller uses

  prepareFirstInvite(pondId: string): Promise<void> {
    return this.invites.prepareFirstInvite(pondId);
  }
  inviteEmails(pondId: string, emails: string[], role: Role): Promise<{ results: InviteResult[] }> {
    return this.invites.inviteEmails(pondId, emails, role);
  }
  people(pondId: string): Promise<PeopleView> {
    return this.invites.people(pondId);
  }
  resendInvite(pondId: string, inviteId: string): Promise<{ invite: InviteRecord; mailed: boolean }> {
    return this.invites.resendInvite(pondId, inviteId);
  }
  withdrawInvite(pondId: string, inviteId: string): Promise<{ invite: InviteRecord }> {
    return this.invites.withdrawInvite(pondId, inviteId);
  }
  inviteAgain(pondId: string, inviteId: string, role?: Role): Promise<{ invite: InviteRecord; mailed: boolean }> {
    return this.invites.inviteAgain(pondId, inviteId, role);
  }
  invitations(fresh = false): Promise<Invitation[]> {
    return this.invites.invitations(fresh);
  }
  invitationsRead(fresh = false): Promise<{ invitations: Invitation[]; stale: boolean }> {
    return this.invites.invitationsRead(fresh);
  }
  invitationsChanged(): void {
    this.invites.invitationsChanged();
  }
  joinInvitation(inviteId: string): Promise<{ pondId: string; invitation: Invitation }> {
    return this.invites.joinInvitation(inviteId);
  }
  declineInvitation(inviteId: string): Promise<{ invitation: Invitation }> {
    return this.invites.declineInvitation(inviteId);
  }

  /** What Invites reaches back for: the parts of a Pond it does not own (invites.ts, `InvitesHost`). */
  private invitesHost(): InvitesHost {
    return {
      port: () => this.options.invites,
      supportDir: this.options.supportDir,
      now: () => this.now(),
      changed: (pondId) => void this.emit("changed", pondId),
      registry: this.registry,
      activePond: (id) => this.activePond(id),
      allowInvite: (pond) => this.allow(pond, "invite", {}, "Only an owner can invite."),
      isOwner: (pond) => this.standing(pond).owner,
      view: (id) => this.view(id),
      members: (pond) => this.members(pond),
      share: (id) => this.endings.share(id),
      setThreadPrivate: (id, threadId, value) => this.setThreadPrivate(id, threadId, value),
      save: () => this.save(),
      ripple: (id, text, who, kind) => this.ripple(id, text, who, kind),
      forgetPond: (id) => this.forgetPond(id),
      syncAccountPondsIfDue: (fresh) => {
        if (fresh || this.now() - this.accountSyncAt >= INVITATIONS_TTL_MS) {
          this.accountSyncAt = 0;
          void this.syncAccountPonds().catch(() => undefined);
        }
      },
      indexAccounts: (pond, add, remove, invited) => this.indexAccounts(pond, add, remove, invited),
      summary: (pond, m, th, n) => this.summary(pond, m, th, n),
    };
  }

  // members and keys: Membership (membership.ts) holds the removals, roles, key rotation and device requests; these keep
  // the names every caller uses (and the names the WRITES patch at the end of this file wraps)

  private tokenFor(pond: LocalPond, member: MemberDoc, device?: MemberDevice): Promise<HeldToken | undefined> {
    return this.membership.tokenFor(pond, member, device);
  }
  private sendKeyTo(pond: LocalPond, member: MemberDoc): Promise<void> {
    return this.membership.sendKeyTo(pond, member);
  }
  private adoptDeviceRequests(pond: LocalPond): Promise<void> {
    return this.membership.adoptDeviceRequests(pond);
  }
  removeMember(pondId: string, memberId: string): Promise<void> {
    return this.membership.removeMember(pondId, memberId);
  }
  removeDevice(pondId: string, memberId: string, deviceKeyId: string): Promise<void> {
    return this.membership.removeDevice(pondId, memberId, deviceKeyId);
  }
  removeOwnDevice(pondId: string, deviceId: string): Promise<void> {
    return this.membership.removeOwnDevice(pondId, deviceId);
  }
  applyAccountGone(pondId: string, accountId: string, reason: "left" | "removed" | "deleted"): Promise<void> {
    return this.membership.applyAccountGone(pondId, accountId, reason);
  }
  /** Whether a removal of this member is running now (the pond view says "Removing..."). */
  isRemoving(pondId: string, memberId: string): boolean {
    return this.membership.isRemoving(pondId, memberId);
  }
  changeRole(pondId: string, memberId: string, role: Role): Promise<void> {
    return this.membership.changeRole(pondId, memberId, role);
  }
  leave(pondId: string): Promise<void> {
    return this.membership.leave(pondId);
  }
  rotateKey(pondId: string): Promise<void> {
    return this.membership.rotateKey(pondId);
  }

  /** What Membership reaches back for: the parts of a Pond it does not own (membership.ts, `MembershipHost`). */
  private membershipHost(): MembershipHost {
    return {
      relay: () => this.options.relay,
      identity: () => this.identity,
      now: () => this.now(),
      emit: (event, pondId) => void this.emit(event, pondId),
      endings: this.endings,
      deviceAdds: this.deviceAdds,
      joining: () => this.invites.joining,
      told: () => this.invites.told(),
      activePond: (id) => this.activePond(id),
      allow: (pond, action, ctx, message) => this.allow(pond, action, ctx, message),
      standing: (pond) => this.standing(pond),
      members: (pond) => this.members(pond),
      storeOf: (pond) => this.storeOf(pond),
      docPath: (pondId, kind, doc) => this.docPath(pondId, kind, doc),
      writeMember: (pond, member) => this.writeMember(pond, member),
      put: (pond, kind, docId, value) => this.put(pond, kind, docId, value),
      ripple: (id, text, who, kind) => this.ripple(id, text, who, kind),
      save: () => this.save(),
      settleIndex: (id) => this.settleIndex(id),
      indexAccounts: (pond, add, remove) => this.indexAccounts(pond, add, remove),
      ownAccountId: () => this.ownAccountId(),
      deletePond: (id) => this.deletePond(id),
      queueForOwner: (id, act) => this.queueForOwner(id, act),
      forgetPond: (id) => this.forgetPond(id),
    };
  }

  // Members are accounts (docs/ponds.md): the owner's side

  /** Tells the relay which accounts are members of this pond (its per-account index); best effort, repeated by `reconcileAccountIndex`. */
  private async indexAccounts(
    pond: LocalPond,
    add: string[],
    remove: string[],
    invited: Record<string, "member" | "viewer"> = {},
  ): Promise<void> {
    const relay = this.options.relay;
    if (!relay?.indexAccounts || (pond.location as { provider?: string } | null)?.provider !== "catalyst") return;
    const own = this.standing(pond).owner ? await this.ownAccountId() : null;
    // A person who joined and is not a Member document yet is listed with the role they were invited with.
    const roles: Record<string, "owner" | "member" | "viewer"> = { ...invited };
    if (add.length > 0) {
      for (const m of (await this.members(pond)).values()) {
        if (m.accountId && add.includes(m.accountId)) roles[m.accountId] = m.role;
      }
      if (own && add.includes(own)) roles[own] = "owner";
    }
    for (let i = 0; i < Math.max(add.length, remove.length, 1); i += 50) {
      const chunk = add.slice(i, i + 50);
      await relay.indexAccounts(pond.id, {
        ownerKey: pond.ownerKey,
        name: pond.name,
        ownerName: this.accountLabel(),
        ...(own ? { ownerUserId: own } : {}),
        roles: Object.fromEntries(chunk.flatMap((id) => (roles[id] ? [[id, roles[id]!]] : []))),
        add: chunk,
        remove: remove.slice(i, i + 50),
      });
    }
  }

  /** Every 30 minutes (and on the first pass after start): the index says exactly the accounts that are members now. */
  private async reconcileAccountIndex(pond: LocalPond): Promise<void> {
    if (pond.local || !this.options.relay?.indexAccounts) return;
    const at = this.now();
    if (at - (this.indexChecks.get(pond.id) ?? 0) < NAME_REFRESH_MS) return;
    this.indexChecks.set(pond.id, at);
    const members = await this.members(pond);
    const ids = [
      ...new Set([...members.values()].filter((m) => !isOwnerMember(m) && m.accountId).map((m) => m.accountId!)),
    ];
    // The Owner's own account is listed too, so their other devices (the browser) can ask to be added.
    const own = this.standing(pond).owner ? await this.ownAccountId() : null;
    if (own && !ids.includes(own)) ids.push(own);
    if (ids.length > 0) await this.indexAccounts(pond, ids, []);
  }

  /** This Mac's own account id, as the relay attests it (`names().self`); cached for ten minutes. Null when signed out. */
  private async ownAccountId(): Promise<string | null> {
    const at = this.now();
    if (this.ownAccountCache && at - this.ownAccountCache.at < 10 * 60_000) return this.ownAccountCache.id;
    try {
      const id = (await this.options.account?.names([]))?.self?.userId ?? null;
      this.ownAccountCache = { id, at };
      return id;
    } catch {
      return this.ownAccountCache?.id ?? null;
    }
  }
  private ownAccountCache: { id: string | null; at: number } | null = null;

  // The account's devices (Settings > Your devices): one list for the whole account, never a Pond's

  /** This device's kind as the relay lists it. */
  private deviceKind(): "mac" | "web" {
    return this.identity.nest === null ? "web" : "mac";
  }

  /** Lists this device under the account (idempotent, best effort). */
  async registerSelf(): Promise<void> {
    const relay = this.options.relay;
    if (!relay?.registerDevice) return;
    await relay
      .registerDevice({
        publicKey: this.identity.publicKey,
        name: this.identity.nest || this.accountLabel(),
        kind: this.deviceKind(),
      })
      .catch(() => undefined);
  }

  /** The account's devices, this one included and marked. Throws `FlotillaError` 503 when the cloud will not say. */
  async accountDevices(): Promise<AccountDevice[]> {
    const relay = this.options.relay;
    if (!relay?.accountDevices) throw new FlotillaError("Your devices need the Squeak cloud.", 503);
    await this.registerSelf();
    try {
      return await relay.accountDevices(this.identity.id);
    } catch {
      throw new FlotillaError("Squeak couldn't reach your devices. Try again.", 503);
    }
  }

  /** Removes one of the account's devices from the account and every Pond (the relay cuts it off; Owners' Macs rotate). */
  async removeAccountDevice(deviceId: string): Promise<void> {
    const relay = this.options.relay;
    if (!relay?.removeAccountDevice) throw new FlotillaError("Your devices need the Squeak cloud.", 503);
    if (deviceId === this.identity.id) throw new FlotillaError("This is the device you are using.", 409);
    try {
      await relay.removeAccountDevice(deviceId);
    } catch (error) {
      if (error instanceof RelayRefused && error.status === 404) throw new FlotillaError("No such device.", 404);
      throw new FlotillaError("Squeak couldn't remove that device. Try again.", 503);
    }
  }

  // Members are accounts: this Mac as a later device

  /** The account on this Mac changed (signed in): the next sync is not held back by the last one. */
  accountChanged(): void {
    this.accountSyncAt = 0;
    this.deviceSkips.clear();
    this.registry.clearLeft();
  }

  /** Runs `syncAccountPonds` in the background at most every few minutes; never throws. */
  private syncAccountPondsSoon(): void {
    if (this.now() - this.accountSyncAt < ACCOUNT_SYNC_MS) return;
    void this.syncAccountPonds().catch(() => undefined);
  }

  /**
   * A Mac signed in to an account that is a member of ponds it has not opened (it joined in a browser first) asks to be
   * added to each: the relay lists them for this account only, and the owner's Mac adds this device. No invite, code or
   * approval. A pond already here, in any state, is left alone, and a removed device is refused by the relay.
   */
  async syncAccountPonds(): Promise<number> {
    const relay = this.options.relay;
    if (!relay?.accountPonds || !relay.requestDevice || this.accountSyncing) return 0;
    this.accountSyncing = true;
    this.accountSyncAt = this.now();
    let asked = 0;
    try {
      await this.registerSelf();
      let list;
      try {
        list = await relay.accountPonds();
      } catch {
        return 0;
      }
      const me = this.identity;
      this.registry.pruneLeft(new Set(list.filter((e) => !e.left && !e.deleted).map((e) => e.pondId)));
      for (const entry of list) {
        if (entry.deleted) {
          // The Owner deleted the pond and this device missed the Owner's note: it still reads "<Pond> was deleted".
          const mine = this.registry.get(entry.pondId);
          if (mine && !this.standing(mine).owner && !TERMINAL.includes(mine.status))
            this.markEnded(mine, "removed", true);
          continue;
        }
        if (entry.left) {
          // This account left the pond on another device: drop it here and never ask for it again.
          const mine = this.registry.get(entry.pondId);
          if (mine && !this.standing(mine).owner) {
            this.forgetPond(entry.pondId);
            this.emit("changed", entry.pondId);
          }
          continue;
        }
        const existing = this.registry.get(entry.pondId);
        const lapsed =
          existing?.deviceJoin && existing.status === "pending" && (existing.inviteExpiresAt ?? 0) <= this.now();
        if (existing && !TERMINAL.includes(existing.status) && !lapsed) continue;
        if ((this.deviceSkips.get(entry.pondId) ?? 0) > this.now()) continue;
        if ((this.registry.leftUntil(entry.pondId) ?? 0) > this.now()) continue;
        if (!POND_ID.test(entry.pondId)) continue;
        let issued;
        try {
          issued = await relay.requestDevice({
            pondId: entry.pondId,
            publicKey: me.publicKey,
            boxKey: me.publicKey,
            client: me.nest === null ? "web" : "mac",
            nest: me.nest,
          });
        } catch {
          // Refused (removed, rate limit) or unreachable: not again for a while.
          this.deviceSkips.set(entry.pondId, this.now() + ACCOUNT_SYNC_MS * 3);
          continue;
        }
        const at = this.now();
        this.registry.set({
          id: entry.pondId,
          name: (entry.name ?? "A pond").slice(0, 200),
          ...(entry.ownerName ? { ownerName: entry.ownerName.slice(0, 100) } : {}),
          status: "pending",
          role: "viewer",
          ownerKey: entry.ownerKey,
          location: { provider: "catalyst", relayUrl: relay.url },
          joinToken: issued.token,
          deviceJoin: true,
          keys: {},
          current: 0,
          requestId: issued.reqId,
          inviteExpiresAt: issued.expiresAt,
          requestedAt: at,
          threads: {},
          nonces: {},
        });
        this.save();
        asked += 1;
        this.watch(entry.pondId);
        this.wake(entry.pondId);
        this.emit("changed", entry.pondId);
      }
    } finally {
      this.accountSyncing = false;
    }
    return asked;
  }

  /** Throws the calm refusal when this Mac may not start its own Ducks in the pond (before anything is started). */
  async assertCanStart(pondId: string): Promise<void> {
    this.activePond(pondId);
    // The stashed own-Mac mode (flag on) runs on the Member's own Mac with their own account, so it spends nothing of
    // the Owner's; a Duck that runs on the Owner's Mac is asked for with `requestStart` and waits for approval.
    const answer = this.startAnswer(pondId);
    if (answer.where === "this-mac") return;
    throw new FlotillaError(flag("pondOwnThreads") ? (answer.reason ?? OWN_THREADS_OFF) : OWN_THREADS_OFF, 403);
  }

  /** A Member's Mac takes the policy the Owner's meta document carries. True when it changed. */
  private adoptPolicy(pond: LocalPond, meta: PondMeta): boolean {
    const next = readPolicy(meta.policy);
    if (JSON.stringify(next) === JSON.stringify(pond.policy ?? DEFAULT_POLICY)) return false;
    pond.policy = next;
    return true;
  }

  /**
   * Owner: sets the Pond policy (docs/adr/0006-pond-policy.md). `reachDucks` and `startDucks` are the Pond's own settings;
   * `overrides` maps a member id to that person's own settings, or to null to take the override away (the Pond's setting
   * applies again). It travels in the Pond's signed meta document, so every Member's Mac and the web read the same thing.
   */
  async setPolicy(
    pondId: string,
    input: { reachDucks?: unknown; startDucks?: unknown; overrides?: Record<string, unknown> },
    /** `quiet`: the caller says its own Room line (Always allow, 13.6), so this change adds none. */
    opts: { quiet?: boolean } = {},
  ): Promise<PondPolicy> {
    const pond = this.activePond(pondId);
    this.allow(pond, "set-policy", {}, "Only an owner can change what Members may do.");
    const current = this.policyOf(pond);
    const settings: PolicySettings = { reachDucks: current.reachDucks, startDucks: current.startDucks };
    if (input.reachDucks !== undefined) {
      if (!isReachDucks(input.reachDucks)) throw new FlotillaError("Ducks are reached in the room or directly.");
      settings.reachDucks = input.reachDucks;
    }
    if (input.startDucks !== undefined) {
      if (!isStartDucks(input.startDucks)) throw new FlotillaError("Ducks are started by the room or by members.");
      settings.startDucks = input.startDucks;
    }
    const overrides: Record<string, Partial<PolicySettings>> = { ...current.overrides };
    if (input.overrides) {
      const members = pond.local ? new Map<string, MemberDoc>() : await this.members(pond);
      for (const [memberId, raw] of Object.entries(input.overrides)) {
        const found = members.get(memberId);
        if (!found && !pond.local) throw new FlotillaError("No such member.", 404);
        if (isOwnerMember(found)) throw new FlotillaError("The Owner's place can't be limited.", 409);
        if (raw === null) {
          delete overrides[memberId];
          continue;
        }
        const w = raw as Record<string, unknown>;
        const next: Partial<PolicySettings> = { ...overrides[memberId] };
        if ("reachDucks" in w) {
          if (w.reachDucks === null) delete next.reachDucks;
          else if (isReachDucks(w.reachDucks)) next.reachDucks = w.reachDucks;
          else throw new FlotillaError("Ducks are reached in the room or directly.");
        }
        if ("startDucks" in w) {
          if (w.startDucks === null) delete next.startDucks;
          else if (isStartDucks(w.startDucks)) next.startDucks = w.startDucks;
          else throw new FlotillaError("Ducks are started by the room or by members.");
        }
        if (Object.keys(next).length === 0) delete overrides[memberId];
        else overrides[memberId] = next;
      }
    }
    // An override of someone who is no longer here is dropped with the next change.
    if (!pond.local) {
      const ids = new Set((await this.members(pond)).keys());
      for (const id of Object.keys(overrides)) if (!ids.has(id)) delete overrides[id];
    }
    const next: PondPolicy = { ...settings, ...(Object.keys(overrides).length > 0 ? { overrides } : {}) };
    // Setting the defaults on a Pond that never set any still records that the Owner chose them.
    if (pond.policy && JSON.stringify(next) === JSON.stringify(current)) return current;
    pond.policy = next;
    this.save();
    if (!pond.local) {
      const me = this.identity;
      await this.put(pond, "pond", "meta", {
        id: pond.id,
        name: pond.name,
        owner: me.id,
        ownerKey: me.publicKey,
        created: this.now(),
        ...(pond.gitRemote ? { gitRemote: pond.gitRemote } : {}),
        policy: next,
      } satisfies PondMeta);
      if (!opts.quiet) await this.ripple(pondId, "changed what members may do").catch(() => undefined);
    }
    this.emit("changed", pondId);
    return next;
  }

  /** Owner: renames the pond for everyone (the meta document), and here. */
  async renamePond(pondId: string, name: string): Promise<void> {
    const pond = this.activePond(pondId);
    this.allow(pond, "rename-pond", {}, "Only an owner can rename the pond.");
    const next = name.trim();
    if (!next || next.length > 200) throw new FlotillaError("A pond needs a name.");
    if (next === pond.name) return;
    if (!pond.local) {
      const me = this.identity;
      await this.put(pond, "pond", "meta", {
        id: pond.id,
        name: next,
        owner: me.id,
        ownerKey: me.publicKey,
        created: this.now(),
        ...(pond.gitRemote ? { gitRemote: pond.gitRemote } : {}),
        ...(pond.policy ? { policy: pond.policy } : {}),
      } satisfies PondMeta);
    }
    pond.name = next;
    this.save();
    if (!pond.local) await this.ripple(pondId, `renamed the pond to ${next}`).catch(() => undefined);
    this.emit("changed", pondId);
  }

  /**
   * Owner: Delete. A local Pond is forgotten here (same id kept aside, Ducks stay linked); a shared one ends for everyone,
   * cloud first, with progress recorded so a half-done delete resumes (PondEnding).
   */
  async deletePond(pondId: string): Promise<void> {
    const pond = this.pond(pondId);
    // Who may delete is the Pond policy's call (a Pond mid-delete is still this Owner's: the resume needs no new check).
    if (pond.status === "active" && !pond.ending)
      this.allow(pond, "delete-pond", {}, "Only an owner can delete the pond.");
    await this.endings.end(pondId, "delete");
  }

  /** Remove: forgets a pond whose join or membership ended, or a request not yet decided. An active pond is never forgotten here. */
  async forget(pondId: string): Promise<void> {
    await this.endings.end(pondId, "forget");
  }

  /** The one end the person is offered for this Pond (`POST /ponds/<id>/end { kind }` runs it). */
  async end(pondId: string, kind: EndKind): Promise<void> {
    const offer = this.endings.offer(pondId);
    if (!offer) throw new FlotillaError("no such pond", 404);
    if (offer.primary !== kind) throw new FlotillaError("That isn't something you can do to this pond.", 409);
    await this.endings.end(pondId, kind);
  }

  endOffer(pondId: string): EndOffer | null {
    return this.endings.offer(pondId);
  }

  /** Makes the Pond shared (idempotent, resumable). Invite does this first. */
  async share(pondId: string): Promise<void> {
    await this.endings.share(pondId);
  }

  sharingOf(pondId: string): Sharing {
    return this.endings.sharing(pondId);
  }

  /** At start: finishes every end that was half done and every account index left wrong. */
  resumeEndings(): Promise<void> {
    return this.endings.resume((message, error) => logger.warn(message, { error: String(error) }));
  }

  /** The steps PondEnding runs. Each is safe to run twice; the sequence and the progress record are PondEnding's. */
  private endingPort(): EndingPort {
    const record = (id: string): LocalPond | undefined => this.registry.get(id);
    return {
      facts: (id) => {
        const p = record(id);
        if (!p) return null;
        const members = this.registry.snapshot(id)?.counts.members ?? 1;
        return {
          id,
          name: p.name,
          role: p.role,
          local: !!p.local,
          status: p.status === "active" ? "active" : p.status === "pending" ? "pending" : "over",
          people: members,
          ...(p.ownerName ? { ownerName: p.ownerName } : {}),
          cloud: this.hasCloud(),
          ...(p.ending ? { ending: p.ending } : {}),
          ...(p.sharingStarted ? { sharingStarted: true } : {}),
        };
      },
      mark: (id, ending) => {
        const p = record(id);
        if (!p) return;
        if (ending) p.ending = ending;
        else delete p.ending;
        this.save();
      },
      run: (id, step) => this.runEndStep(id, step),
      changed: (id) => {
        this.summaryCache.delete(id);
        this.emit("changed", id);
      },
      removeMember: (id, memberId) => this.membership.removeAndRotate(id, memberId, (gone) => `removed ${gone.name}`),
      unindexed: (id) => record(id)?.unindexed ?? [],
      settleIndex: (id) => this.settleIndex(id),
      publish: (id) => this.publish(id),
      ensureAtRelay: (id) => this.ensureAtRelay(id),
      markSharing: (id, started) => {
        const p = record(id);
        if (!p) return;
        if (started) p.sharingStarted = true;
        else delete p.sharingStarted;
        this.save();
      },
      unfinished: () =>
        this.registry
          .all()
          .filter((p) => p.ending || (p.unindexed?.length ?? 0) > 0)
          .map((p) => p.id),
    };
  }

  private async runEndStep(pondId: string, step: EndStep): Promise<void> {
    const pond = this.pond(pondId);
    switch (step) {
      case "remove": {
        // A local Pond ends with its project: the host's own Remove from Squeak (it refuses while a chat is working, with
        // its sentence, and calls `projectRemoved`), so the row leaves the sidebar. Without a project there is only the record.
        const remove = this.options.removeProject;
        if (remove && pond.projectId) {
          try {
            await remove(pond.projectId);
          } catch (error) {
            const e = error as { status?: number; message?: string };
            throw new FlotillaError(e.message || "Squeak couldn't remove it. Try again.", e.status ?? 503);
          }
        }
        this.forgetPond(pondId);
        return;
      }
      case "forget": {
        const leaving = !this.standing(pond).owner && pond.status === "active";
        this.forgetPond(pondId);
        if (leaving) {
          // Kept on disk: a restart inside the day must not ask to be added back.
          this.registry.skipLeft(pondId, this.now() + LEFT_SKIP_MS);
        }
        return;
      }
      case "tell": {
        const members = await this.members(pond);
        // Each Member's device is told "deleted" first, so it reads "<Pond> was deleted." and not "You were removed". A
        // missed note is a courtesy lost (the relay's deleted index row and the revoked token say the same), not a failure.
        let told = 0;
        for (const member of members.values()) {
          if (member.id === this.identity.id) continue;
          await this.membership
            .sendRemoval(pond, member, undefined, true)
            .then(() => told++)
            .catch((error) => logger.warn("could not tell a member the pond was deleted", { error: String(error) }));
        }
        const grace = this.options.deleteGraceMs ?? 2_000;
        if (told > 0 && grace > 0) await new Promise((r) => setTimeout(r, grace));
        return;
      }
      case "revoke": {
        for (const member of (await this.members(pond)).values()) {
          if (member.id !== this.identity.id) {
            await this.membership.revokeToken(pond, member.id, "Squeak couldn't end a member's access. Try again.");
          }
        }
        return;
      }
      case "cloud": {
        if (this.standing(pond).owner) {
          // The cloud's people records end with the Pond, so a browser or another device of a Member reads "<Pond> was
          // deleted" too. A relay without the route, or one that already ended it (the web asked first), is done.
          try {
            await this.options.relay?.deletePond?.(pond.id, pond.name);
          } catch (error) {
            const gone = error instanceof RelayRefused && (error.status === 404 || error.status === 405);
            if (!gone) throw new FlotillaError("Squeak couldn't end the Pond in the cloud. Try again.", 503);
          }
          return;
        }
        // The account-level leave first, so another device of this account does not take the pond back. A relay without
        // the route (404, 405: an older one) leaves it to the owner's removal.
        try {
          await this.options.relay?.leaveAccountPond?.(pondId);
        } catch (error) {
          const missing = error instanceof RelayRefused && (error.status === 404 || error.status === 405);
          if (!missing && !(error instanceof Error && error.message === "404")) {
            throw new FlotillaError(LEAVE_NOT_CONFIRMED, 503);
          }
        }
        return;
      }
      case "documents": {
        const store = this.storeOf(pond);
        const me = this.identity.id;
        // Members first: from then on everyone else reads "removed". Every list and delete counts: a failure is not skipped.
        for (const { id } of await store.list(`channels/${pond.id}/members`)) {
          if (id !== me) await store.delete(this.docPath(pond.id, "members", id));
        }
        const kinds = ["keys", "holds", "threads", "tevents", "tcmds", "room", "rposts", "rtasks", "memory"];
        for (const kind of kinds) {
          for (const { id } of await store.list(`channels/${pond.id}/${kind}`)) {
            await store.delete(this.docPath(pond.id, kind, id));
          }
        }
        await store.delete(this.docPath(pond.id, "members", me));
        await store.delete(this.docPath(pond.id, "pond", "meta"));
        return;
      }
      case "owner": {
        // Told to the Owner's Mac through the cloud queue (it waits there if that Mac is away); the relay's refusal of this
        // account's token is what ends access at once. A token the Owner already ended is the leave done; any other failure
        // leaves the person in, to try again.
        try {
          await this.queueForOwner(pond.id, { leave: true });
        } catch (error) {
          if (!FlotillaService.isAccessEnded(error)) throw error;
        }
        return;
      }
    }
  }

  /** The relay's account index lists no account this Owner removed; throws a plain sentence when it still does. */
  private async settleIndex(pondId: string): Promise<void> {
    const pond = this.registry.get(pondId);
    const pending = pond?.unindexed ?? [];
    if (!pond || pending.length === 0) return;
    try {
      await this.indexAccounts(pond, [], pending);
    } catch {
      throw new FlotillaError(`Couldn't finish removing them from ${pond.name}. Try again.`, 503);
    }
    delete pond.unindexed;
    this.save();
  }

  /** The relay knows this Pond, with this account as Owner (idempotent). */
  private async ensureAtRelay(pondId: string): Promise<void> {
    const pond = this.pond(pondId);
    const port = this.options.invites;
    if (!port?.ensurePond) return;
    await this.invites.viaRelay(() => port.ensurePond!(pond.id, pond.name));
  }

  // refresh: what a wake-up does

  /** Reads what changed that this Mac must act on: an approval, a rotated key, a removal. Then tells listeners. */
  async refresh(pondId: string, options: { quiet?: boolean } = {}): Promise<void> {
    const pond = this.registry.get(pondId);
    if (!pond || TERMINAL.includes(pond.status)) return;
    if (pond.local) return;
    const before = options.quiet ? JSON.stringify(pond) : "";
    if (pond.status === "pending") {
      await this.refreshPending(pond);
    } else {
      await this.refreshActive(pond);
    }
    // A safety poll that found this Mac's own record unchanged says nothing: the app need not read the pond again.
    if (options.quiet && JSON.stringify(this.registry.get(pondId)) === before) return;
    this.emit("changed", pondId);
  }

  /**
   * A later device of an account already in the Pond, waiting for the Owner's Mac to seal the key (docs/ponds.md, "Members
   * are accounts"): in once its key is a member's, gone when the relay refuses its read token or the token runs out.
   */
  private async refreshPending(pond: LocalPond): Promise<void> {
    // A pending record that is no device's (an old join request) has nothing to wait on.
    if (!pond.deviceJoin) return this.forgetPond(pond.id);
    const me = this.identity;
    const lapsed = (): boolean => pond.inviteExpiresAt !== undefined && this.now() >= pond.inviteExpiresAt;
    let read: { members: Map<string, MemberDoc>; raw: number };
    try {
      read = await this.membersRead(pond);
      if (read.members.size === 0 && read.raw > 0) {
        // Let in with a newer key than the first: the key arrives in this member's own keys document.
        await this.syncKeys(pond, false);
        read = await this.membersRead(pond);
      }
    } catch (error) {
      if (!FlotillaService.isAccessEnded(error)) throw error;
      // A device's own token refused (it ran out, or the owner ended it): nothing to show, the account's ponds ask again.
      return this.dropDeviceJoin(pond);
    }
    const mine = memberOfDevice(read.members, me.id);
    if (mine) {
      pond.status = "active";
      pond.role = mine.role;
      // A later device of someone acts as that member from here on (the id the owner's documents name).
      if (mine.id !== me.id) pond.memberId = mine.id;
      delete pond.deviceJoin;
      delete pond.requestedAt;
      this.rememberOwnerName(pond, read.members);
      this.save();
      await this.syncKeys(pond, false);
      const meta = await this.meta(pond);
      if (meta) {
        pond.name = meta.name;
        if (meta.gitRemote) pond.gitRemote = meta.gitRemote;
        this.adoptPolicy(pond, meta);
        this.save();
      }
      this.emit("joined", pond.id);
      return;
    }
    this.rememberOwnerName(pond, read.members);
    // No join request document: the device's read token runs out, and the next sync asks again.
    if (lapsed()) this.dropDeviceJoin(pond);
  }

  /** A device's request that nobody answered (or whose token the relay refused) leaves nothing behind. */
  private dropDeviceJoin(pond: LocalPond): void {
    this.deviceSkips.set(pond.id, this.now() + ACCOUNT_SYNC_MS);
    this.forgetPond(pond.id);
  }

  private async refreshActive(pond: LocalPond): Promise<void> {
    const me = this.meIn(pond);
    try {
      await this.syncKeys(pond);
    } catch (error) {
      if (!FlotillaService.isAccessEnded(error)) throw error;
      if ((await this.onAccessEnded(pond)) === "removed") return;
    }
    if (!this.standing(pond).owner) {
      const read = await this.membersRead(pond).catch((error: unknown) => {
        if (FlotillaService.isAccessEnded(error)) return "ended" as const;
        throw error;
      });
      if (read === "ended") {
        await this.onAccessEnded(pond);
        return;
      }
      const mine = memberOfDevice(read.members, this.identity.id);
      void me;
      if (mine) {
        pond.role = mine.role;
        this.rememberOwnerName(pond, read.members);
        this.save();
      } else if (read.members.size > 0 || read.raw === 0) {
        this.markEnded(pond, "removed");
        return;
      }
      // The owner may have renamed the pond.
      const meta = await this.meta(pond).catch(() => null);
      if (meta && meta.name !== pond.name) {
        pond.name = meta.name;
        this.save();
      }
      // ...or changed what Members may do: this Mac's own checks and `me.can` follow at once.
      if (meta && this.adoptPolicy(pond, meta)) {
        this.save();
        this.emit("changed", pond.id);
      }
    }
    // This Mac's account may be a member of ponds it has not opened yet (it joined in a browser first).
    this.syncAccountPondsSoon();
    if (this.standing(pond).owner) {
      await this.applyQueuedActs(pond).catch(() => undefined);
      // The relay's invite record first: a person who joined is listed so their devices can ask, and is made a Member when one does.
      await this.invites.syncInvites(pond).catch(() => undefined);
      await this.adoptDeviceRequests(pond).catch(() => undefined);
      await this.reconcileAccountIndex(pond).catch(() => undefined);
      await this.membership.renewTokens(pond).catch(() => undefined);
      await this.refreshMemberNames(pond).catch(() => undefined);
    }
  }

  /** What the flock sees for a member: their account's name, "Signed-out member" for a Catalyst member with no account. */
  private shownName(pond: LocalPond, m: MemberDoc): string {
    if (m.accountId || isOwnerMember(m)) return m.name;
    return (pond.location as { provider?: string } | null)?.provider === "catalyst" ? SIGNED_OUT_MEMBER : m.name;
  }

  /**
   * An owner's Mac keeps member names equal to their accounts' (a person may change their name at Zoho or Google): at most
   * every 30 minutes per pond, one relay call for up to 50 members, a member document rewritten only when a name differs.
   * The owner's own document follows this Mac's account the same way.
   */
  private async refreshMemberNames(pond: LocalPond): Promise<void> {
    const account = this.options.account;
    if (!account || pond.local || pond.status !== "active") return;
    const at = this.now();
    if (at - (this.nameChecks.get(pond.id) ?? 0) < NAME_REFRESH_MS) return;
    this.nameChecks.set(pond.id, at);
    const me = this.identity;
    const members = await this.members(pond);
    const mine = members.get(me.id);
    const own = this.accountLabel();
    const ownEmail = this.accountEmail();
    if (mine && (mine.name !== own || (ownEmail && mine.email !== ownEmail))) {
      await this.writeMember(pond, { ...mine, name: own, ...this.emailField() });
    }
    const withAccount = [...members.values()].filter((m) => m.accountId && m.id !== me.id);
    for (let i = 0; i < withAccount.length; i += 50) {
      const chunk = withAccount.slice(i, i + 50);
      const found = await account.names(chunk.map((m) => m.accountId!));
      for (const m of chunk) {
        const row = found.names[m.accountId!];
        const name = row ? personName(row.name, row.email) : undefined;
        if (row && name && (name !== m.name || (row.email && row.email !== m.email))) {
          await this.writeMember(pond, { ...m, name, ...(row.email ? { email: row.email.slice(0, 200) } : {}) });
        }
      }
    }
  }

  private async meta(pond: LocalPond): Promise<PondMeta | null> {
    const doc = await this.storeOf(pond).get(this.docPath(pond.id, "pond", "meta"));
    if (!doc) return null;
    const read = this.readSigned(pond, "pond", "meta", doc, (d) =>
      d === memberIdOf(pond.ownerKey) ? pond.ownerKey : null,
    );
    const meta = read ? readMeta(read.value) : null;
    return meta && meta.ownerKey === pond.ownerKey ? meta : null;
  }

  /** Picks up a rotated pond key: sealed to this member's public key, signed by the owner. */
  private async syncKeys(pond: LocalPond, allowRemoval = true): Promise<void> {
    const me = this.identity;
    const docPath = this.docPath(pond.id, "keys", me.id);
    const doc = await this.storeOf(pond).get(docPath);
    if (!doc?.sig || doc.device !== memberIdOf(pond.ownerKey)) return;
    if (!verifyText(pond.ownerKey, signedText(docPath, doc.box), doc.sig)) return;
    try {
      const grant = openFromMember<{
        version: number;
        key: string;
        versions?: unknown;
        removed?: unknown;
        deleted?: unknown;
        token?: { value?: unknown; expiresAt?: unknown };
      }>(me.privateKey, doc.box);
      if (grant.removed === true) {
        // A person asking to join again still has the old note: it ends nothing until the owner approves.
        if (allowRemoval) this.markEnded(pond, "removed", grant.deleted === true);
        return;
      }
      const held: Array<[string, string]> = [];
      if (typeof grant.version === "number" && typeof grant.key === "string")
        held.push([String(grant.version), grant.key]);
      if (grant.versions && typeof grant.versions === "object" && !Array.isArray(grant.versions)) {
        for (const [v, k] of Object.entries(grant.versions as Record<string, unknown>))
          if (/^\d{1,6}$/.test(v) && typeof k === "string" && k) held.push([v, k]);
      }
      let learned = false;
      for (const [v, k] of held) {
        if (pond.keys[v]) continue;
        pond.keys[v] = k;
        pond.current = Math.max(pond.current, Number(v));
        learned = true;
      }
      if (learned) this.save();
      const t = grant.token;
      if (t && typeof t.value === "string" && typeof t.expiresAt === "number" && pond.token?.value !== t.value) {
        pond.token = { value: t.value, expiresAt: t.expiresAt };
        this.save();
        this.rebind(pond);
      }
    } catch {
      // Not sealed to this key: ignore.
    }
  }

  /** The credential changed (the join token gave way to the pond token): watch through the store it now opens. */
  private rebind(pond: LocalPond): void {
    const stop = this.watches.get(pond.id);
    if (!stop) return;
    stop();
    this.watches.delete(pond.id);
    this.watch(pond.id);
  }

  // watching: a wake-up only, never data

  watch(pondId: string): void {
    const pond = this.registry.get(pondId);
    if (!pond || pond.local || this.watches.has(pondId)) return;
    let stop: () => void;
    try {
      const alone = (this.registry.snapshot(pondId)?.counts.members ?? 0) <= 1;
      stop = this.storeOf(pond).watch(`channels/${pondId}`, (source) => this.onNotice(pondId, source), {
        pollMs: alone ? POLL_ALONE_MS : POLL_SHARED_MS,
      });
    } catch {
      return; // no cloud on this Mac: nothing to watch
    }
    this.watches.set(pondId, stop);
  }

  /** Starts watching every pond this Mac is in and runs one pass for each. */
  /** The old invite records (a code carried the pond key) and join words are gone: they leave `ponds.json` too. */
  private dropOldInvites(): void {
    let changed = false;
    for (const pond of this.registry.all()) {
      const old = pond as unknown as Record<string, unknown>;
      for (const key of ["invites", "words", "requestedRole"]) {
        if (key in old) {
          delete old[key];
          changed = true;
        }
      }
    }
    if (changed) this.save();
  }

  start(): void {
    this.dropOldInvites();
    // An end that was half done (a delete the cloud refused, a removal whose index call failed) carries on now.
    void this.resumeEndings();
    for (const id of this.pondIds()) {
      this.watch(id);
      this.wake(id);
    }
    // Ponds this Mac's account is a member of, joined elsewhere first (a browser), arrive here without an invite.
    this.syncAccountPondsSoon();
    if (!this.statsTimer) {
      this.statsTimer = setInterval(() => this.logStats(), STATS_MS);
      this.statsTimer.unref?.();
    }
  }

  /** One line per 5 minutes, only when something happened: how busy the pond sync was. */
  private logStats(): void {
    const stats = this.takeStats();
    if (Object.values(stats).every((n) => n === 0)) return;
    logger.info("ponds sync (5 min)", { ...stats });
  }

  stop(): void {
    if (this.statsTimer) clearInterval(this.statsTimer);
    this.statsTimer = null;
    for (const { timer } of this.wakeTimers.values()) clearTimeout(timer);
    this.wakeTimers.clear();
    for (const stop of this.watches.values()) stop();
    this.watches.clear();
  }

  /**
   * What the watch's callback does. A notice from the stream is only "something in this pond may have changed": the
   * echo of this Mac's own write is dropped, a burst becomes one read a second later, and a pond the relay rate-limited
   * waits out its back-off. A safety poll reads quietly (it tells the app only if this Mac's own record changed).
   */
  onNotice(pondId: string, source: WatchSource = "stream"): void {
    if (source === "poll") this.stats.polls += 1;
    if (source === "stream") {
      this.stats.streamEvents += 1;
      if (this.takeEcho(pondId)) {
        this.stats.skippedOwnEcho += 1;
        return;
      }
    }
    // The start already read it (or is about to): the watch's own first call adds nothing.
    if (source === "first" && this.now() - (this.lastRunAt.get(pondId) ?? -Infinity) < 10_000) return;
    this.schedule(pondId, source === "poll");
  }

  private schedule(pondId: string, quiet: boolean): void {
    const waiting = this.wakeTimers.get(pondId);
    if (waiting) {
      if (!quiet) waiting.quiet = false;
      this.stats.coalesced += 1;
      return;
    }
    const now = this.now();
    const last = this.lastRunAt.get(pondId);
    const debounce = this.options.wakeDebounceMs ?? 1_000;
    const gap = Math.max(
      debounce,
      last === undefined ? 0 : last + (this.options.wakeMinIntervalMs ?? 3_000) - now,
      this.backoffLeft(pondId),
    );
    const entry = {
      quiet,
      timer: setTimeout(() => {
        this.wakeTimers.delete(pondId);
        this.wake(pondId, { quiet: entry.quiet });
      }, gap),
    };
    entry.timer.unref?.();
    this.wakeTimers.set(pondId, entry);
  }

  /** The relay said 429: this pond is left alone for a while, longer each time, with jitter. */
  private backOff(pondId: string): void {
    const prev = this.backoffs.get(pondId);
    const ms = Math.min(prev ? prev.ms * 2 : BACKOFF_FIRST_MS, BACKOFF_MAX_MS);
    const jitter = 0.8 + 0.4 * (this.options.random ?? Math.random)();
    this.backoffs.set(pondId, { ms, until: this.now() + Math.round(ms * jitter) });
    this.stats.backoffs += 1;
  }

  /** A change during a pass schedules another, so nothing is dropped until a safety poll. */
  wake(pondId: string, options: { quiet?: boolean } = {}): void {
    if (this.running.has(pondId)) {
      this.dirty.add(pondId);
      return;
    }
    let quiet = options.quiet === true;
    this.running.add(pondId);
    void (async () => {
      try {
        do {
          this.dirty.delete(pondId);
          this.lastRunAt.set(pondId, this.now());
          this.stats.refreshes += 1;
          try {
            await this.refresh(pondId, { quiet });
            await this.pass(pondId);
            this.backoffs.delete(pondId);
          } catch (error) {
            if (error instanceof FlotillaError && error.extra.rateLimited === true) this.backOff(pondId);
            this.emit("error-pass", error);
          }
          quiet = false;
          // A pond in back-off is not read again straight away, whatever changed meanwhile.
          if (this.backoffLeft(pondId) > 0) {
            this.dirty.delete(pondId);
            this.schedule(pondId, false);
          }
        } while (this.dirty.has(pondId));
      } finally {
        this.running.delete(pondId);
      }
    })();
  }

  /** The bridge's work after a refresh (commands for this Mac's threads). Subscribers may be async. */
  async pass(pondId: string): Promise<void> {
    const listeners = this.listeners("pass") as Array<(id: string) => unknown>;
    for (const listener of listeners) await listener(pondId);
  }

  // reading

  // ThreadHub (thread-hub.ts) holds the thread read model, the thread and event documents, commands, diffs and files; these keep the names every caller uses

  private threadsOf(pond: LocalPond, known?: Map<string, MemberDoc>): Promise<PondThread[]> {
    return this.threadHub.threadsOf(pond, known);
  }

  threads(pondId: string): Promise<PondThread[]> {
    return this.threadHub.threads(pondId);
  }

  view(pondId: string): Promise<PondView> {
    return this.threadHub.view(pondId);
  }

  private ownerStanding(pond: LocalPond, members: Map<string, MemberDoc>): Promise<{ name: string; online: boolean }> {
    return this.threadHub.ownerStanding(pond, members);
  }

  publishThread(
    pondId: string,
    input: {
      sessionId: string;
      title: string;
      agent: string;
      model: string;
      mode: "own" | "shared";
      private?: boolean;
      permissionMode?: string;
      state?: PondThread["state"];
      duckName?: string;
      open?: boolean;
      workspace?: string;
      branch?: string;
      /** A member asked for this thread: it is theirs to see first, and the Ripple says they started it. */
      requester?: { memberId: string; requestId: string; name: string };
    },
  ): Promise<PondThread> {
    return this.threadHub.publishThread(pondId, input);
  }

  private threadDoc(
    pond: LocalPond,
    threadId: string,
    state: PondThread["state"],
    permissionMode?: string,
  ): PondThread {
    return this.threadHub.threadDoc(pond, threadId, state, permissionMode);
  }

  noteParticipant(
    pondId: string,
    threadId: string,
    who: { id: string; name: string },
    at: number,
    state: PondThread["state"] = "idle",
  ): Promise<void> {
    return this.threadHub.noteParticipant(pondId, threadId, who, at, state);
  }

  updateThread(
    pondId: string,
    threadId: string,
    patch: {
      state: PondThread["state"];
      title?: string;
      permissionMode?: string;
      waitingFor?: "approval" | "question" | null;
      needsYou?: ThreadNeedsYou | null;
      urgency?: AskUrgency | null;
      duckName?: string;
      open?: boolean;
    },
  ): Promise<void> {
    return this.threadHub.updateThread(pondId, threadId, patch);
  }

  setThreadPrivate(
    pondId: string,
    threadId: string,
    isPrivate: boolean,
    state: PondThread["state"] = "idle",
  ): Promise<void> {
    return this.threadHub.setThreadPrivate(pondId, threadId, isPrivate, state);
  }

  allocSeq(pondId: string, threadId: string, count: number): number {
    return this.threadHub.allocSeq(pondId, threadId, count);
  }

  publishEvents(pondId: string, threadId: string, events: ThreadEvent[]): Promise<void> {
    return this.threadHub.publishEvents(pondId, threadId, events);
  }

  readEvents(
    pondId: string,
    threadId: string,
    after = 0,
  ): Promise<{ events: ThreadEvent[]; lastSeq: number; gap: boolean }> {
    return this.threadHub.readEvents(pondId, threadId, after);
  }

  sendCommand(
    pondId: string,
    threadId: string,
    input: { kind: (typeof COMMAND_KINDS)[number]; text?: string; requestId?: string; answer?: string; path?: string },
    lifeMs = 5 * 60_000,
  ): Promise<string> {
    return this.threadHub.sendCommand(pondId, threadId, input, lifeMs);
  }

  sendCommandTo(
    pondId: string,
    threadId: string,
    input: { kind: (typeof COMMAND_KINDS)[number]; text?: string; requestId?: string; answer?: string; path?: string },
    lifeMs = 5 * 60_000,
  ): Promise<{ id: string; starterName: string }> {
    return this.threadHub.sendCommandTo(pondId, threadId, input, lifeMs);
  }

  requestDiff(pondId: string, threadId: string, path?: string): Promise<{ requestId: string }> {
    return this.threadHub.requestDiff(pondId, threadId, path);
  }

  publishDiffResult(
    pondId: string,
    threadId: string,
    input: Omit<DiffResult, "id" | "threadId" | "at" | "expiresAt"> & { id: string },
  ): Promise<DiffResult> {
    return this.threadHub.publishDiffResult(pondId, threadId, input);
  }

  diffResult(pondId: string, threadId: string, requestId: string): Promise<DiffResult | null> {
    return this.threadHub.diffResult(pondId, threadId, requestId);
  }

  privateSessionIds(pondId: string): Set<string> {
    return this.threadHub.privateSessionIds(pondId);
  }

  requestArtifacts(pondId: string, id?: string): Promise<{ requestId: string; ownerName: string }> {
    return this.threadHub.requestArtifacts(pondId, id);
  }

  publishArtifactsResult(
    pondId: string,
    input: {
      id: string;
      to: string;
      items: SharedArtifact[];
      file?: { path: string; name: string; kind: string; bytes: Buffer };
    },
  ): Promise<ArtifactsResult> {
    return this.threadHub.publishArtifactsResult(pondId, input);
  }

  publishArtifactsRefusal(pondId: string, id: string, to: string, error: string): Promise<void> {
    return this.threadHub.publishArtifactsRefusal(pondId, id, to, error);
  }

  artifactsResult(pondId: string, requestId: string): Promise<ArtifactsResult | null> {
    return this.threadHub.artifactsResult(pondId, requestId);
  }

  artifactFile(
    pondId: string,
    requestId: string,
  ): Promise<{
    ready: boolean;
    error?: string;
    progress?: { have: number; total: number };
    file?: { path: string; name: string; kind: string; size: number; ownerName?: string };
  }> {
    return this.threadHub.artifactFile(pondId, requestId);
  }

  pruneArtifactCache(dir: string, keep: string): void {
    this.threadHub.pruneArtifactCache(dir, keep);
  }

  processCommands(pondId: string, run: (verified: VerifiedCommand) => Promise<void>): Promise<CommandOutcome[]> {
    return this.threadHub.processCommands(pondId, run);
  }

  /** What ThreadHub reaches back for: the parts of a Pond it does not own (thread-hub.ts, `ThreadHubHost`). */
  private threadHubHost(): ThreadHubHost {
    return {
      now: () => this.now(),
      identity: () => this.identity,
      accessOf: (...args) => this.accessOf(...args),
      activePond: (...args) => this.activePond(...args),
      allow: (...args) => this.allow(...args),
      dedupe: (...args) => this.dedupe(...args),
      docPath: (...args) => this.docPath(...args),
      emailField: (...args) => this.emailField(...args),
      hasCloud: (...args) => this.hasCloud(...args),
      holdsOf: (...args) => this.holdsOf(...args),
      keySeen: (...args) => this.keySeen(...args),
      localThread: (...args) => this.localThread(...args),
      meIn: (...args) => this.meIn(...args),
      members: (...args) => this.members(...args),
      nameIn: (...args) => this.nameIn(...args),
      needsCount: (...args) => this.needsCount(...args),
      offlineLineOf: (...args) => this.offlineLineOf(...args),
      onAccessEnded: (...args) => this.onAccessEnded(...args),
      openDoc: (...args) => this.openDoc(...args),
      ownerLabel: (...args) => this.ownerLabel(...args),
      policyOf: (...args) => this.policyOf(...args),
      pond: (...args) => this.pond(...args),
      put: (...args) => this.put(...args),
      putShared: (...args) => this.putShared(...args),
      readSigned: (...args) => this.readSigned(...args),
      rememberOwnerName: (...args) => this.rememberOwnerName(...args),
      requestsView: (...args) => this.requestsView(...args),
      ripple: (...args) => this.ripple(...args),
      save: (...args) => this.save(...args),
      selfId: (...args) => this.selfId(...args),
      shownName: (...args) => this.shownName(...args),
      standing: (...args) => this.standing(...args),
      standingOfMember: (...args) => this.standingOfMember(...args),
      startAnswer: (...args) => this.startAnswer(...args),
      storeOf: (...args) => this.storeOf(...args),
      summary: (...args) => this.summary(...args),
      takeStartSlot: (...args) => this.takeStartSlot(...args),
      withConnection: (...args) => this.withConnection(...args),
      within: (...args) => this.within(...args),
      isAccessEnded: (error) => FlotillaService.isAccessEnded(error),
      isOutage: (error) => FlotillaService.isOutage(error),
      visibility: (pondId, threadId, isPrivate) => void this.emit("visibility", pondId, threadId, isPrivate),
      rotate: (pond, remaining) => this.membership.rotate(pond, remaining),
      registry: this.registry,
      options: this.options,
      budgetMs: this.budgetMs,
      ownerSeen: this.ownerSeen,
    };
  }

  // presence, ripples, holds

  /**
   * What this Mac's app is viewing or typing. Nothing is written to the cloud: a person is online while a device holds a
   * live connection, and typing travels on it (cloud-layer.md, "Live notices"); this only remembers it for that.
   */
  async setPresence(pondId: string, input: { viewing?: string; typing?: string; online?: boolean }): Promise<void> {
    const pond = this.activePond(pondId);
    // Sent on its own as a person opens a Pond: for one that is only on this Mac there is no one to tell, so nothing to say.
    if (pond.local) return;
    this.lastPresence.set(pondId, {
      ...(input.viewing ? { viewing: input.viewing } : {}),
      ...(input.typing ? { typing: input.typing } : {}),
      at: this.now(),
    });
  }

  /**
   * Something happened in the pond (made, joined, left, removed, renamed...). The Owner's Mac keeps it in its recent list
   * and says it in the Room as a line every Member reads (`line` event, room-sync.ts); nothing is written as its own
   * document. A Member's Mac has no say in it: the Owner's Mac writes the line when it learns of the change.
   */
  async ripple(
    pondId: string,
    text: string,
    onBehalf?: { id: string; name: string },
    kind?: RippleKind,
    ref?: string,
  ): Promise<string> {
    const pond = this.activePond(pondId);
    const at = this.now();
    const id = `${at.toString(36).padStart(9, "0")}-${randomId(3)}`;
    if (!this.standing(pond).owner) return id;
    const ripple: Ripple = {
      id,
      at,
      actor: this.selfId(pond),
      text: text.slice(0, 500),
      ...(onBehalf ? { onBehalf: { id: onBehalf.id.slice(0, 64), name: onBehalf.name.slice(0, 100) } } : {}),
      ...(kind ? { kind } : {}),
      ...(ref ? { ref: ref.slice(0, 80) } : {}),
    };
    pond.recent = [ripple, ...(pond.recent ?? [])].slice(0, RIPPLE_KEEP);
    this.save();
    this.emit("line", pondId, ripple);
    return id;
  }

  private async holdsOf(pond: LocalPond, members: Map<string, MemberDoc>): Promise<Hold[]> {
    const out: Hold[] = [];
    for (const { id, doc } of await this.storeOf(pond).list(`channels/${pond.id}/holds`)) {
      const read = this.readSigned(pond, "holds", id, doc, (d) => keysOfMember(members.get(d)));
      // A hold signed by a key that is no longer a member reads as nothing (readSigned finds no key for it).
      if (!read) continue;
      const hold = readHold(read.value);
      const holder = members.get(read.device);
      // A viewer cannot answer, so a hold of theirs would only lock the question against the people who can.
      if (
        hold &&
        holder &&
        this.standingOfMember(pond, holder).can("answer-question", { thread: { starter: "", private: false } }) ===
          true &&
        hold.requestId === id &&
        hold.by === read.device &&
        hold.until > this.now()
      )
        out.push(hold);
    }
    return out;
  }

  /**
   * Whoever starts answering holds the question for 2 minutes, renewed while they type (the Mac stops renewing after a
   * pause). First writer wins: a hold somebody else has is refused (409, naming who), and the writer reads it back.
   */
  async hold(pondId: string, requestId: string): Promise<{ ok: true; heldBy: string } | { ok: false; heldBy: string }> {
    const pond = this.activePond(pondId);
    const members = await this.members(pond);
    this.allow(
      pond,
      "answer-question",
      { thread: { starter: "", private: false } },
      "Viewers can read but not send.",
      members,
    );
    const me = this.meIn(pond);
    const existing = (await this.holdsOf(pond, members)).find((h) => h.requestId === requestId);
    if (existing && existing.by !== me.id) return { ok: false, heldBy: existing.byName };
    const mine: Hold = { requestId, by: me.id, byName: this.nameIn(), until: this.now() + HOLD_MS };
    await this.put(pond, "holds", requestId, mine);
    const back = (await this.holdsOf(pond, members)).find((h) => h.requestId === requestId);
    if (back && back.by !== me.id) return { ok: false, heldBy: back.byName };
    return { ok: true, heldBy: this.nameIn() };
  }

  async releaseHold(pondId: string, requestId: string): Promise<void> {
    const pond = this.activePond(pondId);
    await this.storeOf(pond).delete(this.docPath(pond.id, "holds", requestId));
  }

  /** Who holds a request now, or null. */
  async heldBy(pondId: string, requestId: string): Promise<Hold | null> {
    const pond = this.activePond(pondId);
    return (await this.holdsOf(pond, await this.members(pond))).find((h) => h.requestId === requestId) ?? null;
  }

  /**
   * The pond a project of this Mac was published as (this Mac its owner), else null: only a shared pond carries its Room to
   * Members. A local pond never leaves the Mac.
   */
  projectOfPond(pondId: string): string | null {
    const p = this.registry.get(pondId);
    return p && this.standing(p).owner && !p.local ? (p.projectId ?? null) : null;
  }

  sharedPondOfProject(projectId: string): string | null {
    const found = this.registry.findOfProject(
      projectId,
      (p) => this.standing(p).owner && p.status === "active" && !p.local,
    );
    return found ? found.id : null;
  }

  /**
   * The narrow handle `room-sync.ts` builds the Room and its Tasks on (docs/ponds.md, "The Room reaches Members"): sealed,
   * signed documents of a kind it names, each read back with who signed it and what that member may do now; and whether the
   * owner's Mac has shown itself lately (the same presence the thread lines use).
   */
  roomPort(pondId: string): RoomPort {
    const pond = this.activePond(pondId);
    if (pond.local) throw new FlotillaError("This pond is not shared yet.", 409);
    const store = this.storeOf(pond);
    const ownerId = memberIdOf(pond.ownerKey);
    /** The documents of a kind that a known member signed, as the Room reads them. */
    const signedRows = (
      kind: string,
      rows: Array<{ id: string; doc: ChannelDoc }>,
      members: Map<string, MemberDoc>,
    ): RoomSignedDoc[] => {
      const out: RoomSignedDoc[] = [];
      for (const { id, doc } of rows) {
        const read = this.readSigned(pond, kind, id, doc, (d) => keysOfMember(members.get(d)));
        const member = read ? members.get(read.device) : undefined;
        if (!read || !member) continue;
        out.push({
          id,
          value: read.value,
          device: read.device,
          role: member.role,
          name: this.shownName(pond, member),
          can: (action, ctx = {}) => this.standingOfMember(pond, member).verdict(action, ctx),
          ...(doc.seq !== undefined ? { seq: doc.seq } : {}),
          ...(doc.at !== undefined ? { at: doc.at } : {}),
        });
      }
      return out;
    };
    const noteOf = (raw: unknown): { removed: number; before: number; at: number } | null => {
      const n = raw as { removed?: unknown; before?: unknown; at?: unknown } | null | undefined;
      if (!n || typeof n.removed !== "number" || n.removed < 1) return null;
      return { removed: n.removed, before: Number(n.before) || 0, at: Number(n.at) || 0 };
    };
    return {
      pondId: pond.id,
      projectId: pond.projectId ?? null,
      role: pond.role,
      me: { id: this.selfId(pond), name: this.nameIn() },
      ownerId,
      now: this.now,
      standing: (authorId) => {
        const departed = pond.departed;
        if (!departed) return undefined;
        for (const d of Object.values(departed)) if (d.ids.includes(authorId)) return d.former ? "former" : "left";
        return undefined;
      },
      put: (kind, docId, value) => this.put(pond, kind, docId, value),
      remove: (kind, docId) => store.delete(this.docPath(pond.id, kind, docId)),
      list: async (kind) => {
        const members = await this.members(pond);
        return signedRows(kind, await store.list(`channels/${pond.id}/${kind}`), members);
      },
      note: async () => {
        // The relay's own plain note that it paged the oldest posts out (cloud: room-cloud.js); nothing else is read this way.
        const raw = (await (store as unknown as { getRaw?: (p: string) => Promise<unknown> })
          .getRaw?.(this.docPath(pond.id, "roomnote", "trim"))
          .catch(() => null)) as unknown;
        return noteOf(raw);
      },
      readPage: async (kinds) => {
        // One feed read for the members, every kind the page needs and the page-out note (a store without it reads one by one).
        const many = (store as unknown as { readMany?: ReadMany }).readMany;
        const read = await many
          ?.call(
            store,
            [`channels/${pond.id}/members`, ...kinds.map((k) => `channels/${pond.id}/${k}`)],
            [this.docPath(pond.id, "roomnote", "trim")],
          )
          .catch(() => null);
        if (!read) return null;
        const members = new Map<string, MemberDoc>();
        const ownerOnly = (device: string): string | null =>
          device === memberIdOf(pond.ownerKey) ? pond.ownerKey : null;
        for (const { id, doc } of read.lists[0]!) {
          const signed = this.readSigned(pond, "members", id, doc, ownerOnly);
          const member = signed ? readMember(signed.value) : null;
          if (member && member.id === id && memberIdOf(member.publicKey) === id) members.set(id, member);
        }
        return {
          lists: kinds.map((kind, i) => signedRows(kind, read.lists[i + 1]!, members)),
          owner: await this.ownerStanding(pond, members),
          note: noteOf(read.raws[0]),
        };
      },
      putBlob: async (bytes, ref) => {
        const store = this.storeOf(pond);
        const key = pond.keys[String(pond.current)];
        if (!key) throw new FlotillaError("This Mac has no key for that pond yet.", 403);
        if (!store.putBlob) throw new FlotillaError("Pictures and files aren't available in the cloud yet.", 503);
        const id = newBlobId();
        await store.putBlob(pond.id, id, sealBlob(key, pond.current, pond.id, id, bytes), ref);
        return id;
      },
      getBlob: async (id) => {
        const store = this.storeOf(pond);
        if (!store.getBlob) return null;
        const sealed = await store.getBlob(pond.id, id);
        if (!sealed) return null;
        try {
          return openBlob(pond.keys, pond.id, id, sealed);
        } catch {
          // Sealed with a key this Mac never held, or altered on the way: the same as not there.
          return null;
        }
      },
      ingested: () => pond.ingestedSeq ?? 0,
      setIngested: (seq: number) => {
        if (seq > (pond.ingestedSeq ?? 0)) {
          pond.ingestedSeq = seq;
          this.save();
        }
      },
      noteAnswered: (ids) => this.noteAnswered(pondId, ids),
      noteAllowed: (ids) => this.noteAllowed(pondId, ids),
      can: (action, ctx = {}) => this.standing(pond).verdict(action, ctx),
      owner: async () => this.ownerStanding(pond, await this.members(pond)),
    };
  }

  /** What StartQueue reaches back for: the parts of a Pond it does not own (start-queue.ts, `StartQueueHost`). */
  private startQueueHost(): StartQueueHost {
    return {
      now: () => this.now(),
      identity: () => this.identity,
      registry: this.registry,
      ledger: this.ledger,
      changed: (pondId) => void this.emit("changed", pondId),
      activePond: (id) => this.activePond(id),
      allow: (pond, action, ctx, message, live) => this.allow(pond, action, ctx, message, live),
      members: (pond) => this.members(pond),
      storeOf: (pond) => this.storeOf(pond),
      readSigned: (pond, kind, docId, doc, keyOf) => this.readSigned(pond, kind, docId, doc, keyOf),
      docPath: (pondId, kind, doc) => this.docPath(pondId, kind, doc),
      put: (pond, kind, docId, value) => this.put(pond, kind, docId, value),
      selfId: (pond) => this.selfId(pond),
      shownName: (pond, member) => this.shownName(pond, member),
      nameIn: () => this.nameIn(),
      standing: (pond, live) => this.standing(pond, live),
      standingOfMember: (pond, member) => this.standingOfMember(pond, member),
      startAnswer: (pondId, requester, opts) => this.startAnswer(pondId, requester, opts),
      setPolicy: (pondId, input, opts) => this.setPolicy(pondId, input, opts),
      ripple: (pondId, text, onBehalf, kind, ref) => this.ripple(pondId, text, onBehalf, kind, ref),
      removeDevice: (pondId, memberId, deviceKeyId) => this.removeDevice(pondId, memberId, deviceKeyId),
      removeAndRotate: (pondId, memberId, say, leaver) =>
        this.membership.removeAndRotate(pondId, memberId, say, leaver),
      save: () => this.save(),
    };
  }

  // StartQueue (start-queue.ts) holds the Members' asks to the Owner's Mac, their queue and the Owner's open requests; these
  // keep the names every caller uses

  requestStart(
    pondId: string,
    input: { text: string; title?: string; agent: string; model: string },
  ): Promise<{ requestId: string; ownerName: string }> {
    return this.startQueue.requestStart(pondId, input);
  }

  askOwner(
    pondId: string,
    input: {
      action: AskableAction;
      text: string;
      agent?: string;
      model?: string;
      title?: string;
      threadId?: string;
      key?: string;
    },
  ): Promise<{ key: string; ownerName: string }> {
    return this.startQueue.askOwner(pondId, input);
  }

  withdrawAsk(pondId: string, key: string): Promise<void> {
    return this.startQueue.withdrawAsk(pondId, key);
  }

  queueForOwner(pondId: string, act: Record<string, unknown>): Promise<string> {
    return this.startQueue.queueForOwner(pondId, act);
  }

  applyQueuedActsOf(pondId: string): Promise<void> {
    return this.startQueue.applyQueuedActsOf(pondId);
  }

  applyMemberAct(pondId: string, from: { id: string; name: string; role: Role }, act: MemberAct): Promise<void> {
    return this.startQueue.applyMemberAct(pondId, from, act);
  }

  setOwnerStarter(starter: ((pondId: string, request: StartRequest) => Promise<string | void>) | null): void {
    this.startQueue.setOwnerStarter(starter);
  }

  noteAllowed(pondId: string, requestIds: string[]): void {
    this.startQueue.noteAllowed(pondId, requestIds);
  }

  noteAnswered(pondId: string, requestIds: string[]): void {
    this.startQueue.noteAnswered(pondId, requestIds);
  }

  receiveStart(
    pondId: string,
    from: { id: string; name: string; role: Role },
    cmd: CommandDoc,
  ): Promise<string | undefined> {
    return this.startQueue.receiveStart(pondId, from, cmd);
  }

  dedupe(
    pondId: string,
    memberId: string,
    key: string | undefined,
    run: () => Promise<string | undefined>,
  ): Promise<string | undefined> {
    return this.startQueue.dedupe(pondId, memberId, key, run);
  }

  keySeen(pondId: string, memberId: string, key: string | undefined): boolean {
    return this.startQueue.keySeen(pondId, memberId, key);
  }

  receiveAsk(
    pondId: string,
    from: { id: string; name: string; role: Role },
    key: string | undefined,
    ask: MemberAsk,
  ): Promise<string | undefined> {
    return this.startQueue.receiveAsk(pondId, from, key, ask);
  }

  settleRequest(pondId: string, id: string, memberId?: string): Promise<void> {
    return this.startQueue.settleRequest(pondId, id, memberId);
  }

  takeStart(pondId: string, requestId: string): Promise<AccessRequest> {
    return this.startQueue.takeStart(pondId, requestId);
  }

  restoreStart(pondId: string, request: AccessRequest): Promise<void> {
    return this.startQueue.restoreStart(pondId, request);
  }

  declineStart(pondId: string, requestId: string, reason?: string): Promise<void> {
    return this.startQueue.declineStart(pondId, requestId, reason);
  }

  setReplayer(replayer: RequestReplayer | null): void {
    this.startQueue.setReplayer(replayer);
  }

  answerRequest(
    pondId: string,
    id: string,
    answer: { choice: AnswerChoice; reason?: string },
  ): Promise<{ key: string; state: AccessRequestState }> {
    return this.startQueue.answerRequest(pondId, id, answer);
  }

  replayRequest(pondId: string, id: string): Promise<void> {
    return this.startQueue.replayRequest(pondId, id);
  }

  ownerRequests(pondId: string): AccessRequestView[] {
    return this.startQueue.ownerRequests(pondId);
  }

  private requestsView(
    pond: LocalPond,
    members: Map<string, MemberDoc>,
    me: { id: string; name: string },
    threads: PondThread[],
  ): AccessRequestView[] {
    return this.startQueue.requestsView(pond, members, me, threads);
  }

  private takeStartSlot(pondId: string, memberId: string): boolean {
    return this.startQueue.takeStartSlot(pondId, memberId);
  }

  private applyQueuedActs(pond: LocalPond): Promise<void> {
    return this.startQueue.applyQueuedActs(pond);
  }

  /**
   * Deletes what this device keeps of a Pond it is out of: the snapshot, downloaded files, and what the Room sync holds in
   * memory (listeners of "wiped"). Never touches the Pond's row: that stays to say "You were removed" until it is dismissed.
   */
  wipeLocalCopy(pondId: string): void {
    this.registry.forgetSnapshot(pondId);
    this.summaryCache.delete(pondId);
    this.threadHub.forgetDownloads(pondId);
    fs.rmSync(path.join(this.options.supportDir, "artifact-cache", pondId), { recursive: true, force: true });
    this.emit("wiped", pondId);
  }

  /** Forget a member's pending work and local ponds, for tests and for leaving. */
  forgetPond(pondId: string): void {
    this.watches.get(pondId)?.();
    this.watches.delete(pondId);
    this.registry.remove(pondId);
    // An invitation read before this (a joined one waiting for the Owner's Mac) must not bring the Pond back as Connecting.
    this.invites.forget(pondId);
    this.save();
    this.lastPresence.delete(pondId);
    this.echoes.delete(pondId);
    this.backoffs.delete(pondId);
    this.wipeLocalCopy(pondId);
  }
}

/**
 * A write that cannot reach the relay always says the one fixed sentence (`OFFLINE_WRITE`), whichever read it failed on
 * first (a removal reads the members before it deletes anything); reads say `CLOUD_DOWN`.
 */
const WRITES = [
  "removeMember",
  "removeDevice",
  "changeRole",
  "leave",
  "renamePond",
  "deletePond",
  "rotateKey",
  "hold",
  "sendCommandTo",
] as const;
for (const name of WRITES) {
  const proto = FlotillaService.prototype as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  const original = proto[name]!;
  proto[name] = async function (this: FlotillaService, ...args: unknown[]) {
    try {
      return await original.apply(this, args);
    } catch (error) {
      if (error instanceof FlotillaError && error.status === 503 && error.message === CLOUD_DOWN) {
        throw new FlotillaError(OFFLINE_WRITE, 503);
      }
      throw error;
    }
  };
}
