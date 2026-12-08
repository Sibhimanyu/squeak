// The Suggested card's side of RoomTasks: reads the live Suggestion (a `proposed` Task) and does what the Mac's Go, New duck
// and Drop buttons do, for whoever tapped. The one place the tap seam touches RoomTasks.

import type { RoomTask, TaskOrigin } from "../native/room-tasks.js";
import { carriedAuthors } from "../native/room-task-types.js";
import type { SuggestionFacts, SuggestionsPort } from "./suggestion-card.js";

/** The slice of RoomTasks the port uses (the real one fits). */
export interface SuggestionTasks {
  get(id: string): { task: RoomTask; projectId: string } | null;
  fromMessage(projectId: string, messageId: unknown, parentTaskId?: unknown, origin?: TaskOrigin): RoomTask;
  act(projectId: string, taskId: string, body: Record<string, unknown>): Promise<RoomTask>;
}

/** A Suggestion stands while its Task is proposed and waiting: not taken up, not dropped, not a sub-Task. */
export function liveSuggestion(task: RoomTask, projectId: string): SuggestionFacts | null {
  if (!task.proposed || task.state !== "waiting" || task.parentTaskId) return null;
  const duck = task.suggestion?.name?.trim() || task.suggestion?.title?.trim() || null;
  return {
    taskId: task.id,
    pondId: projectId,
    version: task.suggestionVersion ?? 1,
    title: task.title,
    carries: task.carries ?? {
      count: task.discussion.length,
      from: carriedAuthors(task.discussion),
    },
    // A routing that sent it to a new Duck ("hatch"), or none yet, is "a new Duck".
    goesTo: task.suggestion ? duck : null,
  };
}

export function suggestionPort(tasks: SuggestionTasks): SuggestionsPort {
  return {
    live: (taskId) => {
      const found = tasks.get(taskId);
      return found ? liveSuggestion(found.task, found.projectId) : null;
    },
    pondOf: (taskId) => tasks.get(taskId)?.projectId ?? null,
    titleOf: (taskId) => tasks.get(taskId)?.task.title ?? null,
    async act(taskId, how, who) {
      const found = tasks.get(taskId);
      if (!found) throw new Error("no such Task");
      const { projectId, task } = found;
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
