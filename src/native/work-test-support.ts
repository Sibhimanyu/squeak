// Test support for the Task suites: a turn is a fact WorkState hears through its ports, so a test that appends to a chat's
// timeline log says so (`feedTimeline`) the way the host's event does in production. No live machine, no timers.

import type { TimelineEvent } from "../shared/timeline-event.js";
import type { RoomTask, RoomTasks } from "./room-tasks.js";
import type { NativeStore } from "./store.js";

/**
 * Replays `session`'s log past WorkState's cursor into its timeline port: what `host.on("event")` does as the events
 * come. A turn that carries no origin is stamped with the Task the chat holds (what the Task's own send stamps).
 */
export function feedTimeline(tasks: RoomTasks, store: NativeStore, session: string): void {
  const cursor = store.workTables().cursor(session) ?? 0;
  for (const e of store.timelineLog().after(session, cursor, 10_000)) {
    let event: TimelineEvent = e;
    if (e.type === "turn.started" && !(e as { origin?: unknown }).origin) {
      const held = tasks.workingTaskOf(session);
      if (held && !(e as { fromRoom?: unknown }).fromRoom) {
        event = { ...e, origin: { kind: "task", taskId: held.task.id } } as TimelineEvent;
      }
    }
    tasks.workShell.ports.timeline(session, event);
  }
}

/** What `reconcileTask` was: feed the Task's chat, then read the Task back. */
export function reconcile(tasks: RoomTasks, store: NativeStore, task: RoomTask): RoomTask {
  const session = task.handedTo?.sessionId;
  if (session) feedTimeline(tasks, store, session);
  return tasks.get(task.id)!.task;
}
