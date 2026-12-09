// The Task controls card's side of RoomTasks: reads the Task's controls from its work card and does what the Mac's Ship it,
// Ask for changes and Retry buttons do, for whoever tapped, through the same `tasks.act` and action key ledger the Mac's
// route uses (`src/native/routes/tasks.ts`), so a retried tap acts once.

import { refusalWords } from "../flotilla/room-sync.js";
import type { TaskActor } from "../native/room-task-decide.js";
import { TaskError, type RoomTask } from "../native/room-task-types.js";
import type { WorkCard } from "../native/room-work-card.js";
import { controlEndedText, controlFactsOf, type ControlsPort } from "./task-control-card.js";

/** The slice of RoomTasks the port uses (the real one fits). */
export interface ControlTasks {
  get(id: string): { task: RoomTask; projectId: string } | null;
  cardOf(taskId: string): WorkCard | undefined;
  act(projectId: string, taskId: string, body: Record<string, unknown>, actor?: TaskActor): Promise<RoomTask>;
}

/** The slice of the store's action key ledger the Mac's route keeps (`idempotencyGet` / `idempotencyPut`). */
export interface ActionLedger {
  has(scope: string, key: string): boolean;
  put(scope: string, key: string): void;
}

export function controlsPort(
  tasks: ControlTasks,
  ledger: ActionLedger,
  o: { ownerName?: () => string } = {},
): ControlsPort {
  return {
    view: (taskId) => {
      const found = tasks.get(taskId);
      const card = found ? tasks.cardOf(taskId) : undefined;
      if (!found || !card) return { live: null, ended: "Done here" };
      return { live: controlFactsOf(card, found.projectId), ended: controlEndedText(card) };
    },
    pondOf: (taskId) => tasks.get(taskId)?.projectId ?? null,
    titleOf: (taskId) => tasks.get(taskId)?.task.title ?? null,
    async act(target, how, who, key) {
      const found = tasks.get(target);
      if (!found) return { ok: false, reply: "That task is gone." };
      const scope = `task:${target}`;
      if (ledger.has(scope, key)) return { ok: true, again: true };
      const actor: TaskActor =
        who.kind === "owner"
          ? { id: "owner", name: o.ownerName?.() || who.name, kind: "owner" }
          : { id: who.memberId, name: who.name, kind: "person" };
      const body: Record<string, unknown> = { action: how.kind, ...(how.text ? { text: how.text } : {}) };
      try {
        await tasks.act(found.projectId, target, body, actor);
        ledger.put(scope, key);
        return { ok: true, again: false };
      } catch (error) {
        if (!(error instanceof TaskError)) throw error;
        return { ok: false, reply: refusalWords(error, tasks.get(target)?.task, who.memberId) };
      }
    },
  };
}
