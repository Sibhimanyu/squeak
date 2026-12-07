// The person's actions on a Task (go, new, drop, allow, deny, reroute, approve, continue) and everything that hands a Task to
// a Duck: the place, the role, the attachments, the first turn's link back to the Room (05.5, moved out of room-tasks.ts).
// It owns no state: the Task store is the `TaskBook`, the start line, the routing and the turns are RoomTasks' own
// collaborators, and what a Task may do and become is room-task-lifecycle.ts.

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { duckMentionTokens, mentionedToken } from "./room.js";
import { AttachmentError } from "./room-attachments.js";
import { briefingOf, planFirstOn } from "./room-task-briefing.js";
import type { TaskBook } from "./room-task-book.js";
import type { TaskActor, TaskDecisions } from "./room-task-decide.js";
import {
  apply,
  claimRefusal,
  isSplit,
  refusal,
  whoMay,
  type TaskAction,
  type TaskEffect,
} from "./room-task-lifecycle.js";
import type { TaskLine } from "./room-task-line.js";
import type { TaskRouter } from "./room-task-routing.js";
import { ref } from "./room-task-text.js";
import type { TaskTurns } from "./room-task-turns.js";
import { TASK_CHAT_MODE, TaskError, type RoomTask, type RoomTasksOptions, type TaskPlace } from "./room-task-types.js";
import type { Decider } from "./decider.js";
import type { DuckRow } from "./store.js";
import type { SessionRow } from "./types.js";

/** What the actions work with: the Task store and the collaborators RoomTasks made. */
export interface TaskActDeps {
  o: RoomTasksOptions;
  decider: Decider;
  book: TaskBook;
  line: TaskLine;
  router: TaskRouter;
  turns: TaskTurns;
  decisions: TaskDecisions;
}

/** The extra body keys the plan-first acts take (21.14). */
const PLAN_KEYS = ["planFirst", "member"];
/** Room v3: the decisions on a work card, and the body keys each takes. */
const CARD_KEYS = ["requestId", "choice", "text"];
const CARD_ACTIONS = ["answer", "ship", "changes", "retry"];

export class TaskActions {
  private readonly o: RoomTasksOptions;
  private readonly decider: Decider;
  private readonly book: TaskBook;
  private readonly line: TaskLine;
  private readonly router: TaskRouter;
  private readonly turns: TaskTurns;
  private readonly decisions: TaskDecisions;

  constructor(deps: TaskActDeps) {
    ({
      decisions: this.decisions,
      o: this.o,
      decider: this.decider,
      book: this.book,
      line: this.line,
      router: this.router,
      turns: this.turns,
    } = deps);
  }

  /** Runs what a move asks once the Task is saved. */
  private run(projectId: string, effects: TaskEffect[], taskId: string): void {
    for (const e of effects) {
      if (e.type === "start-waiting") this.line.startWaiting(projectId);
      else if (e.type === "start-soon") queueMicrotask(() => this.line.startSoon(projectId));
      else if (e.type === "tell") {
        void this.o
          .send(e.sessionId, e.text, { origin: { kind: "task", taskId } })
          .catch((error) => logger.warn("task drop notice failed", { error: String(error) }));
      }
    }
  }

