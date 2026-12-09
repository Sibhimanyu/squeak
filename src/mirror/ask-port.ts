// The ask card's side of RoomTasks: reads the Task's open question or approval from its work card and decides on it the way
// the Mac's card does, as whoever tapped. The one place the question and Allow / Deny cards touch RoomTasks.

import { refusalWords } from "../flotilla/room-sync.js";
import type { TaskActor } from "../native/room-task-decide.js";
import { TaskError, type RoomTask } from "../native/room-task-types.js";
import type { WorkCard } from "../native/room-work-card.js";
import type { AskFacts, AsksPort } from "./ask-card.js";

/** The slice of RoomTasks the port uses (the real one fits). */
export interface AskTasks {
  get(id: string): { task: RoomTask; projectId: string } | null;
  cardOf(taskId: string): WorkCard | undefined;
  act(projectId: string, taskId: string, body: Record<string, unknown>, actor?: TaskActor): Promise<RoomTask>;
}

export function asksPort(tasks: AskTasks, o: { ownerName?: () => string } = {}): AsksPort {
  const live = (taskId: string): AskFacts | null => {
    const found = tasks.get(taskId);
    const card = found ? tasks.cardOf(taskId) : undefined;
    const need = card?.need;
    if (!found || card?.status !== "asking" || !need) return null;
    if (need.kind === "question") {
      return {
        taskId,
        pondId: found.projectId,
        requestId: need.requestId,
        kind: "question",
        text: need.text,
        options: need.options,
        ...(need.recommended !== undefined ? { recommended: need.recommended } : {}),
        ...(card.routing?.reason ? { routedBecause: card.routing.reason } : {}),
      };
    }
    if (need.kind === "approval") {
      return {
        taskId,
        pondId: found.projectId,
        requestId: need.requestId,
        kind: "approval",
        text: need.why || "Asks to run a command.",
        options: [],
        ...(card.routing?.reason ? { routedBecause: card.routing.reason } : {}),
        ...(need.command ? { command: need.command } : {}),
      };
    }
    return null;
  };
  return {
    live,
    // The outcome is the card's own stamp (`moment.answered`), what the Mac draws, never the raw Task's `asked`.
    resolved: (taskId, requestId) => {
      const moment = tasks.cardOf(taskId)?.moment;
      if (!moment || (moment.kind !== "question" && moment.kind !== "approval")) return null;
      if (moment.requestId !== requestId || !moment.answered) return null;
      const kind = moment.answered.kind;
      if (kind !== "answer" && kind !== "allow" && kind !== "deny") return null;
      return { kind, by: moment.answered.by.name };
    },
    pondOf: (taskId) => tasks.get(taskId)?.projectId ?? null,
    titleOf: (taskId) => tasks.get(taskId)?.task.title ?? null,
    async decide(taskId, requestId, how, who) {
      const found = tasks.get(taskId);
      if (!found) return { ok: false, reply: "That task is gone." };
      const actor: TaskActor =
        who.kind === "owner"
          ? { id: "owner", name: o.ownerName?.() || who.name, kind: "owner" }
          : { id: who.memberId, name: who.name, kind: "person" };
      const body: Record<string, unknown> =
        how.kind === "answer"
          ? { action: "answer", requestId, ...(how.text ? { text: how.text } : { choice: how.choice }) }
          : { action: how.kind, requestId };
      try {
        await tasks.act(found.projectId, taskId, body, actor);
        return { ok: true };
      } catch (error) {
        if (!(error instanceof TaskError)) throw error;
        return { ok: false, reply: refusalWords(error, tasks.get(taskId)?.task, who.memberId) };
      }
    },
  };
}
