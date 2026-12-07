import type { WorkReader } from "./work-state/index.js";
import { readEmoji, readRoomCard, type RoomCard } from "../shared/pond-documents.js";
import { ASK_DEFAULT_URGENCY, type AskFormat, type AskUrgency } from "../shared/pond-wire.js";
import { EventEmitter } from "node:events";
import { flag } from "../squeak/flags.js";
import { noticeMention, type MentionNoticePort } from "./room-notified.js";
import { pondCounts, type PondCounts } from "../fleet/pond-counts.js";
import {
  classify,
  classifyAccessRequest,
  needsYouOrder,
  rollup,
  type ChatClassification,
  type ChatNeedsYouReason,
  type ChatRollup,
} from "../shared/chat-status.js";
import os from "node:os";
import path from "node:path";

import { logger } from "../utils/logger.js";
import { DuckPresence } from "./duck-presence.js";
import type { DirectMessage, HostEvent } from "./host.js";
import type { FileClash } from "./file-locks.js";
import type { DuckRow, DuckState, NativeStore, RoomAuthorKind, RoomLevel, RoomPostKind, RoomPostRow } from "./store.js";
import { pondOf } from "./pond-of.js";
import { resolveOwnerName } from "./thread-context.js";
import {
  askOf,
  askOfRequest,
  firstSentence,
  type RoomAsk,
  type RoomDucklings,
  type RoomProgress,
  type RoomTurn,
  type StepFacts,
  type TurnBase,
  TurnReader,
} from "./room-turns.js";
import { FINISH_ID_PREFIX } from "./room-finish.js";
import { readStreamRef, type PostStreamRef } from "./post-stream-ref.js";
import {
  check as checkVoice,
  DUCKS_PAUSED_LINE,
  duckName,
  NEUTRAL_DUCK,
  refusal,
  statusLine,
  waitingLine,
} from "./room-voice.js";
import type { TimelineLog } from "./timeline-log.js";
import type { TimelineEvent } from "./timeline.js";
import type { MessageAuthor, SessionRow } from "./types.js";
import { authorOfPost } from "./chat-author.js";
import { captionOf } from "./room-caption.js";

/**
 * A pond's room: a time-ordered stream of short posts saying what each agent is working on (intent, not every edit),
 * where the person talks too. Two levels: `room` (what a person sees) and `agents` (coordination). This Mac only.
 */

import { readerRows } from "./room-view.js";
import { artifactWireId } from "./artifacts.js";
import { summarize as summarizeCanvas } from "./canvases.js";
import {
  bodyOf,
  cleanHandoffSummary,
  localSummary,
  writeSummaryLine,
  type SummaryWriterPort,
} from "./room-handoff-summary.js";
import { stripNumberSuffix } from "./store.js";
import { Conversation, inThreadLine } from "./conversation.js";
import { checkPostContext, readPostContext, type PostContext } from "./post-context.js";
import { AttachmentError, checkAttachments, RoomAttachments, type RoomAttachment } from "./room-attachments.js";
import {
  isStreamSetupLine,
  ROOM_CANVAS_CARDS_MAX,
  ROOM_DETAIL_MAX,
  ROOM_MAX_TEXT,
  TRACE_POST_PREFIX,
} from "../shared/room-documents.js";

export { ROOM_MAX_TEXT, ROOM_DETAIL_MAX, ROOM_CANVAS_CARDS_MAX };
export const ROOM_AGENT_POSTS_PER_HOUR = 30;
export const ROOM_TURNS_MAX = 100;
export const ROOM_THREAD_WINDOW_MS = 24 * 3_600_000;
export const ROOM_VIEWED_MS = 10 * 60_000;

export const ROOM_KINDS: readonly RoomPostKind[] = ["working", "done", "needs", "message", "handoff", "plan"];
/** The Room line a Duck's status change posts, and a spec+plan card's body: expandable detail, never a long line. */
/** The most of a Duck-to-Duck message kept whole. */
export const ROOM_FULL_BODY_MAX = 20_000;
/** The posts that tell people a Duck's state changed; the ones a solo Pond skips. */
export const STATUS_KINDS: readonly RoomPostKind[] = ["working", "done"];
export const ROOM_LEVELS: readonly RoomLevel[] = ["room", "agents"];

export class RoomError extends Error {}

/** Who changes a post (19.4): a person by member id ("owner" is this Mac's Owner) or a Duck by its chat's id. */
export interface RoomActor {
  kind: "person" | "agent";
  id: string;
}

export interface RoomPost {
  seq: number;
  id: string;
  author: { kind: RoomAuthorKind; id?: string; name: string };
  sessionId?: string;
  kind: RoomPostKind;
  level: RoomLevel;
  text: string;
  toSessionId?: string;
  /** The receiving Duck's name (host-decided), set whenever `toSessionId` names a chat that exists. */
  toName?: string;
  /** What a one-line status post expands to (a `plan` card's spec and plan). */
  detail?: string;
  /** A Duck-to-Duck message in one or two plain sentences: what the Room shows. */
  summary?: string;
  /** The whole original message of a Duck-to-Duck post (`text` may be clipped); the Room shows it behind "Show full message". */
  fullBody?: string;
  /**
   * 17.1b (flag `roomCards`): the post as a card, when a Duck wrote it as fields. `text` stays its plain rendering (what
   * old readers show) and `details` is its long write-up (`fullBody`). Absent on a post written as text.
   */
  card?: RoomCard;
  /** The card (a `plan` post) this message comments on. */
  replyTo?: string;
  /** Pictures and files the person attached (a person's message only). */
  attachments?: RoomAttachment[];
  /** What the person had open when they wrote it (the Stage's artifact, file or diff); the router and the Duck that takes it read it. */
  context?: PostContext;
  /** The canvases the Task made or changed, on a Duck's `done` line (the host attaches them, not the Duck). */
  canvases?: RoomCanvasCard[];
  /**
   * The turn of the Duck's chat this post was written in (`sessionId` + `turnId` open that chat at that turn; the
   * turn's `RoomTurn.id` is `${sessionId}:${turnId}`). Absent on a person's post: its `id` is the message id.
   */
  turnId?: string;
  /** Written by Squeak on the Duck's behalf (the Duck finished its Task without posting): the Mac may show it subtly. */
  onBehalf?: true;
  /** 19.4 (flag `roomPostThreads`): when the author last edited the text ("(edited)"). */
  editedAt?: number;
  /** 19.5 (flag `roomPostThreads`): the post that starts the thread this one is a reply in. */
  threadOf?: string;
  /** 19.5 (flag `roomPostThreads`): who reacted with what, `{ emoji: [actor id] }`, earliest first. Absent with none. */
  reactions?: Record<string, string[]>;
  /** A Duck's Room-level `done` post: the Stream it was written from (its workspace id, or "main"), that Stream's branch, and its pull request number when one was known at post time. */
  streamId?: string;
  branch?: string;
  pr?: number;
  /** 19.4 (flag `roomPostThreads`): when the post was deleted; `text` is then empty ("Message deleted" is the client's wording). */
  deletedAt?: number;
  at: number;
}

/** A canvas card on a done line. `path` is the canvas folder on the Owner's Mac; a Member opens its view-only bundle. */
export interface RoomCanvasCard {
  /** The wire id a Member's Mac asks the Owner for the canvas bundle by (`artifactWireId` of the path). */
  id: string;
  path: string;
  slug: string;
  title: string;
  artboards: number;
}

/** Most canvas cards one done line carries. */

function parseCanvases(raw: string | null): RoomCanvasCard[] {
  if (!raw) return [];
  try {
    const list = JSON.parse(raw) as unknown;
    return Array.isArray(list) ? (list as RoomCanvasCard[]) : [];
  } catch {
    return [];
  }
}

/** Where a duck works: a stream (a git worktree on its own branch). Absent for Main or a plain-folder pond. */
export interface DuckPlace {
  kind: "stream";
  workspaceId: string;
  branch: string;
}

/** A Stream a Duck is in (a Duck may be in several at once). */
export interface DuckStream {
  workspaceId: string;
  branch: string;
  title?: string;
}

/** A Duck's Ducklings as the host knows them (`SessionHost.helpersOf`). */
export interface DuckHelpers {
  /** How many are running now. */
  running: number;
  /** They keep the Duck working although its turn ended (`helpersKeepWorking`). */
  keepWorking: boolean;
  /** What the first running Duckling is on. */
  task?: string;
}

/** One Duck's activity, decided once on the host: working means its turn runs or its Ducklings still work. */
export type DuckActivity = "working" | "needsYou" | "idle" | "error";

/** One duck of the pond (GET .../ducks): the only list of a Pond's Ducks, every surface draws it. */
export interface DuckView {
  id: string;
  projectId: string;
  /** The name it wears, Open or Closed. */
  name: string;
  /** The name an old Closed row wore before names were kept (08.1c copies it into `name`). */
  lastName?: string;
  /** The title of the chat it is on: what it is working on ("Pip · Zoom SDK video fix"). */
  chatTitle?: string;
  role?: string;
  colourSeed: string;
  open: boolean;
  /** The duck's current session; absent for a duck that has not worked yet. */
  currentSessionId?: string;
  /** The Streams it has joined, in order; absent when it is in none (the Pond itself). */
  streams?: DuckStream[];
  /** The Stream chips as drawn: each Stream's title (else its branch), or "Pond" when it is in none. Never a folder branch. */
  streamLabels: string[];
  /** Working when the turn runs or any Duckling still works; needsYou when it waits on the person. */
  activity: DuckActivity;
  /** The Duck needs the person, by the one rule (`fleet/needs-you.ts`): waiting, or a failure not yet seen. Open or Closed. */
  needsYou: boolean;
  /** The Duck's chat by the one rule (`shared/chat-status.ts`), as a rollup (idle with no chat yet). Beside `activity`/`needsYou`. */
  chatStatus: ChatRollup;
  /** Why it needs the person; absent when it does not. */
  needsYouReason?: ChatNeedsYouReason;
  /** The words of the failure (`needsYouReason` "failed"), so a badge can say why without opening the chat. */
  failure?: string;
  /** How many Ducklings run for it now. */
  ducklingsRunning: number;
  /** The one status line every surface shows: "Working · 1 duckling on <task>", "Needs you", "Idle · 4m", "Closed 3d ago". */
  statusLine: string;
  /** Room v3: the sidebar caption ("now: Running swift test…", "Needs you: approval", "Idle · 2d. Mention to wake"). Additive. */
  caption?: string;
  /** What the Duck is called: its name, Open or Closed. */
  heading: string;
  /** Members' own ducks (design only, `pondOwnThreads` stays off): which Mac runs this duck. Never set today. */
  nest?: string;
  /** Members' own ducks (design only): the member whose machine this duck runs on ("Powered by ..."). Never set today. */
  poweredBy?: string;
  state: "working" | "waiting" | "idle" | "error";
  lastActiveAt: number;
  /** A Closed Duck only: the last thing it reported finishing (it keeps its name; the chat title is `chatTitle`). */
  lastSummary?: string;
  /** How many sessions it has had (the current one and its history). */
  sessions: number;
  notebook: string;
  createdAt: number;
  /** When the Duck last became Open (ms epoch): creation, then every Closed-to-Open change. The Pond tab strip keeps this order. */
  openedAt: number;
}

