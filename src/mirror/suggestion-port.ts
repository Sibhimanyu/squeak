// The Suggested card's side of RoomTasks: reads the live Suggestion (a `proposed` Task) and does what the Mac's Go, New duck
// and Drop buttons do, for whoever tapped. The one place the tap seam touches RoomTasks.

import type { RoomTask, TaskOrigin } from "../native/room-tasks.js";
import type { RoomTaskItem } from "../native/room-task-types.js";
import { suggestionCardOf } from "../native/task-suggestion-card.js";
import type { SuggestionsPort } from "./suggestion-card.js";

/** The slice of RoomTasks the port uses (the real one fits). */
export interface SuggestionTasks {
  get(id: string): { task: RoomTask; projectId: string } | null;
  /** The Task as the Room feed carries it (what the Mac decodes and draws); the real RoomTasks has it. Absent: the Task itself. */
  item?(task: RoomTask): Pick<RoomTaskItem, "suggestionCard">;
  fromMessage(projectId: string, messageId: unknown, parentTaskId?: unknown, origin?: TaskOrigin): RoomTask;
  act(projectId: string, taskId: string, body: Record<string, unknown>): Promise<RoomTask>;
}

export function suggestionPort(tasks: SuggestionTasks, o: { ownerName?: () => string } = {}): SuggestionsPort {
  /** Who took a Suggestion up from outside the Mac (a tap in Cliq), so its card names them and not the Owner. */
  const tappedBy = new Map<string, string>();
  return {
    outcome: (taskId) => {
      const task = tasks.get(taskId)?.task;
      if (!task || (task.proposed && task.state === "waiting")) return null;
      const title = task.title;
      if (task.state === "dropped") {
        return task.coveredBy ? { title, kind: "covered", by: task.coveredBy.title } : { title, kind: "dropped" };
      }
      // Gated for the Owner's approval: asked, not started.
      if (task.approval && task.state === "waiting") return { title, kind: "approval" };
      // Taken up on the Mac is the Owner's own act; a tap in Cliq names the person who tapped.
      return { title, kind: "started", by: tappedBy.get(taskId) ?? (o.ownerName?.() || "the owner") };
    },
    live: (taskId) => {
      const found = tasks.get(taskId);
      if (!found) return null;
      // The feed item's `suggestionCard`, as the Mac draws it: one projection of the Suggestion, nothing derived here.
      const card = tasks.item ? tasks.item(found.task).suggestionCard : suggestionCardOf(found.task);
      return card ? { ...card, taskId: found.task.id, pondId: found.projectId } : null;
    },
    pondOf: (taskId) => tasks.get(taskId)?.projectId ?? null,
    titleOf: (taskId) => tasks.get(taskId)?.task.title ?? null,
    async act(taskId, how, who) {
      const found = tasks.get(taskId);
      if (!found) throw new Error("no such Task");
      const { projectId, task } = found;
      if (how !== "drop") tappedBy.set(taskId, who.name);
      if (who.kind === "owner") {
        // The Owner's own Go, New duck and Drop: approval by itself, the same calls the Mac's buttons make.
        const body =
          how === "drop"
            ? { action: "drop" }
            : how === "new" || !task.suggestion
              ? { action: "new" }
              : { action: "go" };
        await tasks.act(projectId, taskId, body);
        return { gated: false };
      }
      // A Member may only drop a Suggestion (the card belongs to the Pond), never act as the Owner on a Duck: Go and New
      // are taking the Suggestion up as that Member, so the Pond's start permission gates it exactly as a phrase would.
      if (how === "drop") {
        await tasks.act(projectId, taskId, { action: "drop" });
        return { gated: false };
      }
      const origin: TaskOrigin = { memberId: who.memberId, name: who.name, canStart: who.canStart };
      const taken = tasks.fromMessage(projectId, task.messageId, undefined, origin);
      return { gated: !!taken.approval };
    },
  };
}
