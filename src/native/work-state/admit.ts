// ADMIT: what each TurnOrigin may produce (design section 2), as data, and the one pure function the reducer asks. Not
// exported from the folder's index: a caller states where a turn came from and never asks what that may do.

import type { TurnOrigin } from "../../shared/timeline-event.js";

type Kind = TurnOrigin["kind"];

/**
 * - bind: drives the Task named by `taskId` (or joins it)
 * - open: opens one Task if the Duck holds no unsettled Task (and the caller allows it)
 * - hold: continues the Task the chat already holds
 * - none: no Task
 */
type TaskRule = "bind" | "open" | "hold" | "none";

interface Admit {
  task: TaskRule;
  /** The card the Room draws for the Task's turn. */
  card: boolean;
  /** An entry in the Duck's Room thread. */
  thread: boolean;
  /** Its asks become moments (every origin but auto). */
  moment: boolean;
  /** Squeak writes no Room post on a Duck's behalf, for any origin. */
  roomPost: false;
}

export const ADMIT: Record<Kind, Admit> = {
  task: { task: "bind", card: true, thread: true, moment: true, roomPost: false },
  thread: { task: "none", card: false, thread: true, moment: true, roomPost: false },
  mention: { task: "none", card: false, thread: true, moment: true, roomPost: false },
  // joins `taskId`; with none, it is `outside` (see `admit`)
  handoff: { task: "bind", card: true, thread: true, moment: true, roomPost: false },
  outside: { task: "open", card: true, thread: false, moment: true, roomPost: false },
  auto: { task: "hold", card: true, thread: false, moment: false, roomPost: false },
};

export interface AdmitContext {
  /** The Duck already holds an unsettled Task (it has a handed Task that is not done or dropped). */
  holdsUnsettled: boolean;
  /** `roomCards` is on and the Duck is not Private (the mapper's fact field). */
  admitOutside: boolean;
}

export interface Admission extends Admit {
  /** What the reducer does about the Task for this turn. */
  action: "bind" | "open" | "hold" | "none";
  /** bind: the Task named by the origin. */
  taskId?: string;
}

/** What `origin` produces. */
export function admit(origin: TurnOrigin, ctx: AdmitContext): Admission {
  const row = origin.kind === "handoff" && !origin.taskId ? ADMIT.outside : ADMIT[origin.kind];
  const taskId = "taskId" in origin ? origin.taskId : undefined;
  switch (row.task) {
    case "bind":
      return taskId ? { ...row, action: "bind", taskId } : { ...row, action: "none" };
    case "open":
      // today's rule, moved: one Task unless the Duck already holds an unsettled one; then that one carries the turn
      if (ctx.holdsUnsettled) return { ...row, action: "hold" };
      return ctx.admitOutside ? { ...row, action: "open" } : { ...row, card: false, action: "none" };
    case "hold":
      return { ...row, action: "hold" };
    case "none":
      // a thread reply may carry a taskId (ADR 0015): then it drives that Task
      return taskId ? { ...row, action: "bind", taskId } : { ...row, action: "none" };
  }
}
