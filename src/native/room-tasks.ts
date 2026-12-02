import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { defaultTitleCall, TITLE_TIMEOUT_MS, type TitleModelCall } from "./auto-title.js";
import { Decider, haikuDecider, type DeciderDuck, type ScoredDuck } from "./decider.js";
import { duckMentionTokens, mentionedToken, type HostEvents, type RoomThread } from "./room.js";
import { routeByRules, type Route } from "./conversation.js";
import { DEFAULT_MAX_WORKING_DUCKS } from "./project-settings.js";
import { stripAttachmentLines } from "./room-attachments.js";
import { TaskActions } from "./room-task-act.js";
import { briefingOf, discussionFor, promptOf } from "./room-task-briefing.js";
import {
  ago,
  asksForTask,
  looksImperative,
  parseJobCheck,
  pitchOf,
  ref,
  stripMention,
  stripTaskPhrase,
  taskTitle,
  tokens,
  wordCount,
  JOB_CHECK_SYSTEM,
  type Scored,
} from "./room-task-text.js";
import {
  JOB_CHECK_PER_HOUR,
  JOB_CLAIMS_PER_HOUR,
  JOB_CONTINUE_SCORE,
  JOB_LISTED_MS,
  JOB_MATCH_WINDOW_MS,
  JOB_MIN_SCORE,
  MIN_WORDS,
  TaskError,
  type RoomTask,
  type RoomTaskItem,
  type RoomTasksOptions,
  type StartRules,
  type TaskDiscussionMessage,
  type TaskOrigin,
  type TaskPlace,
  type TaskThreadRef,
} from "./room-task-types.js";
import { TaskTurns } from "./room-task-turns.js";
import { firstSentence } from "./room-turns.js";
import type { HostEvent } from "./host.js";
import type { DuckRow, RoomPostRow } from "./store.js";
import type { SessionRow } from "./types.js";

/**
 * Room Tasks: a person's message that asks for work becomes a Task Squeak routes to a Duck. Squeak never chats (its
 * only words are action and status lines) and never takes or starts anything without the person's Go / Allow.
 * Matching is rules first (word overlap with the pond's recent threads); the only model call is the yes/no check.
 */

// The shapes, limits and pure helpers moved out (05.5); every name that was exported here still is.
export type { TaskState } from "../shared/room-documents.js";
export {
  JOB_CHECK_PER_HOUR,
  JOB_CLAIMS_PER_HOUR,
  JOB_CONTINUE_SCORE,
  JOB_LISTED_MS,
  JOB_MATCH_WINDOW_MS,
  JOB_MIN_SCORE,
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
  type TaskThreadRef,
} from "./room-task-types.js";
export {
  ago,
  asksForTask,
  JOB_CHECK_SYSTEM,
  looksImperative,
  parseJobCheck,
  stripMention,
  stripTaskPhrase,
  taskTitle,
  tokens,
  wordCount,
} from "./room-task-text.js";

/** Why a start can work a moment later: the Task or its Duck was momentarily taken. */
const isTransientStart = (error: unknown): boolean =>
  error instanceof TaskError && /being handed over|busy in another stream/.test(error.message);

const DEFAULT_RETRY_DELAYS_MS = [2_000, 5_000, 15_000];

/** Emits `job` `{ projectId, job }` for every create or change. */
export class RoomTasks extends EventEmitter {
  private readonly now: () => number;
  private readonly checks = new Map<string, number[]>();
  private readonly claims = new Map<string, number[]>();
  private readonly busy = new Set<string>();
  private readonly inflight = new Set<Promise<void>>();
  private readonly lining = new Set<string>();
  private readonly lineAgain = new Set<string>();
  /** Start retries so far per Task, and the Tasks with a retry already scheduled. */
  private readonly retries = new Map<string, number>();
  private readonly retryPending = new Set<string>();
  /** Tasks whose routing is still being decided; an action on one waits for it. */
  private readonly routings = new Map<string, Promise<void>>();
  private readonly decider: Decider;
  private call: TitleModelCall | null;
  private readonly actions: TaskActions;
  private readonly turns: TaskTurns;
  /** Members' posts being applied right now (post id to who): a Task made from one waits for approval unless they may start. */
  private readonly memberPosts = new Map<string, TaskOrigin>();

