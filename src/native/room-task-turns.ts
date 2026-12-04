// Following a Task's handed turn: binding the working Task to the turn its text started, ending it done or blocked, a
// stopped turn kept held, a turn that never showed up, and the one Room message a finished turn gets (05.5, moved out of
// room-tasks.ts). It owns no state: the Tasks are the `TaskBook`'s, what a turn's end does to one is room-task-lifecycle.ts.

import { isBusyStatus } from "../shared/chat-status.js";
import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { pondOf } from "./pond-of.js";
import { stripAttachmentLines } from "./room-attachments.js";
import { FINISH_ID_PREFIX, writeFinishLine, type FinishWriterPort } from "./room-finish.js";
import type { TaskBook } from "./room-task-book.js";
import { apply, unboundDue } from "./room-task-lifecycle.js";
import type { RoomTask, RoomTasksOptions } from "./room-task-types.js";
import { oneLine, type TurnBase } from "./room-turns.js";

export class TaskTurns {
  constructor(
    private readonly o: RoomTasksOptions,
    private readonly book: TaskBook,
  ) {}

  /**
   * A person pressed Stop on this chat (08.5): every working Task it holds is marked stopped by them, so the turn
   * ending as a stop leaves it held instead of blocked. Other ways a turn is stopped (a steer, an archive) pass no name.
   */
  noteStopped(sessionId: string, by: string): void {
    for (const [projectId, task] of this.activeFor(sessionId)) {
      apply(task, { type: "stop", by, at: this.book.now() });
      this.book.save(projectId, task);
    }
  }

  reconcileSession(sessionId: string): void {
    const s = this.o.store.getSession(sessionId);
    if (!s) return;
    for (const [projectId, task] of this.activeFor(sessionId)) this.reconcileTask(projectId, task);
  }

  activeFor(sessionId: string): Array<[string, RoomTask]> {
    const out: Array<[string, RoomTask]> = [];
    for (const p of this.o.store.listProjects()) {
      for (const r of this.o.store.roomTaskRows(p.id)) {
        const j = JSON.parse(r.data) as RoomTask;
        if (j.state === "working" && j.handedTo?.sessionId === sessionId) out.push([p.id, j]);
      }
    }
    return out;
  }

  /** No turn matched a working Task: once its chat has stopped for `TASK_UNBOUND_MS` it did not finish, so it is blocked. */
  private settleUnbound(projectId: string, task: RoomTask): RoomTask {
    const to = task.handedTo;
    if (!to || !unboundDue(task, this.book.now())) return task;
    const session = this.o.store.getSession(to.sessionId);
    if (session && !session.archivedAt && isBusyStatus(session.status)) return task;
    apply(task, { type: "unbound" });
    return this.book.save(projectId, task);
  }

