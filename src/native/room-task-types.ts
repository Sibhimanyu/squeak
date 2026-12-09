// Room Tasks' shapes and limits: the Task, its feed item, its routing and place, the options a RoomTasks is made with.
// Types and constants only; no behaviour lives here (05.5 moved them out of room-tasks.ts, which re-exports them).

import type { Decider, DeciderModelPort } from "./decider.js";
import type { TaskSplitPort } from "./task-split.js";
import type { BoardOverlap, PondBoard } from "./pond-board.js";
import type { PondFiles } from "./pond-files.js";
import type { TitleModelCall } from "./auto-title.js";
import type { FinishWriterPort } from "./room-finish.js";
import type { Room } from "./room.js";
import type { DuckRow, NativeStore } from "./store.js";
import type { MessageAuthor, SessionRow } from "./types.js";
import type { TaskFileRef, TaskFolders } from "./room-task-folder.js";
import type { WorkCard, WorkDecision } from "./room-work-card.js";
import type { TaskView, WorkReader } from "./work-state/index.js";
import type { DecidePorts } from "./room-task-decide.js";
import type { SuggestionCardView } from "./task-suggestion-card.js";
import type { TaskAction } from "./task-actions.js";
import type { TurnOrigin } from "../shared/timeline-event.js";
import type { RoomRefusal, TaskDocumentRef, TaskMilestoneCard, TaskState } from "../shared/room-documents.js";

/** A Task's state: waiting (not taken up yet), working (a Duck has it), blocked (its turn did not finish), done, dropped. */
export type { TaskState };

/** The Room discussion a Task carries is never older than this before the message that made it. */
export const TASK_DISCUSSION_WINDOW_MS = 2 * 3_600_000;
export const DISCUSSION_MAX_MESSAGES = 60;

/** One Room message a Task carries. */
export interface TaskDiscussionMessage {
  id: string;
  author: string;
  authorKind: "person" | "agent";
  /** The message is the Pond owner's (the Room feed's own test: a person post with no author id, or `owner`). Additive. */
  byOwner?: true;
  text: string;
  at: number;
}

/** One author a Suggestion carries: the daemon says who is the owner, so no surface has to match names. */
export interface CarriedAuthor {
  name: string;
  kind: "owner" | "person";
}

/** The distinct authors of some messages, oldest first, the owner once. */
export function carriedAuthors(messages: Array<{ author: string; byOwner?: true }>): CarriedAuthor[] {
  const out: CarriedAuthor[] = [];
  const seen = new Set<string>();
  for (const m of messages) {
    const key = m.byOwner ? "\u0000owner" : m.author;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ name: m.author, kind: m.byOwner ? "owner" : "person" });
  }
  return out;
}

/** Where a task runs: an existing stream, or a new stream (a worktree off the default branch) on this branch. */
export type TaskPlace = { kind: "stream"; workspaceId: string; branch: string } | { kind: "new"; branch: string };

/**
 * The Task as the Room feed serves it: one live item per Task (its `id` never changes; it updates in place as the state
 * moves waiting, working, blocked or done). `owner` is the Duck that holds it; `open` is the Duck's chat and turn to open
 * (the turn's `RoomTurn.id` is `${sessionId}:${turnId}`), present once the Duck has started the turn.
 */