  constructor(private readonly o: RoomTasksOptions) {
    super();
    this.setMaxListeners(0);
    this.now = o.now ?? Date.now;
    this.call = o.call ?? null;
    const dm = o.deciderModel;
    this.decider =
      o.decider ??
      new Decider({
        model: dm === "haiku" ? haikuDecider(() => (this.call ??= defaultTitleCall())) : (dm ?? null),
        onModelError: (error) => logger.warn("decider model failed", { error: String(error) }),
      });
    this.turns = new TaskTurns({
      o,
      inflight: this.inflight,
      now: () => this.now(),
      get: (id) => this.get(id),
      save: (projectId, job) => this.save(projectId, job),
    });
    this.actions = new TaskActions({
      o,
      decider: this.decider,
      busy: this.busy,
      routings: this.routings,
      now: () => this.now(),
      get: (id) => this.get(id),
      save: (projectId, job) => this.save(projectId, job),
      routed: (taskId) => this.routed(taskId),
      rules: (projectId) => this.rules(projectId),
      hasDestination: (task) => this.hasDestination(task),
      startSoon: (projectId) => this.startSoon(projectId),
      startWaiting: (projectId) => this.startWaiting(projectId),
      choosePlace: (projectId, text, duck, session) => this.choosePlace(projectId, text, duck, session),
      briefingOf: (projectId, task, duck) => this.briefingOf(projectId, task, duck),
      pickedUp: (job) => this.pickedUp(job),
      reconcileJob: (projectId, job) => this.reconcileJob(projectId, job),
    });
  }

  // ---- reading ----

