// Following a Task's handed turn: binding the working Task to the turn its text started, ending it done or blocked, a
// stopped turn kept held, a turn that never showed up, and the one Room message a finished turn gets (05.5, moved out of
// room-tasks.ts). It owns no state beyond what RoomTasks passes through `TaskTurnsHost`.

import { isBusyStatus } from "../shared/chat-status.js";
import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { pondOf } from "./pond-of.js";
import { stripAttachmentLines } from "./room-attachments.js";
import { FINISH_ID_PREFIX, writeFinishLine, type FinishWriterPort } from "./room-finish.js";
import { FAILURES_NEEDING_YOU, TASK_UNBOUND_MS, type RoomTask, type RoomTasksOptions } from "./room-task-types.js";
import { firstSentence, oneLine, type TurnBase } from "./room-turns.js";
import type { TaskState } from "../shared/room-documents.js";

/** What following a turn asks of the RoomTasks that owns the Tasks. */
export interface TaskTurnsHost {
  o: RoomTasksOptions;
  /** Background work in flight (the finish writers); `idle()` waits on it. */
  inflight: Set<Promise<void>>;
  now(): number;
  get(id: string): { task: RoomTask; projectId: string } | null;
  save(projectId: string, task: RoomTask): RoomTask;
}

export class TaskTurns {
  constructor(private readonly host: TaskTurnsHost) {}

  /**
   * A person pressed Stop on this chat (08.5): every working Task it holds is marked stopped by them, so the turn
   * ending as a stop leaves it held instead of blocked. Other ways a turn is stopped (a steer, an archive) pass no name.
   */
  noteStopped(sessionId: string, by: string): void {
    for (const [projectId, task] of this.activeFor(sessionId)) {
      task.stopped = { by, at: this.host.now() };
      this.host.save(projectId, task);
    }
  }

  reconcileSession(sessionId: string): void {
    const s = this.host.o.store.getSession(sessionId);
    if (!s) return;
    for (const [projectId, task] of this.activeFor(sessionId)) this.reconcileTask(projectId, task);
  }

  activeFor(sessionId: string): Array<[string, RoomTask]> {
    const out: Array<[string, RoomTask]> = [];
    for (const p of this.host.o.store.listProjects()) {
      for (const r of this.host.o.store.roomTaskRows(p.id)) {
        const j = JSON.parse(r.data) as RoomTask;
        if (j.state === "working" && j.handedTo?.sessionId === sessionId) out.push([p.id, j]);
      }
    }
    return out;
  }

  /** No turn matched a working Task: once its chat has stopped for `TASK_UNBOUND_MS` it did not finish, so it is blocked. */
  private settleUnbound(projectId: string, task: RoomTask): RoomTask {
    const to = task.handedTo;
    if (
      !to ||
      task.state !== "working" ||
      task.stopped ||
      task.paused ||
      this.host.now() - task.updatedAt < TASK_UNBOUND_MS
    )
      return task;
    const session = this.host.o.store.getSession(to.sessionId);
    if (session && !session.archivedAt && isBusyStatus(session.status)) return task;
    task.state = "blocked";
    return this.host.save(projectId, task);
  }

  /** Binds a working Task to the turn its text started, and follows that turn to its end. Saves only on change. */
  reconcileTask(projectId: string, task: RoomTask): RoomTask {
    const to = task.handedTo;
    if (!to || task.state !== "working") return task;
    const turns = this.host.o.room.sessionTurns(to.sessionId);
    const want = oneLine(task.text);
    const taken = new Set(
      this.host.o.store
        .roomTaskRows(projectId)
        .map((r) => (JSON.parse(r.data) as RoomTask).handedTo?.turnId)
        .filter((x): x is string => !!x),
    );
    const turn = to.turnId
      ? turns.find((t) => `${to.sessionId}:${t.turnId}` === to.turnId)
      : turns.find(
          (t) =>
            t.startedAt >= task.updatedAt - 10_000 &&
            (task.resumedAt !== undefined || oneLine(stripAttachmentLines(t.prompt)) === want) &&
            !taken.has(`${to.sessionId}:${t.turnId}`),
        );
    if (!turn) return this.settleUnbound(projectId, task);
    const before = JSON.stringify(task);
    to.turnId = `${to.sessionId}:${turn.turnId}`;
    delete task.resumedAt;
    // 21.14: the Duck's plan turn ending is not the Task finishing; the Task stays held until a person approves the plan.
    if (turn.endedAt !== undefined && task.plan?.state === "proposed") {
      return JSON.stringify(task) === before ? task : this.host.save(projectId, task);
    }
    if (turn.endedAt !== undefined) {
      const was = task.state as TaskState;
      // A turn a person stopped leaves the Task held (still working, marked stopped), not blocked.
      // A paused Task is held like a stopped one (19.17).
      const held = task.stopped || (flag("taskPause") && task.paused);
      task.state = turn.outcome === "finished" ? "done" : held ? "working" : "blocked";
      if (task.state === "done") delete task.stopped;
      if (flag("taskPause")) this.noteOutcome(task, turn.outcome);
      if (task.state === "done" && was !== "done") {
        try {
          // 19.2: ✅ on the card instead of a "finished" line.
          this.host.o.room.react(task.messageId, to.duckId ?? to.sessionId, "✅");
          this.host.o.onTaskDone?.(to.sessionId);
        } catch {
          // a title is never worth a Task's bookkeeping
        }
      }
      const outcome = turn.reply ? firstSentence(turn.reply) : "";
      if (outcome) task.result = outcome;
      if (task.state === "done") this.settleFinish(projectId, task, turn);
    }
    return JSON.stringify(task) === before ? task : this.host.save(projectId, task);
  }