export interface RoomTaskItem extends RoomTask {
  owner?: { duckId?: string; name: string; sessionId: string };
  /** 19.2 (flag `roomPostThreads`): replies in the card's thread and the newest one. Additive; absent with none. */
  replyCount?: number;
  lastReply?: { at: number; by: string; text: string };
  open?: { sessionId: string; turnId?: string };
  /** Spec 30: a split Task's sub-Tasks as its card draws them (daemon-computed; `started`: a Duck has it or it ended). Absent: not split. */
  splitCard?: Array<{ id: string; title: string; state: TaskState; started: boolean }>;
  /** 19.12 (flag `roomPostThreads`): the plan and Pads the Task's Duck made, newest first, no bodies. Additive; absent with none. */
  documents?: TaskDocumentRef[];
  /** 19.16 (flag `taskFolder`): the Task folder's files, by name. Additive; absent with none. */
  files?: TaskFileRef[];
  /** Spec 29: the Task's Milestones as its card draws them (newest last, at most 4 points, "Next: ..." last while a step is open, older ones in `details`). Absent with none. */
  milestoneCard?: TaskMilestoneCard;
  /** A standing Suggestion's card facts (title, carries, goesTo, version, buttons), as `suggestionCardOf` fixes them. Additive; absent for any other Task. */
  suggestionCard?: SuggestionCardView;
  /** Room v3: the work card (what the Mac draws in the feed); built by `buildWorkCard`. Additive; absent for a Task with no Duck. */
  card?: WorkCard;
  /** WorkState L4c: the Task as WorkState reads it (status, now, Ducklings, Need, outcome, routing). Additive; absent when WorkState does not hold it. */
  work?: TaskView;
  /** The Task's buttons, decided by `taskActionsOf`; the Mac and Cliq draw exactly these, in `order`. Additive; an older daemon omits it. */
  actions?: TaskAction[];
}

/** What a Task card draws of its Milestones: computed by the daemon, drawn as is by the Mac and the web. */
export type { TaskMilestoneCard };

export interface TaskThreadRef {
  /** The duck (a pond-level identity); `sessionId` is its current chat, empty when it has not worked yet. */
  duckId?: string;
  name?: string;
  sessionId: string;
  title: string;
  reason: string;
  /** The reason in the first person, for the duck to say "I <pitch>": "worked on the control bar an hour ago". */
  pitch: string;
  state: "working" | "idle";
}

/** What the decider chose when the Task was made (or the person chose after): shown as the Room's one routing line. */
export interface TaskRouting {
  kind: "duck" | "hatch" | "wait";
  duckId?: string;
  name?: string;
  /** "related to icon work": the words in the line. Never part of any Duck's prompt. */
  reason: string;
  by: "decider" | "person";
  at: number;
}

