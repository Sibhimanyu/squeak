// The WorkState shell (design 3.3): builds WorkState over native.db, subscribes the ports, recovers after a restart, and
// runs SHADOW MODE: WorkState folds real events and persists, nothing reads it yet, its effects are not executed, and
// each Task/Duck change is compared with today's answer (`cardStatus`, `classify`) with disagreements counted and logged.

import { classify } from "../../shared/chat-status.js";
import { flag as readFlag } from "../../squeak/flags.js";
import { logger } from "../../utils/logger.js";
import type { RoomTask } from "../room-task-types.js";
import type { NativeStore } from "../store.js";
import { backfillWorkState } from "./backfill.js";
import { createWorkState, type WorkReader, type WorkState } from "./index.js";
import { attachWorkPorts, loggingSink, startClock, type EffectSink, type HostPort, type WorkPorts } from "./ports.js";
import { sqliteWorkStore } from "./sqlite-store.js";
import type { Change, TaskView, WorkFact } from "./types.js";

/** What the shell needs of the Tasks: their change feed and the Task a chat holds. */
export interface TasksPort {
  on(event: "task", fn: (p: { projectId: string; task: RoomTask }) => void): unknown;
  off(event: "task", fn: (p: { projectId: string; task: RoomTask }) => void): unknown;
  workingTaskOf(sessionId: string): { task: { id: string } } | null;
}

export interface WorkShellDeps {
  store: NativeStore;
  host: HostPort;
  tasks?: TasksPort;
  /** Where effects go. Default: the logging sink (shadow mode runs nothing). */
  sink?: EffectSink;
  isPrivate?: (pondId: string, sessionId: string) => boolean;
  flag?: (name: "roomCards" | "taskPause") => boolean;
  now?: () => number;
  /** Runs a comparison after the current event has reached every other listener. Default: a microtask. */
  defer?: (fn: () => void) => void;
  /** The tick period; default 30 s. */
  tickMs?: number;
  /** false: do not run the back-fill (a test that wants to). */
  backfill?: boolean;
}

export interface ShadowStats {
  /** `work.shadow.disagree`: how many comparisons differed. */
  disagree: number;
  /** How many comparisons were made. */
  compared: number;
}

export interface WorkShell {
  /** The full WorkState (writer included). Only ports and the shell write; readers get `reader`. */
  work: WorkState;
  reader: WorkReader;
  /** Folds a fact and hands its effects to the sink. */
  apply(fact: WorkFact): ReturnType<WorkState["apply"]>;
  ports: WorkPorts;
  shadow: ShadowStats & { compare(change: Change): void };
  /** After a restart: replays each chat's timeline past its cursor, and ends Ducklings that died with the old process. */
  recover(): { replayed: number };
  /** Starts the clock port. */
  start(): void;
  dispose(): void;
}

type Word = "waiting" | "working" | "asking" | "done" | "failed";

/** The Task row's own reading of its card status, as the shadow compare saw it before cards read the view (`cardStatus`, deleted by L4c). */
function cardStatus(task: RoomTask, hasRequest: boolean): Word {
  if (task.state === "dropped" || task.denied) return "failed";
  if (task.state === "done") return "done";
  if (hasRequest) return "asking";
  if (task.needsYou || task.state === "blocked") return "failed";
  if (task.state === "waiting" || task.stopped || task.paused) return "waiting";
  return "working";
}

/** A TaskView's status in the words `cardStatus` uses, so the two can be compared. */
export function cardWordOf(v: TaskView): Word {
  switch (v.status.k) {
    case "queued":
      return "waiting";
    case "working":
      // today a stopped or paused Task reads as waiting
      return v.held?.paused || v.held?.stopped ? "waiting" : "working";
    case "needsYou":
      // the 3-failures need has no request behind it: today it reads as failed
      return v.status.need.kind === "failures" ? "failed" : "asking";
    case "done":
      return "done";
    case "failed":
    case "dropped":
      return "failed";
  }
}

