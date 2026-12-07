// How the Task helpers (the actions, the decisions, the router, the line, RoomTasks) change a Task: they send WorkState a
// fact and read the Task back. WorkState is the only writer; the `room_tasks` row is its projection. The helpers keep
// working on a Task object they hold (a copy of the row): `move` and `spec` refresh that copy from the row after the fact.

import type { RoomTask } from "./room-task-types.js";
import type { TaskBook } from "./room-task-book.js";
import type { TaskEvent } from "./work-state/moves.js";
import type { Routing, SpecPatch, WorkEffect, WorkState } from "./work-state/index.js";
import { SPEC_KEYS } from "./work-state/types.js";

export class TaskWrites {
  constructor(
    readonly work: WorkState,
    private readonly book: TaskBook,
  ) {}

  /** The Task's row, as WorkState last wrote it. */
  private row(id: string): RoomTask | null {
    return this.book.get(id)?.task ?? null;
  }

  /** `task` becomes what the row says, in place (the caller's references stay valid). */
  refresh(task: RoomTask): RoomTask {
    const row = this.row(task.id);
    if (!row) return task;
    const into = task as unknown as Record<string, unknown>;
    for (const k of Object.keys(into)) delete into[k];
    Object.assign(task, row);
    return task;
  }

  /** A move: `event` goes to WorkState verbatim. Returns its effects (the caller runs them); `task` is refreshed. */
  move(task: RoomTask, event: TaskEvent): WorkEffect[] {
    const { effects } = this.work.apply({ t: "move", task: task.id, event, at: this.book.now() });
    this.refresh(task);
    return effects;
  }

  /** The spec fields `task` (edited in place by the caller) now differs from its row in. Never a lifecycle field. */
  private diff(task: RoomTask): SpecPatch {
    const row = this.row(task.id);
    const patch: Record<string, unknown> = {};
    if (!row) return patch;
    const a = task as unknown as Record<string, unknown>;
    const b = row as unknown as Record<string, unknown>;
    for (const key of SPEC_KEYS) {
      if (JSON.stringify(a[key]) === JSON.stringify(b[key])) continue;
      patch[key] = a[key] === undefined ? null : a[key];
    }
    return patch as SpecPatch;
  }

  /** The spec edits the caller made on `task`, as one `spec` fact (none: nothing is sent). Returns the refreshed Task. */
  spec(task: RoomTask): RoomTask {
    const patch = this.diff(task);
    if (Object.keys(patch).length > 0) this.work.apply({ t: "spec", task: task.id, patch, at: this.book.now() });
    return this.refresh(task);
  }

  /** A spec patch the caller names (no local edit to diff). */
  patch(taskId: string, patch: SpecPatch): RoomTask | null {
    this.work.apply({ t: "spec", task: taskId, patch, at: this.book.now() });
    return this.row(taskId);
  }

  /** A new Task (`task.made`); fields a fresh Task takes beyond its spec (split paths…) follow as one `spec` fact. */
  made(projectId: string, task: RoomTask): RoomTask {
    this.work.apply({
      t: "task.made",
      pond: projectId,
      task: task.id,
      spec: {
        messageId: task.messageId,
        text: task.text,
        title: task.title,
        ...(task.proposed ? { proposed: true } : {}),
        ...(task.approval ? { approval: task.approval } : {}),
        ...(task.parentTaskId ? { parentTaskId: task.parentTaskId } : {}),
        discussion: task.discussion,
        createdAt: task.createdAt,
        origin: "task",
      },
      at: task.updatedAt,
    });
    return this.spec(task);
  }

  /** The decider's or a person's routing: the routing line, the suggestion, the place… in one `routed` fact. */
  routed(task: RoomTask): RoomTask {
    const patch = this.diff(task);
    const r = task.routing;
    if (!r) return this.spec(task);
    const route: Routing = {
      duck: r.kind === "hatch" ? "new" : "existing",
      duckId: r.duckId ?? "",
      reason: r.reason,
      by: r.by,
    };
    this.work.apply({ t: "routed", task: task.id, route, patch, at: this.book.now() });
    return this.refresh(task);
  }
}