export interface RoomTask {
  id: string;
  /** The Room message that made this Task. */
  messageId: string;
  text: string;
  /** One line: the Task's first clause. */
  title: string;
  /** Who asked, when no Room post says (an outside Task: the person whose turn it was). Absent: the Room post's author. */
  askedBy?: { id: string; name: string };
  state: TaskState;
  /** Hidden from the Room by the `clean-thread-hi-1` migration (a Task a thread reply once made); kept as history. */
  hidden?: true;
  /** Only suggested by the check so far: the person has not taken it up, and it does not cut the discussion. */
  proposed?: boolean;
  /** The suggester's version of this proposed Task (1, then +1 each time the conversation moves it). Additive. */
  suggestionVersion?: number;
  /** What a proposed Task was made from: how many messages and whose ("3 messages from Sam and Ana"). Additive. */
  carries?: { count: number; from: CarriedAuthor[] };
  parentTaskId?: string;
  /** A suggestion dropped because a real Task from the same discussion covers it ("Covered by <title>"). Additive. */
  coveredBy?: { taskId: string; title: string };
  /** The Room messages since the previous Task (at most 2 h), as the person trimmed them. */
  discussion: TaskDiscussionMessage[];
  /** How it ended: the Duck's first sentence. */
  result?: string;
  /**
   * On done: the Duck's own Room message for the Task (what it did, found and needs), else the one Squeak wrote for it
   * from the turn's result. Fills in place, so the feed's Task item never changes id.
   */
  summary?: string;
  suggestion?: TaskThreadRef;
  candidates?: TaskThreadRef[];
  routing?: TaskRouting;
  /** Chosen by the host when the task is made; the person can override it on Go. Absent in a plain-folder pond. */
  place?: TaskPlace;
  /** A Duck role (spec 22.7) a person or Duck set for this Task: its Duck starts with it. Additive; absent: the decider may pick. */
  role?: string;
  /** Squeak starts this Task itself, in order, once a Duck is free: set when it is made with a destination. */
  inLine?: true;
  /**
   * A Member made it and may not start things (the `start` permission is off): it waits for the Owner's approval
   * (`approve`, Go, New or Allow from the Owner's Room) and is never started or offered to a Duck before that.
   */
  approval?: { by: string; name: string };
  claim?: {
    sessionId: string;
    duckId?: string;
    title: string;
    eta?: string;
    at: number;
    status: "asking" | "allowed" | "denied";
  };
  handedTo?: { sessionId: string; duckId?: string; title: string; turnId?: string; newThread: boolean };
  /**
   * A person pressed Stop on the Duck holding this Task (08.5): it stays `working` and held (the Duck keeps it) until
   * someone continues or drops it. `by` is that person's display name, `at` when. Additive; absent when not stopped.
   */
  stopped?: { by: string; at: number };
  /**
   * 19.17 (flag `taskPause`): a person paused this Task. It keeps its state (a working Task stays working and held, a
   * waiting one stays waiting) and is never started or picked up until Resume. Additive; absent when not paused.
   */
  paused?: { at: number };
  /** 19.17 (flag `taskPause`): turns of its Duck that failed since the last success or Continue. Additive; absent at 0. */
  failures?: number;
  /** 19.17 (flag `taskPause`): set at 3 failures in a row, with the reason in plain words. Cleared by Resume, done, drop. */
  needsYou?: { reason: string; at: number };
  /**
   * 21.14 (flag `planFirst`): how this Task starts. `first`: the Duck posts a short plan and waits for a person to approve
   * it; `by` is who chose (the decider, or a person on the Task card, whose choice stands). Additive; absent: straight.
   */
  planMode?: { first: boolean; by: "decider" | "person"; reason: string };
  /**
   * 21.14: a plan-first Task once its Duck has it: `proposed` while the Duck plans and waits (its chat is in plan mode),
   * `approved` after a person approved. `priorMode` is the chat's permission mode to give back on approval. Additive.
   */
  plan?: { state: "proposed" | "approved"; priorMode?: string };
  /** Spec 29: the Milestones its Duck reached on this Task (plan steps done, pull requests merged, releases), newest last. Additive. */
  milestones?: string[];
  /** Spec 29: the plan step still open while this Task works, as its "Next: ..." line. Set by RoomTrace; never sent as is (see `milestoneCard`). */
  nextStep?: string;
  /** Room v3: what people decided on this Task's card (answers, allow, deny, ship, changes, retry), oldest first. Written by the Task actions; the card only reads it. */
  decisions?: WorkDecision[];
  /**
   * Room v3: the question or approval a person last decided on the card, kept after the request resolves (the request's own
   * text is not kept) so the answered card still reads "Asha chose Wait for #214". Written by the Task actions only.
   */
  asked?: TaskMomentMemo;
  /**
   * Member Room parity: why this Mac refused a Member's decision on the card (last 20, one per `key`), in plain words for
   * that Member. Persisted with the Task like `decisions`; published to Members as `RoomTaskDoc.refusals`. Written by `recordRefusal` only.
   */
  refusals?: RoomRefusal[];
  /** Room v3: a person denied what the Duck asked to run; the card reads as failed with Retry until a retry or changes clears it. */
  denied?: { requestId: string; title: string; retryFrom?: string; by: string };
  /**
   * Spec 30: the other Ducks working in the same Stream on paths this Task overlaps (set when it is routed, or when its Duck
   * declares a scope). It warns, nothing more: `line` is the card's "Overlaps Cleo in macos/Room/". Additive; absent with none.
   */
  overlaps?: BoardOverlap[];
  /**
   * Spec 30 (one-shot split): plan-first cut this Task into sub-Tasks (`children`, each a Task with `parentTaskId` = this
   * one). The parent stays waiting and is never started; `undone` is set when a person undid the split (it routes as one
   * Task again and is never split twice). `note` says what undo did ("1 already started and stays"). Additive; absent: never split.
   */
  split?: { children: string[]; at: number; undone?: true; note?: string };
  /** Spec 30: the paths the split named for this sub-Task; the decider reads them (never any Duck's prompt). Additive. */
  splitPaths?: string[];
  /** Set by Continue: the next turn the chat starts is this Task's, whatever its words. Never sent anywhere. */
  resumedAt?: number;
  createdAt: number;
  updatedAt: number;
}