  async act(projectId: string, taskId: string, body: Record<string, unknown>, actor?: TaskActor): Promise<RoomTask> {
    const planActs = flag("planFirst");
    // Room v3: allow and deny with a requestId are decisions on a Duck's request; without one they are the claim's old allow and deny.
    const cardAct =
      CARD_ACTIONS.includes(body.action as string) ||
      ((body.action === "allow" || body.action === "deny") && body.requestId !== undefined);
    // A Member comes through the card path only: the claim's own allow and deny (no requestId) are the Owner's.
    if (actor?.kind === "person" && !cardAct) throw new TaskError("A Member can only decide on a card.", 403);
    const unknown = Object.keys(body).filter(
      (k) =>
        ![
          "action",
          "sessionId",
          "duckId",
          "place",
          "messageIds",
          "role",
          ...(planActs ? PLAN_KEYS : []),
          ...(cardAct ? CARD_KEYS : []),
        ].includes(k),
    );
    if (unknown.length) throw new TaskError(`unknown key: ${unknown[0]}`, 400);
    if (
      body.role !== undefined &&
      (typeof body.role !== "string" || !["go", "allow", "new"].includes(body.action as string))
    ) {
      throw new TaskError("role is only for go, allow and new, and must be text", 400);
    }
    const action = body.action;
    // 19.17 (flag `taskPause`): pause and resume exist only with the flag on.
    const held = flag("taskPause") ? ["pause", "resume"] : [];
    if (
      ![
        "go",
        "new",
        "drop",
        "allow",
        "deny",
        "reroute",
        "approve",
        "continue",
        ...CARD_ACTIONS,
        "unsplit",
        ...held,
        ...(planActs ? ["approve-plan", "plan-mode"] : []),
      ].includes(action as string)
    ) {
      throw new TaskError("action must be go, new, drop, allow, deny, reroute, approve or continue", 400);
    }
    if (body.messageIds !== undefined && !["go", "allow", "new"].includes(action as string)) {
      throw new TaskError("messageIds is only for go, allow and new", 400);
    }
    if (body.sessionId !== undefined && (action !== "go" || typeof body.sessionId !== "string")) {
      throw new TaskError("sessionId is only for go, and must be text", 400);
    }
    if (
      body.duckId !== undefined &&
      (!["go", "allow", "new", "reroute"].includes(action as string) || typeof body.duckId !== "string")
    ) {
      throw new TaskError("duckId is only for go, allow, new and reroute, and must be text", 400);
    }
    if (body.sessionId !== undefined && body.duckId !== undefined) {
      throw new TaskError("give a duckId or a sessionId, not both", 400);
    }
    if (body.place !== undefined && !["go", "allow", "new"].includes(action as string)) {
      throw new TaskError("place is only for go, allow and new", 400);
    }
    if (body.member !== undefined && action !== "approve-plan")
      throw new TaskError("member is only for approve-plan", 400);
    if (action === "plan-mode" && typeof body.planFirst !== "boolean") {
      throw new TaskError("plan-mode needs planFirst, true or false", 400);
    }
    if (body.planFirst !== undefined && action !== "plan-mode")
      throw new TaskError("planFirst is only for plan-mode", 400);
    // 21.14: this Mac's Owner approves a plan; a call made for a Member is refused, like a Member's start without the permission.
    const notAllowed = whoMay(action as string, body.member);
    if (notAllowed) throw notAllowed;
    // A Task still being routed is acted on once its routing has landed (Go needs the suggestion).
    await this.router.routed(taskId);
    const found = this.book.get(taskId);
    if (!found || found.projectId !== projectId) throw new TaskError("No such job.", 404);
    const task = found.task;
    if (this.book.busy.has(taskId)) throw new TaskError("That job is being handed over right now.", 409);
    const refused = cardAct ? null : refusal(task, action as TaskAction);
    if (refused) throw refused;
    const override = body.place !== undefined ? this.cleanPlace(projectId, body.place) : undefined;
    this.book.busy.add(taskId);
    try {
      if (action === "go" || action === "allow" || action === "new") {
        // Taking a suggestion up makes it a Task; the person's trim is what the Duck is sent.
        apply(task, { type: "take-up" });
        if (body.messageIds !== undefined) this.trim(task, body.messageIds);
        // A role the person named for the Duck this starts (never checked here: an unknown one starts with none).
        if (typeof body.role === "string" && body.role.trim()) task.role = body.role.trim();
      }
      if (cardAct) return await this.decide(projectId, task, action as string, body, actor);
      switch (action) {
        case "reroute":
          return this.reroute(projectId, task, body.duckId as string | undefined);
        case "approve": {
          // The Owner lets a Member's Task go ahead: it proceeds like the Owner's own, started at once if it can be.
          // Its routing may still be running; the destination it names is what starts.
          const routing = this.book.routings.get(task.id);
          if (routing) await routing;
          const fresh = this.book.get(taskId)?.task ?? task;
          const effects = apply(fresh, {
            type: "approve",
            line: this.book.hasDestination(fresh) && !this.book.rules(projectId).askBeforeStarting,
          });
          const approved = this.book.save(projectId, fresh);
          // After this call lets go of the Task, or the line would find it busy.
          this.run(projectId, effects, fresh.id);
          return approved;
        }
        case "continue":
          return this.continueStopped(projectId, task);
        case "pause":
          return this.pause(projectId, task);
        case "resume":
          return this.resume(projectId, task);
        case "approve-plan":
          return this.approvePlan(projectId, task);
        case "plan-mode": {
          const first = body.planFirst === true;
          task.planMode = { first, by: "person", reason: first ? "you chose plan-first" : "you chose to run straight" };
          return this.book.save(projectId, task);
        }
        case "unsplit":
          return this.unsplit(projectId, task);
        case "drop": {
          // Spec 30: dropping a split parent drops the sub-Tasks no Duck has started; started ones stay.
          if (isSplit(task)) this.dropUnstarted(projectId, task);
          const effects = apply(task, { type: "drop" });
          const dropped = this.book.save(projectId, task);
          // A dropped working Task frees its Duck, and the Duck is told (it stops at its next turn).
          this.run(projectId, effects, task.id);
          return dropped;
        }
        case "deny": {
          const noClaim = claimRefusal(task);
          if (noClaim) throw noClaim;
          apply(task, { type: "deny" });
          return this.book.save(projectId, task);
        }
        case "allow": {
          const noClaim = claimRefusal(task);
          if (noClaim) throw noClaim;
          const claimer = this.o.store.getSession(task.claim!.sessionId);
          const duck = claimer ? this.o.room.duckOfSession(claimer) : null;
          if (!duck) throw new TaskError("That thread isn't available in this pond any more.", 409);
          if (body.duckId !== undefined && body.duckId !== duck.id) {
            throw new TaskError("Only the duck that asked can be allowed.", 409);
          }
          const done = await this.handTo(
            projectId,
            task,
            duck,
            override ?? this.placeFor(projectId, task, duck, claimer),
          );
          apply(done, { type: "claim-allowed" });
          return this.book.save(projectId, done);
        }
        case "go": {
          let duck: DuckRow | null = null;
          let place = override;
          let pinned = override !== undefined;
          if (typeof body.duckId === "string") {
            duck = this.o.store.duckRow(body.duckId);
            if (!duck || duck.projectId !== projectId) throw new TaskError("That duck isn't in this pond.", 409);
          } else {
            const id = (body.sessionId as string | undefined) ?? task.suggestion?.sessionId;
            if (id) {
              const s = this.o.store.getSession(id);
              const inPond =
                s && !s.archivedAt && this.o.room.candidates(projectId, Infinity).some((c) => c.session.id === s.id);
              if (!s || !inPond) throw new TaskError("That thread isn't available in this pond any more.", 409);
              duck = this.o.room.duckOfSession(s);
              // The person picked that very thread: it continues there, wherever it is.
              if (!pinned && body.sessionId !== undefined) {
                place = this.o.room.placeOf(s);
                pinned = true;
              }
            } else if (task.suggestion?.duckId) {
              duck = this.o.store.duckRow(task.suggestion.duckId);
            }
          }
          if (!duck) throw new TaskError("There is no thread to send this to; start a new one.", 409);
          const cur = duck.currentSessionId ? this.o.store.getSession(duck.currentSessionId) : null;
          return this.book.save(
            projectId,
            await this.handTo(projectId, task, duck, pinned ? place : this.placeFor(projectId, task, duck, cur)),
          );
        }
        default: {
          const project = this.o.store.getProject(projectId);
          if (!project) throw new TaskError("No such pond.", 404);
          let duck: DuckRow | null = null;
          if (typeof body.duckId === "string") {
            duck = this.o.store.duckRow(body.duckId);
            if (!duck || duck.projectId !== projectId) throw new TaskError("That duck isn't in this pond.", 409);
          } else {
            duck = this.o.store.createDuck({ projectId, name: this.freshDuckName(projectId, task.text) });
          }
          const cur = duck.currentSessionId ? this.o.store.getSession(duck.currentSessionId) : null;
          // "New": always a session of its own, in the chosen place, even for a duck that works elsewhere.
          const place = override ?? this.placeFor(projectId, task, duck, cur, true);
          return this.book.save(projectId, await this.startFor(projectId, task, duck, place, cur));
        }
      }
    } finally {
      this.book.busy.delete(taskId);
    }
  }

