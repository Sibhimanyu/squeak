// The Task store every Task helper shares: read a Task, save it, the clock, and the sets of work in flight. It is the ONE
// writer of Task rows and absorb links (`commit`; `save` is a commit of one Task) and tells `subscribe`rs after every
// commit. RoomTasks makes one and hands it to the actions, the turns, the router and the line, so none of them
// carries its own copy of get, save and now.

import { DEFAULT_MAX_WORKING_DUCKS } from "./project-settings.js";
import type { RoomTask, RoomTasksOptions, StartRules } from "./room-task-types.js";

/** A Task written, as the subscribers hear of it. */
export interface TaskSaved {
  projectId: string;
  task: RoomTask;
}

/** What one `commit` writes, together or not at all. */
export interface TaskCommit {
  tasks: readonly TaskSaved[];
  /** Posts a card replaced (`room_post_absorbed`): the feed no longer serves them, storage keeps them. */
  link?: readonly { taskId: string; postIds: readonly string[] }[];
  /** Runs inside the same transaction (a migration records its key here). */
  within?: () => void;
}

export class TaskBook {
  /** Tasks being handed over right now (an action on one is refused). */
  readonly busy = new Set<string>();
  /** Tasks whose routing is still being decided; an action on one waits for it. */
  readonly routings = new Map<string, Promise<void>>();
  /** Background work in flight (routing, finish writers, the line); `idle()` waits on it. */
  readonly inflight = new Set<Promise<void>>();

  private readonly listeners: Array<(e: TaskSaved) => void> = [];

  constructor(
    private readonly o: Pick<RoomTasksOptions, "store" | "settings">,
    private readonly now_: () => number,
    /** Told after every commit (RoomTasks emits its `task` event from it). */
    saved?: (projectId: string, task: RoomTask) => void,
  ) {
    if (saved) this.subscribe((e) => saved(e.projectId, e.task));
  }

  /** Told of every Task written, after the commit that wrote it. Returns the way to stop. */
  subscribe(fn: (e: TaskSaved) => void): () => void {
    this.listeners.push(fn);
    return () => {
      const i = this.listeners.indexOf(fn);
      if (i >= 0) this.listeners.splice(i, 1);
    };
  }

  /**
   * THE ONLY WRITER of Task rows and absorb links: the Tasks, the links and `within` land in one transaction (a throw
   * rolls all back), then every subscriber hears of each Task. The Task is written as given: no `updatedAt` bump (a
   * migration keeps the time of the posts it folds; `save` bumps).
   */
  commit(change: TaskCommit): void {
    const store = this.o.store;
    // The tables first: one made inside a transaction that rolls back is gone while the store believes it exists.
    store.ensureRoomCardTables();
    store.transaction(() => {
      for (const { projectId, task } of change.tasks) {
        store.saveRoomTask({
          id: task.id,
          projectId,
          messageId: task.messageId,
          data: JSON.stringify(task),
          updatedAt: task.updatedAt,
        });
      }
      for (const l of change.link ?? []) store.absorbRoomPosts(l.taskId, [...l.postIds]);
      change.within?.();
    });
    for (const e of change.tasks) for (const fn of [...this.listeners]) fn(e);
  }

  now(): number {
    return this.now_();
  }

  get(id: string): { task: RoomTask; projectId: string } | null {
    const r = this.o.store.roomTaskRow(id);
    return r ? { task: JSON.parse(r.data) as RoomTask, projectId: r.projectId } : null;
  }

  save(projectId: string, task: RoomTask): RoomTask {
    task.updatedAt = Math.max(this.now(), task.updatedAt);
    this.commit({ tasks: [{ projectId, task }] });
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