/** What a decided request looked like, and the decision on it (a question or approval moment, answered). */
export interface TaskMomentMemo {
  kind: "question" | "approval";
  requestId: string;
  text: string;
  options?: string[];
  command?: string;
  answered: WorkDecision;
}

/** Who made a Task from a Member's words, and whether they may start things. */
export interface TaskOrigin {
  memberId: string;
  name: string;
  canStart: boolean;
}

export class TaskError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export const TASK_CHECK_PER_HOUR = 30;
export const TASK_CLAIMS_PER_HOUR = 10;
export const TASK_MATCH_WINDOW_MS = 7 * 24 * 3_600_000;
export const TASK_LISTED_MS = 24 * 3_600_000;
/**
 * A working Task whose handed turn never shows up (the message was steered into another turn, the host restarted and
 * dropped the queued send, the turn was interrupted before it was recorded) is not working once its chat is idle this
 * long. Without it the Task, and the Room's working glyph, stayed on for good.
 */
/** 19.17: this many failed turns in a row make a Task needs-you. */
export const FAILURES_NEEDING_YOU = 3;
export const TASK_UNBOUND_MS = 120_000;
/** A thread must score at least this (a title word is 3, an intent word 2, a past-turn word 1.5) to be suggested. */
export const TASK_MIN_SCORE = 3;
export const MIN_WORDS = 3;

export interface StartSpec {
  projectId: string;
  duck: DuckRow;
  place?: TaskPlace;
  text: string;
  title: string;
  /** The lines for the task's message's attachments, written under the session's folder once that is known. */
  attach?: (cwd: string) => string;
  /** The Task this thread starts for: its first turn is that Task's (ADR 0016 origin `task`). */
  taskId: string;
  /** A Duck role by name (spec 22.7). */
  role?: string;
  /** The Room post whose @mention made this Task: the first turn links back to it (16.1b). */
  fromRoom?: { postId: string; threadId?: string };
  /** 21.14: the chat's permission mode (plan for a plan-first Task); absent: the usual new-chat mode. */
  permissionMode?: string;
}

/** The permission mode a Task's new chat starts in (mirrors `NEW_THREAD_PERMISSION_MODE`); a plan-first chat gets it back on approval. */
export const TASK_CHAT_MODE = "bypassPermissions";

/** How a Pond starts routed Tasks (its settings). */
export interface StartRules {
  askBeforeStarting: boolean;
  maxWorkingDucks: number;
}

/** A stream's recent turns must match the task this strongly (a title word is 3, a turn word 1.5) to continue there. */
export const TASK_CONTINUE_SCORE = 4.5;