  /** Binds a working Task to the turn its text started, and follows that turn to its end. Saves only on change. */
  reconcileTask(projectId: string, task: RoomTask): RoomTask {
    const to = task.handedTo;
    if (!to || task.state !== "working") return task;
    const turns = this.o.room.sessionTurns(to.sessionId);
    const want = oneLine(task.text);
    const taken = new Set(
      this.o.store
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
    if (turn.endedAt !== undefined) {
      const effects = apply(task, {
        type: "turn-ended",
        outcome: turn.outcome,
        ...(turn.reply ? { reply: turn.reply } : {}),
        taskPause: flag("taskPause"),
        now: this.book.now(),
      });
      for (const e of effects) {
        if (e.type === "done-now") {
          try {
            // 19.2: ✅ on the card instead of a "finished" line.
            this.o.room.react(task.messageId, to.duckId ?? to.sessionId, "✅");
            this.o.onTaskDone?.(to.sessionId);
          } catch {
            // a title is never worth a Task's bookkeeping
          }
        } else if (e.type === "settle-finish") this.settleFinish(projectId, task, turn);
      }
    }
    return JSON.stringify(task) === before ? task : this.book.save(projectId, task);
  }

  /**
   * A finished Task's one Room message. The Duck's own (posted during the turn) is the Task's summary; when it posted
   * none, the host writes one from the turn's result on the Duck's behalf, once, and the Task's summary fills in place.
   */
  private settleFinish(projectId: string, task: RoomTask, turn: TurnBase): void {
    const to = task.handedTo;
    if (!to || turn.endedAt === undefined) return;
    const own = this.o.store.duckRoomPosts(to.sessionId, turn.startedAt, turn.endedAt + 5_000).at(-1);
    if (own) {
      task.summary = own.text;
      return;
    }
    const reply = turn.reply?.trim();
    const writers = this.o.finishWriters;
    if (!reply || !writers?.length) return;
    const run = this.writeFinishFor(projectId, task.id, to.sessionId, task.text, reply, writers).finally(() =>
      this.book.inflight.delete(run),
    );
    this.book.inflight.add(run);
  }

  /**
   * A finished turn that began in the Room and is no Task (an @mention, a comment on a plan): the person asked in the
   * Room, so the answer goes back there. The Duck's own post during the turn is the answer; without one the host writes
   * it from the turn's reply on the Duck's behalf, once. The Duck's chat keeps the full turn.
   */
  settleRoomTurn(sessionId: string, turnId: string): void {
    const writers = this.o.finishWriters;
    if (!writers?.length) return;
    const turn = this.o.room.sessionTurns(sessionId).find((t) => t.turnId === turnId);
    if (!turn?.room || turn.endedAt === undefined || turn.outcome !== "finished") return;
    const reply = turn.reply?.trim();
    if (!reply) return;
    const s = this.o.store.getSession(sessionId);
    const project = s ? pondOf(this.o.store, s, { lenient: true }) : null;
    if (!s || !project) return;
    const key = `${sessionId}:${turnId}`;
    // A Task's turn is settled with its Task.
    for (const r of this.o.store.roomTaskRows(project.id)) {
      if ((JSON.parse(r.data) as RoomTask).handedTo?.turnId === key) return;
    }
    if (this.o.store.duckRoomPosts(sessionId, turn.startedAt, turn.endedAt + 5_000).length > 0) return;
    // The asking message, not the "[Room] Name mentioned you:" line the Duck was woken with.
    const asked = this.o.store
      .roomPosts(project.id, { limit: 30 })
      .filter((p) => p.authorKind === "person" && p.kind === "message" && p.at <= turn.startedAt + 2_000)
      .at(-1);
    // 21.2: the answer to a thread reply goes back into that thread.
    const threadOf = this.o.room.activeThreadOf(sessionId);
    const run = this.writeFinishFor(
      project.id,
      `t:${key}`,
      sessionId,
      asked?.text ?? turn.prompt,
      reply,
      writers,
      threadOf,
    ).finally(() => this.book.inflight.delete(run));
    this.book.inflight.add(run);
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
      if (this.o.store.roomPostById(id)) return;
      const line = await writeFinishLine(writers, { task, reply }, this.o.finishTimeoutMs ?? 12_000, (error) =>
        logger.warn("finish message failed", { error: error instanceof Error ? error.message : String(error) }),
      );
      if (!line) return;
      const { text, card } = line;
      const s = this.o.store.getSession(sessionId);
      if (!s) return;
      this.o.room.post({
        id,
        projectId,
        author: { kind: "agent", id: s.id, name: this.o.room.duckName(s) },
        sessionId: s.id,
        kind: "message",
        text,
        ...(card ? { card } : {}),
        ...(threadOf ? { threadOf } : {}),
        // Squeak wrote it for the Duck: it must not wake anyone it names.
        noWake: true,
      });
      const fresh = this.book.get(taskId);
      if (fresh && !fresh.task.summary) {
        fresh.task.summary = card?.headline ?? text;
        this.book.save(projectId, fresh.task);
      }
    } catch (error) {
      logger.warn("finish message skipped", { error: String(error) });
    }
  }
}
