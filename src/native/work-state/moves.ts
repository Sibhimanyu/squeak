// (The Task lifecycle moves: WorkState's reducer runs these same moves; room-task-lifecycle.ts, which re-exported them, is gone.)
// A Room Task's life: which moves its state may make, who may ask for each, and the only code that writes `task.state`
// (and the held flags that go with a move: stopped, paused, failures, needsYou, inLine, approval, plan, claim).
// Pure: no store, no I/O, no flag read (callers pass flag values in). The appliers mutate the Task in place, the way the
// callers always did (they hold a JSON-parsed copy they then save), and return the effects the caller runs afterwards.

import type { TaskState } from "../../shared/room-documents.js";
import { FAILURES_NEEDING_YOU, TASK_UNBOUND_MS, TaskError, type RoomTask, type TaskPlace } from "../room-task-types.js";
import { firstSentence } from "../room-turns.js";

/** Every move a Task's state may make. A Task made again after a drop is a new creation, never a move out of `dropped`. */
export const TASK_MOVES: Record<TaskState, readonly TaskState[]> = {
  /** Handed to a Duck, or dropped. */
  waiting: ["working", "dropped"],
  /** Finished, its turn failed, dropped, or (the hand-over's send failed) back to waiting. */
  working: ["waiting", "blocked", "done", "dropped"],
  /** Resumed, or dropped. */
  blocked: ["working", "dropped"],
  done: [],
  dropped: [],
};

/** The person's actions on a Task, and an agent's claim. */
export type TaskAction =
  | "go"
  | "new"
  | "allow"
  | "deny"
  | "reroute"
  | "approve"
  | "continue"
  | "pause"
  | "resume"
  | "drop"
  | "approve-plan"
  | "plan-mode"
  | "unsplit"
  | "claim"
  // Room v3: the decisions a person makes on the work card.
  | "answer"
  | "ship"
  | "changes"
  | "retry"
  // WorkState: a person pressed Stop on the Duck holding the Task (was `noteStopped`).
  | "stop";

export type HandedTo = NonNullable<RoomTask["handedTo"]>;
export type TaskClaim = NonNullable<RoomTask["claim"]>;

/** A fresh waiting Task. */
export function newTask(o: {
  id: string;
  messageId: string;
  text: string;
  title: string;
  proposed?: boolean;
  parentTaskId?: string;
  discussion: RoomTask["discussion"];
  createdAt: number;
  at: number;
}): RoomTask {
  return {
    id: o.id,
    messageId: o.messageId,
    text: o.text,
    title: o.title,
    state: "waiting",
    ...(o.proposed ? { proposed: true } : {}),
    ...(o.parentTaskId ? { parentTaskId: o.parentTaskId } : {}),
    discussion: o.discussion,
    createdAt: o.createdAt,
    updatedAt: o.at,
  };
}

// ---- who may move it, and when ----

/** The rule on who acts: this Mac's Owner approves a plan; a call made for a Member is refused (21.14). */
export function whoMay(action: string, member: unknown): TaskError | null {
  if (action === "approve-plan" && member !== undefined)
    return new TaskError("Only the Owner can approve a plan.", 403);
  return null;
}

/** Spec 30: a Task that was split into sub-Tasks and not un-split: it is the parent and never starts itself. */
export function isSplit(task: RoomTask): boolean {
  return !!task.split && !task.split.undone;
}

const err = (message: string): TaskError => new TaskError(message, 409);

/**
 * Why `action` is refused on `task` as it is now, or null when it may go ahead. `ctx.sessionId` is the chat of an agent's
 * claim. (A busy Task, one being handed over right now, is the caller's: that is not a property of the Task.)
 */
