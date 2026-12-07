// `work-state-backfill-1` (design 7): once, after a copy of native.db and after the three card migrations, every
// `room_tasks` row becomes a TaskRec in `work_state`, and every chat's cursor is set to its timeline head, all in one
// transaction with the migration's own `host_migrations` key. `room_tasks` is not touched (kept for rollback).
//
// The `ot:` prefix of an outside Task's post id is read here for the LAST time: it becomes `origin: "outside"`.

import { isBusyStatus } from "../../shared/chat-status.js";
import { logger } from "../../utils/logger.js";
import type { RoomTask } from "../room-task-types.js";
import { firstSentence } from "../room-turns.js";
import type { NativeStore } from "../store.js";
import { apply as move } from "./moves.js";
import { needOfRequestRow } from "./ports.js";
import type { DuckRec, Outcome, Routing, TaskRec, WorkRow } from "./types.js";

export const WORK_STATE_BACKFILL = "work-state-backfill-1";

export interface BackfillResult {
  tasks: number;
  ducks: number;
  cursors: number;
}

const OUTCOME_BULLETS_MAX = 4;
const FAILED_WORDS = "It stopped before finishing.";

/** The turn id inside a Task's `handedTo.turnId` (`${sessionId}:${turnId}`). */
function boundTurn(task: RoomTask): string | null {
  const to = task.handedTo;
  if (!to?.turnId) return null;
  const prefix = `${to.sessionId}:`;
  return to.turnId.startsWith(prefix) ? to.turnId.slice(prefix.length) : to.turnId;
}

/**
 * Runs the back-fill once. Returns what it wrote, 0s when it already ran, or null when the backup failed (nothing was
 * touched; the next start tries again).
 */
export function backfillWorkState(store: NativeStore, now: () => number = Date.now): BackfillResult | null {
  const none: BackfillResult = { tasks: 0, ducks: 0, cursors: 0 };
  if (store.migrationDone(WORK_STATE_BACKFILL)) return none;
  if (!store.backupBeforeMigration(`backup-before-${WORK_STATE_BACKFILL}`)) return null;

  const tables = store.workTables();
  const log = store.timelineLog();
  const rows: WorkRow[] = [];
  const cursors: Array<{ session: string; seq: number; pond: string }> = [];
  const openTurns = new Map<string, string>(); // session -> turn id (a turn that has not ended)
  for (const t of log.openTurns()) openTurns.set(t.sessionId, t.turnId);
  let tasks = 0;
  let ducks = 0;

  for (const pond of store.listProjects()) {
    const duckRecs = new Map<string, DuckRec>(); // by session

    // ---- the chats: cursor at the timeline head ----
    for (const duck of store.listDucks(pond.id)) {
      for (const session of store.duckSessionIds(duck.id)) {
        const head = log.peekSeq(session);
        if (head > 0) cursors.push({ session, seq: head, pond: pond.id });
      }
    }

    // ---- the Tasks ----
    for (const row of store.roomTaskRows(pond.id)) {
      let task: RoomTask;
      try {
        task = JSON.parse(row.data) as RoomTask;
      } catch {
        continue; // an unreadable row stays in room_tasks; it is not WorkState's to invent
      }
      const rec = taskRecOf(store, log, task, now);
      rows.push({
        id: task.id,
        kind: "task",
        pond: pond.id,
        ...(rec.task.handedTo ? { session: rec.task.handedTo.sessionId } : {}),
        version: rec.version,
        changedAt: rec.changedAt,
        data: rec,
      });
      tasks++;

      // The chat holding an unsettled Task: its open turn and its open request carry over (a Duck row).
      const to = rec.task.handedTo;
      if (to && rec.task.state !== "done" && rec.task.state !== "dropped") {
        const duck = store.duckBySession(to.sessionId);
        const openTurn = openTurns.get(to.sessionId);
        const request = store.openRequests(to.sessionId).at(-1);
        if (duck && (openTurn || request)) {
          duckRecs.set(to.sessionId, {
            id: duck.id,
            pond: pond.id,
            sessionId: to.sessionId,
            ...(openTurn
              ? { open: { turnId: openTurn, origin: { kind: "task", taskId: task.id }, taskId: task.id } }
              : {}),
            ducklings: [],
            ...(request ? { need: needOfRequestRow(request) } : {}),
            version: 1,
            changedAt: rec.changedAt,
          });
        }
      }
    }
    for (const d of duckRecs.values()) {
      rows.push({
        id: d.id,
        kind: "duck",
        pond: pond.id,
        session: d.sessionId,
        version: d.version,
        changedAt: d.changedAt,
        data: d,
      });
      ducks++;
    }
  }

  try {
    tables.transaction(() => {
      tables.commit(rows, cursors);
      store.recordMigration(WORK_STATE_BACKFILL);
    });
  } catch (error) {
    logger.warn("work state back-fill failed; rolled back, will retry next start", { error: String(error) });
    return null;
  }
  return { tasks, ducks, cursors: cursors.length };
}