  /** Room v3: a decision on the work card. Everyone in the Pond may make one; the stamp says who. */
  private decide(
    projectId: string,
    task: RoomTask,
    action: string,
    body: Record<string, unknown>,
    actor: TaskActor | undefined,
  ): Promise<RoomTask> {
    const by: TaskActor = actor ?? { id: "owner", name: this.o.room.ownerName(), kind: "owner" };
    switch (action) {
      case "answer":
      case "allow":
      case "deny":
        return this.decisions.decideRequest(projectId, task, action, body, by);
      case "ship":
        return this.decisions.ship(projectId, task, by);
      case "changes":
        return this.decisions.changes(projectId, task, body.text, by);
      default:
        return this.decisions.retry(projectId, task, by);
    }
  }

  /** Spec 30: drops each sub-Task of `parent` that has not started (waiting, no Duck, not being handed over); returns how many stayed. */
  private dropUnstarted(projectId: string, parent: RoomTask): { dropped: number; kept: string[] } {
    let dropped = 0;
    const kept: string[] = [];
    for (const id of parent.split?.children ?? []) {
      const found = this.book.get(id);
      if (!found || found.task.state === "dropped") continue;
      const child = found.task;
      if (child.state === "waiting" && !child.handedTo && !this.book.busy.has(id)) {
        const effects = apply(child, { type: "drop" });
        this.book.save(projectId, child);
        this.run(projectId, effects, child.id);
        dropped++;
      } else kept.push(id);
    }
    return { dropped, kept };
  }

