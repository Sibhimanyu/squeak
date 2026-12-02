// The person's actions on a Task (go, new, drop, allow, deny, reroute, approve, continue) and everything that hands a Task to
// a Duck: the place, the role, the attachments, the first turn's link back to the Room (05.5, moved out of room-tasks.ts).
// It owns no state: the Task store, the start line and the routing live in RoomTasks, reached through `TaskActHost`.

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { duckMentionTokens, mentionedToken } from "./room.js";
import { AttachmentError } from "./room-attachments.js";
import { planFirstOn } from "./room-task-briefing.js";
import { ref } from "./room-task-text.js";
import {
  TASK_CHAT_MODE,
  TaskError,
  type RoomTask,
  type RoomTasksOptions,
  type StartRules,
  type TaskPlace,
} from "./room-task-types.js";
import type { Decider } from "./decider.js";
import type { DuckRow } from "./store.js";
import type { SessionRow } from "./types.js";
import type { TaskState } from "../shared/room-documents.js";

/** What the actions ask of the RoomTasks that owns the Tasks, the line and the routing. */
export interface TaskActHost {
  o: RoomTasksOptions;
  decider: Decider;
  /** Tasks being handed over right now (an action on one is refused). */
  busy: Set<string>;
  /** Tasks whose routing is still being decided. */
  routings: Map<string, Promise<void>>;
  now(): number;
  get(id: string): { task: RoomTask; projectId: string } | null;
  save(projectId: string, task: RoomTask): RoomTask;
  routed(taskId: string): Promise<void>;
  rules(projectId: string): StartRules;
  hasDestination(task: RoomTask): boolean;
  startSoon(projectId: string): void;
  startWaiting(projectId?: string): void;
  choosePlace(projectId: string, text: string, duck: DuckRow | null, session: SessionRow | null): TaskPlace | undefined;
  briefingOf(projectId: string, task: RoomTask, duck: DuckRow): string;
  pickedUp(task: RoomTask): void;
  reconcileTask(projectId: string, task: RoomTask): RoomTask;
}

/** The extra body keys the plan-first acts take (21.14). */
const PLAN_KEYS = ["planFirst", "member"];

export class TaskActions {
  constructor(private readonly host: TaskActHost) {}