export function refusal(task: RoomTask, action: TaskAction, ctx: { sessionId?: string } = {}): TaskError | null {
  if (isSplit(task) && ["go", "new", "allow", "deny", "reroute", "approve", "plan-mode", "claim"].includes(action)) {
    return err("That task was split into sub-tasks; undo the split to send it as one.");
  }
  switch (action) {
    case "unsplit":
      if (!isSplit(task)) return err("That task was not split.");
      if (task.state === "done" || task.state === "dropped")
        return err("All sub-tasks ended; there is nothing to undo.");
      if (task.state !== "waiting") return err("That task has already started.");
      return null;
    case "pause":
      if (task.paused) return err("That task is already paused.");
      if (task.state !== "waiting" && task.state !== "working") return err("That task cannot be paused.");
      return null;
    case "resume":
      if (task.state === "done" || task.state === "dropped") return err("That task is not paused.");
      if (!task.paused && !(task.state === "blocked" && task.handedTo)) return err("That task is not paused.");
      return null;
    case "drop":
      if (task.state === "dropped") return err("That task was already dropped.");
      if (task.state === "done") return err("That task is done.");
      return null;
    case "continue":
      if (task.state !== "working" || !task.stopped) return err("That task is not stopped.");
      if (task.paused) return err("That task is paused; resume it.");
      if (!task.handedTo) return err("That task is not stopped.");
      return null;
    case "approve-plan":
      if (task.state !== "working" || task.plan?.state !== "proposed" || !task.handedTo || !task.plan) {
        return err("That task has no plan waiting for approval.");
      }
      return null;
    case "stop":
      return task.state === "working" ? null : err("That task is not running.");
    case "plan-mode":
      return task.state !== "waiting" ? err("That task has already started.") : null;
    case "answer":
    case "ship":
    case "changes":
    case "retry":
      return cardRefusal(task, action);
    case "claim": {
      if (task.state !== "waiting") return err("That task is no longer open.");
      if (task.approval) return err("That task is waiting for the Owner's approval.");
      if (task.paused) return err("That task is paused.");
      const c = task.claim;
      if (c && c.sessionId === ctx.sessionId) {
        return err(
          c.status === "denied"
            ? "The person said no to you taking this job."
            : "You have already asked to take this job.",
        );
      }
      if (c && c.status !== "denied") return err("Another chat has already asked to take this job.");
      return null;
    }
    default:
      // go, new, allow, deny, reroute, approve: only a waiting Task.
      if (task.state !== "waiting") {
        return err(
          task.state === "dropped" ? "That task was dropped." : "That task has already been taken up by a Duck.",
        );
      }
      if (action === "approve" && !task.approval) return err("That task is not waiting for approval.");
      return null;
  }
}

/** Why a work-card decision is refused on `task` as it is now (answer/allow/deny on a request check the request itself, in the caller). */
export function cardRefusal(
  task: RoomTask,
  action: "answer" | "allow" | "deny" | "ship" | "changes" | "retry",
): TaskError | null {
  if (!task.handedTo) return err("No Duck has this task yet.");
  if (task.state === "dropped") return err("That task was dropped.");
  switch (action) {
    case "answer":
    case "allow":
    case "deny":
      return task.state === "working" || task.state === "blocked"
        ? null
        : err("That task is not waiting on an answer.");
    case "ship":
      return task.state === "done" ? null : err("That task is not finished yet.");
    case "changes":
      return task.state === "waiting" ? err("That task has not started.") : null;
    case "retry":
      return task.denied || task.needsYou || task.state === "blocked" ? null : err("That task has not failed.");
  }
}

/**
 * Allow and deny need a Duck asking. Checked after the body's place and trim are (a bad one is a 400 first), so apart
 * from `refusal`.
 */
export function claimRefusal(task: RoomTask): TaskError | null {
  return task.claim?.status !== "asking" ? err("No Duck is asking to take this task.") : null;
}

/** Whether an agent's `open_jobs` offers this waiting Task to the chat `sessionId`. */
export function offerable(task: RoomTask, sessionId: string): boolean {
  if (task.state !== "waiting" || task.approval || task.paused || isSplit(task)) return false;
  if (task.claim && task.claim.status !== "denied" && task.claim.sessionId !== sessionId) return false;
  if (task.claim?.status === "denied" && task.claim.sessionId === sessionId) return false;
  return true;
}

/** Whether the start line may start this Task now. */
export function lineable(task: RoomTask): boolean {
  return (
    !!task.inLine &&
    task.state === "waiting" &&
    !task.paused &&
    !task.proposed &&
    !isSplit(task) &&
    task.claim?.status !== "asking"
  );
}

/** A working Task nobody holds a turn for, idle long enough (the chat's own busy state is the caller's to check). */
export function unboundDue(task: RoomTask, now: number): boolean {
  return (
    !!task.handedTo &&
    task.state === "working" &&
    !task.stopped &&
    !task.paused &&
    now - task.updatedAt >= TASK_UNBOUND_MS
  );
}

