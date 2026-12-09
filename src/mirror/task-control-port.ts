// Read the projected work card and send its actions through RoomTasks. The action body and ledger scope match the Mac's
// route (src/native/routes/tasks.ts), which also consumes the key before calling tasks.act.

import { refusalWords } from "../flotilla/room-sync.js";
import type { TaskActor } from "../native/room-task-decide.js";
import { TaskError, type RoomTask, type RoomTaskItem } from "../native/room-task-types.js";
import type { WorkCard } from "../native/room-work-card.js";
import { controlEndedText, controlFactsOf, type ControlAction, type ControlsPort } from "./task-control-card.js";

/** The slice of RoomTasks the port uses (the real one fits). */
export interface ControlTasks {
  get(id: string): { task: RoomTask; projectId: string } | null;
  cardOf(taskId: string): WorkCard | undefined;
  item?(task: RoomTask): RoomTaskItem;
  workShell?: { reader: { task(taskId: string): { version: number } | null } };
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
  o: { ownerName?: () => string; ducksIn?(pondId: string): readonly { id: string; name: string }[] } = {},
): ControlsPort {
  return {
    view: (taskId) => {
      const found = tasks.get(taskId);
      const card = found ? tasks.cardOf(taskId) : undefined;
      if (!found) return { live: null, ended: "Done here" };
      if (card) return { live: controlFactsOf(card, found.projectId), ended: controlEndedText(card) };
      const item = tasks.item?.(found.task);
      const shown = new Set<string>(["go", "new-duck"]);
      if (item?.suggestionCard) {
        for (const button of item.suggestionCard.buttons) shown.add(button === "newDuck" ? "new-duck" : button);
      }
      const actions = (item?.actions ?? []).filter((a): a is ControlAction => !shown.has(a.id));
      if (!item || actions.length === 0) return { live: null, ended: "Done here" };
      return {
        live: {
          taskId,
          pending: true,
          pondId: found.projectId,
          title: item.title,
          version: item.work?.version ?? tasks.workShell?.reader.task(taskId)?.version ?? item.updatedAt,
          line: item.approval ? `Waiting for approval · requested by ${item.approval.name}` : "",
          actions,
        },
        ended: "Done here",
      };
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
      const body: Record<string, unknown> = { action: how.kind };
      if (how.kind === "reroute") {
        const ducks = o.ducksIn?.(found.projectId) ?? [];
        const want = how.text?.trim() ?? "";
        const byId = ducks.find((duck) => duck.id === want);
        const byName = ducks.filter((duck) => duck.name.toLowerCase() === want.toLowerCase());
        const chosen = byId ?? (byName.length === 1 ? byName[0] : undefined);
        if (!chosen) {
          const choices = ducks.map(({ name, id }) =>
            ducks.some((d) => d.id !== id && d.name.toLowerCase() === name.toLowerCase()) ? `${name} (${id})` : name,
          );
          return {
            ok: false,
            reply: choices.length
              ? `Choose a Duck in this Pond: ${choices.join(", ")}.`
              : "There are no Ducks in this Pond.",
          };
        }
        body.duckId = chosen.id;
      } else if (how.text) body.text = how.text;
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
