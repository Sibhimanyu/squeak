import { createHash, randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { defaultTitleCall, TITLE_TIMEOUT_MS, type TitleModelCall } from "./auto-title.js";
import { Decider, haikuDecider } from "./decider.js";
import { duckMentionTokens, mentionedToken, type HostEvents, type RoomThread } from "./room.js";
import { routeByRules, type Route } from "./conversation.js";
import { TaskActions } from "./room-task-act.js";
import { TaskBook } from "./room-task-book.js";
import { apply, isSplit, newTask, offerable, refusal } from "./room-task-lifecycle.js";
import { briefingOf, discussionFor, promptOf } from "./room-task-briefing.js";
import {
  ago,
  asksForTask,
  looksImperative,
  parseTaskCheck,
  stripMention,
  stripTaskPhrase,
  taskTitle,
  tokens,
  wordCount,
  TASK_CHECK_SYSTEM,
  type Scored,
} from "./room-task-text.js";
import {
  TASK_CHECK_PER_HOUR,
  TASK_CLAIMS_PER_HOUR,
  TASK_LISTED_MS,
  TASK_MATCH_WINDOW_MS,
  TASK_MIN_SCORE,
  MIN_WORDS,
  TaskError,
  type RoomTask,
  type RoomTaskItem,
  type RoomTasksOptions,
  type TaskDiscussionMessage,
  type TaskOrigin,
  type TaskPlace,
} from "./room-task-types.js";
import { TaskLine } from "./room-task-line.js";
import { TaskRouter } from "./room-task-routing.js";
import { splitterOver, type SplitPart, type TaskSplitPort } from "./task-split.js";
import { taskDocuments } from "./room-task-documents.js";
import type { TaskFolders } from "./room-task-folder.js";
import { TaskTurns } from "./room-task-turns.js";
import { firstSentence } from "./room-turns.js";
import {
  buildSplitCard,
  buildWorkCard,
  cardTitle,
  factsFromMilestones,
  type OpenRequestFact,
  type StepFacts,
  type WorkCard,
} from "./room-work-card.js";
import {
  momentOf,
  OWNER_ID,
  TaskDecisions,
  type DecidePorts,
  type DecideFacts,
  type TaskActor,
} from "./room-task-decide.js";
import { taskMilestoneCard } from "./room-milestones.js";
import {
  artifactsOfTask,
  buildShelf,
  readShown,
  type ShelfItem,
  type ShelfTask,
  type WorkArtifact,
} from "./room-shelf.js";
import type { DirectMessage, HostEvent } from "./host.js";
import { pondOf } from "./pond-of.js";
import type { BoardOverlap } from "./pond-board.js";
import type { DuckRow, RoomPostRow } from "./store.js";
import type { SessionRow } from "./types.js";
import type { TaskDocumentRef } from "../shared/room-documents.js";

/**
 * Room Tasks: a person's message that asks for work becomes a Task Squeak routes to a Duck. Squeak never chats (its
 * only words are action and status lines) and never takes or starts anything without the person's Go / Allow.
 * Matching is rules first (word overlap with the pond's recent threads); the only model call is the yes/no check.
 */

// The shapes, limits and pure helpers moved out (05.5); every name that was exported here still is.
export type { TaskState } from "../shared/room-documents.js";
export {
  TASK_CHECK_PER_HOUR,
  TASK_CLAIMS_PER_HOUR,
  TASK_CONTINUE_SCORE,
  TASK_LISTED_MS,
  TASK_MATCH_WINDOW_MS,
  TASK_MIN_SCORE,
  TASK_DISCUSSION_WINDOW_MS,
  TASK_UNBOUND_MS,
  TaskError,
  type RoomTask,
  type RoomTaskItem,
  type RoomTasksOptions,
  type StartRules,
  type StartSpec,
  type TaskDiscussionMessage,
  type TaskOrigin,
  type TaskPlace,
  type TaskRouting,
} from "./room-task-types.js";
export {
  ago,
  asksForTask,
  TASK_CHECK_SYSTEM,
  looksImperative,
  parseTaskCheck,
  stripMention,
  stripTaskPhrase,
  taskTitle,
  tokens,
  wordCount,
} from "./room-task-text.js";

/** The id prefix of the one Room post an outside turn's card replaces; `onPost` never reads it as a request. */
export const OUTSIDE_POST_PREFIX = "ot:";

/** At most this many settled cards older than the listing window come with one page of the Room. */
const SETTLED_CARDS_MAX = 200;

/** Card events for a Task's ambient progress go out at most this often per chat. */
const AMBIENT_MS = 1000;
/** How long a chat's settled caption is reused when no Task write cleared it (a pull request can merge outside Squeak). */
const CAPTION_MS = 15_000;

/** What `fromOutside` reads of a `turn.started` event. */
interface OutsideTurn {
  turnId: string;
  text?: string;
  author?: { id: string; name: string; kind?: string };
  room?: true;
  fromRoom?: unknown;
  auto?: true;
}

/** Emits `task` `{ projectId, task }` for every create or change. */
export class RoomTasks extends EventEmitter {
  private readonly now: () => number;
  private readonly checks = new Map<string, number[]>();
  private readonly claims = new Map<string, number[]>();
  /** The Tasks, and the work in flight, shared with every helper below. */
  private readonly book: TaskBook;
  /** 19.16: the Task folders (flag `taskFolder`); the agent tools read it from here. */
  readonly folders: TaskFolders | undefined;
  private readonly decider: Decider;
  /** Spec 30: the one-shot split's model (absent: a Task is never split). */
  private readonly splitter: TaskSplitPort | null;
  private call: TitleModelCall | null;
  private readonly actions: TaskActions;
  /** Room v3: what a person decides on a work card. */
  private readonly decisions: TaskDecisions;
  private readonly turns: TaskTurns;
  private readonly line: TaskLine;
  private readonly router: TaskRouter;
  /** Members' posts being applied right now (post id to who): a Task made from one waits for approval unless they may start. */
  private readonly memberPosts = new Map<string, TaskOrigin>();
  /** Room v3: per card, its last content and version (a change bumps it); the first version is the clock, so it only grows across restarts. */
  private readonly cardVersions = new Map<string, { sig: string; version: number }>();
  /** The sidebar caption's settled outcome per chat (one parse of the Pond's Tasks, not one per idle chat per render). */
  private readonly captions = new Map<string, { at: number; outcome: string | undefined }>();
  /** The card version last sent on the `task` event, so an unchanged card is never sent again. */
  private readonly sentVersions = new Map<string, number>();
  /** A settled Task's step facts never change: kept by Task id and its last update. */
  private readonly settledSteps = new Map<string, { at: number; steps: StepFacts }>();
  /** A settled Task's shown files never change either: kept by Task id and its last update. */
  private readonly settledArtifacts = new Map<string, { at: number; list: WorkArtifact[] }>();
  /** Ambient progress throttle per chat: when its last card event went out, and the trailing one waiting. */
  /** Room v3: set by the server once git exists (RoomTasks is made first); falls back to `RoomTasksOptions.pullRequest`. */
  private prSource: RoomTasksOptions["pullRequest"];
  private readonly ambient = new Map<string, { last: number; timer?: NodeJS.Timeout }>();

  constructor(private readonly o: RoomTasksOptions) {
    super();
    this.setMaxListeners(0);
    this.now = o.now ?? Date.now;
    this.folders = o.folders;
    this.call = o.call ?? null;
    const dm = o.deciderModel;
    this.decider =
      o.decider ??
      new Decider({
        model: dm === "haiku" ? haikuDecider(() => (this.call ??= defaultTitleCall())) : (dm ?? null),
        onModelError: (error) => logger.warn("decider model failed", { error: String(error) }),
      });
    this.splitter = o.splitter ?? (dm === "haiku" ? splitterOver(() => (this.call ??= defaultTitleCall())) : null);
    this.book = new TaskBook(o, this.now, (projectId, task) => {
      this.emitTask(projectId, task);
      if (task.parentTaskId && (task.state === "done" || task.state === "dropped")) {
        this.settleSplitParent(projectId, task.parentTaskId);
      }
    });
    o.room.settledCaption = (sessionId) => this.settledCaption(sessionId);
    this.line = new TaskLine(o, this.book, (projectId, taskId, body) => this.act(projectId, taskId, body));
    this.router = new TaskRouter(
      o,
      this.decider,
      this.book,
      this.line,
      (projectId, parent, parts) => this.splitInto(projectId, parent, parts),
      this.splitter,
    );
    this.turns = new TaskTurns(o, this.book);
    this.decisions = new TaskDecisions(o, this.book, (task) => this.cardFacts(task));
    this.actions = new TaskActions({
      decisions: this.decisions,
      o,
      decider: this.decider,
      book: this.book,
      line: this.line,
      router: this.router,
      turns: this.turns,
    });
  }

  // ---- reading ----

  /** Where the cards read a chat's pull request from (the git cache). */
  usePullRequests(source: NonNullable<RoomTasksOptions["pullRequest"]>): void {
    this.prSource = source;
  }

  /** Where the card decisions resolve a request and merge a pull request (the server has the host and the repo tools; RoomTasks is made first). */
  useDecisionPorts(ports: DecidePorts): void {
    Object.assign(this.decisions.ports, ports);
  }

  /** The Task's open pull request and failed step, read the way its card reads them. */
  private cardFacts(task: RoomTask): DecideFacts {
    const to = task.handedTo;
    if (!to) return {};
    const bare = to.turnId?.startsWith(`${to.sessionId}:`) ? to.turnId.slice(to.sessionId.length + 1) : to.turnId;
    const steps = this.o.room.cardSteps(to.sessionId, { turnId: bare, since: task.createdAt });
    // Only the chat's newest Task may read the chat's live pull request; an older Task has its own milestones only.
    const live = (this.prSource ?? this.o.pullRequest)?.(to.sessionId) ?? null;
    const own = this.isNewestOfChat(task) ? live : null;
    const pr = own ?? factsFromMilestones(task.milestones ?? []).pr ?? null;
    return { pr, live, ...(steps.failedStep ? { failedStep: steps.failedStep } : {}) };
  }

  /** Is this the newest Task its chat holds? (The chat's live pull request belongs to that one alone.) */
  private isNewestOfChat(task: RoomTask): boolean {
    const sid = task.handedTo?.sessionId;
    const row = this.o.store.roomTaskRow(task.id);
    if (!sid || !row) return true;
    for (const r of this.o.store.roomTaskRows(row.projectId)) {
      if (r.id === task.id || !r.data.includes(sid)) continue;
      const t = JSON.parse(r.data) as RoomTask;
      if (t.handedTo?.sessionId !== sid || t.proposed) continue;
      if (t.createdAt > task.createdAt || (t.createdAt === task.createdAt && t.id > task.id)) return false;
    }
    return true;
  }

  /** The Owner of this Mac, as the one who decides on a card. */
  ownerActor(): TaskActor {
    return { id: OWNER_ID, name: this.o.room.ownerName(), kind: "owner" };
  }

  /**
   * A request of a Task's Duck was just resolved from its chat (`POST /native/requests/:id`): the card gets the stamp too.
   * Never throws into the answer.
   */
  noteRequest(requestId: string, decision: "allow" | "deny" | "allowEditsForChat", answers: unknown): void {
    try {
      this.decisions.noteRequest(requestId, decision, answers, this.ownerActor());
    } catch (error) {
      logger.warn("card stamp for a chat answer failed", { error: String(error) });
    }
  }

  private emitTask(projectId: string, task: RoomTask): void {
    this.captions.clear();
    const item = this.item(task);
    if (task.state === "done" || task.state === "dropped") this.pruneSettled(task);
    else if (item.card) this.sentVersions.set(task.id, item.card.version);
    this.emit("task", { projectId, task: item });
    // A sub-Task's change is a change of its parent's one card.
    if (this.isSubTask(task)) this.emitParentCard(projectId, task.parentTaskId!);
  }

  /** A settled or dropped Task takes no more ambient progress: its throttle and last-sent version go (a dropped card's version too). */
  private pruneSettled(task: RoomTask): void {
    this.sentVersions.delete(task.id);
    if (task.state === "dropped") this.cardVersions.delete(task.id);
    const sid = task.handedTo?.sessionId;
    if (sid) this.pruneAmbient(sid);
  }

  private pruneAmbient(sessionId: string): void {
    const st = this.ambient.get(sessionId);
    if (st?.timer) clearTimeout(st.timer);
    this.ambient.delete(sessionId);
  }

  /** The chat ended (archived): nothing of it is kept for ambient progress. */
  private pruneChat(sessionId: string): void {
    this.pruneAmbient(sessionId);
    this.captions.delete(sessionId);
    const s = this.o.store.getSession(sessionId);
    const pond = s ? pondOf(this.o.store, s, { lenient: true }) : null;
    if (!pond) return;
    for (const r of this.o.store.roomTaskRows(pond.id)) {
      if (!r.data.includes(sessionId)) continue;
      const t = JSON.parse(r.data) as RoomTask;
      if (t.handedTo?.sessionId !== sessionId) continue;
      this.sentVersions.delete(t.id);
      if (t.state === "dropped") this.cardVersions.delete(t.id);
    }
  }

  /**
   * The Tasks `RoomView` reads (its only production caller): open ones (waiting, working, blocked) plus those updated in the last 24 h,
   * and every settled card (an outside turn's, a migrated Duck update) that began inside `window` (ms), the newest
   * `SETTLED_CARDS_MAX` of them. Oldest first (newest last). Without a window only the live slice: production code reads
   * through `RoomView`, which always passes one; the Task-state tests read the live slice.
   */
  list(projectId: string, window?: { from: number; to: number }): RoomTaskItem[] {
    return this.select(projectId, window).map((j) =>
      this.item(j.state === "working" ? this.reconcileTask(projectId, j) : j),
    );
  }

  /** The Tasks with no window: the open ones and those updated in the last 24 h (what a Duck is offered). */
  private select(projectId: string, window?: { from: number; to: number }): RoomTask[] {
    const cutoff = this.now() - TASK_LISTED_MS;
    const all = this.o.store.roomTaskRows(projectId).map((r) => JSON.parse(r.data) as RoomTask);
    const byAge = (a: RoomTask, b: RoomTask): number => a.createdAt - b.createdAt || a.id.localeCompare(b.id);
    const isLive = (j: RoomTask): boolean =>
      j.state === "waiting" || j.state === "working" || j.state === "blocked" || j.updatedAt >= cutoff;
    const live = all.filter(isLive).sort(byAge).slice(-50);
    const old = window
      ? all
          .filter((j) => !isLive(j) && j.handedTo && j.createdAt >= window.from && j.createdAt < window.to)
          .sort(byAge)
          .slice(-SETTLED_CARDS_MAX)
      : [];
    return [...old, ...live];
  }

  /** The feed item of a Task: the Task, its owner Duck by its current name, where to open it, and on done its summary. */
  item(task: RoomTask): RoomTaskItem {
    const to = task.handedTo;
    // Spec 29: the card's Milestones are decided here, so the Mac and the web only draw them. "Next" shows only while it works.
    const milestoneCard = taskMilestoneCard(
      task.milestones ?? [],
      task.state === "working" ? task.nextStep : undefined,
    );
    const thread = { ...this.threadFields(task), ...(milestoneCard ? { milestoneCard } : {}) };
    const splitCard = this.splitCardOf(task);
    if (splitCard) Object.assign(thread, { splitCard });
    // Spec 30: a split parent has one card made of its sub-Tasks; a sub-Task has none of its own.
    const sub = this.isSubTask(task);
    if (!to) {
      const parentCard = isSplit(task) ? this.splitParentCard(task) : undefined;
      return { ...task, ...thread, ...(parentCard ? { card: parentCard } : {}) };
    }
    const card = sub ? undefined : this.cardOf(task, to);
    const documents = this.documentsOf(task);
    const files = flag("taskFolder") ? (this.folders?.list(task.id) ?? []) : [];
    const name = (
      to.duckId ? this.o.store.duckRow(to.duckId)?.name : this.o.store.duckBySession(to.sessionId)?.name
    )?.trim();
    const bare = to.turnId?.startsWith(`${to.sessionId}:`) ? to.turnId.slice(to.sessionId.length + 1) : to.turnId;
    return {
      ...task,
      ...thread,
      ...(card ? { card } : {}),
      ...(documents.length > 0 ? { documents } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(task.state === "done" && !task.summary && task.result ? { summary: task.result } : {}),
      owner: { ...(to.duckId ? { duckId: to.duckId } : {}), name: name || to.title, sessionId: to.sessionId },
      open: { sessionId: to.sessionId, ...(bare ? { turnId: bare } : {}) },
    };
  }

  /** Room v3: the Task's work card, from the Task, its Duck's timeline, its open request and the PR facts. */
  private cardOf(task: RoomTask, to: NonNullable<RoomTask["handedTo"]>): WorkCard | undefined {
    const input = this.cardInput(task, to);
    if (!input) return undefined;
    return this.versioned(task.id, (version) => buildWorkCard({ ...input, version }));
  }

  /** A card's version moves only when the card itself changes (the signature of the card at version 0 differs). */
  private versioned(id: string, build: (version: number) => WorkCard): WorkCard {
    const sig = createHash("sha1")
      .update(JSON.stringify(build(0)))
      .digest("hex");
    let v = this.cardVersions.get(id);
    if (!v) this.cardVersions.set(id, (v = { sig, version: this.now() }));
    else if (v.sig !== sig) {
      v.sig = sig;
      v.version += 1;
    }
    return build(v.version);
  }

  /** Who asked: the author of the Room post the Task grew from. */
  private askedByOf(task: RoomTask): WorkCard["askedBy"] {
    const post = this.o.store.roomPostById(task.messageId);
    return post
      ? {
          kind: post.authorKind === "person" ? "person" : "duck",
          id: post.authorId ?? (post.authorKind === "person" ? "owner" : ""),
          name: post.authorName,
        }
      : { kind: "person", id: "owner", name: this.o.room.ownerName() };
  }

  /** Spec 30: a Task cut into sub-Tasks by a split that was not undone is the parent of each; they share its Room message. */
  private isSubTask(task: RoomTask): boolean {
    const parent = task.parentTaskId ? this.book.get(task.parentTaskId)?.task : undefined;
    return !!parent && isSplit(parent) && !!parent.split?.children.includes(task.id);
  }

  /** The split parent's one card, from its sub-Tasks' cards (`buildSplitCard`), in sub-Task creation order. */
  private splitParentCard(task: RoomTask): WorkCard | undefined {
    const kids = (task.split?.children ?? []).flatMap((id) => {
      const t = this.book.get(id)?.task;
      return t ? [t] : [];
    });
    if (kids.length === 0) return undefined;
    const children = kids.map((t) => {
      const input = t.handedTo ? this.cardInput(t, t.handedTo) : undefined;
      return { task: t, card: input ? buildWorkCard({ ...input, version: 0 }) : undefined };
    });
    const askedBy = this.askedByOf(task);
    return this.versioned(task.id, (version) => buildSplitCard({ task, askedBy, children, version }));
  }

  /** Re-emits a split parent's card when a sub-Task's progress changed it (same rule as `flushAmbient`: skip equal versions). */
  private emitParentCard(projectId: string, parentId: string): void {
    try {
      const parent = this.book.get(parentId)?.task;
      if (!parent) return;
      const item = this.item(parent);
      if (!item.card || this.sentVersions.get(parent.id) === item.card.version) return;
      this.sentVersions.set(parent.id, item.card.version);
      this.emit("task", { projectId, task: item });
    } catch (error) {
      logger.warn("room split card progress failed", { error: String(error) });
    }
  }

  private cardInput(task: RoomTask, to: NonNullable<RoomTask["handedTo"]>) {
    if (task.proposed) return undefined;
    const { store, room } = this.o;
    const duck = to.duckId ? store.duckRow(to.duckId) : store.duckBySession(to.sessionId);
    const bare = to.turnId?.startsWith(`${to.sessionId}:`) ? to.turnId.slice(to.sessionId.length + 1) : to.turnId;
    const settled = task.state === "done" || task.state === "dropped";
    const cached = this.settledSteps.get(task.id);
    const steps =
      settled && cached && cached.at === task.updatedAt
        ? cached.steps
        : room.cardSteps(to.sessionId, { turnId: bare, since: task.createdAt }, settled ? task.updatedAt : undefined);
    if (settled) this.settledSteps.set(task.id, { at: task.updatedAt, steps });
    const askedBy = this.askedByOf(task);
    const open = task.state === "working" || task.state === "blocked";
    const request = open ? this.openRequestOf(to.sessionId) : null;
    const facts = factsFromMilestones(task.milestones ?? []);
    const live = this.isNewestOfChat(task) ? ((this.prSource ?? this.o.pullRequest)?.(to.sessionId) ?? null) : null;
    const failed = task.state === "dropped" || task.state === "blocked" || !!task.needsYou;
    const input = {
      task,
      askedBy,
      duck: { duckId: duck?.id ?? to.duckId ?? "", name: duck?.name?.trim() || to.title, sessionId: to.sessionId },
      steps,
      request,
      pr: live ?? facts.pr ?? null,
      release: facts.release ?? null,
      artifacts: task.state === "done" ? this.artifactsOf(task, to.sessionId) : [],
      errorText: failed ? store.latestErrorText(to.sessionId) : null,
      sessionTitle: store.getSession(to.sessionId)?.title ?? null,
      outside: task.messageId.startsWith(OUTSIDE_POST_PREFIX),
    };
    return input;
  }

  /** The files this Task's Duck showed; a settled Task's are kept by its last update. */
  private artifactsOf(task: RoomTask, sessionId: string): WorkArtifact[] {
    const cached = this.settledArtifacts.get(task.id);
    if (cached && cached.at === task.updatedAt) return cached.list;
    const projectId = this.o.store.roomTaskRow(task.id)?.projectId;
    if (!projectId || this.o.isPrivate?.(sessionId, projectId)) return [];
    const list = artifactsOfTask(
      task.id,
      readShown(this.o.store.listShownArtifacts(projectId).filter((r) => r.sessionId === sessionId)),
      this.shelfTasks(projectId),
    );
    this.settledArtifacts.set(task.id, { at: task.updatedAt, list });
    return list;
  }

  /** The Tasks a Duck holds, as the Shelf reads them (PR and release from the git cache for a chat's newest, else the milestones). */
  private shelfTasks(projectId: string): ShelfTask[] {
    const all = this.o.store
      .roomTaskRows(projectId)
      .map((r) => JSON.parse(r.data) as RoomTask)
      .filter((t) => t.handedTo && !t.proposed && !this.o.isPrivate?.(t.handedTo.sessionId, projectId));
    const newest = new Map<string, string>();
    for (const t of all) {
      const sid = t.handedTo!.sessionId;
      const cur = all.find((x) => x.id === newest.get(sid));
      if (!cur || t.createdAt > cur.createdAt) newest.set(sid, t.id);
    }
    return all.map((t) => {
      const sid = t.handedTo!.sessionId;
      const facts = factsFromMilestones(t.milestones ?? []);
      const live = newest.get(sid) === t.id ? (this.prSource ?? this.o.pullRequest)?.(sid) : null;
      const pr = live ?? facts.pr;
      return {
        id: t.id,
        title: t.title,
        sessionId: sid,
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
        ...(pr ? { pr: { number: pr.number, url: pr.url } } : {}),
        ...(facts.release ? { release: facts.release } : {}),
      };
    });
  }

  /** Room v3: what the Pond's Ducks made, newest first, each linked to its card (`room-shelf.ts`). */
  shelf(projectId: string): ShelfItem[] {
    const rows = this.o.store.listShownArtifacts(projectId).filter((r) => !this.o.isPrivate?.(r.sessionId, projectId));
    return buildShelf(readShown(rows), this.shelfTasks(projectId));
  }

  /** The Duck's newest open question or approval request, as the card shows it. */
  private openRequestOf(sessionId: string): OpenRequestFact | null {
    const r = this.o.store.openRequests(sessionId).at(-1);
    if (!r) return null;
    const m = momentOf(r);
    return {
      kind: m.kind,
      requestId: r.id,
      text: m.text,
      ...(m.kind === "question" ? { options: m.options ?? [] } : {}),
      ...(m.command ? { command: m.command } : {}),
    };
  }

  /** The fold line ("PR #214 merged") of the chat's newest Task when that Task is settled, for its sidebar caption. */
  settledCaption(sessionId: string): string | undefined {
    const hit = this.captions.get(sessionId);
    if (hit && this.now() - hit.at < CAPTION_MS) return hit.outcome;
    const outcome = this.settledOutcome(sessionId);
    this.captions.set(sessionId, { at: this.now(), outcome });
    return outcome;
  }

  private settledOutcome(sessionId: string): string | undefined {
    const s = this.o.store.getSession(sessionId);
    const pond = s ? pondOf(this.o.store, s, { lenient: true }) : null;
    if (!pond) return undefined;
    const newest = this.o.store
      .roomTaskRows(pond.id)
      .filter((r) => r.data.includes(sessionId))
      .map((r) => JSON.parse(r.data) as RoomTask)
      .filter((t) => t.handedTo?.sessionId === sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!newest || (newest.state !== "done" && newest.state !== "dropped")) return undefined;
    return this.item(newest).card?.outcome;
  }

  /**
   * Ambient progress: a Duck's step was added or updated. The card of the Task it holds changes (current step, step
   * count, files), so its `task` event goes out again: at once if none went in the last second, else one trailing
   * event at the second's end (the final state always goes out). Never a Room post.
   */
  private onStep(sessionId: string): void {
    this.throttle(sessionId, () => this.flushAmbient(sessionId));
  }

  /** At most one `flush` per `AMBIENT_MS` per key (a chat, or a split parent), with one trailing call at the window's end. */
  private throttle(key: string, flush: () => void): void {
    const st = this.ambient.get(key) ?? { last: 0 };
    this.ambient.set(key, st);
    if (st.timer) return;
    const wait = st.last + AMBIENT_MS - this.now();
    const fire = (): void => {
      delete st.timer;
      st.last = this.now();
      flush();
    };
    if (wait <= 0) fire();
    else {
      st.timer = setTimeout(fire, wait);
      st.timer.unref?.();
    }
  }

  private flushAmbient(sessionId: string): void {
    try {
      const s = this.o.store.getSession(sessionId);
      const pond = s ? pondOf(this.o.store, s, { lenient: true }) : null;
      if (!pond) return;
      for (const r of this.o.store.roomTaskRows(pond.id)) {
        if (!r.data.includes(sessionId)) continue;
        const t = JSON.parse(r.data) as RoomTask;
        if (t.state !== "working" || t.handedTo?.sessionId !== sessionId) continue;
        // A sub-Task has no card: its progress re-emits its parent's card, coalesced once per parent.
        if (this.isSubTask(t)) {
          const parentId = t.parentTaskId!;
          this.throttle(parentId, () => this.emitParentCard(pond.id, parentId));
          continue;
        }
        const item = this.item(t);
        if (!item.card || this.sentVersions.get(t.id) === item.card.version) continue;
        this.sentVersions.set(t.id, item.card.version);
        this.emit("task", { projectId: pond.id, task: item });
      }
    } catch (error) {
      logger.warn("room card progress failed", { error: String(error) });
    }
  }

  /** Spec 30: a split Task's sub-Tasks for its card: title, state, and whether a Duck has them (undo keeps those). */
  private splitCardOf(task: RoomTask): RoomTaskItem["splitCard"] | undefined {
    if (!task.split || task.split.children.length === 0) return undefined;
    const out: NonNullable<RoomTaskItem["splitCard"]> = [];
    for (const id of task.split.children) {
      const c = this.book.get(id)?.task;
      if (c) out.push({ id, title: c.title, state: c.state, started: c.state !== "waiting" && c.state !== "dropped" });
    }
    return out.length > 0 ? out : undefined;
  }

  /** 19.12 (flag `roomPostThreads`): the Task's documents, newest first; empty when off or none. */
  private documentsOf(task: RoomTask): TaskDocumentRef[] {
    if (!flag("roomPostThreads") || !task.handedTo) return [];
    return taskDocuments(this.o.store.roomDocumentPostsBySession(task.handedTo.sessionId, task.createdAt));
  }

  /** 19.2 (flag `roomPostThreads`): the card's reply count and its newest reply; nothing while the thread is empty. */
  private threadFields(task: RoomTask): Pick<RoomTaskItem, "replyCount" | "lastReply"> {
    if (!flag("roomPostThreads")) return {};
    const { count, last } = this.o.store.threadReplyStats(task.messageId);
    if (count === 0 || !last) return {};
    return { replyCount: count, lastReply: { at: last.at, by: last.authorName, text: last.text.slice(0, 200) } };
  }

  get(id: string): { task: RoomTask; projectId: string } | null {
    return this.book.get(id);
  }

  // ---- making tasks ----

  /** Watches the room: every person message gets the background check. Returns the detach. */
  attach(host: HostEvents): () => void {
    const onPost = (p: RoomPostRow): void => {
      // 19.2: a reply in a Task's thread changes its card (count, newest reply).
      if (p.threadOf && flag("roomPostThreads")) {
        const card = this.o.store.roomTaskRowByMessage(p.threadOf);
        if (card) this.emit("task", { projectId: card.projectId, task: this.item(JSON.parse(card.data) as RoomTask) });
      }
      if (p.authorKind !== "person" || p.kind !== "message" || p.level !== "room") return;
      // The post a card for outside work replaces is not a request: it already has its Task.
      if (p.id.startsWith(OUTSIDE_POST_PREFIX)) return;
      // The Conversation's table says what the post is for; a mention or a thread comment is delivered by the Room,
      // so the model never second-guesses it as a Task. "make it a task" is rules, not a model: it works with the check off.
      const route = this.routeOf(p);
      if (route?.why === "thread") return;
      if (route?.why === "mention") {
        if (!this.fromMention(p, route.to) && asksForTask(p.text)) this.fromPhrase(p);
      } else if (route?.to === "decider") this.fromPhrase(p);
      else if (!route) this.check(p);
    };
    const onEvent = (e: HostEvent): void => {
      try {
        if (e.type === "archived" && e.archived) this.pruneChat(e.sessionId);
        if (e.type === "timeline" && (e.event.type === "step.added" || e.event.type === "step.updated")) {
          this.onStep(e.sessionId);
        }
        if (e.type === "timeline" && ["turn.started", "reply.done", "turn.ended"].includes(e.event.type)) {
          this.turns.reconcileSession(e.sessionId);
          if (e.event.type === "turn.started") {
            this.fromOutside(e.sessionId, e.event as unknown as OutsideTurn);
            const threadId = (e.event as { fromRoom?: { threadId?: string } }).fromRoom?.threadId;
            if (threadId) this.o.room.enterThread(e.sessionId, threadId);
          }
          if (e.event.type === "turn.ended") {
            this.turns.settleRoomTurn(e.sessionId, e.event.turnId);
            this.o.room.endThread(e.sessionId);
            this.startWaiting();
          }
        }
      } catch (error) {
        logger.warn("room job watcher failed", { error: String(error) });
      }
    };
    const onDirect = (m: DirectMessage): void => {
      try {
        this.mirrorDirect(m);
      } catch (error) {
        logger.warn("room direct mirror failed", { error: String(error) });
      }
    };
    // A Duck's post joined (or made) its work card: the card changed, so the readers hear of it.
    const onDuckCard = (f: { projectId: string; task: RoomTask }): void => {
      this.emit("task", { projectId: f.projectId, task: this.item(f.task) });
    };
    this.o.room.on("post", onPost);
    this.o.room.on("duck-card", onDuckCard);
    host.on("event", onEvent);
    host.on("direct", onDirect);
    return () => {
      this.o.room.off("post", onPost);
      this.o.room.off("duck-card", onDuckCard);
      host.off("event", onEvent);
      host.off("direct", onDirect);
    };
  }

  /**
   * Room v3 (flag `roomCards`, an off switch): work a person starts outside the Room, from Create or a Duck tab's composer,
   * gets a card too. NEW WORK is a turn in a Pond Duck's chat that no Room mention or Task started (no `room`, no
   * `fromRoom`, not the agent's own `auto` turn) while the chat's newest Task is settled (done or dropped) or there is
   * none. The daemon makes a Task the Duck holds (bound to this turn; title the chat's auto-title, else the prompt;
   * `askedBy` the sender) and posts ONE Room post, `ot:<chat>:<turn>`, that the card replaces. A later turn on the same
   * unsettled Task adds no post: its card updates in place.
   */
  private fromOutside(sessionId: string, ev: OutsideTurn): void {
    try {
      if (!flag("roomCards") || ev.room || ev.fromRoom || ev.auto) return;
      if (ev.author?.kind === "duck" || ev.author?.kind === "room") return;
      const text = (ev.text ?? "").replace(/\s+/g, " ").trim().slice(0, 500);
      const { store, room } = this.o;
      const s = store.getSession(sessionId);
      const duck = s ? store.duckBySession(sessionId) : null;
      const pond = s ? pondOf(store, s, { lenient: true }) : null;
      if (!s || !duck || !pond || !text) return;
      // A private Duck's prompt stays out of the shared Room.
      if (this.o.isPrivate?.(sessionId, pond.id)) return;
      const id = `${OUTSIDE_POST_PREFIX}${sessionId}:${ev.turnId}`;
      if (store.roomPostById(id)) return;
      const rows = store.roomTaskRows(pond.id).map((r) => JSON.parse(r.data) as RoomTask);
      const last = rows
        .filter((t) => t.handedTo?.sessionId === sessionId && !t.proposed)
        .sort((a, b) => b.createdAt - a.createdAt)[0];
      if (last && last.state !== "done" && last.state !== "dropped") return;
      const post = room.post({
        id,
        projectId: pond.id,
        author: { kind: "person", id: ev.author?.id ?? "owner", name: ev.author?.name ?? room.ownerName() },
        kind: "message",
        text,
        noWake: true,
      });
      const at = Math.max(this.now(), rows.reduce((m, t) => Math.max(m, t.createdAt), 0) + 1);
      const task = newTask({
        id: `task:${randomUUID()}`,
        messageId: post.id,
        text,
        title: cardTitle({ title: taskTitle(text), text, sessionTitle: s.title, outside: true }),
        discussion: [],
        createdAt: at,
        at,
      });
      apply(task, {
        type: "hand",
        to: {
          sessionId,
          duckId: duck.id,
          title: duck.name ?? "Duck",
          turnId: `${sessionId}:${ev.turnId}`,
          newThread: false,
        },
      });
      this.book.save(pond.id, task);
    } catch (error) {
      logger.warn("card for outside work failed", { error: String(error) });
    }
  }

  /**
   * 21.3 (flag `roomPostThreads`): a person's own message to a Duck's chat (not a Room turn, not an @mention) while
   * the Duck holds a Task also shows in that Task's thread, credited to who sent it.
   */
  private mirrorDirect(m: DirectMessage): void {
    if (!flag("roomPostThreads")) return;
    if (m.author && m.author.kind !== undefined && m.author.kind !== "person" && m.author.kind !== "owner") return;
    const s = this.o.store.getSession(m.sessionId);
    const pond = s ? pondOf(this.o.store, s, { lenient: true }) : null;
    if (!pond) return;
    const held = this.o.store
      .roomTaskRows(pond.id)
      .map((r) => JSON.parse(r.data) as RoomTask)
      .filter((t) => (t.state === "working" || t.state === "blocked") && t.handedTo?.sessionId === m.sessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (!held) return;
    const who = m.author && m.author.kind !== "owner" ? m.author : { id: "owner", name: this.o.room.ownerName() };
    this.o.room.mirrorDirect(m.sessionId, held.messageId, who, m.text);
  }

  /** Resolves when the background checks so far are done (tests). */
  idle(): Promise<void> {
    return Promise.all([...this.book.inflight]).then(() => undefined);
  }

  /** The background check for a person's post; never throws, never blocks the post. */
  check(post: RoomPostRow): void {
    if (!(this.o.enabled ?? (() => flag("roomJobs")))()) return;
    const text = post.text.trim();
    if (wordCount(text) < MIN_WORDS && !looksImperative(text)) return;
    if (this.o.store.roomTaskRowByMessage(post.id)) return;
    const hour = this.now() - 3_600_000;
    const recent = (this.checks.get(post.projectId) ?? []).filter((t) => t > hour);
    this.checks.set(post.projectId, recent);
    if (recent.length >= TASK_CHECK_PER_HOUR) return;
    recent.push(this.now());
    const run = this.runCheck(post)
      .catch((error) => logger.warn("room job check failed", { error: String(error) }))
      .finally(() => this.book.inflight.delete(run));
    this.book.inflight.add(run);
  }

  /** "(+2 images, 1 file)": the check hears that something was attached, never what it is. */
  private attachmentNote(postId: string): string {
    const { images, files } = this.o.room.attachments.counts(postId);
    const parts = [
      images ? `${images} image${images === 1 ? "" : "s"}` : "",
      files ? `${files} file${files === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    return parts.length ? `\n(+${parts.join(", ")})` : "";
  }

  private async runCheck(post: RoomPostRow): Promise<void> {
    const call = (this.call ??= defaultTitleCall());
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), this.o.timeoutMs ?? TITLE_TIMEOUT_MS);
    let answer: { task: boolean; text: string } | null;
    try {
      const timedOut = new Promise<never>((_, reject) =>
        abort.signal.addEventListener("abort", () => reject(new Error("job check timed out")), { once: true }),
      );
      const raw = await Promise.race([
        call({
          prompt: `Message:\n${post.text.slice(0, 1500)}${this.attachmentNote(post.id)}\n\nJSON:`,
          system: TASK_CHECK_SYSTEM,
          signal: abort.signal,
        }),
        timedOut,
      ]);
      answer = parseTaskCheck(raw);
    } catch {
      answer = null;
    } finally {
      clearTimeout(timer);
    }
    if (!answer?.task) return;
    // The person may have made it a task by hand while the call ran.
    if (this.o.store.roomTaskRowByMessage(post.id)) return;
    this.create(post.projectId, post.id, answer.text.trim() || post.text, { proposed: true });
  }

  /**
   * A person's message that @mentions a Duck and asks it for work ("@Pixel fix the login") is a Task for that Duck at
   * once, no decider. A bare ping ("@Pixel thanks") and a name that is no Duck's stay ordinary chat. True when handled.
   */
  private fromMention(post: RoomPostRow, duckId: string): boolean {
    try {
      const duck = this.o.store.duckRow(duckId);
      if (!duck) return false;
      const token = mentionedToken(
        post.text,
        duckMentionTokens(duck, this.o.store.getSession(duck.currentSessionId ?? "")?.title),
      );
      const rest = stripMention(post.text, token ?? duck.name ?? "");
      if (wordCount(rest) < MIN_WORDS && !looksImperative(rest)) return false;
      // A question to a Duck ("are you done?") is a nudge it answers in the Room, not work to track.
      if (/\?\s*$/.test(rest.trim()) && !looksImperative(rest)) return false;
      if (this.o.store.roomTaskRowByMessage(post.id)) return true;
      this.handOff(post.projectId, post.id, duck.id, { text: rest, reason: "you @mentioned it" });
      return true;
    } catch (error) {
      logger.warn("@mention hand-off failed", { error: String(error) });
      return false;
    }
  }

  /** What the Conversation's table says a person's post is for, by the rules alone (null: only the model can tell). */
  private routeOf(post: RoomPostRow): Route | null {
    const card = post.replyTo ? this.o.store.roomPostById(post.replyTo) : null;
    // 21.2: in a Task's thread the holder is whoever holds the Task now; a thread comment is never a new Task.
    const thread = this.o.room.taskThreadOf(post);
    const route = routeByRules(
      {
        authorKind: post.authorKind,
        kind: post.kind,
        level: post.level,
        text: post.text,
        sessionId: post.sessionId,
        replyTo: post.replyTo,
      },
      {
        ducks: this.o.store.listDucks(post.projectId).map((d) => ({
          id: d.id,
          name: d.name,
          state: d.state,
          currentSessionId: d.currentSessionId,
          title: d.currentSessionId ? (this.o.store.getSession(d.currentSessionId)?.title ?? null) : null,
        })),
        threadHolder: thread ? thread.holder : (card?.sessionId ?? null),
        routedTo: () => false,
        isWorkLike: () => false,
      },
    );
    return route ?? (thread ? { to: null, why: "none" } : null);
  }

  /** The Duck of the pond @mentioned in `text`; the longest matching name wins ("@Pip Squeak" is not "Pip"). */
  mentionedDuck(projectId: string, text: string): DuckRow | null {
    let best: DuckRow | null = null;
    let bestLen = 0;
    for (const d of this.o.store.listDucks(projectId)) {
      const sid = d.currentSessionId;
      const token = mentionedToken(text, duckMentionTokens(d, sid ? this.o.store.getSession(sid)?.title : null));
      if (token && token.length > bestLen) {
        best = d;
        bestLen = token.length;
      }
    }
    return best;
  }

  /**
   * A Task given straight to `duckId` (an @mention by a person or a Duck): routed to it with no decider run, and, like
   * any routed Task, started in the line unless the Pond asks first. A Duck's hand-off passes its own Task as parent.
   */
  handOff(
    projectId: string,
    messageId: string,
    duckId: string,
    o: { text?: string; parentTaskId?: string; reason?: string } = {},
  ): RoomTask {
    const post = this.o.store.roomPostById(messageId);
    if (!post || post.projectId !== projectId || post.kind !== "message") {
      throw new TaskError("That isn't a message in this pond's room.", 404);
    }
    if (this.o.store.roomTaskRowByMessage(messageId)) throw new TaskError("That message is already a task.", 409);
    const duck = this.o.store.duckRow(duckId);
    if (!duck || duck.projectId !== projectId) throw new TaskError("That duck isn't in this pond.", 409);
    if (o.parentTaskId) {
      const parent = this.get(o.parentTaskId);
      if (!parent || parent.projectId !== projectId) throw new TaskError("That parent Task isn't in this pond.", 404);
    }
    return this.create(projectId, messageId, o.text ?? post.text, {
      ...(o.parentTaskId ? { parentTaskId: o.parentTaskId } : {}),
      direct: { duckId, reason: o.reason ?? "it was @mentioned" },
    });
  }

  /** 21.16: the Duck in `sessionId` is handing work on; whoever writes its handover note hears it first. */
  noteHandOff(sessionId: string): void {
    try {
      this.o.beforeHandOff?.(sessionId);
    } catch (error) {
      logger.warn("hand-off note failed", { error: String(error) });
    }
  }

  /** The Task `sessionId`'s chat is working on now (the parent of what that Duck hands on). */
  currentFor(sessionId: string): RoomTask | null {
    return this.turns.activeFor(sessionId)[0]?.[1] ?? null;
  }

  /** The person said "make it a task": a Task from the discussion, never throwing into the post. */
  private fromPhrase(post: RoomPostRow): void {
    try {
      this.fromMessage(post.projectId, post.id);
    } catch (error) {
      logger.warn("make it a task failed", { error: String(error) });
    }
  }

  /**
   * A Task from a message: the person's phrase, the Make task action, or taking up a suggestion (skips the check).
   * A suggestion for the message becomes a plain Task; a dropped one is made again.
   */
  fromMessage(projectId: string, messageId: unknown, parentTaskId?: unknown, origin?: TaskOrigin): RoomTask {
    if (typeof messageId !== "string" || !messageId) throw new TaskError("messageId is required.", 400);
    const post = this.o.store.roomPostById(messageId);
    if (!post || post.projectId !== projectId || post.kind !== "message") {
      throw new TaskError("That isn't a message in this pond's room.", 404);
    }
    if (parentTaskId !== undefined && (typeof parentTaskId !== "string" || !parentTaskId)) {
      throw new TaskError("parentTaskId must be a Task id.", 400);
    }
    if (typeof parentTaskId === "string") {
      const parent = this.get(parentTaskId);
      if (!parent || parent.projectId !== projectId) throw new TaskError("That parent Task isn't in this pond.", 404);
    }
    const existing = this.o.store.roomTaskRowByMessage(messageId);
    if (existing) {
      const task = JSON.parse(existing.data) as RoomTask;
      if (task.state === "dropped") {
        return this.create(projectId, messageId, task.text, {
          reopen: task,
          ...(origin ? { origin } : {}),
          ...(typeof parentTaskId === "string"
            ? { parentTaskId }
            : task.parentTaskId
              ? { parentTaskId: task.parentTaskId }
              : {}),
        });
      }
      if (task.proposed) {
        delete task.proposed;
        if (typeof parentTaskId === "string") task.parentTaskId = parentTaskId;
        this.gate(task, origin);
        this.book.save(projectId, task);
        this.route(projectId, task.id, true, !task.approval && !this.book.rules(projectId).askBeforeStarting);
        return task;
      }
      throw new TaskError("That message is already a task.", 409);
    }
    return this.create(projectId, messageId, post.text, {
      ...(typeof parentTaskId === "string" ? { parentTaskId } : {}),
      ...(origin ? { origin } : {}),
    });
  }

  /**
   * Runs `fn` (a Member's post being applied) so that a Task it makes by phrase knows who asked. Taking a Task up for the Owner
   * (the Owner's own Make task, Go or New) is approval by itself and never comes through here.
   */
  withMemberPost<T>(postId: string, origin: TaskOrigin, fn: () => T): T {
    this.memberPosts.set(postId, origin);
    try {
      return fn();
    } finally {
      this.memberPosts.delete(postId);
    }
  }

  /** A Task a Member made without the start permission waits for the Owner: no line, no Duck, until approved. */
  private gate(task: RoomTask, origin: TaskOrigin | undefined): void {
    if (origin && !origin.canStart) {
      task.approval = { by: origin.memberId.slice(0, 80), name: origin.name.slice(0, 100) };
      delete task.inLine;
    } else delete task.approval;
  }

  private create(
    projectId: string,
    messageId: string,
    rawText: string,
    o: {
      reopen?: RoomTask;
      proposed?: boolean;
      parentTaskId?: string;
      /** Routed straight to this Duck (an @mention): the decider does not run. */
      direct?: { duckId: string; reason: string };
      origin?: TaskOrigin;
    } = {},
  ): RoomTask {
    const post = this.o.store.roomPostById(messageId);
    const discussion = post ? this.discussionFor(projectId, post, o.reopen?.id) : [];
    let text = rawText.replace(/\s+/g, " ").trim().slice(0, 500);
    // "make it a task" alone says nothing: the work is what was being discussed.
    if (post && asksForTask(text) && !stripTaskPhrase(text)) {
      text = [...discussion].reverse().find((m) => m.id !== messageId && m.authorKind === "person")?.text ?? "";
      text = text.replace(/\s+/g, " ").trim().slice(0, 500);
    } else if (post && asksForTask(text)) {
      text = stripTaskPhrase(text);
    }
    // A message that is only pictures or files still says what to do.
    if (!text) {
      const c = this.o.room.attachments.counts(messageId);
      if (c.images + c.files > 0) text = c.files > 0 ? "See the attached files." : "See the attached images.";
    }
    if (!text) text = "See the discussion in the room.";
    // Tasks line up by creation time, so two made in the same millisecond must not tie (the line starts them in order).
    const newest = this.o.store
      .roomTaskRows(projectId)
      .reduce((m, r) => Math.max(m, (JSON.parse(r.data) as RoomTask).createdAt), 0);
    const at = Math.max(this.now(), newest + 1);
    const task = newTask({
      id: o.reopen?.id ?? `task:${randomUUID()}`,
      messageId,
      text,
      title: taskTitle(text),
      ...(o.proposed ? { proposed: true } : {}),
      ...(o.parentTaskId ? { parentTaskId: o.parentTaskId } : {}),
      discussion,
      createdAt: o.reopen?.createdAt ?? at,
      at,
    });
    if (!o.proposed) this.gate(task, o.origin ?? this.memberPosts.get(messageId));
    this.book.save(projectId, task);
    // A Member's Task without the start permission is routed (so the Owner sees where it would go) but does not start;
    // an @mention still names its Duck (reroute starts nothing while the approval is pending).
    if (o.direct) return this.actions.reroute(projectId, task, o.direct.duckId, o.direct.reason);
    this.route(projectId, task.id, !o.proposed, !o.proposed && !task.approval);
    return task;
  }

  // ---- the one-shot split (spec 30) ----

  /**
   * Plan-first cut `parent` into `parts`: each becomes a Task of its own (a child by `parentTaskId`, on the same Room
   * message, the same approval gate) that routes like any Task. The parent stays waiting as the parent: not routed, not
   * in the line, until a person undoes the split. Nothing keeps running.
   */
  private splitInto(projectId: string, parent: RoomTask, parts: SplitPart[]): void {
    const newest = this.o.store
      .roomTaskRows(projectId)
      .reduce((m, r) => Math.max(m, (JSON.parse(r.data) as RoomTask).createdAt), 0);
    const at = Math.max(this.now(), newest + 1);
    const children = parts.map((part, i) => {
      const child = newTask({
        id: `task:${randomUUID()}`,
        messageId: parent.messageId,
        text: part.text,
        title: taskTitle(part.text),
        parentTaskId: parent.id,
        discussion: [],
        createdAt: at + i,
        at: at + i,
      });
      if (part.paths.length > 0) child.splitPaths = part.paths;
      if (parent.approval) child.approval = { ...parent.approval };
      return child;
    });
    for (const child of children) this.book.save(projectId, child);
    delete parent.suggestion;
    delete parent.candidates;
    delete parent.routing;
    delete parent.place;
    delete parent.overlaps;
    delete parent.planMode;
    delete parent.inLine;
    parent.split = { children: children.map((c) => c.id), at: this.now() };
    this.book.save(projectId, parent);
    for (const child of children) this.route(projectId, child.id, true, !child.approval);
  }

  /**
   * Spec 30: when every sub-Task of a split Task has ended, the parent ends too (done if any sub-Task finished, dropped if
   * all were dropped). Not while a person is acting on the parent (their drop or undo decides it), not once undone.
   */
  private settleSplitParent(projectId: string, parentId: string): void {
    try {
      if (this.book.busy.has(parentId)) return;
      const parent = this.book.get(parentId)?.task;
      if (!parent || parent.state !== "waiting" || !isSplit(parent)) return;
      const kids = parent.split!.children.map((id) => this.book.get(id)?.task);
      if (kids.length === 0 || kids.some((k) => !k || (k.state !== "done" && k.state !== "dropped"))) return;
      apply(parent, { type: "split-ended", done: kids.filter((k) => k!.state === "done").length, total: kids.length });
      this.book.save(projectId, parent);
    } catch (error) {
      logger.warn("split parent settle failed", { error: String(error) });
    }
  }

  // ---- starting at once, with limits ----

  /** A Duck finished, a setting changed or a Task was dropped: whoever is waiting in line may start now. */
  startWaiting(projectId?: string): void {
    this.line.startWaiting(projectId);
  }

  // ---- routing (the decider) ----

  /** Resolves when `taskId`'s routing is decided (immediately when none is running). */
  routed(taskId: string): Promise<void> {
    return this.router.routed(taskId);
  }

  /** Runs the decider once for a Task that was just made and records its choice (room-task-routing.ts). */
  private route(projectId: string, taskId: string, useModel: boolean, start: boolean): void {
    this.router.route(projectId, taskId, useModel, start);
  }

  // ---- the discussion a Task carries (room-task-briefing.ts) ----

  private briefingDeps() {
    return { store: this.o.store, notebook: this.o.notebook, board: this.o.board, now: () => this.now() };
  }

  /**
   * The Room messages since the previous Task in this pond (a suggestion nobody took up does not count), no older than
   * 2 h before `post`, up to and including `post`. `selfId` is a Task being made again, never its own boundary.
   */
  discussionFor(projectId: string, post: RoomPostRow, selfId?: string): TaskDiscussionMessage[] {
    return discussionFor(this.briefingDeps(), projectId, post, selfId);
  }

  /** What a Duck is sent: the Task, then the discussion the person kept (never the message that made the Task). */
  promptOf(task: RoomTask): string {
    return promptOf(task);
  }

  /** What a Duck is sent when it takes a Task: the Task, its discussion, a hand-off note, the Notebook, how to work. */
  briefingOf(projectId: string, task: RoomTask, duck: DuckRow): string {
    return briefingOf(this.briefingDeps(), projectId, task, duck);
  }

  // ---- places ----

  /**
   * Where a task runs. A duck that already works in a stream whose recent turns match the task strongly continues
   * there; anything else goes to a new stream off the default branch (a plain-folder pond has no streams: absent).
   */
  choosePlace(
    projectId: string,
    text: string,
    duck: DuckRow | null,
    session: SessionRow | null,
  ): TaskPlace | undefined {
    return this.router.choosePlace(projectId, text, duck, session);
  }

  // ---- matching ----

  /** The pond's ducks that fit `text`, best first; empty when none fits well enough. */
  rank(projectId: string, text: string): Scored[] {
    const want = tokens(text);
    if (want.size === 0) return [];
    const marks = this.o.store.latestRoomMarks(projectId);
    const out: Scored[] = [];
    for (const c of this.o.room.duckCandidates(projectId, TASK_MATCH_WINDOW_MS)) {
      const hit = this.score(
        c.duck,
        c.session,
        c.state,
        c.at,
        want,
        c.session ? marks.get(c.session.id)?.working?.text : undefined,
      );
      if (hit && hit.score >= TASK_MIN_SCORE) out.push(hit);
    }
    return out.sort((a, b) => b.score - a.score || a.duck.id.localeCompare(b.duck.id));
  }

  /** How well one duck fits a task's words (name, role, chat title, notebook, last turns), with a phrase for why. */
  score(
    duck: DuckRow,
    session: SessionRow | null,
    state: RoomThread["state"],
    at: number,
    want: Set<string>,
    intent?: string,
  ): Scored | null {
    const title = tokens(`${session?.title ?? ""} ${duck.name ?? ""} ${duck.role ?? ""}`);
    const intentWords = tokens(intent ?? "");
    const notebook = tokens(duck.notebook);
    const turns = this.o.store
      .duckSessionIds(duck.id)
      .flatMap((id) => this.o.room.sessionTurns(id))
      .sort((a, b) => a.startedAt - b.startedAt)
      .slice(-4);
    let raw = 0;
    const matched: string[] = [];
    let bestTurn: { at: number; words: string[] } | null = null;
    const turnSets = turns.map((t) => ({ t, words: tokens(`${t.prompt} ${firstSentence(t.reply ?? "")}`) }));
    for (const w of want) {
      let weight = 0;
      if (title.has(w)) weight = 3;
      else if (intentWords.has(w)) weight = 2;
      else if (notebook.has(w) || turnSets.some((x) => x.words.has(w))) weight = 1.5;
      if (weight) {
        raw += weight;
        matched.push(w);
      }
    }
    if (raw === 0) return null;
    for (const x of turnSets) {
      const words = matched.filter((w) => x.words.has(w));
      if (words.length && (!bestTurn || words.length >= bestTurn.words.length)) {
        bestTurn = { at: x.t.endedAt ?? x.t.startedAt, words };
      }
    }
    const age = this.now() - at;
    const recency = age <= 3_600_000 ? 1 : age <= TASK_LISTED_MS ? 0.6 : age <= 3 * TASK_LISTED_MS ? 0.3 : 0;
    const phrase = (words: string[]): string => words.slice(0, 3).join(" ");
    let reason: string;
    let pitch: string;
    if (state === "working") {
      reason = `is working on ${phrase(matched)} now`;
      pitch = `am working on ${phrase(matched)} now`;
    } else if (bestTurn) {
      reason = pitch = `worked on ${phrase(bestTurn.words)} ${ago(this.now() - bestTurn.at)}`;
    } else if (notebook.size && matched.some((w) => notebook.has(w) && !title.has(w))) {
      reason = `has notes about ${phrase(matched)}`;
      pitch = `have notes about ${phrase(matched)}`;
    } else {
      reason = `its thread is about ${phrase(matched)}`;
      pitch = `have a thread about ${phrase(matched)}`;
    }
    return { duck, session, state, score: raw + (raw >= TASK_MIN_SCORE ? recency : 0), reason, pitch };
  }

  /** Suggested tasks of this pond, best fit for `session`'s duck first (the agent's `open_jobs`). */
  openFor(projectId: string, session: SessionRow): Array<{ task: RoomTask; why: string }> {
    const marks = this.o.store.latestRoomMarks(projectId);
    const me = this.o.room.duckCandidates(projectId, TASK_MATCH_WINDOW_MS).find((c) => c.session?.id === session.id);
    if (!me) return [];
    const out: Array<{ task: RoomTask; why: string; score: number }> = [];
    for (const task of this.select(projectId)) {
      if (!offerable(task, session.id)) continue;
      const hit = this.score(
        me.duck,
        me.session,
        me.state,
        me.at,
        tokens(task.text),
        marks.get(session.id)?.working?.text,
      );
      const named = task.suggestion?.duckId
        ? task.suggestion.duckId === me.duck.id
        : task.suggestion?.sessionId === session.id;
      if (!named && (!hit || hit.score < TASK_MIN_SCORE / 2)) continue;
      out.push({
        task,
        why: hit?.reason ?? task.suggestion?.reason ?? "",
        score: (hit?.score ?? 0) + (named ? 10 : 0),
      });
    }
    return out.sort((a, b) => b.score - a.score).map(({ task, why }) => ({ task, why }));
  }

  // ---- claims (agents) ----

  claim(session: SessionRow, projectId: string, taskId: string, eta?: string): RoomTask {
    const found = this.get(taskId);
    if (!found || found.projectId !== projectId) throw new TaskError("No such job in this pond.", 404);
    const task = found.task;
    const refused = refusal(task, "claim", { sessionId: session.id });
    if (refused) throw refused;
    const hour = this.now() - 3_600_000;
    const recent = (this.claims.get(session.id) ?? []).filter((t) => t > hour);
    this.claims.set(session.id, recent);
    if (recent.length >= TASK_CLAIMS_PER_HOUR)
      throw new TaskError("This chat has asked for enough jobs this hour.", 429);
    recent.push(this.now());
    const cleanEta = eta?.replace(/\s+/g, " ").trim().slice(0, 60);
    const duck = this.o.store.duckBySession(session.id);
    apply(task, {
      type: "claim",
      claim: {
        sessionId: session.id,
        ...(duck ? { duckId: duck.id } : {}),
        title: session.title ?? "Untitled",
        ...(cleanEta ? { eta: cleanEta } : {}),
        at: this.now(),
        status: "asking",
      },
    });
    return this.book.save(projectId, task);
  }

  // ---- the person's actions (room-task-act.ts) ----

  /** `actor` is who is asking: this Mac's Owner unless a Member's ask is being applied (room-sync). */
  act(projectId: string, taskId: string, body: Record<string, unknown>, actor?: TaskActor): Promise<RoomTask> {
    return this.actions.act(projectId, taskId, body, actor ?? this.ownerActor());
  }

  // ---- following the handed turn (room-task-turns.ts) ----

  /**
   * A person pressed Stop on this chat (08.5): every working Task it holds is marked stopped by them, so the turn
   * ending as a stop leaves it held instead of blocked. Other ways a turn is stopped (a steer, an archive) pass no name.
   */
  noteStopped(sessionId: string, by: string): void {
    this.turns.noteStopped(sessionId, by);
  }

  /** Binds a working Task to the turn its text started, and follows that turn to its end. Saves only on change. */
  reconcileTask(projectId: string, task: RoomTask): RoomTask {
    return this.turns.reconcileTask(projectId, task);
  }

  /** The Task this chat is working now (the one it took from the Room), with its pond; null when it has none. */
  workingTaskOf(sessionId: string): { projectId: string; task: RoomTask } | null {
    const [hit] = this.turns.activeFor(sessionId);
    return hit ? { projectId: hit[0], task: hit[1] } : null;
  }

  /**
   * Spec 29: a Milestone of the Duck working this Task (a plan step done, a pull request merged, a release) goes on the
   * Task's card as one more line in `milestones` (newest last, the latest 20). False when the chat holds no working Task.
   */
  addMilestone(sessionId: string, line: string): boolean {
    const hit = this.workingTaskOf(sessionId);
    if (!hit) return false;
    if (!line.trim()) return true;
    hit.task.milestones = [...(hit.task.milestones ?? []), line].slice(-20);
    this.book.save(hit.projectId, hit.task);
    return true;
  }

  /** Spec 30: the working Task of this chat warns of the Ducks it overlaps (its Duck declared a scope). False when none is held. */
  setOverlaps(sessionId: string, overlaps: BoardOverlap[]): boolean {
    const hit = this.workingTaskOf(sessionId);
    if (!hit) return false;
    if (overlaps.length > 0) hit.task.overlaps = overlaps;
    else delete hit.task.overlaps;
    this.book.save(hit.projectId, hit.task);
    return true;
  }

  /** Spec 29: the plan step still open on the working Task (its "Next: ..." line), or null when none is. False when no Task is held. */
  setNextStep(sessionId: string, line: string | null): boolean {
    const hit = this.workingTaskOf(sessionId);
    if (!hit) return false;
    if ((hit.task.nextStep ?? null) === line) return true;
    if (line) hit.task.nextStep = line;
    else delete hit.task.nextStep;
    this.book.save(hit.projectId, hit.task);
    return true;
  }
}