  /** 19.17: counts failed turns in a row; the third is needs-you. A success clears both; a stop touches neither. */
  private noteOutcome(task: RoomTask, outcome: TurnBase["outcome"]): void {
    if (outcome === "finished") {
      delete task.failures;
      delete task.needsYou;
      delete task.paused;
    } else if (outcome === "error") {
      task.failures = (task.failures ?? 0) + 1;
      if (task.failures >= FAILURES_NEEDING_YOU) {
        const name = task.handedTo?.title?.trim() || "The Duck";
        task.needsYou = { reason: `${name} failed ${task.failures} times on this Task`, at: this.host.now() };
      }
    }
  }

  /**
   * A finished Task's one Room message. The Duck's own (posted during the turn) is the Task's summary; when it posted
   * none, the host writes one from the turn's result on the Duck's behalf, once, and the Task's summary fills in place.
   */
  private settleFinish(projectId: string, task: RoomTask, turn: TurnBase): void {
    const to = task.handedTo;
    if (!to || turn.endedAt === undefined) return;
    const own = this.host.o.store.duckRoomPosts(to.sessionId, turn.startedAt, turn.endedAt + 5_000).at(-1);
    if (own) {
      task.summary = own.text;
      return;
    }
    const reply = turn.reply?.trim();
    const writers = this.host.o.finishWriters;
    if (!reply || !writers?.length) return;
    const run = this.writeFinishFor(projectId, task.id, to.sessionId, task.text, reply, writers).finally(() =>
      this.host.inflight.delete(run),
    );
    this.host.inflight.add(run);
  }

  /**
   * A finished turn that began in the Room and is no Task (an @mention, a comment on a plan): the person asked in the
   * Room, so the answer goes back there. The Duck's own post during the turn is the answer; without one the host writes
   * it from the turn's reply on the Duck's behalf, once. The Duck's chat keeps the full turn.
   */
  settleRoomTurn(sessionId: string, turnId: string): void {
    const writers = this.host.o.finishWriters;
    if (!writers?.length) return;
    const turn = this.host.o.room.sessionTurns(sessionId).find((t) => t.turnId === turnId);
    if (!turn?.room || turn.endedAt === undefined || turn.outcome !== "finished") return;
    const reply = turn.reply?.trim();
    if (!reply) return;
    const s = this.host.o.store.getSession(sessionId);
    const project = s ? pondOf(this.host.o.store, s, { lenient: true }) : null;
    if (!s || !project) return;
    const key = `${sessionId}:${turnId}`;
    // A Task's turn is settled with its Task.
    for (const r of this.host.o.store.roomTaskRows(project.id)) {
      if ((JSON.parse(r.data) as RoomTask).handedTo?.turnId === key) return;
    }
    if (this.host.o.store.duckRoomPosts(sessionId, turn.startedAt, turn.endedAt + 5_000).length > 0) return;
    // The asking message, not the "[Room] Name mentioned you:" line the Duck was woken with.
    const asked = this.host.o.store
      .roomPosts(project.id, { limit: 30 })
      .filter((p) => p.authorKind === "person" && p.kind === "message" && p.at <= turn.startedAt + 2_000)
      .at(-1);
    // 21.2: the answer to a thread reply goes back into that thread.
    const threadOf = this.host.o.room.activeThreadOf(sessionId);
    const run = this.writeFinishFor(
      project.id,
      `t:${key}`,
      sessionId,
      asked?.text ?? turn.prompt,
      reply,
      writers,
      threadOf,
    ).finally(() => this.host.inflight.delete(run));
    this.host.inflight.add(run);
  }

  private async writeFinishFor(
    projectId: string,
    taskId: string,
    sessionId: string,
    task: string,
    reply: string,
    writers: FinishWriterPort[],
    threadOf?: string,
  ): Promise<void> {
    try {
      const id = `${FINISH_ID_PREFIX}${taskId}`;
      if (this.host.o.store.roomPostById(id)) return;
      const line = await writeFinishLine(writers, { task, reply }, this.host.o.finishTimeoutMs ?? 12_000, (error) =>
        logger.warn("finish message failed", { error: error instanceof Error ? error.message : String(error) }),
      );
      if (!line) return;
      const { text, card } = line;
      const s = this.host.o.store.getSession(sessionId);
      if (!s) return;
      this.host.o.room.post({
        id,
        projectId,
        author: { kind: "agent", id: s.id, name: this.host.o.room.duckName(s) },
        sessionId: s.id,
        kind: "message",
        text,
        ...(card ? { card } : {}),
        ...(threadOf ? { threadOf } : {}),
        // Squeak wrote it for the Duck: it must not wake anyone it names.
        noWake: true,
      });
      const fresh = this.host.get(taskId);
      if (fresh && !fresh.task.summary) {
        fresh.task.summary = card?.headline ?? text;
        this.host.save(projectId, fresh.task);
      }
    } catch (error) {
      logger.warn("finish message skipped", { error: String(error) });
    }
  }
}
