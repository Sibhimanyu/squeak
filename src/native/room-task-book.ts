// The Task store every Task helper shares: read a Task, save it (and tell the listeners), the clock, and the sets of
// work in flight. RoomTasks makes one and hands it to the actions, the turns, the router and the line, so none of them
// carries its own copy of get, save and now.

import { DEFAULT_MAX_WORKING_DUCKS } from "./project-settings.js";
import type { RoomTask, RoomTasksOptions, StartRules } from "./room-task-types.js";

export class TaskBook {
  /** Tasks being handed over right now (an action on one is refused). */
  readonly busy = new Set<string>();
  /** Tasks whose routing is still being decided; an action on one waits for it. */
  readonly routings = new Map<string, Promise<void>>();
  /** Background work in flight (routing, finish writers, the line); `idle()` waits on it. */
  readonly inflight = new Set<Promise<void>>();

  constructor(
    private readonly o: RoomTasksOptions,
    private readonly now_: () => number,
    /** Told after every save (RoomTasks emits its `task` event from it). */
    private readonly saved: (projectId: string, task: RoomTask) => void,
  ) {}

  now(): number {
    return this.now_();
  }

  get(id: string): { task: RoomTask; projectId: string } | null {
    const r = this.o.store.roomTaskRow(id);
    return r ? { task: JSON.parse(r.data) as RoomTask, projectId: r.projectId } : null;
  }

  save(projectId: string, task: RoomTask): RoomTask {
    task.updatedAt = Math.max(this.now(), task.updatedAt);
    this.o.store.saveRoomTask({
      id: task.id,
      projectId,
      messageId: task.messageId,
      data: JSON.stringify(task),
      updatedAt: task.updatedAt,
    });
    this.saved(projectId, task);
    return task;
  }

  /** The Pond's start rules; absent means the defaults (start at once, 4 working Ducks). */
  rules(projectId: string): StartRules {
    return this.o.settings?.(projectId) ?? { askBeforeStarting: false, maxWorkingDucks: DEFAULT_MAX_WORKING_DUCKS };
  }

  /**
   * THE START SEAM. A Task has a destination when the router (routeFor today, a decider later) named a Duck for it.
   * Anything that sets `suggestion` before this point plugs in; the person's own Go/New never reaches here.
   */
  hasDestination(task: RoomTask): boolean {
    if (task.routing?.kind === "hatch" && !task.suggestion) return true;
    return !!task.suggestion?.duckId && !!this.o.store.duckRow(task.suggestion.duckId);
  }
}