export interface RoomThread {
  /** The duck's id (one thread per duck). */
  duckId?: string;
  /** Keeps the duck's colour stable: a migrated duck's first session id, else the duck id. */
  colourSeed?: string;
  /** Where the duck works now; absent for Main or when it has no session. */
  place?: DuckPlace;
  /** The Streams the duck has joined, in order; absent when it is in none. */
  streams?: DuckStream[];
  /** Members' own ducks (design only): which Mac runs this duck. Never set today. */
  nest?: string;
  /** Members' own ducks (design only): "Powered by <member>". Never set today. */
  poweredBy?: string;
  /** The duck's current session; empty for a duck that has not worked yet. */
  sessionId: string;
  /** Room v3: the sidebar caption (see `captionOf`). Additive; absent only on a thread with no chat to speak of. */
  caption?: string;
  title: string;
  /** The duck's name, Open or Closed. */
  name: string;
  /** The name an old Closed row wore before names were kept (08.1c copies it into `name`). */
  lastName?: string;
  /** One line the person set for what this duck is for. */
  role?: string;
  /** false = the duck's tab is closed: it keeps its name and can still be given work, which opens it. */
  open: boolean;
  /** When the chat last did anything (ms epoch). */
  lastActiveAt: number;
  /** A Closed Duck only: the last thing it reported finishing. */
  lastSummary?: string;
  agent: string;
  state: "working" | "waiting" | "idle" | "error";
  /** The duck's chat by the one rule (`shared/chat-status.ts`), same shape as `DuckView.chatStatus`; idle with no chat yet. */
  chatStatus: ChatRollup;
  workingOn?: string;
  workingOnAt?: number;
  /** How its last turn ended; "idle" when it has none. Set for every thread, working ones included. */
  lastState: "finished" | "stopped" | "error" | "idle";
  /** When that turn ended (ms epoch), else the chat's last activity. */
  lastAt: number;
  /** The progress strip the agent set (`set_progress`), while it works. */
  progress?: RoomProgress;
  /** What a waiting chat asks: the question and its lettered options, from its last message. */
  ask?: RoomAsk;
  /** When the current turn started (ms epoch), while one runs. */
  turnStartedAt?: number;
  /** Files changed in the stream: not carried by the host yet (it costs a git run per chat). */
  filesChanged?: number;
}

/** An open Member access request as the Room's host hands it over (the Owner's Mac only; structurally `AccessRequestView`). */
export interface OpenAccessRequest {
  key: string;
  requestId: string;
  memberId: string;
  name: string;
  action: string;
  title: string;
  text?: string;
  at: number;
  mine: boolean;
}

/**
 * An Owner-only Needs-you item (13.2c): same shape as a Duck's question (`ask`), with the three answers a request takes
 * as its options (Allow once, Decline, Open). It is not a post and never in the Room feed; `chatStatus` is the one rule's
 * rollup (reason `access`), which is what counts it and raises its notice.
 */
export interface AccessAskItem {
  kind: "access";
  id: string;
  ownerOnly: true;
  memberId: string;
  name: string;
  action: string;
  title: string;
  at: number;
  ask: RoomAsk;
  chatStatus: ChatRollup;
}

export const ACCESS_ASK_OPTIONS: RoomAsk["options"] = [
  { letter: "A", text: "Allow once", recommended: false },
  { letter: "B", text: "Decline", recommended: false },
  { letter: "C", text: "Open", recommended: false },
];

export type { RoomAsk, RoomDucklings, RoomProgress, RoomTurn } from "./room-turns.js";

export const DUCK_NAME_MAX = 32;
/** What a Duck's row says when the host has no identity for it. */
export const NEUTRAL_DUCK_NAME = NEUTRAL_DUCK;
/** A Duck name as people see it: never with a digit ("Quill 2" is "Quill"). */
export const plainDuckName = stripNumberSuffix;
export const DUCK_ROLE_MAX = 80;

export const ROOM_TURN_FRAME_MS = 500;

