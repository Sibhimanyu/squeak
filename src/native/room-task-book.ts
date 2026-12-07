// The Task store every Task helper shares: read a Task, the clock, and the sets of work in flight. A Task row is a
// PROJECTION of WorkState's TaskRec: the WorkState shell writes it (`persist`, in the same transaction as `work_state`)
// and tells `subscribe`rs (`announce`); no helper saves a Task, they send WorkState facts. The one other writer is the
// legacy card migrations and WorkUnits' ledger (`commit`, absorb links with it), whose rows WorkState then adopts.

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

  /** Set by the WorkState shell: WorkState adopts rows another writer (`commit`) wrote, so its record follows the row. */
  adopt: ((tasks: readonly TaskSaved[]) => void) | undefined;

  /**
   * The projection write: each Task's row, inside whatever transaction is open (the shell's, with `work_state`). The
   * tables come first: one made inside a transaction that rolls back is gone while the store believes it exists.
   * Called by the WorkState shell only.
   */
  persist(tasks: readonly TaskSaved[]): void {
    for (const { projectId, task } of tasks) {
      this.o.store.saveRoomTask({
        id: task.id,
        projectId,
        messageId: task.messageId,
        data: JSON.stringify(task),
        updatedAt: task.updatedAt,
      });
    }
  }

  /** Tells every subscriber of each Task written (after the commit and after WorkState holds the new record). */
  announce(tasks: readonly TaskSaved[]): void {
    for (const e of tasks) for (const fn of [...this.listeners]) fn(e);
  }

  /**
   * The legacy card migrations' and WorkUnits' write: the Tasks, the absorb links and `within` land in one transaction (a
   * throw rolls all back), subscribers hear of each Task, and WorkState adopts the rows. A Task is written as given.
   */
  commit(change: TaskCommit): void {
    const store = this.o.store;
    store.ensureRoomCardTables();
    store.transaction(() => {
      this.persist(change.tasks);
      for (const l of change.link ?? []) store.absorbRoomPosts(l.taskId, [...l.postIds]);
      change.within?.();
    });
    this.adopt?.(change.tasks);
    this.announce(change.tasks);
  }

  now(): number {
    return this.now_();
  }

  get(id: string): { task: RoomTask; projectId: string } | null {
    const r = this.o.store.roomTaskRow(id);
    return r ? { task: JSON.parse(r.data) as RoomTask, projectId: r.projectId } : null;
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
