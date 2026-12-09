import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { defaultTitleCall, type TitleModelCall } from "./auto-title.js";
import { Decider, haikuDecider } from "./decider.js";
import { duckMentionTokens, mentionedToken, type HostEvents, type RoomThread } from "./room.js";
import { routeByRules, type Route } from "./conversation.js";
import { TaskActions } from "./room-task-act.js";
import { TaskBook } from "./room-task-book.js";
import { isSplit, newTask, offerable, refusal } from "./work-state/moves.js";
import { createWorkShell, type WorkShell } from "./work-state/shell.js";
import { productionSink } from "./work-state/sink.js";
import { wireStateOf } from "./work-state/views.js";
import { taskActionsOf } from "./task-actions.js";
import { TaskWrites } from "./room-task-writes.js";
import { briefingOf, discussionFor, promptOf } from "./room-task-briefing.js";
import {
  ago,
  asksForTask,
  looksImperative,
  stripMention,
  stripTaskPhrase,
  taskTitle,
  tokens,
  wordCount,
  type Scored,
} from "./room-task-text.js";
import {
  carriedAuthors,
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
import { WorkCards } from "./work-cards.js";
import type { WorkCard } from "./room-work-card.js";
import { TaskRouter } from "./room-task-routing.js";
import { TaskSuggester, type StandingSuggestion, type Suggestion, type SuggesterMessage } from "./task-suggester.js";
import { splitterOver, type SplitPart, type TaskSplitPort } from "./task-split.js";
import { taskDocuments } from "./room-task-documents.js";
import type { TaskFolders } from "./room-task-folder.js";
import { firstSentence } from "./room-turns.js";
import { OWNER_ID, TaskDecisions, type TaskActor } from "./room-task-decide.js";
import { taskMilestoneCard } from "./room-milestones.js";
import type { ShelfItem } from "./room-shelf.js";
import type { HostEvent } from "./host.js";
import { pondOf } from "./pond-of.js";
import type { BoardOverlap } from "./pond-board.js";
import type { DuckRow, RoomPostRow } from "./store.js";
import type { SessionRow } from "./types.js";
import { readRefusals, type RoomRefusal, type TaskDocumentRef } from "../shared/room-documents.js";
import { suggestionCardOf } from "./task-suggestion-card.js";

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
  looksImperative,
  stripMention,
  stripTaskPhrase,
  taskTitle,
  tokens,
  wordCount,
} from "./room-task-text.js";

/** Card events for a Task's ambient progress go out at most this often per chat. */
const AMBIENT_MS = 1000;

/** Emits `task` `{ projectId, task }` for every create or change. */
export class RoomTasks extends EventEmitter {
  private readonly now: () => number;
  private readonly claims = new Map<string, number[]>();
  /** The Tasks, and the work in flight, shared with every helper below. */
  private readonly book: TaskBook;