  /**
   * Spec 30: undo a split. The sub-Tasks not started yet are dropped and the parent routes again as one Task; a sub-Task a
   * Duck already has (or finished) stays, and `split.note` says so. The parent is never split a second time.
   */
  private unsplit(projectId: string, task: RoomTask): RoomTask {
    const { dropped, kept } = this.dropUnstarted(projectId, task);
    const plural = (n: number): string => `${n} sub-task${n === 1 ? "" : "s"}`;
    const note = [
      dropped > 0 ? `${plural(dropped)} dropped` : "",
      kept.length > 0 ? `${plural(kept.length)} already started and ${kept.length === 1 ? "stays" : "stay"}` : "",
    ]
      .filter(Boolean)
      .join("; ");
    task.split = { children: kept, at: task.split?.at ?? this.book.now(), undone: true, ...(note ? { note } : {}) };
    const saved = this.book.save(projectId, task);
    this.router.route(projectId, task.id, true, !task.approval);
    return saved;
  }

  /**
   * The person's one tap on the routing line: give the waiting Task to another Duck, or (no `duckId`) to a new one.
   * Nothing starts; Go does that. The person's choice is final, the decider does not overrule it.
   */
  reroute(projectId: string, task: RoomTask, duckId: string | undefined, why = "you chose it"): RoomTask {
    const at = this.book.now();
    delete task.suggestion;
    delete task.place;
    if (duckId === undefined) {
      task.routing = { kind: "hatch", reason: "you chose a new Duck", by: "person", at };
      const branch = this.o.newBranch?.(projectId, task.text);
      if (branch && this.o.store.getProject(projectId)?.kind !== "folder") task.place = { kind: "new", branch };
      return this.enterLine(projectId, task);
    }
    const duck = this.o.store.duckRow(duckId);
    if (!duck || duck.projectId !== projectId) throw new TaskError("That duck isn't in this pond.", 409);
    const session = duck.currentSessionId ? this.o.store.getSession(duck.currentSessionId) : null;
    const live = session && !session.archivedAt ? session : null;
    const reason = why;
    const state = this.o.room.duckView(duck).state;
    task.suggestion = ref({ duck, session: live, state, score: 0, reason, pitch: reason });
    task.routing = {
      kind: "duck",
      duckId: duck.id,
      name: duck.name ?? live?.title ?? "Duck",
      reason,
      by: "person",
      at,
    };
    const place = this.router.choosePlace(projectId, task.text, duck, live);
    if (place) task.place = place;
    return this.enterLine(projectId, task);
  }