  async act(projectId: string, taskId: string, body: Record<string, unknown>): Promise<RoomTask> {
    const planActs = flag("planFirst");
    const unknown = Object.keys(body).filter(
      (k) =>
        !["action", "sessionId", "duckId", "place", "messageIds", "role", ...(planActs ? PLAN_KEYS : [])].includes(k),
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
    if (action === "approve-plan" && body.member !== undefined) {
      throw new TaskError("Only the Owner can approve a plan.", 403);
    }
    // A Task still being routed is acted on once its routing has landed (Go needs the suggestion).
    await this.host.routed(taskId);
    const found = this.host.get(taskId);
    if (!found || found.projectId !== projectId) throw new TaskError("No such job.", 404);
    const task = found.task;
    if (this.host.busy.has(taskId)) throw new TaskError("That job is being handed over right now.", 409);
    if (action === "pause") {
      if (task.paused) throw new TaskError("That task is already paused.", 409);
      if (task.state !== "waiting" && task.state !== "working") throw new TaskError("That task cannot be paused.", 409);
    } else if (action === "resume") {
      if (!task.paused && !(task.state === "blocked" && task.handedTo))
        throw new TaskError("That task is not paused.", 409);
    } else if (action === "drop") {
      if (task.state === "dropped") throw new TaskError("That task was already dropped.", 409);
      if (task.state === "done") throw new TaskError("That task is done.", 409);
    } else if (action === "continue") {
      if (task.state !== "working" || !task.stopped) throw new TaskError("That task is not stopped.", 409);
      if (task.paused) throw new TaskError("That task is paused; resume it.", 409);
    } else if (action === "approve-plan") {
      if (task.state !== "working" || task.plan?.state !== "proposed") {
        throw new TaskError("That task has no plan waiting for approval.", 409);
      }
    } else if (action === "plan-mode") {
      if (task.state !== "waiting") throw new TaskError("That task has already started.", 409);
    } else if (task.state !== "waiting") {
      throw new TaskError(
        task.state === "dropped" ? "That task was dropped." : "That task has already been taken up by a Duck.",
        409,
      );
    }
    const override = body.place !== undefined ? this.cleanPlace(projectId, body.place) : undefined;
    this.host.busy.add(taskId);
    try {
      if (action === "go" || action === "allow" || action === "new") {
        // Taking a suggestion up makes it a Task; the person's trim is what the Duck is sent.
        delete task.proposed;
        delete task.approval;
        if (body.messageIds !== undefined) this.trim(task, body.messageIds);
        // A role the person named for the Duck this starts (never checked here: an unknown one starts with none).
        if (typeof body.role === "string" && body.role.trim()) task.role = body.role.trim();
      }
      switch (action) {
        case "reroute":
          return this.reroute(projectId, task, body.duckId as string | undefined);
        case "approve": {
          // The Owner lets a Member's Task go ahead: it proceeds like the Owner's own, started at once if it can be.
          if (!task.approval) throw new TaskError("That task is not waiting for approval.", 409);
          // Its routing may still be running; the destination it names is what starts.
          const routing = this.host.routings.get(task.id);
          if (routing) await routing;
          const fresh = this.host.get(taskId)?.task ?? task;
          delete fresh.approval;
          if (this.host.hasDestination(fresh) && !this.host.rules(projectId).askBeforeStarting) fresh.inLine = true;
          const approved = this.host.save(projectId, fresh);
          // After this call lets go of the Task, or the line would find it busy.
          if (approved.inLine) queueMicrotask(() => this.host.startSoon(projectId));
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
          return this.host.save(projectId, task);
        }
        case "drop": {
          const was = task.state as TaskState;
          const sid = task.handedTo?.sessionId;
          task.state = "dropped";
          delete task.stopped;
          delete task.paused;
          delete task.needsYou;
          delete task.inLine;
          delete task.approval;
          const dropped = this.host.save(projectId, task);
          // A dropped working Task frees its Duck, and the Duck is told (it stops at its next turn).
          this.host.startWaiting(projectId);
          if (was === "working" && sid) {
            void this.host.o
              .send(
                sid,
                `[Room] The task "${task.title}" was dropped. Stop work on it unless you are asked to continue.`,
              )
              .catch((error) => logger.warn("task drop notice failed", { error: String(error) }));
          }
          return dropped;
        }
        case "deny":
          if (task.claim?.status !== "asking") throw new TaskError("No Duck is asking to take this task.", 409);
          task.claim.status = "denied";
          return this.host.save(projectId, task);
        case "allow": {
          if (task.claim?.status !== "asking") throw new TaskError("No Duck is asking to take this task.", 409);
          const claimer = this.host.o.store.getSession(task.claim.sessionId);
          const duck = claimer ? this.host.o.room.duckOfSession(claimer) : null;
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
          if (done.claim) done.claim.status = "allowed";
          return this.host.save(projectId, done);
        }
        case "go": {
          let duck: DuckRow | null = null;
          let place = override;
          let pinned = override !== undefined;
          if (typeof body.duckId === "string") {
            duck = this.host.o.store.duckRow(body.duckId);
            if (!duck || duck.projectId !== projectId) throw new TaskError("That duck isn't in this pond.", 409);
          } else {
            const id = (body.sessionId as string | undefined) ?? task.suggestion?.sessionId;
            if (id) {
              const s = this.host.o.store.getSession(id);
              const inPond =
                s &&
                !s.archivedAt &&
                this.host.o.room.candidates(projectId, Infinity).some((c) => c.session.id === s.id);
              if (!s || !inPond) throw new TaskError("That thread isn't available in this pond any more.", 409);
              duck = this.host.o.room.duckOfSession(s);
              // The person picked that very thread: it continues there, wherever it is.
              if (!pinned && body.sessionId !== undefined) {
                place = this.host.o.room.placeOf(s);
                pinned = true;
              }
            } else if (task.suggestion?.duckId) {
              duck = this.host.o.store.duckRow(task.suggestion.duckId);
            }
          }
          if (!duck) throw new TaskError("There is no thread to send this to; start a new one.", 409);
          const cur = duck.currentSessionId ? this.host.o.store.getSession(duck.currentSessionId) : null;
          return this.host.save(
            projectId,
            await this.handTo(projectId, task, duck, pinned ? place : this.placeFor(projectId, task, duck, cur)),
          );
        }
        default: {
          const project = this.host.o.store.getProject(projectId);
          if (!project) throw new TaskError("No such pond.", 404);
          let duck: DuckRow | null = null;
          if (typeof body.duckId === "string") {
            duck = this.host.o.store.duckRow(body.duckId);
            if (!duck || duck.projectId !== projectId) throw new TaskError("That duck isn't in this pond.", 409);
          } else {
            duck = this.host.o.store.createDuck({ projectId, name: this.freshDuckName(projectId, task.text) });
          }
          const cur = duck.currentSessionId ? this.host.o.store.getSession(duck.currentSessionId) : null;
          // "New": always a session of its own, in the chosen place, even for a duck that works elsewhere.
          const place = override ?? this.placeFor(projectId, task, duck, cur, true);
          return this.host.save(projectId, await this.startFor(projectId, task, duck, place, cur));
        }
      }
    } finally {
      this.host.busy.delete(taskId);
    }
  }

  /**
   * The person's one tap on the routing line: give the waiting Task to another Duck, or (no `duckId`) to a new one.
   * Nothing starts; Go does that. The person's choice is final, the decider does not overrule it.
   */
  reroute(projectId: string, task: RoomTask, duckId: string | undefined, why = "you chose it"): RoomTask {
    const at = this.host.now();
    delete task.suggestion;
    delete task.place;
    if (duckId === undefined) {
      task.routing = { kind: "hatch", reason: "you chose a new Duck", by: "person", at };
      const branch = this.host.o.newBranch?.(projectId, task.text);
      if (branch && this.host.o.store.getProject(projectId)?.kind !== "folder") task.place = { kind: "new", branch };
      return this.enterLine(projectId, task);
    }
    const duck = this.host.o.store.duckRow(duckId);
    if (!duck || duck.projectId !== projectId) throw new TaskError("That duck isn't in this pond.", 409);
    const session = duck.currentSessionId ? this.host.o.store.getSession(duck.currentSessionId) : null;
    const live = session && !session.archivedAt ? session : null;
    const reason = why;
    const state = this.host.o.room.duckView(duck).state;
    task.suggestion = ref({ duck, session: live, state, score: 0, reason, pitch: reason });
    task.routing = {
      kind: "duck",
      duckId: duck.id,
      name: duck.name ?? live?.title ?? "Duck",
      reason,
      by: "person",
      at,
    };
    const place = this.host.choosePlace(projectId, task.text, duck, live);
    if (place) task.place = place;
    return this.enterLine(projectId, task);
  }

  /** A re-routed Task that is not waiting for the person starts the way a routed one does. */
  private enterLine(projectId: string, task: RoomTask): RoomTask {
    if (
      !task.proposed &&
      !task.approval &&
      this.host.hasDestination(task) &&
      !this.host.rules(projectId).askBeforeStarting
    )
      task.inLine = true;
    const saved = this.host.save(projectId, task);
    if (saved.inLine) this.host.startSoon(projectId);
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
    if (stored?.kind === "new" && this.host.o.checkBranch) {
      // The branch was free when the task was made; take another one if it is not any more.
      try {
        return { kind: "new", branch: this.host.o.checkBranch(projectId, stored.branch) };
      } catch {
        const fresh = this.host.o.newBranch?.(projectId, task.text);
        return fresh ? { kind: "new", branch: fresh } : undefined;
      }
    }
    if (stored && !forceNew) return stored;
    if (forceNew) {
      const project = this.host.o.store.getProject(projectId);
      if (!project || project.kind === "folder") return undefined;
      const branch = this.host.o.newBranch?.(projectId, task.text);
      return branch ? { kind: "new", branch } : undefined;
    }
    return this.host.choosePlace(projectId, task.text, duck, cur);
  }

  private freshDuckName(projectId: string, text: string): string {
    const taken = new Set(this.host.o.store.listDucks(projectId).map((d) => (d.name ?? "").toLowerCase()));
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
    const to = task.handedTo;
    if (!to || !task.plan) throw new TaskError("That task has no plan waiting for approval.", 409);
    const prior = task.plan.priorMode ?? TASK_CHAT_MODE;
    try {
      await this.host.o.setMode?.(to.sessionId, prior);
      await this.host.o.send(to.sessionId, "Plan approved. Go ahead.");
    } catch (error) {
      await this.host.o.setMode?.(to.sessionId, "plan").catch(() => undefined);
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
    task.plan = { ...task.plan, state: "approved" };
    delete to.turnId;
    task.resumedAt = this.host.now();
    task.updatedAt = task.resumedAt;
    return this.host.save(projectId, task);
  }

  /**
   * Continue on a Task a person stopped: the Duck still holds it, so it is told once to carry on, and the next turn
   * its chat starts is followed as the Task's. A send that fails leaves the Task stopped.
   */
  private async continueStopped(projectId: string, task: RoomTask): Promise<RoomTask> {
    const to = task.handedTo;
    if (!to) throw new TaskError("That task is not stopped.", 409);
    const by = task.stopped?.by;
    try {
      await this.host.o.send(
        to.sessionId,
        `[Room] The task "${task.title}" was stopped${by ? ` by ${by}` : ""}. Continue it where you left off.`,
      );
    } catch (error) {
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
    delete task.stopped;
    // 19.17: Continue starts the failure count again.
    delete task.failures;
    delete task.needsYou;
    delete to.turnId;
    task.resumedAt = this.host.now();
    task.updatedAt = task.resumedAt;
    return this.host.save(projectId, task);
  }

  /**
   * 19.17 Pause: the Task is held. A working one's turn is ended the way Stop ends it (the host's interrupt, no name, so
   * the turn's end leaves the Task held, not blocked); a waiting one is simply kept out of the line.
   */
  private async pause(projectId: string, task: RoomTask): Promise<RoomTask> {
    task.paused = { at: this.host.now() };
    const saved = this.host.save(projectId, task);
    const sid = task.state === "working" ? task.handedTo?.sessionId : undefined;
    if (sid && this.host.o.interrupt) {
      try {
        await this.host.o.interrupt(sid);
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
      delete task.paused;
      const saved = this.host.save(projectId, task);
      if (saved.inLine) queueMicrotask(() => this.host.startSoon(projectId));
      return saved;
    }
    const again = task.state === "blocked";
    try {
      await this.host.o.send(
        to.sessionId,
        `[Room] The task "${task.title}" was ${again ? "blocked" : "paused"}. ${again ? "Try it again" : "Continue it where you left off"}.`,
      );
    } catch (error) {
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
    delete task.paused;
    delete task.stopped;
    delete task.needsYou;
    delete to.turnId;
    task.state = "working";
    task.resumedAt = this.host.now();
    task.updatedAt = task.resumedAt;
    return this.host.save(projectId, task);
  }

  /**
   * The Room post a Task's first turn links back to: the message that made it, when that message @mentions the Duck it
   * goes to (a mention hand-off), like a plain mention's nudge does (16.1b). Read from the stored message, so it holds
   * after a restart or a wait.
   */
  private fromRoomFor(task: RoomTask, duck: DuckRow): { postId: string; threadId?: string } | undefined {
    const post = this.host.o.store.roomPostById(task.messageId);
    if (!post || post.kind !== "message" || post.authorKind === "squeak") return undefined;
    // 21.2 (flag `roomPostThreads`): the Duck's turn on a Task belongs to the Task's thread.
    if (flag("roomPostThreads")) return { postId: post.id, threadId: post.id };
    const title = duck.currentSessionId ? this.host.o.store.getSession(duck.currentSessionId)?.title : null;
    return mentionedToken(post.text, duckMentionTokens(duck, title)) ? { postId: post.id } : undefined;
  }

  /** Hands the task to `duck`: the next turn of its current chat when that is in the place, else a fresh session there. */
  private async handTo(
    projectId: string,
    task: RoomTask,
    duck: DuckRow,
    place: TaskPlace | undefined,
  ): Promise<RoomTask> {
    const cur = duck.currentSessionId ? this.host.o.store.getSession(duck.currentSessionId) : null;
    const live = cur && !cur.archivedAt ? cur : null;
    const inPlace = live && (!place || (place.kind === "stream" && live.workspaceId === place.workspaceId));
    if (!inPlace) return this.startFor(projectId, task, duck, place, live);
    const s = live;
    // 21.14: a plan-first Task holds its Duck in plan mode until a person approves the plan.
    const holds = planFirstOn(task) && !!this.host.o.setMode;
    task.state = "working";
    task.handedTo = { sessionId: s.id, duckId: duck.id, title: this.host.o.room.duckName(s), newThread: false };
    task.updatedAt = this.host.now();
    // A task handed to a Closed Duck opens it.
    this.host.o.room.setOpenById(duck.id, true);
    try {
      const fromRoom = this.fromRoomFor(task, duck);
      if (holds) await this.host.o.setMode!(s.id, "plan");
      await this.host.o.send(
        s.id,
        this.host.briefingOf(projectId, task, duck) + this.attachLines(projectId, task, s.cwd),
        ...(fromRoom ? [{ fromRoom }] : []),
      );
    } catch (error) {
      delete task.handedTo;
      task.state = "waiting";
      throw new TaskError(error instanceof Error ? error.message : "Could not send it.", 409);
    }
    if (holds) task.plan = { state: "proposed", priorMode: s.permissionMode };
    this.host.save(projectId, task);
    this.host.pickedUp(task);
    return this.host.reconcileTask(projectId, task);
  }

  private hasAttachments(task: RoomTask): boolean {
    const c = this.host.o.room.attachments.counts(task.messageId);
    return c.images + c.files > 0;
  }

  /** The attachment lines of the task's message, copied under `cwd` the way a chat's are; a failure refuses the send. */
  private attachLines(projectId: string, task: RoomTask, cwd: string): string {
    try {
      return this.host.o.room.attachments.forTurn(projectId, task.messageId, cwd);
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
      const roles = this.host.o.roles?.(projectId) ?? [];
      return (await this.host.decider.pickRole(task.text, roles)) ?? undefined;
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
    if (cur && !cur.archivedAt && this.host.o.room.duckView(duck).state !== "idle") {
      const name = duck.name ?? this.host.o.room.duckName(cur);
      throw new TaskError(`${name} is busy in another stream; wait for it to finish, or let it claim this after.`, 409);
    }
    this.host.o.room.setOpenById(duck.id, true);
    // 21.14: only a Duck started with the host's own start can be held in plan mode from its first turn.
    const holds = planFirstOn(task) && !!this.host.o.start && !!this.host.o.setMode;
    const role = this.host.o.start ? await this.roleFor(projectId, task) : undefined;
    let child: SessionRow;
    const fromRoom = this.fromRoomFor(task, duck);
    try {
      if (this.host.o.start) {
        child = await this.host.o.start({
          projectId,
          duck,
          ...(place ? { place } : {}),
          ...(role ? { role } : {}),
          ...(fromRoom ? { fromRoom } : {}),
          ...(holds ? { permissionMode: "plan" } : {}),
          text: this.host.briefingOf(projectId, task, duck),
          title: task.title,
          ...(this.hasAttachments(task) ? { attach: (cwd: string) => this.attachLines(projectId, task, cwd) } : {}),
        });
      } else {
        child = await this.host.o.newThread(
          projectId,
          this.host.briefingOf(projectId, task, duck),
          task.title,
          this.hasAttachments(task) ? (cwd) => this.attachLines(projectId, task, cwd) : undefined,
        );
        this.host.o.store.attachSessionToDuck(duck.id, child.id);
      }
    } catch (error) {
      if (error instanceof TaskError) throw error;
      throw new TaskError(error instanceof Error ? error.message : "Could not start a thread.", 409);
    }
    this.host.o.store.attachSessionToDuck(duck.id, child.id);
    // A new thread is a turn: a Closed Duck given the task opens (it emits when the flag changes).
    this.host.o.room.setOpenById(duck.id, true);
    this.host.o.room.emitDuck(duck.id);
    task.state = "working";
    task.handedTo = {
      sessionId: child.id,
      duckId: duck.id,
      title: child.title ?? task.title,
      newThread: true,
    };
    if (place) task.place = place;
    if (holds) task.plan = { state: "proposed", priorMode: TASK_CHAT_MODE };
    this.host.save(projectId, task);
    this.host.pickedUp(task);
    return this.host.reconcileTask(projectId, task);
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
      const ws = this.host.o.store.getWorkspace(o.workspaceId);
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
      const project = this.host.o.store.getProject(projectId);
      if (project?.kind === "folder") throw new TaskError("This pond has no streams to start in.", 409);
      return {
        kind: "new",
        branch: this.host.o.checkBranch ? this.host.o.checkBranch(projectId, o.branch) : o.branch.trim(),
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