  /** The Task rows' store: WorkUnits' legacy writes go through it and its ledger follows it. */
  get taskBook(): TaskBook {
    return this.book;
  }
  /** The WorkState shell (the composition attaches the host's ports to it and runs its back-fill and restart replay). */
  get workShell(): WorkShell {
    return this.shell;
  }
  /** 19.16: the Task folders (flag `taskFolder`); the agent tools read it from here. */
  readonly folders: TaskFolders | undefined;
  private readonly decider: Decider;
  /** Spec 30: the one-shot split's model (absent: a Task is never split). */
  private readonly splitter: TaskSplitPort | null;
  private call: TitleModelCall | null;
  private readonly actions: TaskActions;
  /** Room v3: what a person decides on a work card. */
  private readonly decisions: TaskDecisions;
  private readonly line: TaskLine;
  /** WorkState and its shell: the only writer of a Task (this class sends it facts). */
  private readonly shell: WorkShell;
  private readonly writes: TaskWrites;
  private readonly router: TaskRouter;
  /** Judges the Room conversation and keeps one live Suggestion (a proposed Task) per Pond (`task-suggester.ts`). */
  private readonly suggester: TaskSuggester;
  /** Members' posts being applied right now (post id to who): a Task made from one waits for approval unless they may start. */
  private readonly memberPosts = new Map<string, TaskOrigin>();
  /** Every work card, the shelf, the sidebar caption and the live window of Tasks come from here (`work-cards.ts`). */
  private readonly cards: WorkCards;
  /** The card version last sent on the `task` event, so an unchanged card is never sent again. */
  private readonly sentVersions = new Map<string, number>();
  /** Ambient progress throttle per chat: when its last card event went out, and the trailing one waiting. */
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
    this.cards = new WorkCards({
      store: o.store,
      room: o.room,
      now: this.now,
      ...(o.work ? { work: o.work } : {}),
      ...(o.pullRequest ? { pullRequest: (sessionId) => o.pullRequest!(sessionId) } : {}),
      ...(o.isPrivate ? { isPrivate: o.isPrivate } : {}),
      originOf: (taskId) => this.shell?.work.task(taskId)?.origin,
      ...(o.taskChanges ? { taskChanges: o.taskChanges } : {}),
      ...(o.countsPath ? { countsPath: o.countsPath } : {}),
      ...(o.thumbsDir ? { thumbsDir: o.thumbsDir } : {}),
      ...(o.runTool ? { runTool: o.runTool } : {}),
      onCounts: (taskId) => {
        // Counts arrived behind the card: send it again, the same way a Task write does.
        const row = o.store.roomTaskRow(taskId);
        if (row) this.emitTask(row.projectId, JSON.parse(row.data) as RoomTask);
      },
    });
    this.book = new TaskBook(o, this.now, (projectId, task) => {
      this.emitTask(projectId, task);
      if (task.parentTaskId && (task.state === "done" || task.state === "dropped")) {
        this.settleSplitParent(projectId, task.parentTaskId);
      }
    });
    o.room.settledCaption = (sessionId) => this.settledCaption(sessionId);
    this.shell = createWorkShell({
      store: o.store,
      book: this.book,
      sink: productionSink({
        taskOf: (id) => this.book.get(id),
        startWaiting: (projectId) => this.line.startWaiting(projectId),
        startSoon: (projectId) => this.line.startSoon(projectId),
        tell: (sessionId, text, taskId) => o.send(sessionId, text, { origin: { kind: "task", taskId } }),
        ...(o.interrupt ? { interrupt: o.interrupt } : {}),
        react: (messageId, who, emoji) => o.room.react(messageId, who, emoji),
        ...(o.onTaskDone ? { titleDone: o.onTaskDone } : {}),
        wake: (sessionId, reason) => o.room.presence.wake(sessionId, reason),
        writers: () => o.finishWriters,
        ...(o.finishTimeoutMs ? { timeoutMs: o.finishTimeoutMs } : {}),
        apply: (fact) => this.shell.apply(fact),
        now: this.now,
        track: (job) => {
          const run = job.finally(() => this.book.inflight.delete(run));
          this.book.inflight.add(run);
        },
      }),
      taskOf: (sessionId) => this.workingTaskOf(sessionId)?.task.id,
      ...(o.isPrivate ? { isPrivate: (pond: string, sessionId: string) => o.isPrivate!(sessionId, pond) } : {}),
      now: this.now,
    });
    this.writes = new TaskWrites(this.shell.work, this.book);
    this.line = new TaskLine(o, this.book, (projectId, taskId, body) => this.act(projectId, taskId, body));
    this.router = new TaskRouter(
      o,
      this.decider,
      this.book,
      this.line,
      this.writes,
      (projectId, parent, parts) => this.splitInto(projectId, parent, parts),
      this.splitter,
    );
    this.decisions = new TaskDecisions(o, this.book, this.writes, (task) => this.cards.decisionFacts(task));
    this.actions = new TaskActions({
      decisions: this.decisions,
      o,
      decider: this.decider,
      book: this.book,
      line: this.line,
      router: this.router,
      writes: this.writes,
    });
    this.suggester = new TaskSuggester({
      enabled: () => (this.o.enabled ?? (() => flag("roomJobs")))(),
      now: this.now,
      schedule: (fn, ms) => {
        const timer = setTimeout(fn, ms);
        timer.unref();
        return () => clearTimeout(timer);
      },
      ask: (input) => (this.call ??= defaultTitleCall())(input),
      conversation: (pondId) => this.conversationOf(pondId),
      standing: (pondId) => this.standingIn(pondId),
      attachmentNote: (messageId) => this.attachmentNote(messageId),
      pick: (pondId, text) => this.router.pickFor(pondId, text),
      propose: (pondId, anchorId, suggestion) => this.proposeSuggestion(pondId, anchorId, suggestion),
      revise: (taskId, suggestion) => this.reviseSuggestion(taskId, suggestion),
      ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
    });
  }

  // ---- reading ----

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
    this.cards.taskWritten();
    const item = this.item(task);
    if (task.state === "done" || task.state === "dropped") this.pruneSettled(task);
    else if (item.card) this.sentVersions.set(task.id, item.card.version);
    this.emit("task", { projectId, task: item });
    // A sub-Task's change is a change of its parent's one card.
    if (this.cards.isSubTask(task)) this.emitParentCard(projectId, task.parentTaskId!);
  }

  /** A settled or dropped Task takes no more ambient progress: its throttle and last-sent version go (a dropped card's version too). */
  private pruneSettled(task: RoomTask): void {
    this.sentVersions.delete(task.id);
    if (task.state === "dropped") this.cards.taskDropped(task.id);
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
    for (const id of this.cards.chatEnded(sessionId)) this.sentVersions.delete(id);
  }

  /**
   * The Tasks `RoomView` reads (its only production caller): open ones (waiting, working, blocked) plus those updated in the last 24 h,
   * and every settled card (an outside turn's, a migrated Duck update) that began inside `window` (ms), the newest
   * `SETTLED_CARDS_MAX` of them. Oldest first (newest last). Without a window only the live slice: production code reads
   * through `RoomView`, which always passes one; the Task-state tests read the live slice.
   */
  list(projectId: string, window?: { from: number; to: number }): RoomTaskItem[] {
    return this.cards.window(projectId, window).map((j) => this.item(j));
  }

  /** A Task's work card as the Room draws it (`WorkCards.project`), or undefined: no such Task, or it has no card. */
  cardOf(taskId: string): WorkCard | undefined {
    const task = this.book.get(taskId)?.task;
    if (!task) return undefined;
    const card = this.cards.project(task);
    return card ? { ...card, actions: taskActionsOf(task, this.wireState(task), card.moment) } : undefined;
  }

  /** `RoomTask.state` as the wire carries it (WorkState's word when it holds the Task). */
  private wireState(task: RoomTask): RoomTask["state"] {
    const view = this.shell.work.task(task.id);
    return view ? wireStateOf(view.status) : task.state;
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
    const suggestionCard = suggestionCardOf(task);
    if (suggestionCard) Object.assign(thread, { suggestionCard });
    // Spec 30: a split parent has one card made of its sub-Tasks; a sub-Task has none of its own (`project` knows).
    const projected = this.cards.project(task);
    // `state` on the wire is WorkState's status in the old words; the row keeps the move's own word.
    const state = this.wireState(task);
    // The one list of buttons (ADR 0016): the Task item and its card carry the same `actions`.
    const actions = taskActionsOf(task, state, projected?.moment);
    const card = projected ? { ...projected, actions } : undefined;
    const work = this.o.work?.()?.task(task.id);
    if (!to) return { ...task, state, ...thread, actions, ...(card ? { card } : {}), ...(work ? { work } : {}) };
    const documents = this.documentsOf(task);
    const files = flag("taskFolder") ? (this.folders?.list(task.id) ?? []) : [];
    const name = (
      to.duckId ? this.o.store.duckRow(to.duckId)?.name : this.o.store.duckBySession(to.sessionId)?.name
    )?.trim();
    const bare = to.turnId?.startsWith(`${to.sessionId}:`) ? to.turnId.slice(to.sessionId.length + 1) : to.turnId;
    return {
      ...task,
      state,
      ...thread,
      actions,
      ...(card ? { card } : {}),
      ...(work ? { work } : {}),
      ...(documents.length > 0 ? { documents } : {}),
      ...(files.length > 0 ? { files } : {}),
      ...(task.state === "done" && !task.summary && task.result ? { summary: task.result } : {}),
      owner: { ...(to.duckId ? { duckId: to.duckId } : {}), name: name || to.title, sessionId: to.sessionId },
      open: { sessionId: to.sessionId, ...(bare ? { turnId: bare } : {}) },
    };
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

  /** Room v3: what the Pond's Ducks made, newest first, each linked to its card (`room-shelf.ts`). */
  shelf(projectId: string): ShelfItem[] {
    return this.cards.shelf(projectId);
  }

  /** The fold line ("PR #214 merged") of the chat's newest Task when that Task is settled, for its sidebar caption. */
  settledCaption(sessionId: string): string | undefined {
    return this.cards.caption(sessionId);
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
      for (const t of this.cards.tasks(pond.id)) {
        if (t.state !== "working" || t.handedTo?.sessionId !== sessionId) continue;
        // A sub-Task has no card: its progress re-emits its parent's card, coalesced once per parent.
        if (this.cards.isSubTask(t)) {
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

  /**
   * Records that a Member's decision on this Task's card was refused (persisted with the Task, last 20, one per `key`: a
   * second refusal under the same key replaces the first). Saving tells `task` subscribers, so the Owner publishes it at once.
   * False when no such Task exists.
   */
  recordRefusal(taskId: string, refusal: RoomRefusal): boolean {
    const found = this.book.get(taskId);
    if (!found) return false;
    found.task.refusals = readRefusals([...(found.task.refusals ?? []).filter((r) => r.key !== refusal.key), refusal]);
    this.writes.spec(found.task);
    return true;
  }

  // ---- making tasks ----

  /** Watches the room: a person's plain message feeds the Task suggester. Returns the detach. */
  attach(host: HostEvents): () => void {
    const onPost = (p: RoomPostRow): void => {
      // 19.2: a reply in a Task's thread changes its card (count, newest reply).
      if (p.threadOf && flag("roomPostThreads")) {
        const card = this.o.store.roomTaskRowByMessage(p.threadOf);
        if (card) this.emit("task", { projectId: card.projectId, task: this.item(JSON.parse(card.data) as RoomTask) });
      }
      if (p.authorKind !== "person" || p.kind !== "message" || p.level !== "room") return;
      // The Conversation's table says what the post is for; a mention or a thread comment is delivered by the Room,
      // so the suggester never second-guesses it as a Task. "make it a task" is rules, not a model: it works with the suggester off.
      const route = this.routeOf(p);
      if (route?.why === "thread") return;
      if (route?.why === "mention") {
        if (!this.fromMention(p, route.to) && asksForTask(p.text)) this.fromPhrase(p);
      } else if (route?.to === "decider") this.fromPhrase(p);
      else if (!route) this.suggester.onPost({ id: p.id, projectId: p.projectId, text: p.text });
    };
    const onEvent = (e: HostEvent): void => {
      try {
        if (e.type === "archived" && e.archived) this.pruneChat(e.sessionId);
        if (e.type === "timeline" && (e.event.type === "step.added" || e.event.type === "step.updated")) {
          this.onStep(e.sessionId);
        }
        // What a turn does to a Task is WorkState's (its ports read the same events); here only the Room's thread view.
        if (e.type === "timeline" && e.event.type === "turn.started") {
          const threadId = (e.event as { fromRoom?: { threadId?: string } }).fromRoom?.threadId;
          if (threadId) this.o.room.enterThread(e.sessionId, threadId);
        }
        if (e.type === "timeline" && e.event.type === "turn.ended") this.o.room.endThread(e.sessionId);
      } catch (error) {
        logger.warn("room job watcher failed", { error: String(error) });
      }
    };
    this.o.room.on("post", onPost);
    host.on("event", onEvent);
    return () => {
      this.o.room.off("post", onPost);
      host.off("event", onEvent);
      this.suggester.stop();
    };
  }

  /** Resolves when the background work so far is done: the suggester's checks, then routing (tests). */
  async idle(): Promise<void> {
    await this.suggester.idle();
    await Promise.all([...this.book.inflight]);
  }

  /** "(+2 images, 1 file)": the suggester hears that something was attached, never what it is. */
  private attachmentNote(postId: string): string {
    const { images, files } = this.o.room.attachments.counts(postId);
    const parts = [
      images ? `${images} image${images === 1 ? "" : "s"}` : "",
      files ? `${files} file${files === 1 ? "" : "s"}` : "",
    ].filter(Boolean);
    return parts.length ? `\n(+${parts.join(", ")})` : "";
  }

  // ---- the suggester's ports ----

  /** The Pond's conversation now: the discussion up to its newest plain person message (since the previous Task). */
  private conversationOf(pondId: string): SuggesterMessage[] {
    const newest = [...this.o.store.roomPosts(pondId, { limit: 40 })]
      .reverse()
      .find((p) => p.authorKind === "person" && p.kind === "message" && p.level === "room" && !p.threadOf);
    if (!newest) return [];
    return this.discussionFor(pondId, newest).map((m) => ({
      id: m.id,
      author: m.author,
      authorKind: m.authorKind,
      ...(m.byOwner ? { byOwner: true as const } : {}),
      text: m.text,
      at: m.at,
    }));
  }

  /**
   * The Pond's suggestions inside the conversation. One whose anchor fell out because a real Task cut the discussion
   * after it is withdrawn here (the drop move), so it never stands.
   */
  private standingIn(pondId: string): StandingSuggestion[] {
    const inside = new Set(this.conversationOf(pondId).map((m) => m.id));
    const rows = this.o.store.roomTaskRows(pondId).map((r) => JSON.parse(r.data) as RoomTask);
    const out: StandingSuggestion[] = [];
    let cutAt = 0;
    for (const t of rows) {
      if (t.proposed || t.state === "dropped") continue;
      cutAt = Math.max(cutAt, this.o.store.roomPostById(t.messageId)?.seq ?? 0);
    }
    for (const t of rows) {
      if (!t.proposed || t.parentTaskId) continue;
      if (!inside.has(t.messageId)) {
        const seq = this.o.store.roomPostById(t.messageId)?.seq ?? 0;
        if (t.state !== "dropped" && seq < cutAt) {
          try {
            this.writes.move(t, { type: "drop" });
          } catch (error) {
            logger.warn("withdrawing a cut suggestion failed", { error: String(error) });
          }
        }
        continue;
      }
      out.push({
        id: t.id,
        anchorId: t.messageId,
        status: t.state === "dropped" ? "dropped" : "open",
        ...(t.state === "dropped" ? { droppedAt: t.updatedAt } : {}),
        suggestion: {
          version: t.suggestionVersion ?? 1,
          title: t.title,
          text: t.text,
          carried: t.discussion.map((m) => m.id),
          carries: t.carries ?? { count: t.discussion.length, from: carriedAuthors(t.discussion) },
        },
      });
    }
    return out;
  }

  /** The suggester's first Suggestion for a conversation: a proposed Task on the last carried message. */
  private proposeSuggestion(pondId: string, anchorId: string, s: Suggestion): string {
    let anchor = anchorId;
    const taken = this.o.store.roomTaskRowByMessage(anchor);
    if (taken) {
      // A Task already hangs on that message (a dropped suggestion's anchor): the card goes on the newest free one.
      const free = [...this.conversationOf(pondId)].reverse().find((m) => !this.o.store.roomTaskRowByMessage(m.id));
      if (!free) return taken.id;
      anchor = free.id;
    }
    const task = this.create(pondId, anchor, s.text, { proposed: true });
    this.applySuggestion(pondId, task, s);
    return task.id;
  }

  /** The conversation moved: the same proposed Task is edited in place, then routed again so "Goes to" follows its text. */
  private reviseSuggestion(taskId: string, s: Suggestion): void {
    const found = this.book.get(taskId);
    const pondId = this.o.store.roomTaskRow(taskId)?.projectId;
    if (!found || !pondId || !found.task.proposed || found.task.state !== "waiting") return;
    this.applySuggestion(pondId, found.task, s);
    this.route(pondId, taskId, false, false);
  }

  /** The suggester's fields on the proposed Task, as one spec write. */
  private applySuggestion(pondId: string, task: RoomTask, s: Suggestion): void {
    const byId = new Map(this.conversationOf(pondId).map((m) => [m.id, m]));
    const carried = s.carried
      .map((id) => byId.get(id))
      .filter((m): m is SuggesterMessage => !!m)
      .map((m) => ({
        id: m.id,
        author: m.author,
        authorKind: m.authorKind,
        ...(m.byOwner ? { byOwner: true as const } : {}),
        text: m.text,
        at: m.at,
      }));
    task.text = s.text;
    task.title = s.title;
    if (carried.length > 0) task.discussion = carried;
    task.suggestionVersion = s.version;
    task.carries = s.carries;
    this.writes.spec(task);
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
    return this.activeFor(sessionId)[0]?.[1] ?? null;
  }

  /** The working Tasks `sessionId`'s chat holds, with their Pond (read from the rows WorkState writes). */
  private activeFor(sessionId: string): Array<[string, RoomTask]> {
    const out: Array<[string, RoomTask]> = [];
    for (const p of this.o.store.listProjects()) {
      for (const r of this.o.store.roomTaskRows(p.id)) {
        const j = JSON.parse(r.data) as RoomTask;
        if (j.state === "working" && j.handedTo?.sessionId === sessionId) out.push([p.id, j]);
      }
    }
    return out;
  }

  /** The person said "make it a task": a Task from the discussion, never throwing into the post. */
  private fromPhrase(post: RoomPostRow): void {
    try {
      // The bare phrase ("make that a task") takes up the suggestion the check made for the discussion, not a second Task.
      const sug = stripTaskPhrase(post.text) ? undefined : this.openSuggestionIn(post);
      if (sug) this.fromMessage(post.projectId, sug.messageId, undefined, this.memberPosts.get(post.id));
      else this.fromMessage(post.projectId, post.id);
    } catch (error) {
      logger.warn("make it a task failed", { error: String(error) });
    }
  }

  /** The newest open suggestion (proposed, not dropped) whose message is in `post`'s discussion window. */
  private openSuggestionIn(post: RoomPostRow): RoomTask | undefined {
    for (const m of [...this.discussionFor(post.projectId, post)].reverse()) {
      if (m.id === post.id) continue;
      const row = this.o.store.roomTaskRowByMessage(m.id);
      const t = row ? (JSON.parse(row.data) as RoomTask) : undefined;
      if (t?.proposed && t.state !== "dropped") return t;
    }
    return undefined;
  }

  /** A real Task now covers its discussion: every open suggestion for a message in it is dropped, through the move path. */
  private coverSuggestions(task: RoomTask): void {
    for (const m of task.discussion) {
      const row = this.o.store.roomTaskRowByMessage(m.id);
      const sug = row ? (JSON.parse(row.data) as RoomTask) : undefined;
      if (!sug || sug.id === task.id || !sug.proposed || sug.state === "dropped") continue;
      sug.coveredBy = { taskId: task.id, title: task.title };
      this.writes.spec(sug);
      this.writes.move(sug, { type: "drop" });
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
        if (typeof parentTaskId === "string") task.parentTaskId = parentTaskId;
        this.gate(task, origin);
        this.writes.spec(task);
        this.writes.move(task, { type: "take-up" });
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
    this.writes.made(projectId, task);
    if (!o.proposed) this.coverSuggestions(task);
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
    for (const child of children) this.writes.made(projectId, child);
    delete parent.suggestion;
    delete parent.candidates;
    delete parent.routing;
    delete parent.place;
    delete parent.overlaps;
    delete parent.planMode;
    delete parent.inLine;
    parent.split = { children: children.map((c) => c.id), at: this.now() };
    this.writes.spec(parent);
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
      this.writes.move(parent, {
        type: "split-ended",
        done: kids.filter((k) => k!.state === "done").length,
        total: kids.length,
      });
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
    for (const task of this.cards.window(projectId)) {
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
    this.writes.move(task, {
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
    return task;
  }

  // ---- the person's actions (room-task-act.ts) ----

  /** `actor` is who is asking: this Mac's Owner unless a Member's ask is being applied (room-sync). */
  act(projectId: string, taskId: string, body: Record<string, unknown>, actor?: TaskActor): Promise<RoomTask> {
    return this.actions.act(projectId, taskId, body, actor ?? this.ownerActor());
  }

  // ---- following the handed turn (WorkState: the ports read the timeline; nothing here binds or settles a turn) ----

  /**
   * A person pressed Stop on this chat (08.5): every working Task it holds is marked stopped by them, so the turn
   * ending as a stop leaves it held instead of blocked. Other ways a turn is stopped (a steer, an archive) pass no name.
   */
  noteStopped(sessionId: string, by: string): void {
    for (const [, task] of this.activeFor(sessionId)) {
      this.writes.move(task, { type: "stop", by, at: this.book.now() });
    }
  }

  /** The Task this chat is working now (the one it took from the Room), with its pond; null when it has none. */
  workingTaskOf(sessionId: string): { projectId: string; task: RoomTask } | null {
    const [hit] = this.activeFor(sessionId);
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
    this.writes.spec(hit.task);
    return true;
  }

  /** Spec 30: the working Task of this chat warns of the Ducks it overlaps (its Duck declared a scope). False when none is held. */
  setOverlaps(sessionId: string, overlaps: BoardOverlap[]): boolean {
    const hit = this.workingTaskOf(sessionId);
    if (!hit) return false;
    if (overlaps.length > 0) hit.task.overlaps = overlaps;
    else delete hit.task.overlaps;
    this.writes.spec(hit.task);
    return true;
  }

  /** Spec 29: the plan step still open on the working Task (its "Next: ..." line), or null when none is. False when no Task is held. */
  setNextStep(sessionId: string, line: string | null): boolean {
    const hit = this.workingTaskOf(sessionId);
    if (!hit) return false;
    if ((hit.task.nextStep ?? null) === line) return true;
    if (line) hit.task.nextStep = line;
    else delete hit.task.nextStep;
    this.writes.spec(hit.task);
    return true;
  }
}