// ---- the moves ----

export type TaskEvent =
  /** The person took a suggestion up: it is a Task now, no longer proposed or waiting for approval. */
  | { type: "take-up" }
  /** The Owner let a Member's Task go ahead; `line`: it joins the start line. */
  | { type: "approve"; line: boolean }
  /** A Duck has it: `plan` when it is held in plan mode from its first turn (a new chat). */
  | { type: "hand"; to: HandedTo; place?: TaskPlace; plan?: { priorMode?: string } }
  /** The hand-over's send failed: the Task is waiting again. */
  | { type: "hand-failed" }
  /** The Duck's chat was put in plan mode and sent the briefing (a Task handed to a live chat). */
  | { type: "plan-proposed"; priorMode?: string }
  | { type: "claim"; claim: TaskClaim }
  | { type: "deny" }
  | { type: "claim-allowed" }
  | { type: "drop" }
  /** Spec 30: every sub-Task of a split Task ended: it ends too, done if any sub-Task finished, else dropped. */
  | { type: "split-ended"; done: number; total: number }
  | { type: "pause"; at: number }
  | { type: "resume"; now: number }
  | { type: "continue"; now: number }
  /** Room v3: changes asked or a retry: the Duck is on it again (a finished or blocked Task moves back to working). */
  | { type: "reopen"; now: number }
  | { type: "stop"; by: string; at: number }
  | { type: "approve-plan"; now: number }
  /** A working Task's handed turn never showed up. */
  | { type: "unbound" }
  /** The Task's turn ended. `taskPause`: the flag's value (19.17); `plan` turns are not the Task finishing. */
  | {
      type: "turn-ended";
      outcome: "finished" | "stopped" | "error" | undefined;
      reply?: string;
      taskPause: boolean;
      now: number;
    };

/** What the caller does once it has saved the Task. */
export type TaskEffect =
  | { type: "start-waiting" }
  | { type: "start-soon" }
  | { type: "tell"; sessionId: string; text: string }
  | { type: "interrupt"; sessionId: string }
  /** The Task just finished: the card gets its reaction and the chat's title is looked at again. */
  | { type: "done-now" }
  /** A finished Task's one Room message. */
  | { type: "settle-finish" };

function moveTo(task: RoomTask, next: TaskState): void {
  if (task.state === next) return;
  if (!TASK_MOVES[task.state].includes(next)) throw new Error(`illegal task move: ${task.state} to ${next}`);
  task.state = next;
}