  /** Open Tasks (waiting, working, blocked) plus those updated in the last 24 h, oldest first (newest last). */
  list(projectId: string): RoomTaskItem[] {
    const cutoff = this.now() - JOB_LISTED_MS;
    return this.o.store
      .roomJobRows(projectId)
      .map((r) => JSON.parse(r.data) as RoomTask)
      .filter((j) => j.state === "waiting" || j.state === "working" || j.state === "blocked" || j.updatedAt >= cutoff)
      .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))
      .slice(-50)
      .map((j) => this.item(j.state === "working" ? this.reconcileJob(projectId, j) : j));
  }

  /** The feed item of a Task: the Task, its owner Duck by its current name, where to open it, and on done its summary. */
  item(job: RoomTask): RoomTaskItem {
    const to = job.handedTo;
    const thread = this.threadFields(job);
    if (!to) return { ...job, ...thread };
    const name = (
      to.duckId ? this.o.store.duckRow(to.duckId)?.name : this.o.store.duckBySession(to.sessionId)?.name
    )?.trim();
    const bare = to.turnId?.startsWith(`${to.sessionId}:`) ? to.turnId.slice(to.sessionId.length + 1) : to.turnId;
    return {
      ...job,
      ...thread,
      ...(job.state === "done" && !job.summary && job.result ? { summary: job.result } : {}),
      owner: { ...(to.duckId ? { duckId: to.duckId } : {}), name: name || to.title, sessionId: to.sessionId },
      open: { sessionId: to.sessionId, ...(bare ? { turnId: bare } : {}) },
    };
  }

  /** 19.2 (flag `roomPostThreads`): the card's reply count and its newest reply; nothing while the thread is empty. */
  private threadFields(job: RoomTask): Pick<RoomTaskItem, "replyCount" | "lastReply"> {
    if (!flag("roomPostThreads")) return {};
    const { count, last } = this.o.store.threadReplyStats(job.messageId);
    if (count === 0 || !last) return {};
    return { replyCount: count, lastReply: { at: last.at, by: last.authorName, text: last.text.slice(0, 200) } };
  }

  /** 19.2: the Duck took the Task up: a 👀 on the card instead of a "took it" line. */
  private pickedUp(job: RoomTask): void {
    const to = job.handedTo;
    if (to) this.o.room.react(job.messageId, to.duckId ?? to.sessionId, "👀");
  }

  get(id: string): { job: RoomTask; projectId: string } | null {
    const r = this.o.store.roomJobRow(id);
    return r ? { job: JSON.parse(r.data) as RoomTask, projectId: r.projectId } : null;
  }

  private save(projectId: string, job: RoomTask): RoomTask {
    job.updatedAt = Math.max(this.now(), job.updatedAt);
    this.o.store.saveRoomTask({
      id: job.id,
      projectId,
      messageId: job.messageId,
      data: JSON.stringify(job),
      updatedAt: job.updatedAt,
    });
    this.emit("job", { projectId, job: this.item(job) });
    return job;
  }

  // ---- making jobs ----

  /** Watches the room: every person message gets the background check. Returns the detach. */
  attach(host: HostEvents): () => void {
    const onPost = (p: RoomPostRow): void => {
      // 19.2: a reply in a Task's thread changes its card (count, newest reply).
      if (p.threadOf && flag("roomPostThreads")) {
        const card = this.o.store.roomJobRowByMessage(p.threadOf);
        if (card) this.emit("job", { projectId: card.projectId, job: this.item(JSON.parse(card.data) as RoomTask) });
      }
      if (p.authorKind !== "person" || p.kind !== "message" || p.level !== "room") return;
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
        if (e.type === "timeline" && ["turn.started", "reply.done", "turn.ended"].includes(e.event.type)) {
          this.turns.reconcileSession(e.sessionId);
          if (e.event.type === "turn.started") {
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
    this.o.room.on("post", onPost);
    host.on("event", onEvent);
    return () => {
      this.o.room.off("post", onPost);
      host.off("event", onEvent);
    };
  }

  /** Resolves when the background checks so far are done (tests). */
  idle(): Promise<void> {
    return Promise.all([...this.inflight]).then(() => undefined);
  }

  /** The background check for a person's post; never throws, never blocks the post. */
  check(post: RoomPostRow): void {
    if (!(this.o.enabled ?? (() => flag("roomJobs")))()) return;
    const text = post.text.trim();
    if (wordCount(text) < MIN_WORDS && !looksImperative(text)) return;
    if (this.o.store.roomJobRowByMessage(post.id)) return;
    const hour = this.now() - 3_600_000;
    const recent = (this.checks.get(post.projectId) ?? []).filter((t) => t > hour);
    this.checks.set(post.projectId, recent);
    if (recent.length >= JOB_CHECK_PER_HOUR) return;
    recent.push(this.now());
    const run = this.runCheck(post)
      .catch((error) => logger.warn("room job check failed", { error: String(error) }))
      .finally(() => this.inflight.delete(run));
    this.inflight.add(run);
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
    let answer: { job: boolean; text: string } | null;
    try {
      const timedOut = new Promise<never>((_, reject) =>
        abort.signal.addEventListener("abort", () => reject(new Error("job check timed out")), { once: true }),
      );
      const raw = await Promise.race([
        call({
          prompt: `Message:\n${post.text.slice(0, 1500)}${this.attachmentNote(post.id)}\n\nJSON:`,
          system: JOB_CHECK_SYSTEM,
          signal: abort.signal,
        }),
        timedOut,
      ]);
      answer = parseJobCheck(raw);
    } catch {
      answer = null;
    } finally {
      clearTimeout(timer);
    }
    if (!answer?.job) return;
    // The person may have made it a job by hand while the call ran.
    if (this.o.store.roomJobRowByMessage(post.id)) return;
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
      if (this.o.store.roomJobRowByMessage(post.id)) return true;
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
    if (this.o.store.roomJobRowByMessage(messageId)) throw new TaskError("That message is already a task.", 409);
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
    const existing = this.o.store.roomJobRowByMessage(messageId);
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
        this.save(projectId, task);
        this.route(projectId, task.id, true, !task.approval && !this.rules(projectId).askBeforeStarting);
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
      .roomJobRows(projectId)
      .reduce((m, r) => Math.max(m, (JSON.parse(r.data) as RoomTask).createdAt), 0);
    const at = Math.max(this.now(), newest + 1);
    const task: RoomTask = {
      id: o.reopen?.id ?? `task:${randomUUID()}`,
      messageId,
      text,
      title: taskTitle(text),
      state: "waiting",
      ...(o.proposed ? { proposed: true } : {}),
      ...(o.parentTaskId ? { parentTaskId: o.parentTaskId } : {}),
      discussion,
      createdAt: o.reopen?.createdAt ?? at,
      updatedAt: at,
    };
    if (!o.proposed) this.gate(task, o.origin ?? this.memberPosts.get(messageId));
    this.save(projectId, task);
    // A Member's Task without the start permission is routed (so the Owner sees where it would go) but does not start;
    // an @mention still names its Duck (reroute starts nothing while the approval is pending).
    if (o.direct) return this.actions.reroute(projectId, task, o.direct.duckId, o.direct.reason);
    this.route(projectId, task.id, !o.proposed, !o.proposed && !task.approval);
    return task;
  }

  // ---- starting at once, with limits ----

  private rules(projectId: string): StartRules {
    return this.o.settings?.(projectId) ?? { askBeforeStarting: false, maxWorkingDucks: DEFAULT_MAX_WORKING_DUCKS };
  }

  /**
   * THE START SEAM. A Task has a destination when the router (routeFor today, a decider later) named a Duck for it.
   * Anything that sets `suggestion` before this point plugs in; the person's own Go/New never reaches here.
   */
  private hasDestination(task: RoomTask): boolean {
    if (task.routing?.kind === "hatch" && !task.suggestion) return true;
    return !!task.suggestion?.duckId && !!this.o.store.duckRow(task.suggestion.duckId);
  }

  /** The Ducks working in a pond: a running chat, or a Task handed to it that has not ended. */
  private workingDucks(projectId: string): Set<string> {
    const out = new Set<string>();
    for (const d of this.o.store.listDucks(projectId)) {
      if (this.o.room.duckView(d).state === "working") out.add(d.id);
    }
    for (const r of this.o.store.roomJobRows(projectId)) {
      const t = JSON.parse(r.data) as RoomTask;
      if (t.state === "working" && t.handedTo?.duckId) out.add(t.handedTo.duckId);
    }
    return out;
  }

  /** Starts what can start (in the background, never throwing into the caller). */
  private startSoon(projectId: string): void {
    const run = this.startLine(projectId)
      .catch((error) => logger.warn("starting waiting tasks failed", { error: String(error) }))
      .finally(() => this.inflight.delete(run));
    this.inflight.add(run);
  }

  /** A Duck finished, a setting changed or a Task was dropped: whoever is waiting in line may start now. */
  startWaiting(projectId?: string): void {
    for (const p of projectId ? [projectId] : this.o.store.listProjects().map((x) => x.id)) {
      if (this.o.store.roomJobRows(p).some((r) => (JSON.parse(r.data) as RoomTask).inLine)) this.startSoon(p);
    }
  }

  /**
   * Waiting Tasks that Squeak starts itself, oldest first. One that goes to a busy Duck queues behind that Duck's work
   * and takes no slot; one that needs an idle Duck waits while the pond is at its limit, and nobody jumps the line.
   */
  private async startLine(projectId: string): Promise<void> {
    if (this.lining.has(projectId)) {
      this.lineAgain.add(projectId);
      return;
    }
    this.lining.add(projectId);
    try {
      do {
        this.lineAgain.delete(projectId);
        await this.startLineOnce(projectId);
      } while (this.lineAgain.has(projectId));
    } finally {
      this.lining.delete(projectId);
    }
  }

  private async startLineOnce(projectId: string): Promise<void> {
    const rules = this.rules(projectId);
    if (rules.askBeforeStarting) return;
    const line = this.o.store
      .roomJobRows(projectId)
      .map((r) => JSON.parse(r.data) as RoomTask)
      .filter((t) => t.inLine && t.state === "waiting" && !t.proposed && t.claim?.status !== "asking")
      .sort((a, b) => a.createdAt - b.createdAt);
    // Once a Task that needs a slot is stuck, later slot-takers wait behind it; Tasks that only queue still pass.
    let slotsFull = false;
    for (const t of line) {
      const duck = t.suggestion?.duckId ? this.o.store.duckRow(t.suggestion.duckId) : null;
      if (!duck) {
        // The decider chose a new Duck: it hatches (through ChatStarter) once the pond has a free slot.
        if (t.routing?.kind !== "hatch") continue;
        if (slotsFull || this.workingDucks(projectId).size >= rules.maxWorkingDucks) {
          slotsFull = true;
          continue;
        }
        await this.startFromLine(projectId, t.id, { action: "new" }, "could not hatch a duck for a waiting task");
        continue;
      }
      const working = this.workingDucks(projectId);
      const cur = duck.currentSessionId ? this.o.store.getSession(duck.currentSessionId) : null;
      const queues = working.has(duck.id) && cur && !cur.archivedAt;
      if (!queues && (slotsFull || working.size >= rules.maxWorkingDucks)) {
        slotsFull = true;
        continue;
      }
      await this.startFromLine(
        projectId,
        t.id,
        queues ? { action: "go", sessionId: cur.id } : { action: "go" },
        "could not start a waiting task",
      );
    }
  }

  /** One start from the line; a transient refusal is retried after a short backoff instead of waiting for a turn end. */
  private async startFromLine(
    projectId: string,
    taskId: string,
    body: Record<string, unknown>,
    warning: string,
  ): Promise<void> {
    try {
      await this.act(projectId, taskId, body);
      this.retries.delete(taskId);
    } catch (error) {
      logger.warn(warning, { error: String(error) });
      if (isTransientStart(error)) this.retryLater(projectId, taskId);
    }
  }

  private retryLater(projectId: string, taskId: string): void {
    const delays = this.o.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    const attempt = this.retries.get(taskId) ?? 0;
    if (attempt >= delays.length || this.retryPending.has(taskId)) return;
    this.retries.set(taskId, attempt + 1);
    this.retryPending.add(taskId);
    const run = () => {
      this.retryPending.delete(taskId);
      this.startWaiting(projectId);
    };
    const schedule =
      this.o.schedule ??
      ((fn: () => void, ms: number) => {
        setTimeout(fn, ms).unref();
      });
    schedule(run, delays[attempt]!);
  }

  // ---- routing (the decider) ----

  /** Resolves when `taskId`'s routing is decided (immediately when none is running). */
  routed(taskId: string): Promise<void> {
    return this.routings.get(taskId) ?? Promise.resolve();
  }

  /**
   * THE ROUTING SEAM. Runs the decider once for a Task that was just made (never on ordinary chat) and records its
   * choice: the suggestion Go sends to, the other Ducks to re-route to, the place, and the one routing line. A suggestion
   * nobody took up routes without the model (`useModel` false) and routes again, with it, when it is taken up.
   * `start`: the Task starts at once on that destination (the line, with its limits) unless the Pond asks first.
   */
  private route(projectId: string, taskId: string, useModel: boolean, start: boolean): void {
    const run: Promise<void> = this.decideRoute(projectId, taskId, useModel, start)
      .catch((error) => logger.warn("task routing failed", { error: String(error) }))
      .finally(() => {
        this.routings.delete(taskId);
        this.inflight.delete(run);
      });
    this.routings.set(taskId, run);
    this.inflight.add(run);
  }

  private async decideRoute(projectId: string, taskId: string, useModel: boolean, start: boolean): Promise<void> {
    const found = this.get(taskId);
    if (!found) return;
    const pool = this.deciderPool(projectId);
    const result = await this.decider.decide(
      found.job.text,
      pool.map((p) => p.duck),
      { useModel },
    );
    // The person may have acted or re-routed while it ran: theirs stands.
    const now = this.get(taskId);
    if (!now || now.job.state !== "waiting" || now.job.routing?.by === "person") return;
    const job = now.job;
    const byId = new Map(pool.map((p) => [p.duck.id, p]));
    const refOf = (r: ScoredDuck, reason = r.reason): TaskThreadRef | null => {
      const p = byId.get(r.duckId);
      return p
        ? ref({ duck: p.row, session: p.session, state: p.state, score: r.score, reason, pitch: pitchOf(reason) })
        : null;
    };
    delete job.suggestion;
    delete job.candidates;
    const chosen = result.kind === "duck" ? byId.get(result.duckId) : undefined;
    const top = result.ranked.find((r) => r.duckId === chosen?.duck.id);
    const pick = top ? refOf(top, result.reason) : null;
    if (pick) job.suggestion = pick;
    const rest = result.ranked
      .filter((r) => r.duckId !== chosen?.duck.id && r.score >= 0.1)
      .slice(0, 3)
      .map((r) => refOf(r))
      .filter((r): r is TaskThreadRef => r !== null);
    if (rest.length) job.candidates = rest;
    job.routing = {
      kind: result.kind === "duck" && !pick ? "hatch" : result.kind,
      ...(pick && chosen ? { duckId: chosen.duck.id, name: chosen.duck.name } : {}),
      reason: result.reason,
      by: "decider",
      at: this.now(),
    };
    const place = this.choosePlace(projectId, job.text, pick ? chosen!.row : null, pick ? chosen!.session : null);
    if (place) job.place = place;
    else delete job.place;
    // The destination is set: a Task that starts at once joins the line now.
    if (start && this.hasDestination(job) && !this.rules(projectId).askBeforeStarting) job.inLine = true;
    const saved = this.save(projectId, job);
    if (saved.inLine) this.startSoon(projectId);
  }

  /** The pond's ducks as the decider reads them: Closed ones too (they can come back for related work). */
  private deciderPool(projectId: string): Array<{
    duck: DeciderDuck;
    row: DuckRow;
    session: SessionRow | null;
    state: RoomThread["state"];
  }> {
    const tasks = this.o.store.roomJobRows(projectId).map((r) => JSON.parse(r.data) as RoomTask);
    return this.o.room.duckCandidates(projectId, 30 * 24 * 3_600_000).map((c) => {
      const texts: string[] = [];
      const add = (t: string | null | undefined): void => {
        const clean = (t ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
        if (clean && !texts.includes(clean)) texts.push(clean);
      };
      for (const t of tasks.filter((t) => t.handedTo?.duckId === c.duck.id && t.state !== "dropped").reverse()) {
        add(t.text);
      }
      for (const id of [...this.o.store.duckSessionIds(c.duck.id)].reverse()) {
        add(this.o.store.getSession(id)?.title);
        for (const turn of this.o.room.sessionTurns(id).slice(-4).reverse()) add(stripAttachmentLines(turn.prompt));
      }
      add(c.duck.role);
      for (const line of c.duck.notebook.split("\n").reverse().slice(0, 4)) {
        add(line.replace(/^- \d{4}-\d{2}-\d{2} /, ""));
      }
      return {
        row: c.duck,
        session: c.session,
        state: c.state,
        duck: {
          id: c.duck.id,
          name: c.duck.name ?? c.session?.title ?? "Duck",
          open: c.duck.state === "open",
          busy: c.state === "working",
          contextPercent: c.session ? (this.o.contextPercent?.(c.session) ?? null) : null,
          tasks: texts.slice(0, 10),
          touched: this.o.room.touchedFiles(c.duck.id),
        },
      };
    });
  }

  // ---- the discussion a Task carries (room-task-briefing.ts) ----

  private briefingDeps() {
    return { store: this.o.store, notebook: this.o.notebook, now: () => this.now() };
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
   * Where a job runs. A duck that already works in a stream whose recent turns match the job strongly continues
   * there; anything else goes to a new stream off the default branch (a plain-folder pond has no streams: absent).
   */
  choosePlace(
    projectId: string,
    text: string,
    duck: DuckRow | null,
    session: SessionRow | null,
  ): TaskPlace | undefined {
    const project = this.o.store.getProject(projectId);
    if (!project || project.kind === "folder") return undefined;
    const here = this.o.room.placeOf(session);
    if (here && duck && this.streamScore(session!, tokens(text)) >= JOB_CONTINUE_SCORE) return here;
    const branch = this.o.newBranch?.(projectId, text);
    return branch ? { kind: "new", branch } : undefined;
  }

  /** How well a chat's stream (title, branch) and its last turns fit a job's words. */
  private streamScore(session: SessionRow, want: Set<string>): number {
    const ws = session.workspaceId ? this.o.store.getWorkspace(session.workspaceId) : null;
    const named = tokens(`${session.title ?? ""} ${ws?.title ?? ""} ${ws?.branch.replace(/[-_/]+/g, " ") ?? ""}`);
    const turns = this.o.room
      .sessionTurns(session.id)
      .slice(-4)
      .map((t) => tokens(`${t.prompt} ${firstSentence(t.reply ?? "")}`));
    let raw = 0;
    for (const w of want) raw += named.has(w) ? 3 : turns.some((x) => x.has(w)) ? 1.5 : 0;
    return raw;
  }

  // ---- matching ----

  /** The pond's ducks that fit `text`, best first; empty when none fits well enough. */
  rank(projectId: string, text: string): Scored[] {
    const want = tokens(text);
    if (want.size === 0) return [];
    const marks = this.o.store.latestRoomMarks(projectId);
    const out: Scored[] = [];
    for (const c of this.o.room.duckCandidates(projectId, JOB_MATCH_WINDOW_MS)) {
      const hit = this.score(
        c.duck,
        c.session,
        c.state,
        c.at,
        want,
        c.session ? marks.get(c.session.id)?.working?.text : undefined,
      );
      if (hit && hit.score >= JOB_MIN_SCORE) out.push(hit);
    }
    return out.sort((a, b) => b.score - a.score || a.duck.id.localeCompare(b.duck.id));
  }

  /** How well one duck fits a job's words (name, role, chat title, notebook, last turns), with a phrase for why. */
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
    const recency = age <= 3_600_000 ? 1 : age <= JOB_LISTED_MS ? 0.6 : age <= 3 * JOB_LISTED_MS ? 0.3 : 0;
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
    return { duck, session, state, score: raw + (raw >= JOB_MIN_SCORE ? recency : 0), reason, pitch };
  }

  /** Suggested jobs of this pond, best fit for `session`'s duck first (the agent's `open_jobs`). */
  openFor(projectId: string, session: SessionRow): Array<{ job: RoomTask; why: string }> {
    const marks = this.o.store.latestRoomMarks(projectId);
    const me = this.o.room.duckCandidates(projectId, JOB_MATCH_WINDOW_MS).find((c) => c.session?.id === session.id);
    if (!me) return [];
    const out: Array<{ job: RoomTask; why: string; score: number }> = [];
    for (const job of this.list(projectId)) {
      if (job.state !== "waiting" || job.approval) continue;
      if (job.claim && job.claim.status !== "denied" && job.claim.sessionId !== session.id) continue;
      if (job.claim?.status === "denied" && job.claim.sessionId === session.id) continue;
      const hit = this.score(
        me.duck,
        me.session,
        me.state,
        me.at,
        tokens(job.text),
        marks.get(session.id)?.working?.text,
      );
      const named = job.suggestion?.duckId
        ? job.suggestion.duckId === me.duck.id
        : job.suggestion?.sessionId === session.id;
      if (!named && (!hit || hit.score < JOB_MIN_SCORE / 2)) continue;
      out.push({ job, why: hit?.reason ?? job.suggestion?.reason ?? "", score: (hit?.score ?? 0) + (named ? 10 : 0) });
    }
    return out.sort((a, b) => b.score - a.score).map(({ job, why }) => ({ job, why }));
  }

  // ---- claims (agents) ----

  claim(session: SessionRow, projectId: string, jobId: string, eta?: string): RoomTask {
    const found = this.get(jobId);
    if (!found || found.projectId !== projectId) throw new TaskError("No such job in this pond.", 404);
    const job = found.job;
    if (job.state !== "waiting") throw new TaskError("That task is no longer open.", 409);
    if (job.approval) throw new TaskError("That task is waiting for the Owner's approval.", 409);
    const c = job.claim;
    if (c && c.sessionId === session.id) {
      throw new TaskError(
        c.status === "denied"
          ? "The person said no to you taking this job."
          : "You have already asked to take this job.",
        409,
      );
    }
    if (c && c.status !== "denied") throw new TaskError("Another chat has already asked to take this job.", 409);
    const hour = this.now() - 3_600_000;
    const recent = (this.claims.get(session.id) ?? []).filter((t) => t > hour);
    this.claims.set(session.id, recent);
    if (recent.length >= JOB_CLAIMS_PER_HOUR)
      throw new TaskError("This chat has asked for enough jobs this hour.", 429);
    recent.push(this.now());
    const cleanEta = eta?.replace(/\s+/g, " ").trim().slice(0, 60);
    const duck = this.o.store.duckBySession(session.id);
    job.claim = {
      sessionId: session.id,
      ...(duck ? { duckId: duck.id } : {}),
      title: session.title ?? "Untitled",
      ...(cleanEta ? { eta: cleanEta } : {}),
      at: this.now(),
      status: "asking",
    };
    return this.save(projectId, job);
  }

  // ---- the person's actions (room-task-act.ts) ----

  act(projectId: string, jobId: string, body: Record<string, unknown>): Promise<RoomTask> {
    return this.actions.act(projectId, jobId, body);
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
  reconcileJob(projectId: string, job: RoomTask): RoomTask {
    return this.turns.reconcileJob(projectId, job);
  }

  /** The Task this chat is working now (the one it took from the Room), with its pond; null when it has none. */
  workingTaskOf(sessionId: string): { projectId: string; task: RoomTask } | null {
    const [hit] = this.turns.activeFor(sessionId);
    return hit ? { projectId: hit[0], task: hit[1] } : null;
  }
}