  /** A re-routed Task that is not waiting for the person starts the way a routed one does. */
  private enterLine(projectId: string, task: RoomTask): RoomTask {
    if (
      !task.proposed &&
      !task.approval &&
      this.book.hasDestination(task) &&
      !this.book.rules(projectId).askBeforeStarting
    )
      task.inLine = true;
    const saved = this.book.save(projectId, task);
    if (saved.inLine) this.line.startSoon(projectId);
    return saved;
  }

  /** The place for `duck`: the task's own when the suggested duck takes it, else chosen for this duck. */
  private placeFor(
    projectId: string,
    task: RoomTask,
    duck: DuckRow,
    cur: SessionRow | null,
    forceNew = false,
  ): TaskPlace | undefined {
    const stored = task.suggestion?.duckId === duck.id ? task.place : undefined;
    if (stored?.kind === "new" && this.o.checkBranch) {
      // The branch was free when the task was made; take another one if it is not any more.
      try {
        return { kind: "new", branch: this.o.checkBranch(projectId, stored.branch) };
      } catch {
        const fresh = this.o.newBranch?.(projectId, task.text);
        return fresh ? { kind: "new", branch: fresh } : undefined;
      }
    }
    if (stored && !forceNew) return stored;
    if (forceNew) {
      const project = this.o.store.getProject(projectId);
      if (!project || project.kind === "folder") return undefined;
      const branch = this.o.newBranch?.(projectId, task.text);
      return branch ? { kind: "new", branch } : undefined;
    }
    return this.router.choosePlace(projectId, task.text, duck, cur);
  }

  private freshDuckName(projectId: string, text: string): string {
    const taken = new Set(this.o.store.listDucks(projectId).map((d) => (d.name ?? "").toLowerCase()));
    const names = DUCK_NAMES.filter((n) => !taken.has(n.toLowerCase()));
    const h = [...text].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
    const pick = names.length ? names[h % names.length]! : `Duck ${taken.size + 1}`;
    return pick;
  }

