// The one list of buttons a Task offers (ADR 0016: the daemon decides, surfaces only draw). The Mac and Cliq read `actions` off
// the Task's feed item and its work card; neither derives Pause, Continue, Drop, Approve plan, Ship it, Ask for changes or Retry
// from the raw Task any more. Pure and deterministic: the same Task and card always give the same list.

import type { RoomTask } from "./room-task-types.js";
import type { TaskState } from "../shared/room-documents.js";
import type { WorkMoment } from "./room-work-card.js";
import { suggestionCardOf } from "./task-suggestion-card.js";

/** The closed set of Task actions. Each id is one request the Mac already sends (`RoomTaskAction`). */
export type TaskActionId =
  | "go"
  | "new-duck"
  | "approve-plan"
  | "approve"
  | "reroute"
  | "continue"
  | "resume"
  | "pause"
  | "ship"
  | "changes"
  | "retry"
  | "drop";

/** Who may press it: `owner` only the Owner's own Room, `member` only a Member, `anyone` both. */
export type TaskActionWho = "owner" | "member" | "anyone";

export interface TaskAction {
  id: TaskActionId;
  /** The exact words on the button. */
  label: string;
  /** Display order, ascending; ids never share one. */
  order: number;
  who: TaskActionWho;
}

const ACTIONS: Record<TaskActionId, Omit<TaskAction, "id">> = {
  go: { label: "Go", order: 10, who: "owner" },
  "new-duck": { label: "New Duck", order: 20, who: "owner" },
  "approve-plan": { label: "Approve plan", order: 30, who: "owner" },
  approve: { label: "Approve", order: 32, who: "owner" },
  reroute: { label: "Re-route", order: 34, who: "owner" },
  continue: { label: "Continue", order: 40, who: "anyone" },
  resume: { label: "Resume", order: 50, who: "anyone" },
  pause: { label: "Pause", order: 60, who: "anyone" },
  ship: { label: "Ship it", order: 70, who: "owner" },
  changes: { label: "Ask for changes", order: 80, who: "anyone" },
  retry: { label: "Retry", order: 90, who: "anyone" },
  drop: { label: "Drop", order: 100, who: "anyone" },
};

const make = (id: TaskActionId): TaskAction => ({ id, ...ACTIONS[id] });

/** The Task fields the rules read. */
export type TaskActionFacts = Pick<
  RoomTask,
  | "proposed"
  | "parentTaskId"
  | "split"
  | "suggestion"
  | "suggestionVersion"
  | "carries"
  | "discussion"
  | "title"
  | "approval"
  | "stopped"
  | "plan"
  | "paused"
  | "needsYou"
  | "handedTo"
>;

/**
 * The actions of a Task. `state` is the Task's state as the wire carries it (WorkState's word, not always `task.state`);
 * `moment` is the work card's moment, when it has one. A dropped Task offers none.
 */
export function taskActionsOf(task: TaskActionFacts, state: TaskState, moment?: WorkMoment | null): TaskAction[] {
  if (state === "dropped") return [];
  const out: TaskActionId[] = [];
  const waiting = state === "waiting";
  const suggested = !!task.proposed && waiting;
  // Only a working Task is held by a stop; the daemon clears it when the Task ends.
  const stopped = state === "working" && !!task.stopped && task.stopped.by.trim() !== "";
  const approval = waiting && !task.proposed && !!task.approval;
  const planReady = state === "working" && task.plan?.state === "proposed";
  const held = !!task.paused && (waiting || state === "working");
  // A three-failure stop is resumed from the card; so is a pause.
  const stuck = state === "blocked" && !!task.handedTo && !!task.needsYou && task.needsYou.reason.trim() !== "";

  if (suggested) {
    // A Suggested card offers Go (a new Duck when it names none), and New Duck only when Go names a Duck.
    const buttons = suggestionCardOf({ ...task, state } as RoomTask)?.buttons ?? ["go"];
    if (buttons.includes("go")) out.push("go");
    if (buttons.includes("newDuck")) out.push("new-duck");
  }
  if (waiting && !suggested && !(task.split && !task.split.undone)) {
    if (approval) out.push("approve");
    out.push("reroute");
  }
  if (planReady) out.push("approve-plan");
  if (stopped) out.push("continue");
  if (held || stuck) out.push("resume");
  else if ((waiting || state === "working") && !task.proposed && !approval && !stopped) out.push("pause");

  // The work card's own buttons, by its moment.
  if (moment?.kind === "result") {
    const settled = moment.shipped !== undefined || moment.pr?.state === "merged" || moment.pr?.state === "closed";
    if (!settled) {
      if (moment.pr) out.push("ship");
      out.push("changes");
    }
  } else if (moment?.kind === "failure") out.push("retry");

  if (state !== "done") out.push("drop");
  return out.map(make).sort((a, b) => a.order - b.order);
}