export function createWorkShell(deps: WorkShellDeps): WorkShell {
  const { store, host } = deps;
  const now = deps.now ?? Date.now;
  const flag = deps.flag ?? ((name) => readFlag(name));
  const sink = deps.sink ?? loggingSink();
  const defer = deps.defer ?? ((fn: () => void) => queueMicrotask(fn));

  // The back-fill runs before WorkState reads a row (it loads a Pond lazily, on its first fact).
  if (deps.backfill !== false) {
    try {
      backfillWorkState(store, now);
    } catch (error) {
      logger.warn("work state back-fill failed", { error: String(error) });
    }
  }

  const sqlite = sqliteWorkStore(store);
  const work = createWorkState({ store: sqlite });
  const apply: WorkShell["apply"] = (fact) => {
    const r = work.apply(fact);
    if (r.effects.length > 0) {
      try {
        sink.run(r.effects);
      } catch (error) {
        logger.warn("work state effect sink failed", { error: String(error) });
      }
    }
    return r;
  };

  const ports = attachWorkPorts({
    host,
    store,
    apply: (fact) => void apply(fact),
    work,
    ...(deps.tasks ? { taskOf: (session: string) => deps.tasks!.workingTaskOf(session)?.task.id } : {}),
    ...(deps.isPrivate ? { isPrivate: deps.isPrivate } : {}),
    flag,
    now,
  });
  const onTask = (p: { projectId: string; task: RoomTask }): void => ports.task(p.projectId, p.task);
  deps.tasks?.on("task", onTask);

  // ---- shadow mode ----
  const stats: ShadowStats = { disagree: 0, compared: 0 };
  const disagree = (kind: "task" | "duck", id: string, today: unknown, ws: unknown): void => {
    stats.disagree += 1;
    logger.debug("work.shadow.disagree", {
      counter: "work.shadow.disagree",
      count: stats.disagree,
      kind,
      id,
      today,
      ws,
    });
  };
  const compareTask = (id: string): void => {
    const view = work.read({ task: id }).tasks[0];
    const row = store.roomTaskRow(id);
    if (!view || !row) return; // outside work WorkState opened itself has no room_tasks twin
    const t = JSON.parse(row.data) as RoomTask;
    const asking = t.handedTo ? store.openRequests(t.handedTo.sessionId).length > 0 : false;
    const today = cardStatus(t, asking);
    const mine = cardWordOf(view);
    stats.compared += 1;
    if (today !== mine) disagree("task", id, today, mine);
  };
  const compareDuck = (c: Change): void => {
    const sessionId = store.duckRow(c.id)?.currentSessionId;
    const s = sessionId ? store.getSession(sessionId) : null;
    if (!sessionId || !s) return;
    const view = work.read({ pond: c.pond }).ducks.find((d) => d.sessionId === sessionId);
    if (!view) return;
    const running = host.helpersOf(sessionId)?.running ?? 0;
    const today = classify(
      { status: s.status, errorSeenAt: s.errorSeenAt, updatedAt: s.updatedAt, ducklingsRunning: running },
      { nowMs: now() },
    ).busy;
    stats.compared += 1;
    if (today !== view.working) disagree("duck", c.id, { working: today }, { working: view.working });
  };
  const compare = (c: Change): void => {
    try {
      if (c.kind === "task") compareTask(c.id);
      else compareDuck(c);
    } catch (error) {
      logger.debug("work.shadow.compare failed", { error: String(error) });
    }
  };
  const unwatch = work.watch((c) => defer(() => compare(c)));

  const recover: WorkShell["recover"] = () => {
    let replayed = 0;
    const log = store.timelineLog();
    const ponds = new Set<string>(sqlite.tables.ponds());
    for (const cursor of sqlite.tables.allCursors()) {
      if (cursor.pond) ponds.add(cursor.pond);
      for (let from = cursor.seq; ; ) {
        const events = log.after(cursor.session, from, 1000);
        for (const e of events) {
          ports.timeline(cursor.session, e);
          replayed += 1;
        }
        if (events.length < 1000) break;
        from = events[events.length - 1]!.seq;
      }
    }
    // The boot snapshot: every chat's Ducklings, empty when the host has no live process for it, so a Duckling that
    // died with the old process ends (a live one reports itself through the host's own status event).
    for (const pond of ponds) {
      for (const d of work.read({ pond }).ducks) {
        if (d.ducklings.some((x) => x.status === "running") && (host.helpersOf(d.sessionId)?.running ?? 0) === 0) {
          apply({ t: "ducklings", session: d.sessionId, items: [], at: now() });
        }
      }
    }
    return { replayed };
  };

  let stopClock: (() => void) | null = null;
  return {
    work,
    reader: work,
    apply,
    ports,
    shadow: Object.assign(stats, { compare }),
    recover,
    start() {
      stopClock ??= startClock((f) => void apply(f), deps.tickMs, now);
    },
    dispose() {
      stopClock?.();
      stopClock = null;
      unwatch();
      ports.dispose();
      deps.tasks?.off("task", onTask);
    },
  };
}