/** A stored card read back: bad JSON or a shape the reader refuses is no card (the post reads as text), never an error. */
export function cardOfRow(raw: string | null): RoomCard | null {
  if (!raw) return null;
  try {
    return readRoomCard(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

export function toRoomPost(r: RoomPostRow): RoomPost {
  const gone = flag("roomPostThreads") && r.deletedAt !== null;
  // A post's card is its own stored card; a Duck's plain post is no card (it belongs to its work card: `absorbDuckPost`).
  const card = flag("roomCards") ? cardOfRow(r.card) : null;
  const streamRef = readStreamRef(r.streamRef);
  const context = r.authorKind === "person" && !gone ? readPostContext(r.context) : null;
  return {
    seq: r.seq,
    id: r.id,
    // A person's post made on this Mac is the owner's (the room is this Mac's own); older rows were stored without an id.
    author: {
      kind: r.authorKind,
      ...(r.authorId ? { id: r.authorId } : r.authorKind === "person" ? { id: "owner" } : {}),
      name: r.authorName,
    },
    ...(r.sessionId ? { sessionId: r.sessionId } : {}),
    kind: r.kind,
    level: r.level,
    text: gone ? "" : r.text,
    ...(r.toSessionId ? { toSessionId: r.toSessionId } : {}),
    ...(r.detail && !gone ? { detail: r.detail } : {}),
    ...(r.summary && !gone ? { summary: r.summary } : {}),
    ...(r.fullBody && !gone ? { fullBody: r.fullBody } : {}),
    ...(card && !gone ? { card } : {}),
    ...(r.replyTo ? { replyTo: r.replyTo } : {}),
    ...(context ? { context } : {}),
    ...(flag("roomPostThreads") && r.threadOf ? { threadOf: r.threadOf } : {}),
    ...(parseCanvases(r.canvases).length > 0 && !gone ? { canvases: parseCanvases(r.canvases) } : {}),
    ...(r.id.startsWith(FINISH_ID_PREFIX) ? { onBehalf: true as const } : {}),
    ...(flag("roomPostThreads") && r.editedAt && !gone ? { editedAt: r.editedAt } : {}),
    ...(gone ? { deletedAt: r.deletedAt! } : {}),
    ...(streamRef && !gone
      ? { streamId: streamRef.streamId, branch: streamRef.branch, ...(streamRef.pr ? { pr: streamRef.pr } : {}) }
      : {}),
    at: r.at,
  };
}

export interface NewRoomPost {
  projectId: string;
  author: { kind: RoomAuthorKind; id?: string; name: string };
  sessionId?: string;
  kind: RoomPostKind;
  level?: RoomLevel;
  text: string;
  toSessionId?: string;
  detail?: string;
  /** A Duck-to-Duck message's summary (the sender's own); written in the background when absent. */
  summary?: string;
  /** A Duck-to-Duck message's whole body, kept when `text` is a clipped form of it. */
  fullBody?: string;
  /** 17.1b: the Duck's card (flag `roomCards`); `text` is its plain rendering. Checked here; one that is not a card is dropped. */
  card?: RoomCard;
  replyTo?: string;
  /** A person's pictures and files, as the Mac sent them (checked here: PNG/JPEG by bytes, size and count limits). */
  attachments?: unknown;
  /** What a person had open when they wrote it: `{kind: "artifact" | "file" | "diff", path, title?}` (checked here; a person's message only). */
  context?: unknown;
  /** Host-set only (a done line's canvas cards); never read from a request. */
  canvases?: RoomCanvasCard[];
  /** Host-set only (a Duck's done line: its Stream and pull request); never read from a request. */
  streamRef?: PostStreamRef;
  /** Squeak's own start/end lines: a fixed id makes a replayed event a no-op. */
  id?: string;
  at?: number;
  /** Skip the @mention wake (the post is a hand-off the Task carries to that Duck). */
  noWake?: boolean;
  /** Host-set: a Task is about to be made from this post (a Duck's hand-off), so it stays a post and is not absorbed into a card. */
  taskSource?: boolean;
  /** Host-set (19.2, flag `roomPostThreads`): post as a reply in the thread of this Task card post; never read from a request. */
  threadOf?: string;
}

export interface RoomOptions {
  store: NativeStore;
  /** 19.11 (flag `roomPostThreads`): notifies the owner of an @mention once across devices. Absent: no mention notice. */
  mentionNotice?: MentionNoticePort;
  /** 19.14: false when the owner turned mention notices off (flag `notificationChoices`). Absent: always wanted. */
  mentionsWanted?: () => boolean;
  /** The pond member name for the owner, when there is one (else the macOS full name, else "owner"). */
  ownerName?: () => string | null;
  /** How a person's post stands: "left" / "former" for someone who is out of the Pond (docs/spec.md); absent for everyone else. */
  standing?: (projectId: string, authorId: string) => "left" | "former" | undefined;
  now?: () => number;
  /** Where attachments' bytes are kept (the support dir's `room-attachments`); a temp folder when absent (tests). */
  attachmentsDir?: string;
  /** How many other people are members of the pond (0 = not shared). Absent: the solo-pond silence is off. */
  members?: (projectId: string) => number;
  /**
   * Wakes a Duck with a message (the host's `send`: it starts a turn on an idle chat and waits in the queue behind a
   * running one, never mid-step). The Room wakes a Duck only on an @mention or a comment on its own card.
   */
  /** `woke`: the Duck was Closed and this message reopened it (its Stream may have been cleaned up meanwhile). */
  deliver?: (
    sessionId: string,
    text: string,
    opts?: {
      woke: boolean;
      fromRoom?: { postId: string; threadId?: string };
      /** Who wrote the post (21.8): the chat stores the message as theirs. Absent: the owner's own. */
      author?: MessageAuthor;
      onSteered?: (steer: { seq: number; waiting: boolean }) => void;
    },
  ) => Promise<unknown> | void;
  // `deliver` steers a working Duck (the message goes into the running turn); the answer comes back to the Room.
  /** Writes the summary of a Duck-to-Duck message its sender left out: on-device first, Haiku after. */
  summaryWriters?: SummaryWriterPort[];
  /** A chat's Ducklings now (the host's `helpersOf`). Absent: none run (tests with no host). */
  helpers?: (sessionId: string) => DuckHelpers | null;
  /** What work is in (WorkState's reads): the one working rule. Absent, or a Duck it does not know yet: the chat's own status. */
  work?: () => Pick<WorkReader, "duck"> | undefined;
  /** The pond's open Member access requests (the Owner's Mac; a Member's own asks, `mine`, are ignored). */
  accessRequests?: (projectId: string) => OpenAccessRequest[];
  /** The Stream and known pull request of a chat, recorded on its Room-level done post (`postStreamRef`). Absent: none. */
  streamOf?: (session: SessionRow) => PostStreamRef | null;
}

/** Emits `post` (a `RoomPostRow`) for every new post. */
export class Room extends EventEmitter {
  private readonly store: NativeStore;
  private readonly now: () => number;
  private readonly summaryWriters: SummaryWriterPort[];
  readonly attachments: RoomAttachments;
  private readonly viewed = new Map<string, number>();
  private readonly streams = new Map<string, number>();
  private readonly sent = new Map<string, number[]>();
  private readonly log: TimelineLog;
  /** Room v3: RoomTasks sets this; the fold line of the chat's newest settled Task ("PR #214 merged"), for its caption. */
  settledCaption?: (sessionId: string) => string | undefined;
  private readonly reader: TurnReader;
  /** Per chat: each subagent's state by tool-use id, as the host's tracker last said (a task-notification ends an async one). */
  private readonly helperStates = new Map<string, Map<string, "running" | "done" | "failed">>();
  private readonly frames = new Map<string, { last: number; timer: NodeJS.Timeout | null }>();

  /** Open/Closed presence of every Duck (ADR 0007): the one writer of the flag. */
  readonly presence: DuckPresence;

  constructor(private readonly options: RoomOptions) {
    super();
    this.setMaxListeners(0);
    this.store = options.store;
    this.presence = new DuckPresence({
      store: options.store,
      duckOfSession: (s) => this.duckOfSession(s),
      onChange: (id) => this.emitDuck(id),
      fail: (m) => new RoomError(m),
    });
    this.now = options.now ?? Date.now;
    this.summaryWriters = options.summaryWriters ?? [];
    this.attachments = new RoomAttachments(
      options.store,
      options.attachmentsDir ?? path.join(os.tmpdir(), `squeak-room-attachments-${process.pid}`),
    );
    this.log = options.store.timelineLog();
    this.reader = new TurnReader(this.log, this.now);
    try {
      this.store.nameUnnamedDucks();
      this.store.keepClosedDuckNames();
      this.store.recordImpliedDuckStreams();
      this.store.backfillPostThreads();
      this.store.backfillAuthorKinds();
      this.store.hideThreadHiRows();
      this.duckEveryPondChat();
    } catch (error) {
      logger.warn("duck migration failed", { error: String(error) });
    }
  }

  /** Every session in a pond becomes a duck once (idempotent). */
  private duckEveryPondChat(): void {
    for (const p of this.store.listProjects()) this.sessionsOf(p.id);
  }

  /** The duck a chat belongs to, made when it has none. */
  duckOfSession(s: SessionRow): DuckRow | null {
    const pond = pondOf(this.store, s, { lenient: true });
    return this.store.duckForSession(s.id, pond?.id ?? "");
  }

  ownerName(): string {
    return resolveOwnerName(this.options.ownerName?.() ?? null);
  }

  /** Text as a post carries it: trimmed; one line unless it is a message; 1 to 500 characters. */
  static cleanText(raw: unknown, kind: RoomPostKind): string {
    if (typeof raw !== "string") throw new RoomError("text must be text");
    let t = raw.trim();
    if (kind !== "message") t = t.replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ");
    if (!t) throw new RoomError("A post can't be empty.");
    if ([...t].length > ROOM_MAX_TEXT) throw new RoomError(`Keep a post under ${ROOM_MAX_TEXT} characters.`);
    return t;
  }

  /** Validates and stores a post; no rate limit (see `agentPost`). */
  post(input: NewRoomPost): RoomPostRow {
    if (!ROOM_KINDS.includes(input.kind)) throw new RoomError("Unknown post kind.");
    const level = input.level ?? "room";
    if (!ROOM_LEVELS.includes(level)) throw new RoomError("level must be room or agents.");
    if (!this.store.getProject(input.projectId)) throw new RoomError("No such pond.");
    if (input.id) {
      const existing = this.store.roomPostById(input.id);
      if (existing) return existing;
    }
    const name = input.author.name.replace(/[\r\n]+/g, " ").trim() || "Someone";
    let checked: ReturnType<typeof checkAttachments>;
    try {
      checked = checkAttachments(input.attachments);
    } catch (error) {
      if (error instanceof AttachmentError) throw new RoomError(error.message);
      throw error;
    }
    if (checked.length > 0 && (input.author.kind !== "person" || input.kind !== "message")) {
      throw new RoomError("Only a person's message takes attachments.");
    }
    let context: PostContext | null;
    try {
      context = checkPostContext(input.context);
    } catch (error) {
      throw new RoomError(error instanceof Error ? error.message : "Bad context.");
    }
    if (context && (input.author.kind !== "person" || input.kind !== "message")) {
      throw new RoomError("Only a person's message takes context.");
    }
    // A picture or file alone is a message: the text may be empty then.
    const text =
      checked.length > 0 && typeof input.text === "string" && !input.text.trim()
        ? ""
        : Room.cleanText(input.text, input.kind);
    const detail = Room.cleanDetail(input.detail, input.kind);
    const duckToDuck = input.author.kind === "agent" && (!!input.toSessionId || input.kind === "handoff");
    // A Duck writes for people who are not engineers: a post that reads like a commit log is sent back to be rewritten.
    // Duck-to-Duck posts and the agents level are for agents, and Squeak's own lines are written plain.
    if (input.author.kind === "agent" && level === "room" && !duckToDuck) {
      const verdict = checkVoice(text);
      if (!verdict.ok) throw new RoomError(refusal(verdict.rewrite));
    }
    const summary = duckToDuck && input.summary?.trim() ? cleanHandoffSummary(input.summary) : null;
    // 17.1b: a Duck's own card (flag `roomCards`) is stored beside its plain `text`; its long write-up is the `full_body`.
    const roomCard =
      flag("roomCards") && input.author.kind === "agent" && level === "room" ? readRoomCard(input.card) : null;
    const fullBody =
      duckToDuck && input.fullBody?.trim()
        ? input.fullBody.trim().slice(0, ROOM_FULL_BODY_MAX)
        : roomCard?.details
          ? roomCard.details.slice(0, ROOM_FULL_BODY_MAX)
          : null;
    const replyTo = input.replyTo ? this.cardOf(input.projectId, input.replyTo) : null;
    if (input.replyTo && !replyTo) throw new RoomError("That card isn't in this room.");
    if (replyTo && input.author.kind !== "person") throw new RoomError("Only a person comments on a card.");
    // 19.2: a Task's updates are replies on its card post (flag off: a main-Room line, as before).
    const card = input.threadOf && flag("roomPostThreads") ? this.store.roomPostById(input.threadOf) : null;
    const inThread = card && card.projectId === input.projectId ? card : null;
    const row = this.store.addRoomPost({
      ...(input.id ? { id: input.id } : {}),
      ...(inThread ? { threadOf: this.store.threadRootOf(inThread.id) } : {}),
      projectId: input.projectId,
      authorKind: input.author.kind,
      authorId: input.author.id ?? null,
      authorName: name.slice(0, 80),
      sessionId: input.sessionId ?? null,
      kind: input.kind,
      level,
      text,
      toSessionId: input.toSessionId ?? null,
      detail,
      summary,
      fullBody,
      card: roomCard ? JSON.stringify(roomCard) : null,
      replyTo: replyTo?.id ?? inThread?.id ?? null,
      canvases: input.canvases?.length ? JSON.stringify(input.canvases.slice(0, ROOM_CANVAS_CARDS_MAX)) : null,
      streamRef: input.streamRef ? JSON.stringify(input.streamRef) : null,
      context: context ? JSON.stringify(context) : null,
      at: input.at ?? this.now(),
    });
    if (checked.length > 0) {
      try {
        this.attachments.save(input.projectId, row.id, checked);
      } catch (error) {
        this.store.deleteRoomPost(row.id);
        if (error instanceof AttachmentError) throw new RoomError(error.message);
        throw error;
      }
    }
    // `posting`: about to be told. WorkUnits places a Duck's post about its work on its work card here (stored, but the
    // feed no longer serves it); a post a Task is made from (`taskSource`) is never placed.
    this.emit("posting", row, { taskSource: !!input.taskSource });
    this.emit("post", row);
    if (duckToDuck && !summary) this.summariseLater(row);
    // A person's post ends the run of Duck-to-Duck wakes (16.6).
    if (row.authorKind === "person") this.conversation.personPosted(row.projectId);
    if (!input.noWake) this.wake(row);
    this.noticeOwnerMention(row);
    return row;
  }

  /** 19.2 (flag `roomPostThreads`): a Duck's reaction replaces its "took it" or "finished" line. True when it was added. */
  react(postId: string, actorId: string, emoji: string): boolean {
    if (!flag("roomPostThreads")) return false;
    if (!this.store.setPostReaction(postId, actorId, emoji, true, this.now())) return false;
    const fresh = this.store.roomPostById(postId);
    if (fresh) this.emit("post-updated", fresh);
    return true;
  }

  /**
   * 19.5 (flag `roomPostThreads`): a person's reaction toggles: taken back when they already reacted with that emoji,
   * else added. The emoji must be a pictograph (the same check the Members' document uses). Answers the post.
   */
  toggleReaction(postId: string, actorId: string, emoji: unknown): RoomPostRow {
    if (!flag("roomPostThreads")) throw new RoomError("Reactions are not on.");
    const e = readEmoji(emoji);
    if (!e) throw new RoomError("That is not an emoji.");
    const post = this.store.roomPostById(postId);
    if (!post || post.deletedAt !== null) throw new RoomError("That message is not in this room.");
    const mine = this.store.postReactions([postId]).get(postId)?.[e]?.includes(actorId) === true;
    this.store.setPostReaction(postId, actorId, e, !mine, this.now());
    const fresh = this.store.roomPostById(postId)!;
    this.emit("post-updated", fresh);
    return fresh;
  }

  /**
   * 19.4 (flag `roomPostThreads`): the author edits their own post (a person or a Duck; Squeak's lines are nobody's to edit).
   * A Duck's new text goes through the same voice check as its posts. A Duck that read the post hears of the edit only when
   * the new text @mentions it (an open Duck with a chat; an edit never reopens a Closed one). An unchanged text is a no-op.
   */
  editPost(postId: string, actor: RoomActor, newText: unknown): RoomPostRow {
    const row = this.editable(postId, actor, false);
    if (row.authorKind === "agent" && row.level === "room" && !row.toSessionId && row.kind !== "handoff") {
      const text = Room.cleanText(newText, row.kind);
      const verdict = checkVoice(text);
      if (!verdict.ok) throw new RoomError(refusal(verdict.rewrite));
    }
    const text = Room.cleanText(newText, row.kind);
    if (!this.store.editRoomPost(row.id, text, this.now())) return row;
    const fresh = this.store.roomPostById(row.id)!;
    this.emit("post-updated", fresh);
    this.deliverEdit(fresh);
    return fresh;
  }

  /**
   * 19.4: the author deletes their post; the Owner may delete any post in their own Pond. The row stays as a tombstone
   * (text cleared, `deletedAt` set) so replies keep their parent. Deleting twice is a no-op.
   */
  deletePost(postId: string, actor: RoomActor): RoomPostRow {
    const row = this.editable(postId, actor, true);
    if (!this.store.tombstoneRoomPost(row.id, this.now())) return row;
    const fresh = this.store.roomPostById(row.id)!;
    this.emit("post-updated", fresh);
    return fresh;
  }

  private editable(postId: string, actor: RoomActor, owner: boolean): RoomPostRow {
    if (!flag("roomPostThreads")) throw new RoomError("Editing and deleting posts is not on.");
    const row = this.store.roomPostById(postId);
    if (!row) throw new RoomError("No such post.");
    if (!owner && row.deletedAt !== null) throw new RoomError("That post was deleted.");
    const mine =
      actor.kind === "person"
        ? row.authorKind === "person" && (row.authorId ?? "owner") === actor.id
        : row.authorKind === "agent" && (row.sessionId === actor.id || row.authorId === actor.id);
    const ownerDelete = owner && actor.kind === "person" && actor.id === "owner";
    if (!mine && !ownerDelete) throw new RoomError("You can only change your own posts.");
    if (!owner && row.authorKind === "squeak") throw new RoomError("You can only change your own posts.");
    return row;
  }

  /** An edit reaches a Duck only when the new text @mentions it. */
  private deliverEdit(row: RoomPostRow): void {
    const deliver = this.options.deliver;
    if (!deliver) return;
    try {
      for (const d of this.store.listDucks(row.projectId)) {
        if (d.state !== "open" || !d.currentSessionId || d.currentSessionId === row.sessionId) continue;
        if (!duckMentionTokens(d, null).some((t) => mentions(row.text, t))) continue;
        const sid = d.currentSessionId;
        void Promise.resolve(
          deliver(sid, `[Room] ${row.authorName} edited a message, now mentioning you:\n${row.text.trim()}`, {
            woke: false,
            fromRoom: { postId: row.id },
            ...authorOfPost(row),
          }),
        ).catch((error) => logger.warn("room edit delivery failed", { error: String(error) }));
      }
    } catch (error) {
      logger.warn("room edit delivery failed", { error: String(error) });
    }
  }

  /**
   * A Duck-to-Duck post whose sender gave no summary: written in the background (on-device, then Haiku, then a plain
   * clip) and announced as `post-updated`. Never blocks the post and never throws.
   */
  private summariseLater(row: RoomPostRow): void {
    const body = bodyOf(row);
    void (async () => {
      const written = await writeSummaryLine(this.summaryWriters, body, 12_000);
      const line = written?.summary ?? localSummary(body);
      if (line && this.store.setRoomPostSummary(row.id, line)) {
        if (written?.card) this.store.setRoomPostCard(row.id, written.card);
        const fresh = this.store.roomPostById(row.id);
        if (fresh) this.emit("post-updated", fresh);
      }
    })().catch((error) => logger.warn("duck message summary failed", { error: String(error) }));
  }

  /** Detail as a post carries it: trimmed, at most 4000 characters, only on a post that is not a plain message. */
  static cleanDetail(raw: unknown, kind: RoomPostKind): string | null {
    if (raw === undefined || raw === null) return null;
    if (typeof raw !== "string") throw new RoomError("detail must be text");
    if (kind === "message") throw new RoomError("A message has no detail; put it in the text.");
    const t = raw.trim();
    if (!t) return null;
    if ([...t].length > ROOM_DETAIL_MAX) throw new RoomError(`Keep detail under ${ROOM_DETAIL_MAX} characters.`);
    return t;
  }

  /**
   * 19.5b: how a Member's reply to a post is posted. A plan or a Task's card keeps the comment path (`replyTo`); with
   * `roomPostThreads` on, any other live post of this pond is a thread reply (`threadOf`, which resolves to the thread's
   * root). Anything else is left as `replyTo`, which `post` refuses.
   */
  replyRef(projectId: string, id: string): { replyTo: string } | { threadOf: string } {
    if (this.cardOf(projectId, id)) return { replyTo: id };
    const r = flag("roomPostThreads") ? this.store.roomPostById(id) : undefined;
    if (r && r.projectId === projectId && r.deletedAt === null && r.level === "room") return { threadOf: id };
    return { replyTo: id };
  }

  /** A spec+plan card of this pond, by post id. */
  private cardOf(projectId: string, id: string): RoomPostRow | null {
    const r = this.store.roomPostById(id);
    if (!r || r.projectId !== projectId) return null;
    // 21.2 (flag `roomPostThreads`): a Task's card, and any post already in a Task's thread, takes a person's reply too.
    if (
      r.kind === "plan" ||
      (flag("roomPostThreads") &&
        (r.threadOf || this.store.roomTaskRowByMessage(r.id) || r.id.startsWith(TRACE_POST_PREFIX)))
    )
      return r;
    return null;
  }

  /**
   * 21.2 (flag `roomPostThreads`): the Task whose thread a post is in, and the Duck chat holding it now (RoomTasks
   * moves `handedTo` on a hand-off, so this is always the current holder; a dropped or unheld Task has none).
   */
  taskThreadOf(row: Pick<RoomPostRow, "replyTo" | "threadOf">): { cardId: string; holder: string | null } | null {
    if (!flag("roomPostThreads")) return null;
    const cardId = row.threadOf ?? row.replyTo;
    const task = cardId ? this.store.roomTaskRowByMessage(cardId) : null;
    // 21.3: untasked direct work has no Task; its trace line is the thread root, held by the Duck that wrote it.
    if (cardId && !task) {
      const root = this.store.roomPostById(cardId);
      if (root?.id.startsWith(TRACE_POST_PREFIX) && root.sessionId) return { cardId, holder: root.sessionId };
    }
    if (!cardId || !task) return null;
    try {
      const t = JSON.parse(task.data) as { state?: string; handedTo?: { sessionId?: string } };
      return { cardId, holder: t.state === "dropped" ? null : (t.handedTo?.sessionId ?? null) };
    } catch {
      return null;
    }
  }

  /** The Task thread this chat's current turn is in (a thread reply started it), if any. */
  activeThreadOf(sessionId: string): string | undefined {
    return flag("roomPostThreads") ? this.conversation.threadOfSession(sessionId) : undefined;
  }

  /** A turn that belongs to a thread began in this chat. */
  enterThread(sessionId: string, threadId: string): void {
    this.conversation.enterThread(sessionId, threadId);
  }

  /**
   * 21.3 (flag `roomPostThreads`): a person's direct message to a Duck that holds a Task also shows in that Task's
   * thread, credited to its sender, and the Duck's answer joins the thread. It wakes nobody (the Duck already has it).
   */
  mirrorDirect(
    sessionId: string,
    threadId: string,
    author: { id: string; name: string },
    text: string,
  ): RoomPostRow | null {
    if (!flag("roomPostThreads") || !text.trim()) return null;
    const s = this.store.getSession(sessionId);
    const pond = s ? pondOf(this.store, s, { lenient: true }) : null;
    if (!pond) return null;
    const row = this.post({
      projectId: pond.id,
      author: { kind: "person", id: author.id, name: author.name },
      kind: "message",
      level: "room",
      text,
      threadOf: threadId,
      noWake: true,
    });
    this.conversation.enterThread(sessionId, threadId);
    return row;
  }

  /** The chat's turn ended. */
  endThread(sessionId: string): void {
    this.conversation.leaveThread(sessionId);
  }

  /**
   * True while the pond is solo: nobody else is a member and at most one Duck is working. A solo pond's Ducks skip
   * Room status lines (nobody reads them); the Room becomes useful the moment it is shared or a second Duck works.
   */
  quietFor(projectId: string): boolean {
    try {
      // Without a members count (a bare Room in a test) nothing is gated.
      if (!this.options.members || this.options.members(projectId) > 0) return false;
      return this.listDucks(projectId).filter((d) => d.state === "working").length <= 1;
    } catch {
      return false;
    }
  }

  /** 19.11: an @mention of the owner by someone else notifies once, the relay's `notifiedUpTo` marker deciding. */
  private noticeOwnerMention(row: RoomPostRow): void {
    const port = this.options.mentionNotice;
    if (!port || !flag("roomPostThreads") || row.authorKind === "squeak" || row.authorId === "owner") return;
    if (!mentions(row.text, this.ownerName())) return;
    if (this.options.mentionsWanted && !this.options.mentionsWanted()) return;
    void noticeMention(port, row);
  }

  /**
   * The only things that wake a Duck from the Room: an @mention of it (by a person or another Duck, never Squeak's own
   * lines), and a person's comment on its own spec+plan card. Chatting never does. (A Task reaches its Duck through
   * the Tasks' send/start, the decider's pick or a hand-off, not through here.) `deliver` queues behind a running turn, so it lands between turns.
   */
  private wake(row: RoomPostRow): void {
    const deliver = this.options.deliver;
    if (!deliver) return;
    try {
      const targets = new Map<string, string>();
      const woke = new Set<string>();
      const card = row.replyTo ? this.store.roomPostById(row.replyTo) : null;
      // 21.2: a reply in a Task's thread goes to whoever holds the Task now; none holding it wakes nobody.
      const thread = this.taskThreadOf(row);
      const threadIds = new Map<string, string>();
      const ducks = this.store.listDucks(row.projectId).map((d) => {
        const title = d.currentSessionId ? (this.store.getSession(d.currentSessionId)?.title ?? null) : null;
        return { id: d.id, name: d.name, state: d.state, currentSessionId: d.currentSessionId, title };
      });
      const routes = this.conversation.wakes(
        row.projectId,
        {
          authorKind: row.authorKind,
          kind: row.kind,
          level: row.level,
          text: row.text,
          sessionId: row.sessionId,
          replyTo: row.replyTo,
        },
        {
          ducks,
          threadHolder: thread ? thread.holder : (card?.sessionId ?? null),
          // A message that is already a Task routed to this Duck reaches it as the Task, not as a second nudge.
          routedTo: (duckId) => this.routedTo(row.id, duckId),
          isWorkLike: () => false,
        },
      );
      for (const route of routes) {
        if (route.why === "thread" && thread) {
          targets.set(route.to, inThreadLine(row.authorName, row.text));
          threadIds.set(route.to, thread.cardId);
          this.conversation.enterThread(route.to, thread.cardId);
        } else if (route.why === "thread") {
          targets.set(route.to, `[Room] ${row.authorName} commented on your plan "${card?.text}":\n${row.text.trim()}`);
        } else if (route.why === "mention") {
          const duck = ducks.find((d) => d.id === route.to)!;
          const sid = duck.currentSessionId!;
          if (route.reopen) {
            // Anyone's mention gives a Closed Duck work (ADR 0007).
            this.presence.set(duck.id, true, "mention");
            woke.add(sid);
          }
          targets.set(sid, `[Room] ${row.authorName} mentioned you:\n${row.text.trim()}`);
          this.react(row.id, duck.id, "👀");
        }
      }
      for (const [sid, text] of targets) {
        void Promise.resolve(
          deliver(sid, text, {
            woke: woke.has(sid),
            fromRoom: { postId: row.id, ...(threadIds.has(sid) ? { threadId: threadIds.get(sid)! } : {}) },
            ...authorOfPost(row),
            onSteered: (st) => this.followSteer(sid, st.seq, !st.waiting),
          }),
        ).catch((error) => logger.warn("room wake failed", { error: String(error) }));
      }
    } catch (error) {
      logger.warn("room wake failed", { error: String(error) });
    }
  }

  /** Delivery's routing table and the Duck-to-Duck wake cap (spec 21). */
  private readonly conversation = new Conversation((projectId, text) => {
    try {
      this.post({
        projectId,
        author: { kind: "squeak", name: "Squeak" },
        kind: "message",
        level: "room",
        text,
        noWake: true,
      });
    } catch (error) {
      logger.warn("room pause line failed", { error: String(error) });
    }
  });

  /** True when the message is a Task that was routed straight to `duckId` (an @mention hand-off). */
  private routedTo(messageId: string, duckId: string): boolean {
    const r = this.store.roomTaskRowByMessage(messageId);
    if (!r) return false;
    try {
      return (JSON.parse(r.data) as { routing?: { by?: string; duckId?: string } }).routing?.duckId === duckId;
    } catch {
      return false;
    }
  }

  /** The person's post. */
  personPost(
    projectId: string,
    text: unknown,
    level: RoomLevel = "room",
    attachments?: unknown,
    replyTo?: string,
    /** 21.7a: the id a client key gave the post; a retry of the same key finds the stored post. */
    id?: string,
    /** 19.5 (flag `roomPostThreads`): a reply in the thread of this post (any message; a Task's card is its own thread). */
    threadOf?: string,
    /** What the person had open (the Stage's artifact, file or diff): carried with the post to the router and the Duck. */
    context?: unknown,
  ): RoomPostRow {
    if (threadOf && !flag("roomPostThreads")) throw new RoomError("Threads are not on.");
    const root = threadOf ? this.store.roomPostById(threadOf) : undefined;
    if (threadOf && (!root || root.projectId !== projectId || root.deletedAt !== null))
      throw new RoomError("That message is not in this room.");
    const taken = id ? this.store.roomPostById(id) : undefined;
    if (taken && taken.projectId !== projectId) throw new RoomError("That key was already used in another pond.");
    return this.post({
      ...(id ? { id } : {}),
      ...(attachments !== undefined ? { attachments } : {}),
      ...(replyTo ? { replyTo } : {}),
      ...(threadOf ? { threadOf } : {}),
      ...(context !== undefined ? { context } : {}),
      projectId,
      author: { kind: "person", id: "owner", name: this.ownerName() },
      kind: "message",
      level,
      text: text as string,
    });
  }

  /**
   * An agent's own post, limited to 30 an hour per chat. A Duck posts only when its state changes, so a second
   * `working` or `done` line in one turn is dropped, and a solo pond (`quietFor`) drops status lines altogether:
   * null then, nothing posted.
   */
  agentPost(
    s: SessionRow,
    input: {
      kind: RoomPostKind;
      level?: RoomLevel;
      text: string;
      detail?: string;
      toSessionId?: string;
      summary?: string;
      fullBody?: string;
      /** 17.1b: the post as a card (flag `roomCards`); `text` is its plain rendering. */
      card?: RoomCard;
      /** A `needs` post's typed ask (13.7a): how it is answered and how soon; the thread's `ask` is drawn from it. */
      ask?: { format: AskFormat; urgency: AskUrgency; choices: string[] };
      /** The post is a hand-off the Task carries to the Duck: do not also wake it with an @mention. */
      noWake?: boolean;
      /** A Task is about to be made from this post (a hand-off): it is not absorbed into a Duck's card. */
      taskSource?: boolean;
      /** 19.2: the Task card post whose thread this update joins (flag `roomPostThreads`). */
      threadOf?: string;
    },
  ): RoomPostRow | null {
    const pond = pondOf(this.store, s, { lenient: true });
    if (!pond) throw new RoomError("This chat isn't in a pond, so it has no room to post to.");
    if ((input.level ?? "room") === "room" && STATUS_KINDS.includes(input.kind)) {
      if (this.quietFor(pond.id)) return null;
      if (this.postedThisTurn(s.id, input.kind)) return null;
    }
    // A hand-off to a named Duck is a Duck-to-Duck wake too: past the cap it is refused (16.6).
    if (input.noWake && input.toSessionId && !this.conversation.countDuckWake(pond.id))
      throw new RoomError(DUCKS_PAUSED_LINE + ".");
    const hour = this.now() - 3_600_000;
    const recent = (this.sent.get(s.id) ?? []).filter((t) => t > hour);
    if (recent.length >= ROOM_AGENT_POSTS_PER_HOUR) {
      this.sent.set(s.id, recent);
      throw new RoomError("This chat has posted enough to the room this hour; keep to what matters.");
    }
    const cards = input.kind === "done" && (input.level ?? "room") === "room" ? this.touchedCanvasCards(s.id) : [];
    const { ask: typed, ...rest } = input;
    const streamRef = input.kind === "done" && (input.level ?? "room") === "room" ? this.streamRefOf(s) : null;
    const row = this.post({
      projectId: pond.id,
      author: { kind: "agent", id: s.id, name: this.maskOf(s) },
      sessionId: s.id,
      ...rest,
      ...(cards.length > 0 ? { canvases: cards } : {}),
      ...(streamRef ? { streamRef } : {}),
    });
    if (cards.length > 0) this.touched.delete(s.id);
    if (typed && input.kind === "needs") this.typedAsks.set(s.id, { question: row.text, at: row.at, ...typed });
    recent.push(this.now());
    this.sent.set(s.id, recent);
    return row;
  }

  /** The chat's Stream for its done post; a lookup that fails records none, it never stops the post. */
  private streamRefOf(s: SessionRow): PostStreamRef | null {
    try {
      return this.options.streamOf?.(s) ?? null;
    } catch {
      return null;
    }
  }

  /** The latest typed `needs` ask each chat posted (13.7a); in memory, gone once the chat's next turn starts. */
  private readonly typedAsks = new Map<
    string,
    { question: string; at: number; format: AskFormat; urgency: AskUrgency; choices: string[] }
  >();

  /** Canvas folders each chat made or changed since its last done line: newest touch last. */
  private readonly touched = new Map<string, Map<string, number>>();

  /** A Duck's canvas tool changed this canvas: its next done line carries a card for it. */
  noteCanvasTouched(sessionId: string, dir: string): void {
    const mine = this.touched.get(sessionId) ?? new Map<string, number>();
    mine.delete(dir);
    mine.set(dir, this.now());
    this.touched.set(sessionId, mine);
  }

  /** Cards for the canvases the chat touched that still exist, newest first. */
  private touchedCanvasCards(sessionId: string): RoomCanvasCard[] {
    const cards: RoomCanvasCard[] = [];
    for (const dir of [...(this.touched.get(sessionId)?.keys() ?? [])].reverse()) {
      const sum = summarizeCanvas(dir);
      if (sum) {
        cards.push({
          id: artifactWireId(sum.path),
          path: sum.path,
          slug: sum.slug,
          title: sum.title,
          artboards: sum.artboards,
        });
      }
    }
    return cards.slice(0, ROOM_CANVAS_CARDS_MAX);
  }

  /** The chat already posted a line of this kind since its current turn began. */
  private postedThisTurn(sessionId: string, kind: RoomPostKind): boolean {
    const turn = this.reader.turns(sessionId).at(-1);
    const since = turn && turn.endedAt === undefined ? turn.startedAt : null;
    if (since === null) return false;
    const last = this.store.latestWorkingPost(sessionId, since, this.now() + 1);
    if (kind === "working") return last !== null;
    return this.store.roomPostsBySession(sessionId, since).some((p) => p.kind === kind);
  }

  /** The name of the Duck a chat belongs to, else a neutral "A Duck" (never the chat's title); null only when the chat is gone. */
  private receiverName(sessionId: string): string | null {
    if (!this.store.getSession(sessionId)) return null;
    const d = this.store.duckBySession(sessionId);
    return plainDuckName(d?.name?.trim() || d?.lastName?.trim() || NEUTRAL_DUCK_NAME);
  }

  /** The name a chat's Duck posts under now: its open name, else its last one, else the chat's title. */
  private maskOf(s: SessionRow): string {
    const d = this.store.duckBySession(s.id);
    const own = d?.name?.trim() || d?.lastName?.trim();
    return own ? plainDuckName(own) : agentName(s);
  }

  /**
   * Who a post is from, as the feed shows it. A Duck's post keeps the name the Duck wore when it posted (stored on the
   * post, so a name given back to the pool never rewrites history). Only a row with no stored name is resolved from
   * the Duck's identity: its last name, else its chat title. With no identity at all the row says "A Duck".
   */
  senderName(r: RoomPostRow): string {
    if (r.authorKind !== "agent") return r.authorName;
    const d = r.sessionId ? this.store.duckBySession(r.sessionId) : null;
    if (!d) return NEUTRAL_DUCK_NAME;
    const stored = r.authorName.trim();
    if (stored) return plainDuckName(stored);
    const s = r.sessionId ? this.store.getSession(r.sessionId) : null;
    const own = d.name?.trim() || d.lastName?.trim();
    return own ? plainDuckName(own) : s ? agentName(s) : NEUTRAL_DUCK_NAME;
  }

  /** The turn of the Duck's chat a post was written in: the newest turn that had started by then. */
  private turnAt(sessionId: string, at: number): TurnBase | undefined {
    let found: TurnBase | undefined;
    for (const t of this.reader.turns(sessionId)) if (t.startedAt <= at) found = t;
    return found;
  }

  /** `{ turnId }` for a Duck's post, so the Mac can open that chat at that turn; nothing for anyone else's. */
  private turnOfPost(r: RoomPostRow): { turnId?: string } {
    if (r.authorKind !== "agent" || !r.sessionId) return {};
    const t = this.turnAt(r.sessionId, r.at);
    return t ? { turnId: t.turnId } : {};
  }

  /** The turns of a Duck's chat, for the feed rule (`room-view.ts`). */
  turnsOf(sessionId: string): readonly TurnBase[] {
    return this.reader.turns(sessionId);
  }

  /** A person who left reads "<name> (left)"; once their account is gone, "Former member". */
  private shownAuthor<A extends { kind: string; id?: string; name: string }>(
    projectId: string,
    r: RoomPostRow,
    author: A,
  ): A {
    const name = this.senderName(r);
    const standing =
      r.authorKind === "person" && r.authorId ? this.options.standing?.(projectId, r.authorId) : undefined;
    if (!standing) return { ...author, name };
    return { ...author, name: standing === "former" ? "Former member" : `${name} (left)` };
  }

  /** The wire form of posts, with their attachments and the receiving Duck's name. */
  toPosts(projectId: string, rows: RoomPostRow[]): RoomPost[] {
    const atts = this.attachments.forPosts(
      projectId,
      rows.filter((r) => r.authorKind === "person").map((r) => r.id),
    );
    const reactions = flag("roomPostThreads") ? this.store.postReactions(rows.map((r) => r.id)) : null;
    return rows.map((r) => {
      const a = flag("roomPostThreads") && r.deletedAt !== null ? undefined : atts.get(r.id);
      const reacted = r.deletedAt === null ? reactions?.get(r.id) : undefined;
      const toName = r.toSessionId ? this.receiverName(r.toSessionId) : null;
      const post = toRoomPost(r);
      return {
        ...post,
        author: this.shownAuthor(projectId, r, post.author),
        ...(toName ? { toName } : {}),
        ...(a?.length ? { attachments: a } : {}),
        ...(reacted ? { reactions: reacted } : {}),
        ...this.turnOfPost(r),
      };
    });
  }

  /** Posts for the room's page: `since` forwards, `before` backwards, else the newest. Oldest first. */
  page(
    projectId: string,
    opts: {
      since?: number;
      before?: number;
      limit?: number;
      /** Every stored row (an agent's `read_room`), not the readable feed. */ all?: boolean;
    },
  ): {
    posts: RoomPost[];
    latestSeq: number;
    threads: RoomThread[];
    turns: RoomTurn[];
    counts?: PondCounts;
    accessAsks?: AccessAskItem[];
    needsYouOrder?: string[];
  } {
    const limit = Math.min(200, Math.max(1, opts.limit ?? 100));
    const rows = this.store.roomPosts(projectId, {
      ...(opts.since !== undefined ? { since: opts.since } : {}),
      ...(opts.before !== undefined ? { before: opts.before } : {}),
      limit,
    });
    const posts = this.toPosts(
      projectId,
      opts.all
        ? rows.filter((r) => !isSqueakLine(r))
        : readerRows({ store: this.store, turnsOf: (id) => this.turnsOf(id) }, rows),
    );
    return {
      posts,
      latestSeq: this.store.latestRoomSeq(projectId),
      ...this.pageExtras(projectId, {
        empty: posts.length === 0,
        ...(opts.before !== undefined ? { before: opts.before } : {}),
      }),
    };
  }

  /**
   * What the page carries beside its posts: threads, counts, asks and the Needs-you order. `RoomView` reads the page's posts;
   * this is the rest. An older page that came back empty carries only the threads and the order.
   */
  pageExtras(
    projectId: string,
    opts: { empty: boolean; before?: number },
  ): {
    threads: RoomThread[];
    turns: RoomTurn[];
    counts?: PondCounts;
    accessAsks?: AccessAskItem[];
    needsYouOrder?: string[];
  } {
    const threads = this.threads(projectId);
    const order = this.needsYouOrder(projectId, threads);
    // `turns` stays in the page for older Macs and iPhones that decode it; the Room draws cards, not turn ripples.
    if (opts.before !== undefined && opts.empty) return { threads, turns: [], ...this.orderField(order) };
    return {
      threads,
      turns: [],
      counts: this.duckCounts(projectId),
      ...this.accessAsksField(projectId),
      ...this.orderField(order),
    };
  }

  private orderField(order: string[]): { needsYouOrder?: string[] } {
    return order.length ? { needsYouOrder: order } : {};
  }

  /**
   * The Owner's Needs-you list in the one order (13.7b, `needsYouOrder` in `shared/chat-status.ts`): the ids of the
   * waiting threads (`sessionId`) and access asks (`id`), `now` before `whenever`, then newest first. Surfaces draw
   * this order and never sort on their own.
   */
  needsYouOrder(projectId: string, threads: RoomThread[] = this.threads(projectId)): string[] {
    const waiting = threads
      .filter((t) => t.sessionId && (t.state === "waiting" || t.ask))
      .map((t) => ({ id: t.sessionId, urgency: t.ask?.urgency, at: t.lastActiveAt }));
    const access = this.accessAsks(projectId).map((a) => ({ id: a.id, urgency: a.ask.urgency, at: a.at }));
    return needsYouOrder([...waiting, ...access], (i) => ({
      urgency: i.urgency,
      ...(Number.isFinite(i.at) ? { since: new Date(i.at).toISOString() } : {}),
    })).map((i) => i.id);
  }

  /** Turns that started in `[from, to]`, oldest to newest, at most the newest 100. No longer on the Room page (live frames and tests read it). */
  turns(projectId: string, from: number, to = Infinity): RoomTurn[] {
    const out: RoomTurn[] = [];
    for (const s of this.sessionsOf(projectId)) {
      for (const t of this.reader.turns(s.id)) {
        // A person's direct chat with a duck is never the room's: only turns sent from the room.
        if (t.room && t.startedAt >= from && t.startedAt <= to) out.push(this.toTurn(s, t));
      }
    }
    out.sort((a, b) => a.startedAt - b.startedAt || a.id.localeCompare(b.id));
    return out.slice(-ROOM_TURNS_MAX);
  }

  private toTurn(s: SessionRow, t: TurnBase): RoomTurn {
    const running = t.endedAt === undefined;
    const intent = running ? this.store.latestWorkingPost(s.id, t.startedAt, Infinity)?.text : undefined;
    const progress = running ? this.progressOf(s.id, t.startSeq) : undefined;
    const outcomeText = !running && t.reply ? firstSentence(t.reply) : "";
    const owner = t.authorName === undefined;
    const ducklings = this.ducklingsOf(s.id, t.turnId);
    const duckId = this.store.duckBySession(s.id)?.id;
    return {
      id: `${s.id}:${t.turnId}`,
      sessionId: s.id,
      ...(duckId ? { duckId } : {}),
      threadTitle: this.duckName(s),
      agent: s.agent,
      startedAt: t.startedAt,
      ...(t.endedAt !== undefined ? { endedAt: t.endedAt, durationMs: Math.max(0, t.endedAt - t.startedAt) } : {}),
      ...(t.outcome ? { outcome: t.outcome } : {}),
      prompt: t.prompt,
      author: { kind: "person", name: owner ? this.ownerName() : t.authorName!, me: owner },
      ...(t.answer ? { answer: t.answer } : {}),
      ...(outcomeText ? { outcomeText } : {}),
      ...(intent ? { intent } : {}),
      ...(progress ? { progress: { current: progress.current, total: progress.total } } : {}),
      ...(ducklings ? { ducklings } : {}),
    };
  }

  /** The subagents a turn started, from its Agent/Task tool steps: how many, how many are over, and each one. */
  private ducklingsOf(sessionId: string, turnId: string): RoomDucklings | undefined {
    const byStep = new Map<string, { label: string; state: "running" | "done" | "failed" }>();
    const tracked = this.helperStates.get(sessionId);
    for (const e of this.log.duckSteps(sessionId, turnId)) {
      // An async launch's step ends at once; the helper runs until its <task-notification> says how it ended.
      byStep.set(e.stepId, { label: e.label, state: tracked?.get(e.stepId) ?? e.status });
    }
    const items = [...byStep.values()].slice(0, 12).map((i) => ({
      label: i.label.replace(/^Start (a |the )?/i, "").replace(/ in the background$/, "") || i.label,
      state: i.state,
    }));
    if (byStep.size === 0) return undefined;
    return {
      count: byStep.size,
      done: [...byStep.values()].filter((i) => i.state !== "running").length,
      items,
    };
  }

  /** The progress strip as it stands in the turn that began at `startSeq`: step `current` of `total`. */
  private progressOf(sessionId: string, startSeq: number): RoomProgress | undefined {
    const detail = this.log.latestProgress(sessionId, startSeq)?.detail;
    const steps = Array.isArray(detail?.steps) ? (detail.steps as unknown[]).map(String) : [];
    if (steps.length === 0) return undefined;
    const at = typeof detail?.current === "number" ? detail.current : 0;
    const index = Math.min(steps.length - 1, Math.max(0, at));
    const label = steps[index] || (typeof detail?.status === "string" ? detail.status : "");
    return { current: index + 1, total: steps.length, ...(label ? { label } : {}) };
  }

  /**
   * A timeline event (or a new `working` post) may change a turn the Mac shows: tell `turn` listeners, at most one
   * frame per turn per 500 ms (a burst sends its newest state once, after the window).
   */
  noteTimeline(sessionId: string, event: TimelineEvent | { type: string }): void {
    const t = event.type;
    const turnId = (event as { turnId?: string }).turnId;
    this.settleSteers(sessionId, event);
    const relevant =
      t === "turn.started" ||
      t === "turn.ended" ||
      t === "reply.done" ||
      (t === "step.updated" && (event as { stepId?: string }).stepId === "progress") ||
      // A duckling (Agent/Task step) starting or ending changes the turn's ducklings.
      ((t === "step.added" || t === "step.updated") && isDucklingStep(event));
    if (!relevant || !turnId) return;
    this.scheduleTurn(sessionId, turnId);
  }

  /**
   * The host's helper list for a chat changed (a start, or a report ending an async one): remember each helper's
   * state by tool-use id and send a `turn` frame for every turn whose subagent changed.
   */
  noteHelpers(sessionId: string, items: Array<{ id: string; status: string }>): void {
    const next = new Map<string, "running" | "done" | "failed">();
    for (const i of items) next.set(i.id, i.status === "running" ? "running" : i.status === "done" ? "done" : "failed");
    const prev = this.helperStates.get(sessionId);
    if (next.size === 0) this.helperStates.delete(sessionId);
    else this.helperStates.set(sessionId, next);
    const changed = [...next].filter(([id, st]) => prev?.get(id) !== st).map(([id]) => id);
    if (changed.length === 0) return;
    // A Duckling that was running and has now reported in wakes a Closed Duck.
    if (changed.some((id) => prev?.get(id) === "running" && next.get(id) !== "running"))
      this.presence.wake(sessionId, "duckling");
    for (const t of this.reader.turns(sessionId).slice(-6)) {
      if (this.log.duckSteps(sessionId, t.turnId).some((e) => changed.includes(e.stepId))) {
        this.scheduleTurn(sessionId, t.turnId);
      }
    }
  }

  /** Steers that came from the Room, per chat: `taken` once the Duck has read it (its answer is the next reply). */
  private readonly roomSteers = new Map<string, Array<{ seq: number; taken: boolean; at: number }>>();

  /** A Room message went into a Duck's running turn as a steer: its answer is posted back here, once. */
  private followSteer(sessionId: string, seq: number, taken: boolean): void {
    this.roomSteers.set(sessionId, [...(this.roomSteers.get(sessionId) ?? []), { seq, taken, at: this.now() }]);
  }

  /**
   * The Duck's reply after it took a Room steer in is the answer: it was not a Room turn (the turn was already running),
   * so the Room would never show it. Posted once as the Duck's own message, unless the Duck already posted here
   * itself since. A turn that ends without one drops the wait.
   */
  private settleSteers(sessionId: string, event: TimelineEvent | { type: string }): void {
    const list = this.roomSteers.get(sessionId);
    if (!list) return;
    const e = event as { type: string; stepId?: string; status?: string; text?: string };
    if ((e.type === "step.updated" || e.type === "step.added") && e.status === "done") {
      for (const w of list) if (e.stepId === `steer-${w.seq}`) w.taken = true;
    } else if (e.type === "reply.done" && e.text?.trim()) {
      const ready = list.filter((w) => w.taken);
      if (ready.length === 0) return;
      const rest = list.filter((w) => !w.taken);
      if (rest.length) this.roomSteers.set(sessionId, rest);
      else this.roomSteers.delete(sessionId);
      const since = Math.min(...ready.map((w) => w.at));
      try {
        const s = this.store.getSession(sessionId);
        if (!s || this.store.duckRoomPosts(sessionId, since, this.now() + 5_000).length > 0) return;
        const chars = [...e.text.trim()];
        const text = chars.length > ROOM_MAX_TEXT ? `${chars.slice(0, ROOM_MAX_TEXT - 1).join("")}…` : chars.join("");
        this.agentPost(s, { kind: "message", text, noWake: true });
      } catch (error) {
        logger.warn("room steer reply failed", { error: String(error) });
      }
    } else if (e.type === "turn.ended") {
      this.roomSteers.delete(sessionId);
    }
  }

  /** A `working` post names what the chat's running turn is doing. */
  noteWorking(sessionId: string): void {
    const open = this.reader
      .turns(sessionId)
      .filter((t) => t.endedAt === undefined)
      .pop();
    if (open) this.scheduleTurn(sessionId, open.turnId);
  }

  private scheduleTurn(sessionId: string, turnId: string): void {
    const key = `${sessionId}:${turnId}`;
    const f = this.frames.get(key) ?? { last: -Infinity, timer: null };
    this.frames.set(key, f);
    if (f.timer) return;
    const wait = f.last + ROOM_TURN_FRAME_MS - this.now();
    if (wait <= 0) return this.emitTurn(key, sessionId, turnId);
    f.timer = setTimeout(() => {
      f.timer = null;
      this.emitTurn(key, sessionId, turnId);
    }, wait);
    f.timer.unref();
  }

  private emitTurn(key: string, sessionId: string, turnId: string): void {
    const f = this.frames.get(key);
    if (f) f.last = this.now();
    try {
      const s = this.store.getSession(sessionId);
      const pond = s ? pondOf(this.store, s, { lenient: true }) : null;
      const base = s ? this.reader.turns(sessionId).find((x) => x.turnId === turnId) : undefined;
      if (!s || !pond || !base?.room) return;
      this.emit("turn", { projectId: pond.id, turn: this.toTurn(s, base) });
      if (base.endedAt !== undefined) {
        // An ended turn changes no more (but a late reply may still land): forget its window soon.
        setTimeout(() => this.frames.delete(key), 2 * ROOM_TURN_FRAME_MS).unref();
      }
    } catch (error) {
      logger.warn("room turn frame failed", { error: String(error) });
    }
  }

  private sessionsOf(projectId: string): SessionRow[] {
    const project = this.store.getProject(projectId);
    if (!project) return [];
    const streams = new Set(this.store.listWorkspaces(projectId).map((w) => w.id));
    const mine = this.store
      .listSessions()
      .filter((s) => !s.archivedAt && (s.workspaceId ? streams.has(s.workspaceId) : s.cwd === project.rootPath));
    // A chat with no duck yet becomes one (its own, seeded by its id), so the room is all ducks.
    const mapped = this.store.mappedSessionIds();
    for (const s of mine) if (!mapped.has(s.id)) this.store.duckForSession(s.id, projectId);
    return mine;
  }

  /** A chat's turns (not agent-run ones), oldest first. */
  sessionTurns(sessionId: string): TurnBase[] {
    return this.reader.turns(sessionId);
  }

  /** The files a duck's chats changed, newest first, each once (the decider's code areas). */
  touchedFiles(duckId: string): string[] {
    const out: string[] = [];
    for (const id of [...this.store.duckSessionIds(duckId)].reverse()) {
      for (const f of this.log.touchedFiles(id)) if (!out.includes(f)) out.push(f);
    }
    return out.slice(0, 60);
  }

  /** The files a duck's chats changed since `sinceMs`, newest first, each once, with when (the Board's recently touched paths). */
  touchedSince(duckId: string, sinceMs: number): Array<{ file: string; at: number }> {
    const out: Array<{ file: string; at: number }> = [];
    for (const id of this.store.duckSessionIds(duckId)) {
      for (const f of this.log.touchedFilesSince(id, sinceMs)) {
        const have = out.find((o) => o.file === f.file);
        if (!have) out.push(f);
        else have.at = Math.max(have.at, f.at);
      }
    }
    return out.sort((a, b) => b.at - a.at).slice(0, 60);
  }

  /** The pond's non-archived chats (Closed Ducks' too: they can be given work) active within `windowMs`, newest activity first, with their state. */
  candidates(
    projectId: string,
    windowMs: number,
  ): Array<{ session: SessionRow; state: RoomThread["state"]; at: number }> {
    const cutoff = this.now() - windowMs;
    return this.sessionsOf(projectId)
      .map((s) => ({ session: s, state: this.threadStateOf(s), at: Date.parse(s.updatedAt) }))
      .filter((x) => Number.isFinite(x.at) && x.at >= cutoff)
      .sort((a, b) => b.at - a.at || a.session.id.localeCompare(b.session.id));
  }

  /** Where a chat runs: its stream, else nothing (Main, or a plain folder). */
  placeOf(s: SessionRow | null): DuckPlace | undefined {
    const ws = s?.workspaceId ? this.store.getWorkspace(s.workspaceId) : null;
    return ws && ws.state !== "archived" ? { kind: "stream", workspaceId: ws.id, branch: ws.branch } : undefined;
  }

  /** The ducks of a pond with a current place, matching and listing: sessionless ones always, others while their chat is recent. */
  duckCandidates(
    projectId: string,
    windowMs: number,
  ): Array<{ duck: DuckRow; session: SessionRow | null; state: RoomThread["state"]; at: number }> {
    if (!this.store.getProject(projectId)) return [];
    this.sessionsOf(projectId); // makes ducks for chats that have none
    const cutoff = this.now() - windowMs;
    const out: Array<{ duck: DuckRow; session: SessionRow | null; state: RoomThread["state"]; at: number }> = [];
    for (const duck of this.store.listDucks(projectId)) {
      const session = duck.currentSessionId ? this.store.getSession(duck.currentSessionId) : null;
      if (session) {
        if (session.archivedAt) continue;
        const at = Date.parse(session.updatedAt);
        if (!Number.isFinite(at) || at < cutoff) continue;
        out.push({ duck, session, state: this.threadStateOf(session), at });
      } else if (this.store.duckSessionIds(duck.id).length === 0) {
        out.push({ duck, session: null, state: "idle", at: Date.parse(duck.createdAt) || 0 });
      }
    }
    return out.sort((a, b) => b.at - a.at || a.duck.id.localeCompare(b.duck.id));
  }

  /** The pond's ducks active in the last 24 h (and those that have not worked yet), newest activity first. */
  threads(projectId: string): RoomThread[] {
    if (!this.store.getProject(projectId)) return [];
    const marks = this.store.latestRoomMarks(projectId);
    return this.duckCandidates(projectId, ROOM_THREAD_WINDOW_MS).map((c) =>
      c.session ? this.threadOf(c.session, marks) : this.threadOfDuck(c.duck),
    );
  }

  /** A duck that has not worked yet: a name and a role, no place. */
  threadOfDuck(duck: DuckRow): RoomThread {
    const at = Date.parse(duck.createdAt) || 0;
    return {
      duckId: duck.id,
      colourSeed: duck.colourSeed,
      sessionId: "",
      title: duck.name ?? duck.lastName ?? "Duck",
      name: duck.name ?? duck.lastName ?? "Duck",
      ...(duck.lastName && !duck.name ? { lastName: duck.lastName } : {}),
      ...(duck.role ? { role: duck.role } : {}),
      open: duck.state === "open",
      lastActiveAt: at,
      agent: "claude",
      state: "idle",
      chatStatus: rollup([]),
      lastState: "idle",
      lastAt: at,
      caption: captionOf({ state: "idle", now: this.now() }),
    };
  }

  /**
   * The Streams a Duck is in now (the one list every surface reads): joined and not left, the working copy not archived,
   * the branch not merged (merging or archiving removes the Duck's row, see `PondStreams.onMergedOrRemoved` and
   * `setWorkspaceState`), and a Stream only its chat moved into is gone once the chat moves on. Order: the Stream the
   * Duck's chat is in now first, then the most recently joined.
   */
  streamsOf(duckId: string | undefined): DuckStream[] {
    if (!duckId) return [];
    const here = this.store.duckRow(duckId)?.workspaceId ?? null;
    const joined = this.store.duckStreams(duckId).reverse(); // newest join first
    const rank = (w: { id: string }): number => (w.id === here ? 0 : 1);
    return joined
      .map((w, i) => ({ w, i }))
      .sort((a, b) => rank(a.w) - rank(b.w) || a.i - b.i)
      .map(({ w }) => ({
        workspaceId: w.id,
        branch: w.branch,
        ...(w.title ? { title: w.title } : {}),
      }));
  }

  /** The duck's view for GET .../ducks. */
  duckView(duck: DuckRow): DuckView {
    const s = duck.currentSessionId ? this.store.getSession(duck.currentSessionId) : null;
    const created = Date.parse(duck.createdAt) || 0;
    const at = s ? Date.parse(s.updatedAt) : created;
    // Membership is `duck_streams` only (11.2b): where the chat runs is `placeOf`, not what the Duck has joined.
    const streams = this.streamsOf(duck.id);
    const helpers = s ? (this.options.helpers?.(s.id) ?? null) : null;
    const ducklingsRunning = helpers?.running ?? 0;
    // The one rule (`shared/chat-status.ts`) decides the state, the reason and the rollup; a Duck is one chat plus its Ducklings.
    const c = s ? this.classifyChat(s, helpers) : null;
    const reason = c?.needsYou?.reason ?? null;
    const activity = activityOf(c);
    const failure = reason === "failed" && s ? (this.store.latestErrorText(s.id) ?? undefined) : undefined;
    const name = duck.name ?? (s ? agentName(s) : (duck.lastName ?? "Duck"));
    const chatTitle = s?.title?.trim() || undefined;
    const lastActiveAt = Number.isFinite(at) ? at : created;
    const duckChatStatus = rollup(c ? [c] : []);
    return {
      id: duck.id,
      projectId: duck.projectId,
      name,
      ...(duck.lastName && !duck.name ? { lastName: duck.lastName } : {}),
      ...(chatTitle ? { chatTitle } : {}),
      ...(duck.role ? { role: duck.role } : {}),
      colourSeed: duck.colourSeed,
      open: duck.state === "open",
      ...(s ? { currentSessionId: s.id } : {}),
      ...(streams.length ? { streams } : {}),
      streamLabels: streams.length ? streams.map((x) => x.branch || x.title?.trim() || "Stream") : ["Pond"],
      activity,
      needsYou: reason !== null,
      chatStatus: duckChatStatus,
      ...(reason ? { needsYouReason: reason } : {}),
      ...(failure ? { failure } : {}),
      ducklingsRunning,
      statusLine: statusLine(activity, duck.state === "open", helpers?.task, lastActiveAt, this.now()),
      caption: s
        ? this.captionOfChat(s, activity === "needsYou" ? "waiting" : activity, c, null, false)
        : captionOf({ state: "idle", now: this.now() }),
      heading: name,
      state: activity === "needsYou" ? "waiting" : activity,
      lastActiveAt,
      ...(duck.state === "closed" && s ? this.lastSummaryOf(s.id) : {}),
      sessions: this.store.duckSessionIds(duck.id).length,
      notebook: duck.notebook,
      createdAt: created,
      openedAt: Date.parse(duck.openedAt) || created,
    };
  }

  private lastSummaryOf(sessionId: string): { lastSummary?: string } {
    const text = this.store.latestDonePost(sessionId)?.text.trim();
    return text ? { lastSummary: text.length > 160 ? `${text.slice(0, 159)}…` : text } : {};
  }

  /** The state of a chat's thread, by the one rule (and WorkState's working rule). */
  private threadStateOf(s: SessionRow): RoomThread["state"] {
    const { activity } = this.classifyChat(s, null);
    return activity === "needs_you" ? "waiting" : activity;
  }

  /** One chat by the one rule; Ducklings that keep the Duck working count only while `keepWorking`. */
  private classifyChat(s: SessionRow, helpers: DuckHelpers | null): ChatClassification {
    const running = helpers?.keepWorking ? Math.max(1, helpers.running) : 0;
    const c = classify(
      { status: s.status, errorSeenAt: s.errorSeenAt, updatedAt: s.updatedAt, ducklingsRunning: running },
      { nowMs: this.now() },
    );
    return this.byWorkState(s, c);
  }

  /**
   * The one working rule (ADR 0016): a Duck is working while any of its chats has a turn open or a Duckling runs, as
   * WorkState folds it. It decides working against idle for every surface; a need (a question, an error) still wins.
   */
  private byWorkState(s: SessionRow, c: ChatClassification): ChatClassification {
    const duckId = this.store.duckBySession(s.id)?.id;
    const view = duckId ? this.options.work?.()?.duck(duckId) : null;
    if (!view || c.needsYou) return c;
    const ducklingsRunning = view.ducklings.filter((d) => d.status === "running").length;
    return { ...c, busy: view.working || c.busy, activity: view.working ? "working" : "idle", ducklingsRunning };
  }

  /**
   * The Pond's roster, the only list of its Ducks: every Duck that is not archived (nameless ones and closed imports
   * too, so they stay Closed), whatever its age, keyed by Duck id, newest activity first.
   */
  listDucks(projectId: string): DuckView[] {
    if (!this.store.getProject(projectId)) return [];
    this.sessionsOf(projectId); // makes ducks for chats that have none
    const out: DuckView[] = [];
    for (const duck of this.store.listDucks(projectId)) {
      const session = duck.currentSessionId ? this.store.getSession(duck.currentSessionId) : null;
      if (session?.archivedAt) continue;
      out.push(this.duckView(duck));
    }
    return out.sort((a, b) => b.lastActiveAt - a.lastActiveAt || a.id.localeCompare(b.id));
  }

  /** The Owner's access-request asks for a pond, oldest first (13.2c). Never a Room post. */
  accessAsks(projectId: string): AccessAskItem[] {
    const open = (this.options.accessRequests?.(projectId) ?? []).filter((r) => !r.mine);
    return open
      .sort((a, b) => a.at - b.at)
      .map((r) => ({
        kind: "access" as const,
        id: `access:${r.key}`,
        ownerOnly: true as const,
        memberId: r.memberId,
        name: r.name,
        action: r.action,
        title: r.title,
        at: r.at,
        ask: {
          question: `${r.name} asks to ${r.action === "start-duck" ? "start a Duck" : "message a Duck"}: ${r.title}`,
          options: ACCESS_ASK_OPTIONS.map((o) => ({ ...o })),
          format: "choices" as const,
          urgency: ASK_DEFAULT_URGENCY,
          requestId: r.key,
        },
        chatStatus: rollup([classifyAccessRequest(new Date(r.at).toISOString())]),
      }));
  }

  private accessAsksField(projectId: string): { accessAsks?: AccessAskItem[] } {
    const asks = this.accessAsks(projectId);
    return asks.length ? { accessAsks: asks } : {};
  }

  /** The pond dashboard's numbers over the ducks `listDucks` lists (`fleet/pond-counts.ts`), and the Owner's open access requests. */
  duckCounts(projectId: string): PondCounts {
    const counts = this.duckCountsOfDucks(projectId);
    // Only asks that want the person `now` count (13.7c): a `whenever` ask is in the list but never in the badge.
    const access = this.accessAsks(projectId).filter((a) => a.ask.urgency !== "whenever").length;
    return { ...counts, needsYou: counts.needsYou + access };
  }

  private duckCountsOfDucks(projectId: string): PondCounts {
    const quiet = new Set(
      this.threads(projectId)
        .filter((t) => t.ask?.urgency === "whenever")
        .map((t) => t.sessionId),
    );
    return pondCounts(
      this.listDucks(projectId).map((d) => ({
        open: d.open,
        working: d.activity === "working",
        needsYou: d.needsYou && !(d.currentSessionId && quiet.has(d.currentSessionId)),
      })),
    );
  }

  /** An identity with no session yet: a name (1..32) and an optional role. */
  createDuck(projectId: string, input: { name?: unknown; role?: unknown }): DuckView {
    if (!this.store.getProject(projectId)) throw new RoomError("No such pond.");
    const patch = cleanDuckPatch({ name: input.name, ...(input.role !== undefined ? { role: input.role } : {}) });
    if (!patch.name) throw new RoomError("name is required");
    const duck = this.store.createDuck({ projectId, name: patch.name, role: patch.role ?? null });
    this.emitDuck(duck.id);
    return this.duckView(duck);
  }

  /** One chat as a room thread (a `thread` frame carries it alone). */
  threadOf(
    s: SessionRow,
    marks = this.store.latestRoomMarks(pondOf(this.store, s, { lenient: true })?.id ?? ""),
  ): RoomThread {
    const m = marks.get(s.id);
    const ended = this.log.lastEnded(s.id);
    const endedAt = ended ? Date.parse(ended.at) : NaN;
    const on = m?.working && !(m.done && m.done.seq > m.working.seq) ? m.working : undefined;
    const c = this.classifyChat(s, this.options.helpers?.(s.id) ?? null);
    const state = c.activity === "needs_you" ? "waiting" : c.activity;
    const turns = this.reader.turns(s.id);
    const last = turns[turns.length - 1];
    const open = last && last.endedAt === undefined ? last : undefined;
    const progress = state === "working" && open ? this.progressOf(s.id, open.startSeq) : undefined;
    const ask = this.askOf(s, state, last);
    const duck = this.duckOfSession(s);
    const place = this.placeOf(s);
    const streams = this.streamsOf(duck?.id);
    const caption = this.captionOfChat(s, state, c, ask, ended?.outcome === "done");
    return {
      caption,
      ...(duck ? { duckId: duck.id, colourSeed: duck.colourSeed } : {}),
      ...(place ? { place } : {}),
      ...(streams.length ? { streams } : {}),
      sessionId: s.id,
      title: s.title ?? "Untitled",
      name: duck?.name ?? agentName(s),
      ...(duck?.lastName && !duck.name ? { lastName: duck.lastName } : {}),
      ...(duck?.role ? { role: duck.role } : {}),
      open: duck ? duck.state === "open" : true,
      ...(duck?.state === "closed" ? this.lastSummaryOf(s.id) : {}),
      lastActiveAt: Date.parse(s.updatedAt),
      agent: s.agent,
      state,
      chatStatus: rollup([c]),
      ...(on ? { workingOn: on.text, workingOnAt: on.at } : {}),
      lastState: !ended
        ? "idle"
        : ended.outcome === "done"
          ? "finished"
          : ended.outcome === "stopped"
            ? "stopped"
            : "error",
      lastAt: Number.isFinite(endedAt) ? endedAt : Date.parse(s.updatedAt),
      ...(progress ? { progress } : {}),
      ...(ask ? { ask } : {}),
      ...(open ? { turnStartedAt: open.startedAt } : {}),
    };
  }

  /**
   * The question a Duck has for the person, once for every surface: what its question tool is waiting on, else the
   * options in the reply it is waiting on, else the options in the reply it ended its turn with (the chat shows that
   * as a question card, and the Room must too). It is gone the moment either place answers: the request resolves, or a
   * newer turn starts.
   */
  private askOf(s: SessionRow, state: RoomThread["state"], last: TurnBase | undefined): RoomAsk | null {
    const request = this.store
      .openRequests(s.id)
      .filter((r) => r.kind === "question")
      .at(-1);
    const asked = request ? askOfRequest(request.id, request.payload) : null;
    if (asked) return asked;
    const typed = this.typedAsks.get(s.id);
    if (typed && last && last.startedAt > typed.at) this.typedAsks.delete(s.id);
    else if (typed && state !== "working") {
      return {
        question: typed.question,
        options: typed.choices.map((text, i) => ({ letter: String.fromCharCode(65 + i), text, recommended: false })),
        format: typed.format,
        urgency: typed.urgency,
      };
    }
    if (state === "waiting") return askOf(last?.reply);
    const endedAt = last?.endedAt;
    if (
      state === "idle" &&
      last?.outcome === "finished" &&
      endedAt !== undefined &&
      this.now() - endedAt < ROOM_THREAD_WINDOW_MS
    ) {
      return askOf(last.reply);
    }
    return null;
  }

  /** The sidebar caption of one chat (Room v3), from the one rule's classification and the timeline. */
  captionOfChat(
    s: SessionRow,
    state: RoomThread["state"],
    c: ChatClassification | null,
    ask: RoomAsk | null,
    finished: boolean,
  ): string {
    const reason = c?.needsYou?.reason;
    return captionOf({
      state,
      ...(state === "working" ? { step: this.log.runningStep(s.id) } : {}),
      ...(state === "waiting"
        ? { asking: ask?.requestId || reason === "question" ? "question" : reason === "plan" ? "plan" : "approval" }
        : {}),
      ...(state === "error" ? { failure: this.store.latestErrorText(s.id) ?? undefined } : {}),
      ...(state === "idle"
        ? { settled: this.settledCaption?.(s.id), finished, idleSince: Date.parse(s.updatedAt) }
        : {}),
      now: this.now(),
    });
  }

  /** What a work card says of a Task's turns: the Duck's timeline from the Task's own turn (Room v3). Times in ms. */
  cardSteps(sessionId: string, from: { turnId?: string | undefined; since: number }, until?: number): StepFacts {
    const f = this.log.cardFacts(
      sessionId,
      { turnId: from.turnId, sinceIso: new Date(from.since).toISOString() },
      until === undefined ? undefined : new Date(until).toISOString(),
    );
    const startedAt = f.startedAt ? Date.parse(f.startedAt) : NaN;
    return {
      stepCount: f.stepCount,
      ...(f.running ? { running: f.running } : {}),
      files: f.files,
      ...(Number.isFinite(startedAt) ? { startedAt } : {}),
      ...(f.failedStep ? { failedStep: f.failedStep } : {}),
    };
  }

  /** The duck's name: the person's, else the chat title. */
  duckName(s: SessionRow): string {
    return this.store.duckOf(s.id).name ?? agentName(s);
  }

  /** Changes a chat's duck name and/or role (null clears) and tells `thread` listeners. */
  setDuck(sessionId: string, patch: { name?: unknown; role?: unknown }): { name: string; role?: string } {
    const s = this.store.getSession(sessionId);
    if (!s) throw new RoomError("No such chat.");
    const duck = this.duckOfSession(s);
    if (!duck) throw new RoomError("No such chat.");
    return this.setDuckById(duck.id, patch, s);
  }

  /** Changes a duck's name and/or role (null clears) and tells `thread` listeners. */
  setDuckById(
    duckId: string,
    patch: { name?: unknown; role?: unknown },
    via?: SessionRow,
  ): { name: string; role?: string } {
    const duck = this.store.duckRow(duckId);
    if (!duck) throw new RoomError("No such duck.");
    this.store.updateDuck(duckId, cleanDuckPatch(patch));
    this.emitDuck(duckId);
    const t = this.store.duckRow(duckId)!;
    const cur = via ?? (t.currentSessionId ? this.store.getSession(t.currentSessionId) : null);
    return { name: t.name ?? (cur ? agentName(cur) : "Duck"), ...(t.role ? { role: t.role } : {}) };
  }

  /** Kept for room-task-act.ts: routes and Room internals call `presence` directly. */
  setOpen(sessionId: string, open: boolean): boolean {
    return this.presence.setForSession(sessionId, open);
  }

  /** Kept for room-task-act.ts (a Task given to a Duck opens it). */
  setOpenById(duckId: string, open: boolean): boolean {
    return this.presence.set(duckId, open, open ? "task" : "person");
  }

  /** Kept as a delegate of `presence.wake`. */
  wakeClosed(sessionId: string): boolean {
    return this.presence.wake(sessionId, "request");
  }

  /** Tells `thread` listeners the duck changed (its place, name, role, open or closed). */
  emitDuck(duckId: string): void {
    try {
      const duck = this.store.duckRow(duckId);
      if (!duck?.projectId) return;
      const s = duck.currentSessionId ? this.store.getSession(duck.currentSessionId) : null;
      this.emit("thread", { projectId: duck.projectId, thread: s ? this.threadOf(s) : this.threadOfDuck(duck) });
    } catch (error) {
      logger.warn("room thread frame failed", { error: String(error) });
    }
  }

  /** A person (or a stream) looked at the room. */
  markViewed(projectId: string): void {
    this.viewed.set(projectId, this.now());
  }

  streamOpened(projectId: string): void {
    this.markViewed(projectId);
    this.streams.set(projectId, (this.streams.get(projectId) ?? 0) + 1);
  }

  streamClosed(projectId: string): void {
    this.markViewed(projectId);
    const n = (this.streams.get(projectId) ?? 1) - 1;
    if (n <= 0) this.streams.delete(projectId);
    else this.streams.set(projectId, n);
  }

  /** Viewed in the last 10 minutes, or a stream is open now. */
  recentlyViewed(projectId: string): boolean {
    if ((this.streams.get(projectId) ?? 0) > 0) return true;
    const at = this.viewed.get(projectId);
    return at !== undefined && this.now() - at <= ROOM_VIEWED_MS;
  }
}

/** A name (1..32) and role (0..80) as the person typed them; null clears, a key left out is kept. */
export function cleanDuckPatch(patch: { name?: unknown; role?: unknown }): {
  name?: string | null;
  role?: string | null;
} {
  const clean: { name?: string | null; role?: string | null } = {};
  if (patch.name !== undefined) {
    if (patch.name === null) clean.name = null;
    else if (typeof patch.name !== "string") throw new RoomError("name must be text or null");
    else {
      const n = patch.name.replace(/\s+/g, " ").trim();
      if (n.length < 1 || [...n].length > DUCK_NAME_MAX)
        throw new RoomError(`name is 1 to ${DUCK_NAME_MAX} characters`);
      clean.name = n;
    }
  }
  if (patch.role !== undefined) {
    if (patch.role === null) clean.role = null;
    else if (typeof patch.role !== "string") throw new RoomError("role must be text or null");
    else {
      const r = patch.role.replace(/\s+/g, " ").trim();
      if ([...r].length > DUCK_ROLE_MAX) throw new RoomError(`role is at most ${DUCK_ROLE_MAX} characters`);
      clean.role = r || null;
    }
  }
  return clean;
}

/** `@Name` in text, as a whole word (case-insensitive); a name may hold spaces. */
/**
 * What an @mention can name: a Duck's name, Open or Closed. A Closed Duck is also named by its chat title or its
 * session id (what the Mac's @ list inserted before names were kept).
 */
export function duckMentionTokens(
  duck: { name: string | null; state: DuckState; currentSessionId: string | null },
  title: string | null | undefined,
): string[] {
  const out: string[] = [];
  if (duck.name) out.push(duck.name);
  if (duck.state === "closed") {
    if (title?.trim()) out.push(title.trim());
    if (duck.currentSessionId) out.push(duck.currentSessionId);
  }
  return out;
}

/** The longest token `text` @mentions, or null. */
export function mentionedToken(text: string, tokens: string[]): string | null {
  let best: string | null = null;
  for (const t of tokens) if (mentions(text, t) && (!best || t.length > best.length)) best = t;
  return best;
}

export function mentions(text: string, name: string): boolean {
  const escaped = name
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replace(/\s+/g, "\\s+");
  return escaped !== "" && new RegExp(`(?:^|[^\\w@])@${escaped}(?![\\w])`, "i").test(text);
}

function isDucklingStep(event: object): boolean {
  const e = event as { kind?: string; label?: string };
  return e.kind === "tool" && typeof e.label === "string" && e.label.startsWith("Start ");
}

/** What a chat's Duck is called when it has no name: a short label from the chat's title, never "Claude" or "Codex". */
export function agentName(s: SessionRow): string {
  return duckName(null, s.title);
}

/** A Duck's activity word from its classification (no chat reads idle). */
function activityOf(c: ChatClassification | null): DuckActivity {
  switch (c?.activity) {
    case "needs_you":
      return "needsYou";
    case "error":
      return "error";
    case "working":
      return "working";
    default:
      return "idle";
  }
}

/** The slice of the host Squeak's own posts listen to. */
export interface HostEvents {
  on(event: "event", listener: (e: HostEvent) => void): unknown;
  off(event: "event", listener: (e: HostEvent) => void): unknown;
  on(event: "file-clash", listener: (c: FileClash) => void): unknown;
  off(event: "file-clash", listener: (c: FileClash) => void): unknown;
  on(event: "direct", listener: (m: DirectMessage) => void): unknown;
  off(event: "direct", listener: (m: DirectMessage) => void): unknown;
}

/** A line Squeak says about the Pond itself (joined, left, removed, renamed): kept in the feed, and Members read it too. */
export function isPondLine(r: RoomPostRow): boolean {
  return r.authorKind === "squeak" && r.id.startsWith("ln-");
}

/** The per-turn lines and `needs` posts Squeak used to make (the room derives turns from timelines now). */
export function isSqueakLine(r: RoomPostRow): boolean {
  return (r.authorKind === "squeak" && (r.id.startsWith("sq:") || r.kind === "needs")) || isStreamSetupLine(r);
}

/**
 * Feeds the room's `turn` frames from the host: a turn starting, ending, closing with a reply or moving its progress
 * strip, and a new `working` line (intent). Squeak no longer posts a line per turn. Never throws.
 */
export function attachSqueakPosts(host: HostEvents, store: NativeStore, room: Room): () => void {
  const onEvent = (e: HostEvent): void => {
    try {
      if (e.type === "timeline") room.noteTimeline(e.sessionId, e.event);
      else if (e.type === "status") room.noteHelpers(e.sessionId, e.ducklings?.items ?? []);
      // A question or an approval now waits for the person: a Closed Duck opens again.
      else if (e.type === "request") room.presence.wake(e.sessionId, "request");
    } catch (error) {
      logger.warn("room watcher failed", { error: String(error) });
    }
  };
  const onPost = (p: RoomPostRow): void => {
    if (p.kind === "working" && p.sessionId) room.noteWorking(p.sessionId);
  };
  // A Duck refused a file another Duck is editing (folder Pond): one short line, expandable, no @mention wake.
  const onClash = (c: FileClash): void => {
    try {
      const s = store.getSession(c.sessionId);
      if (!s) return;
      room.agentPost(s, {
        kind: "needs",
        text: waitingLine(c.name, c.holder.name),
        detail: `${c.name} tried to edit ${c.file} while ${c.holder.name} held it. ${c.name} was told to @mention ${c.holder.name} here to agree who goes first; the lock frees when ${c.holder.name}'s turn ends or after ten idle minutes.`,
      });
    } catch (error) {
      logger.warn("room clash post failed", { error: String(error) });
    }
  };
  host.on("event", onEvent);
  host.on("file-clash", onClash);
  room.on("post", onPost);
  return () => {
    host.off("event", onEvent);
    host.off("file-clash", onClash);
    room.off("post", onPost);
  };
}