/** One `room_tasks` row as WorkState holds it (design 7, the table of states). */
function taskRecOf(
  store: NativeStore,
  log: ReturnType<NativeStore["timelineLog"]>,
  row: RoomTask,
  now: () => number,
): TaskRec {
  const task: RoomTask = structuredClone(row);
  let reason: string | undefined;
  const to = task.handedTo;

  // working: busy chat stays working; otherwise its bound turn decides done or failed
  if (task.state === "working" && to) {
    const session = store.getSession(to.sessionId);
    const busy = !!session && !session.archivedAt && isBusyStatus(session.status);
    const turnId = boundTurn(task);
    if (!busy && turnId) {
      const events = log.roomEvents(to.sessionId, { afterSeq: 0 }).filter((e) => "turnId" in e && e.turnId === turnId);
      const ended = events.find((e) => e.type === "turn.ended");
      if (ended && ended.type === "turn.ended") {
        const reply = events.filter((e) => e.type === "reply.done").at(-1);
        try {
          move(task, {
            type: "turn-ended",
            outcome: ended.outcome === "done" ? "finished" : ended.outcome === "stopped" ? "stopped" : "error",
            ...(reply && reply.type === "reply.done" ? { reply: reply.text } : {}),
            taskPause: false,
            now: Date.parse(ended.at) || now(),
          });
        } catch {
          // an illegal move leaves the row as it was
        }
        if ((task.state as RoomTask["state"]) === "blocked") {
          reason =
            ended.outcome === "failed" ? firstSentence(ended.error ?? "") || "The turn failed." : "The turn stopped.";
        }
      }
    }
  }

  // blocked: failed with its reason, or needing the person when a request is open
  if (task.state === "blocked" && to) {
    const request = store.openRequests(to.sessionId).at(-1);
    if (request && !task.needsYou) {
      task.needsYou = {
        reason: needOfRequestRow(request).kind === "approval" ? "Waiting for your OK" : "Has a question for you",
        at: task.updatedAt,
      };
    }
  }
  if (task.state === "blocked" && !reason) reason = task.needsYou ? undefined : FAILED_WORDS;

  const rec: TaskRec = {
    task,
    origin: task.messageId.startsWith("ot:") ? "outside" : "task",
    version: 1,
    changedAt: task.updatedAt,
  };
  if (reason) rec.reason = reason;
  const routing = routingOf(task);
  if (routing) rec.routing = routing;
  if (task.state === "done") {
    const outcome: Outcome = {
      sentence: task.result || firstSentence(task.summary ?? "") || task.title,
      bullets: (task.milestones ?? []).slice(-OUTCOME_BULLETS_MAX),
      chips: [],
    };
    rec.outcome = outcome;
    rec.outcomeFinal = true;
  }
  return rec;
}

/** The routing line as `Routing`: the hatch fact was never stored, so it is `existing` and marked `legacy`. */
function routingOf(task: RoomTask): Routing | null {
  const r = task.routing;
  if (!r) return null;
  return {
    duck: "existing",
    duckId: r.duckId ?? task.handedTo?.duckId ?? "",
    reason: r.reason,
    by: r.by,
    legacy: true,
  };
}