/** Applies `event`, the only way a Task's state or held flags change. Throws on an illegal move (a programming error). */
export function apply(task: RoomTask, event: TaskEvent): TaskEffect[] {
  switch (event.type) {
    case "take-up":
      delete task.proposed;
      delete task.approval;
      return [];
    case "approve":
      delete task.approval;
      if (event.line) task.inLine = true;
      return task.inLine ? [{ type: "start-soon" }] : [];
    case "hand":
      moveTo(task, "working");
      // The chat's turn may have bound the Task (by its origin) before the hand-over finished: that binding stays.
      {
        const bound = task.handedTo?.sessionId === event.to.sessionId ? task.handedTo.turnId : undefined;
        task.handedTo = { ...event.to, ...(bound && !event.to.turnId ? { turnId: bound } : {}) };
      }
      if (event.place) task.place = event.place;
      if (event.plan)
        task.plan = {
          state: "proposed",
          ...(event.plan.priorMode !== undefined ? { priorMode: event.plan.priorMode } : {}),
        };
      return [];
    case "hand-failed":
      delete task.handedTo;
      moveTo(task, "waiting");
      return [];
    case "plan-proposed":
      task.plan = { state: "proposed", ...(event.priorMode !== undefined ? { priorMode: event.priorMode } : {}) };
      return [];
    case "claim":
      task.claim = event.claim;
      return [];
    case "deny":
      if (task.claim) task.claim.status = "denied";
      return [];
    case "claim-allowed":
      if (task.claim) task.claim.status = "allowed";
      return [];
    case "split-ended":
      if (event.done > 0) {
        // The ordinary moves (waiting, working, done): the split parent never has a Duck, so nothing else follows.
        moveTo(task, "working");
        moveTo(task, "done");
        task.result = `${event.done} of ${event.total} sub-tasks done`;
      } else moveTo(task, "dropped");
      delete task.inLine;
      return [];
    case "drop": {
      const was = task.state;
      const sid = task.handedTo?.sessionId;
      // Dropping twice is no move at all.
      if (was === "dropped") throw new Error("illegal task move: dropped to dropped");
      moveTo(task, "dropped");
      delete task.stopped;
      delete task.paused;
      delete task.needsYou;
      delete task.inLine;
      delete task.approval;
      const out: TaskEffect[] = [{ type: "start-waiting" }];
      // A dropped working Task frees its Duck, and the Duck is told (it stops at its next turn).
      if (was === "working" && sid) {
        out.push({
          type: "tell",
          sessionId: sid,
          text: `[Room] The task "${task.title}" was dropped. Stop work on it unless you are asked to continue.`,
        });
      }
      return out;
    }
    case "pause":
      task.paused = { at: event.at };
      return task.state === "working" && task.handedTo
        ? [{ type: "interrupt", sessionId: task.handedTo.sessionId }]
        : [];
    case "stop":
      task.stopped = { by: event.by, at: event.at };
      return [];
    case "resume": {
      const to = task.handedTo;
      delete task.paused;
      if (!to) return task.inLine ? [{ type: "start-soon" }] : [];
      delete task.stopped;
      delete task.needsYou;
      delete to.turnId;
      moveTo(task, "working");
      task.resumedAt = event.now;
      task.updatedAt = event.now;
      return [];
    }
    case "continue":
      delete task.stopped;
      // 19.17: Continue starts the failure count again.
      delete task.failures;
      delete task.needsYou;
      if (task.handedTo) delete task.handedTo.turnId;
      task.resumedAt = event.now;
      task.updatedAt = event.now;
      return [];
    case "reopen":
      // The one way out of done: a person asked for changes on the finished card (never an agent's move, so not in TASK_MOVES).
      if (task.state === "done") task.state = "working";
      else moveTo(task, "working");
      delete task.stopped;
      delete task.failures;
      delete task.needsYou;
      delete task.paused;
      delete task.denied;
      if (task.handedTo) delete task.handedTo.turnId;
      task.resumedAt = event.now;
      task.updatedAt = event.now;
      return [];
    case "approve-plan":
      if (task.plan) task.plan = { ...task.plan, state: "approved" };
      if (task.handedTo) delete task.handedTo.turnId;
      task.resumedAt = event.now;
      task.updatedAt = event.now;
      return [];
    case "unbound":
      moveTo(task, "blocked");
      return [];
    case "turn-ended": {
      // 21.14: the Duck's plan turn ending is not the Task finishing; the Task stays held until a person approves the plan.
      if (task.plan?.state === "proposed") return [];
      const was = task.state;
      // A turn a person stopped leaves the Task held (still working, marked stopped), not blocked.
      // A paused Task is held like a stopped one (19.17).
      const held = task.stopped || (event.taskPause && task.paused);
      moveTo(task, event.outcome === "finished" ? "done" : held ? "working" : "blocked");
      if (task.state === "done") delete task.stopped;
      if (event.taskPause) noteOutcome(task, event.outcome, event.now);
      const out: TaskEffect[] = [];
      if (task.state === "done" && was !== "done") out.push({ type: "done-now" });
      const outcome = event.reply ? firstSentence(event.reply) : "";
      if (outcome) task.result = outcome;
      if (task.state === "done") out.push({ type: "settle-finish" });
      return out;
    }
  }
}

/** 19.17: counts failed turns in a row; the third is needs-you. A success clears both; a stop touches neither. */
function noteOutcome(task: RoomTask, outcome: "finished" | "stopped" | "error" | undefined, now: number): void {
  if (outcome === "finished") {
    delete task.failures;
    delete task.needsYou;
    delete task.paused;
  } else if (outcome === "error") {
    task.failures = (task.failures ?? 0) + 1;
    if (task.failures >= FAILURES_NEEDING_YOU) {
      const name = task.handedTo?.title?.trim() || "The Duck";
      task.needsYou = { reason: `${name} failed ${task.failures} times on this Task`, at: now };
    }
  }
}