  /**
   * 21.14: a person approved the Task's plan. The Duck's chat gets its working mode back, then is told once to go ahead
   * (through the Task's own delivery path), and the next turn the chat starts is followed as the Task's. A mode or send
   * that fails leaves the plan proposed, so approving again is possible and a plan is never released twice.
   */
  private async approvePlan(projectId: string, task: RoomTask): Promise<RoomTask> {
    const to = task.handedTo!;
    const prior = task.plan?.priorMode ?? TASK_CHAT_MODE;
    try {
      await this.o.setMode?.(to.sessionId, prior);
      await this.o.send(to.sessionId, "Plan approved. Go ahead.", { origin: { kind: "task", taskId: task.id } });
    } catch (error) {
      await this.o.setMode?.(to.sessionId, "plan").catch(() => undefined);
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
    apply(task, { type: "approve-plan", now: this.book.now() });
    return this.book.save(projectId, task);
  }

  /**
   * Continue on a Task a person stopped: the Duck still holds it, so it is told once to carry on, and the next turn
   * its chat starts is followed as the Task's. A send that fails leaves the Task stopped.
   */
  private async continueStopped(projectId: string, task: RoomTask): Promise<RoomTask> {
    const to = task.handedTo!;
    const by = task.stopped?.by;
    try {
      await this.o.send(
        to.sessionId,
        `[Room] The task "${task.title}" was stopped${by ? ` by ${by}` : ""}. Continue it where you left off.`,
        { origin: { kind: "task", taskId: task.id } },
      );
    } catch (error) {
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
    apply(task, { type: "continue", now: this.book.now() });
    return this.book.save(projectId, task);
  }

  /**
   * 19.17 Pause: the Task is held. A working one's turn is ended the way Stop ends it (the host's interrupt, no name, so
   * the turn's end leaves the Task held, not blocked); a waiting one is simply kept out of the line.
   */
  private async pause(projectId: string, task: RoomTask): Promise<RoomTask> {
    const effects = apply(task, { type: "pause", at: this.book.now() });
    const saved = this.book.save(projectId, task);
    for (const e of effects) {
      if (e.type !== "interrupt" || !this.o.interrupt) continue;
      try {
        await this.o.interrupt(e.sessionId);
      } catch (error) {
        logger.warn("task pause interrupt failed", { error: String(error) });
      }
    }
    return saved;
  }

  /**
   * 19.17 Resume: a paused working Task's Duck is told to carry on (the next turn is followed as the Task's, as for
   * Continue); a paused waiting Task re-enters the line; a blocked Task is tried again. The failure count is kept, so a
   * third failure in a row is still needs-you. A send that fails leaves the Task as it was.
   */
  private async resume(projectId: string, task: RoomTask): Promise<RoomTask> {
    const to = task.handedTo;
    if (!to) {
      const effects = apply(task, { type: "resume", now: this.book.now() });
      const saved = this.book.save(projectId, task);
      this.run(projectId, effects, task.id);
      return saved;
    }
    const again = task.state === "blocked";
    try {
      await this.o.send(
        to.sessionId,
        `[Room] The task "${task.title}" was ${again ? "blocked" : "paused"}. ${again ? "Try it again" : "Continue it where you left off"}.`,
        { origin: { kind: "task", taskId: task.id } },
      );
    } catch (error) {
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
    apply(task, { type: "resume", now: this.book.now() });
    return this.book.save(projectId, task);
  }

  /**
   * The Room post a Task's first turn links back to: the message that made it, when that message @mentions the Duck it
   * goes to (a mention hand-off), like a plain mention's nudge does (16.1b). Read from the stored message, so it holds
   * after a restart or a wait.
   */
  private fromRoomFor(task: RoomTask, duck: DuckRow): { postId: string; threadId?: string } | undefined {
    const post = this.o.store.roomPostById(task.messageId);
    if (!post || post.kind !== "message" || post.authorKind === "squeak") return undefined;
    // 21.2 (flag `roomPostThreads`): the Duck's turn on a Task belongs to the Task's thread.
    if (flag("roomPostThreads")) return { postId: post.id, threadId: post.id };
    const title = duck.currentSessionId ? this.o.store.getSession(duck.currentSessionId)?.title : null;
    return mentionedToken(post.text, duckMentionTokens(duck, title)) ? { postId: post.id } : undefined;
  }

  /** 19.2: the Duck took the Task up: a 👀 on the card instead of a "took it" line. */
  private pickedUp(task: RoomTask): void {
    const to = task.handedTo;
    if (to) this.o.room.react(task.messageId, to.duckId ?? to.sessionId, "👀");
  }

  /** What a Duck is sent when it takes a Task: the Task, its discussion, a hand-off note, the Notebook, how to work. */
  private briefingOf(projectId: string, task: RoomTask, duck: DuckRow): string {
    return briefingOf(
      { store: this.o.store, notebook: this.o.notebook, board: this.o.board, now: () => this.book.now() },
      projectId,
      task,
      duck,
    );
  }

  /** Hands the task to `duck`: the next turn of its current chat when that is in the place, else a fresh session there. */
  private async handTo(
    projectId: string,
    task: RoomTask,
    duck: DuckRow,
    place: TaskPlace | undefined,
  ): Promise<RoomTask> {
    const cur = duck.currentSessionId ? this.o.store.getSession(duck.currentSessionId) : null;
    const live = cur && !cur.archivedAt ? cur : null;
    const inPlace = live && (!place || (place.kind === "stream" && live.workspaceId === place.workspaceId));
    if (!inPlace) return this.startFor(projectId, task, duck, place, live);
    const s = live;
    // 21.14: a plan-first Task holds its Duck in plan mode until a person approves the plan.
    const holds = planFirstOn(task) && !!this.o.setMode;
    apply(task, {
      type: "hand",
      to: { sessionId: s.id, duckId: duck.id, title: this.o.room.duckName(s), newThread: false },
    });
    task.updatedAt = this.book.now();
    // A task handed to a Closed Duck opens it.
    this.o.room.setOpenById(duck.id, true);
    try {
      const fromRoom = this.fromRoomFor(task, duck);
      if (holds) await this.o.setMode!(s.id, "plan");
      await this.o.send(
        s.id,
        this.briefingOf(projectId, task, duck) + this.attachLines(projectId, task, s.cwd),
        { origin: { kind: "task", taskId: task.id }, ...(fromRoom ? { fromRoom } : {}) },
      );
    } catch (error) {
      apply(task, { type: "hand-failed" });
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
    if (holds) apply(task, { type: "plan-proposed", priorMode: s.permissionMode });
    this.book.save(projectId, task);
    this.pickedUp(task);
    return this.turns.reconcileTask(projectId, task);
  }

  private hasAttachments(task: RoomTask): boolean {
    const c = this.o.room.attachments.counts(task.messageId);
    return c.images + c.files > 0;
  }

  /** The attachment lines of the task's message, copied under `cwd` the way a chat's are; a failure refuses the send. */
  private attachLines(projectId: string, task: RoomTask, cwd: string): string {
    try {
      return this.o.room.attachments.forTurn(projectId, task.messageId, cwd);
    } catch (error) {
      throw new TaskError(error instanceof AttachmentError ? error.message : "Couldn't copy the attachments.", 409);
    }
  }

  /**
   * The role a new Duck starts this Task with: the Task's own (set by a person or Duck), else the one the decider names
   * from the Pond's roles, else none. Never throws and never blocks a start over a role.
   */
  private async roleFor(projectId: string, task: RoomTask): Promise<string | undefined> {
    if (task.role) return task.role;
    try {
      const roles = this.o.roles?.(projectId) ?? [];
      return (await this.decider.pickRole(task.text, roles)) ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** A fresh session for the duck in `place`; the old one stays as history. A duck busy elsewhere cannot start one. */
  private async startFor(
    projectId: string,
    task: RoomTask,
    duck: DuckRow,
    place: TaskPlace | undefined,
    cur: SessionRow | null,
  ): Promise<RoomTask> {
    if (cur && !cur.archivedAt && this.o.room.duckView(duck).state !== "idle") {
      const name = duck.name ?? this.o.room.duckName(cur);
      throw new TaskError(`${name} is busy in another stream; wait for it to finish, or let it claim this after.`, 409);
    }
    this.o.room.setOpenById(duck.id, true);
    // 21.14: only a Duck started with the host's own start can be held in plan mode from its first turn.
    const holds = planFirstOn(task) && !!this.o.start && !!this.o.setMode;
    const role = this.o.start ? await this.roleFor(projectId, task) : undefined;
    let child: SessionRow;
    const fromRoom = this.fromRoomFor(task, duck);
    try {
      if (this.o.start) {
        child = await this.o.start({
          projectId,
          duck,
          ...(place ? { place } : {}),
          ...(role ? { role } : {}),
          ...(fromRoom ? { fromRoom } : {}),
          ...(holds ? { permissionMode: "plan" } : {}),
          text: this.briefingOf(projectId, task, duck),
          taskId: task.id,
          title: task.title,
          ...(this.hasAttachments(task) ? { attach: (cwd: string) => this.attachLines(projectId, task, cwd) } : {}),
        });
      } else {
        child = await this.o.newThread(
          projectId,
          this.briefingOf(projectId, task, duck),
          task.title,
          this.hasAttachments(task) ? (cwd) => this.attachLines(projectId, task, cwd) : undefined,
          task.id,
        );
        this.o.store.attachSessionToDuck(duck.id, child.id);
      }
    } catch (error) {
      if (error instanceof TaskError) throw error;
      throw new TaskError(error instanceof Error ? error.message : "Could not start a thread.", 409);
    }
    this.o.store.attachSessionToDuck(duck.id, child.id);
    // A new thread is a turn: a Closed Duck given the task opens (it emits when the flag changes).
    this.o.room.setOpenById(duck.id, true);
    this.o.room.emitDuck(duck.id);
    apply(task, {
      type: "hand",
      to: { sessionId: child.id, duckId: duck.id, title: child.title ?? task.title, newThread: true },
      ...(place ? { place } : {}),
      ...(holds ? { plan: { priorMode: TASK_CHAT_MODE } } : {}),
    });
    this.book.save(projectId, task);
    this.pickedUp(task);
    return this.turns.reconcileTask(projectId, task);
  }

  /** The person's trim: keep only these messages of the Task's discussion, in their order. */
  private trim(task: RoomTask, raw: unknown): void {
    if (!Array.isArray(raw) || raw.some((x) => typeof x !== "string")) {
      throw new TaskError("messageIds must be a list of message ids.", 400);
    }
    const keep = new Set(raw as string[]);
    const known = new Set(task.discussion.map((m) => m.id));
    for (const id of keep) if (!known.has(id)) throw new TaskError("That message isn't part of this task.", 400);
    task.discussion = task.discussion.filter((m) => keep.has(m.id));
  }

  /** A place the person (or the host) names, checked: a stream of this pond that is not archived, or a free branch. */
  private cleanPlace(projectId: string, raw: unknown): TaskPlace {
    const bad = (m: string): never => {
      throw new TaskError(m, 400);
    };
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return bad("place must be an object");
    const o = raw as Record<string, unknown>;
    if (o.kind === "stream") {
      const extra = Object.keys(o).filter((k) => !["kind", "workspaceId", "branch"].includes(k));
      if (extra.length) return bad(`unknown key in place: ${extra[0]}`);
      if (typeof o.workspaceId !== "string" || !o.workspaceId) return bad("place.workspaceId is required");
      const ws = this.o.store.getWorkspace(o.workspaceId);
      if (!ws || ws.projectId !== projectId || ws.state === "archived") {
        throw new TaskError("That stream isn't available in this pond any more.", 409);
      }
      return { kind: "stream", workspaceId: ws.id, branch: ws.branch };
    }
    if (o.kind === "new") {
      const extra = Object.keys(o).filter((k) => !["kind", "branch"].includes(k));
      if (extra.length) return bad(`unknown key in place: ${extra[0]}`);
      if (typeof o.branch !== "string" || !o.branch.trim() || o.branch.length > 200) {
        return bad("place.branch must be a branch name");
      }
      const project = this.o.store.getProject(projectId);
      if (project?.kind === "folder") throw new TaskError("This pond has no streams to start in.", 409);
      return {
        kind: "new",
        branch: this.o.checkBranch ? this.o.checkBranch(projectId, o.branch) : o.branch.trim(),
      };
    }
    return bad("place.kind must be stream or new");
  }
}

/** Short names a new duck is given (the first one not used in the pond, picked by the task's words). */
const DUCK_NAMES = [
  "Pip",
  "Mallow",
  "Dabble",
  "Quill",
  "Teal",
  "Bobbin",
  "Puddle",
  "Waddle",
  "Sorrel",
  "Pebble",
  "Nib",
  "Ripple",
  "Tansy",
  "Mina",
  "Otter",
  "Fennel",
  "Bramble",
  "Juniper",
  "Wren",
  "Clover",
];