export interface RoomTasksOptions {
  store: NativeStore;
  room: Room;
  /** WorkState's reads, late (it is built after the Tasks): every card and `RoomTaskItem.work` come from it. Absent: views are made from the Task row. */
  work?: () => Pick<WorkReader, "task"> | undefined;
  /** A new turn for an existing chat, from the person (queued if busy). */
  send: (
    sessionId: string,
    text: string,
    opts: { origin: TurnOrigin; fromRoom?: { postId: string; threadId?: string }; author?: MessageAuthor },
  ) => Promise<unknown>;
  /** 21.14: sets a chat's permission mode (the host's `setMode`); absent: a plan-first Task cannot be held and runs straight. */
  setMode?: (sessionId: string, mode: string) => Promise<void>;
  /** A new thread in the pond with `text`, run by the owner's defaults (used when `start` is absent). */
  newThread: (
    projectId: string,
    text: string,
    title: string,
    attach?: (cwd: string) => string,
    taskId?: string,
  ) => Promise<SessionRow>;
  /** 19.17: ends the chat's running turn, the same path as Stop (the host's `interrupt`); absent: Pause only marks the Task. */
  interrupt?: (sessionId: string) => Promise<unknown>;
  /** Starts a fresh session for `duck` in `place` (creating the stream when it is new) with its identity. */
  start?: (spec: StartSpec) => Promise<SessionRow>;
  /** The roles a Duck may start with in this Pond (name and description); absent: the decider never picks one. */
  roles?: (projectId: string) => Array<{ name: string; description: string }>;
  /** A free, valid branch name for a new stream slugged from the task text; null when the pond has no streams. */
  newBranch?: (projectId: string, text: string) => string | null;
  /** The typed branch as git accepts it for a new stream, or a TaskError saying why not. */
  checkBranch?: (projectId: string, branch: string) => string;
  /** The Pond's start rules; absent means the defaults (start at once, 4 working Ducks). */
  settings?: (projectId: string) => StartRules;
  /**
   * The Pond's Notebook as text for a Duck's briefing (`PondNotebook.forBriefing`); absent or empty: the briefing
   * has no Notebook section.
   */
  notebook?: (projectId: string) => string | null | undefined;
  call?: TitleModelCall;
  /** Spec 30: the Pond's Board (paths and goals the decider reads, and the briefing's other-Ducks section); absent: none. */
  board?: PondBoard;
  /** Spec 30: the Pond's file list, matched to a Task's words; absent: only file names the words name count. */
  files?: Pick<PondFiles, "list" | "cached">;
  /** 19.16 (flag `taskFolder`): the Tasks' folders (`<support dir>/task-folders`); absent: no Task has one. */
  folders?: TaskFolders;
  /** Room v3: the chat's pull request as the git cache last knew it (sync, never runs git); absent: the card reads the Task's milestones. Lazy for the same cycle as `decisionPorts`. */
  pullRequest?: (sessionId: string) => { number: number; url: string; state: "open" | "merged" | "closed" } | null;
  /** Room v3: the chat's Stream changes against its target (async, git) for a card's `+N -M` chips; absent: no counts. */
  taskChanges?: import("./work-card-diff.js").TaskChangesPort;
  /** Where the cards' counts are kept across restarts (`work-card-diff.ts`). */
  countsPath?: string;
  /** Room v3: where card and Shelf thumbnails are cached (`room-thumbs.ts`); absent: none. */
  thumbsDir?: string;
  /** Room v3: the image tools as a port (tests fake `sips` and `qlmanage`). */
  runTool?: import("./room-thumbs.js").RunTool;
  /**
   * Room v3: what a card's decisions call on the host (answer a request) and git (merge). A lazy getter, read at each
   * decision: the server that owns both is built after the Tasks it is given (a true cycle), so the getter, not the
   * ports, is given at construction. Absent or empty: answering and merging answer 409.
   */
  decisionPorts?: () => DecidePorts;
  /** A private Duck's chat (flotilla owns the flag; main.ts injects this one question): nothing of it reaches the Room or the Shelf. Default: none is. */
  isPrivate?: (sessionId: string, projectId: string) => boolean;
  /** A Task just finished in this chat (once per finish): the host looks at the chat's title again. */
  onTaskDone?: (sessionId: string) => void;
  /** The decider that routes a new Task; default: local similarity plus `deciderModel`. */
  decider?: Decider;
  /** Settles an unsure routing: a port, or "haiku" (the same small-model call as the task check); absent = never asked. */
  deciderModel?: DeciderModelPort | "haiku";
  /** Spec 30: the one model call that may split a plan-first Task into sub-Tasks (on-device, else Haiku); absent: never split. */
  splitter?: TaskSplitPort;
  splitTimeoutMs?: number;
  /** How full a chat's context is, 0..100 (the host's context meter); null/absent = unknown. */
  contextPercent?: (session: SessionRow) => number | null;
  /** 21.16: a Duck is about to hand its Task on (`hand_off`): the handover note is written first. Never throws into the hand-off. */
  beforeHandOff?: (sessionId: string) => void;
  /** Defaults to the SQUEAK_ROOM_JOBS switch. */
  enabled?: () => boolean;
  now?: () => number;
  timeoutMs?: number;
  /** Runs `fn` after `ms` (default: an unref'd timer); tests inject a manual clock. */
  schedule?: (fn: () => void, ms: number) => void;
  /** Waits before each retry of a start that failed for a transient reason; its length is the attempt cap. */
  retryDelaysMs?: number[];
  /**
   * Writers of the Room message for a Task whose Duck finished without posting one (the on-device model, then Haiku).
   * Absent: no message is written (the Task still shows the Duck's first sentence).
   */
  finishWriters?: FinishWriterPort[];
  finishTimeoutMs?: number;
}
