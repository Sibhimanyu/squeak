// The WorkState shell (design 3.3): builds WorkState over native.db, is the ONE writer of a Task (its commit writes the
// `work_state` rows and the `room_tasks` projection in one transaction), subscribes the ports, and recovers after a restart.
//
// Which side runs a commit's effects: a fact the actors send (`move`, `spec`, `task.made`, `routed`, `act`) returns its
// effects to the caller, who runs them as they ran lifecycle effects before; a fact a port sends (a turn, a snapshot, a
// request, the clock, an outcome) has its effects run here, by the sink. Each effect has exactly one origin fact.

import type { TaskBook, TaskSaved } from "../room-task-book.js";
import type { NativeStore } from "../store.js";
import { logger } from "../../utils/logger.js";
import { flag as readFlag } from "../../squeak/flags.js";
import { backfillWorkState, type BackfillResult } from "./backfill.js";
import { createWorkState, type WorkReader, type WorkState } from "./index.js";
import { createWorkPorts, startClock, type EffectSink, type HostPort, type WorkPorts } from "./ports.js";
import { sqliteWorkStore } from "./sqlite-store.js";
import type { TaskRec, WorkFact, WorkStorePort } from "./types.js";

export interface WorkShellDeps {
  store: NativeStore;
  /** The Task rows' writer: the shell persists each Task through it and announces it. */
  book: TaskBook;
  /** Where the effects of port facts go (react, title, outcome writer, the start line). Default: none run. */
  sink?: EffectSink;
  /** The Task a chat holds now: the `taskId` of an older turn event that carries no origin (replay only). */
  taskOf?: (sessionId: string) => string | undefined;
  isPrivate?: (pondId: string, sessionId: string) => boolean;
  flag?: (name: "roomCards" | "taskPause") => boolean;
  now?: () => number;
  /** The tick period; default 30 s. */
  tickMs?: number;
}

export interface WorkShell {
  /** The full WorkState (writer included): `apply` persists, announces, and runs port facts' effects through the sink. */
  work: WorkState;
  reader: WorkReader;
  /** Same as `work.apply`. */
  apply(fact: WorkFact): ReturnType<WorkState["apply"]>;
  ports: WorkPorts;
  /** Listens to a host's events (turns, Ducklings, requests). */
  attach(host: HostPort): void;
  /** The one-time back-fill of rows that predate WorkState (run once, before any fact is applied). */
  backfill(): BackfillResult | null;
  /** After a restart: replays each chat's timeline past its cursor, and ends Ducklings that died with the old process. */
  recover(): { replayed: number };
  /** Starts the clock port. */
  start(): void;
  dispose(): void;
}

/** The facts the actors send: their effects come back to the caller. Every other fact's effects run in the sink. */
const ACTOR_FACTS = new Set<WorkFact["t"]>(["move", "spec", "task.made", "routed", "act", "task.imported"]);
/** The facts that are about one Task by id (a Task the table has but WorkState does not is adopted first). */
const TASK_FACTS = new Set<WorkFact["t"]>(["move", "spec", "routed", "act", "pr", "outcome"]);

export function createWorkShell(deps: WorkShellDeps): WorkShell {
  const { store, book } = deps;
  const now = deps.now ?? Date.now;
  const flag = deps.flag ?? ((name) => readFlag(name));
  const sink = deps.sink;

  const sqlite = sqliteWorkStore(store);
  /** Tasks written by the commit in progress, announced once WorkState holds the new record. */
  let written: TaskSaved[] = [];
  let importing = false;
  const port: WorkStorePort = {
    load: (pond) => sqlite.load(pond),
    locate: (ref) => sqlite.locate(ref),
    commit(rows, cursors) {
      // The projection: every changed Task's row, in the transaction that stores the record it comes from.
      const tasks: TaskSaved[] = importing
        ? []
        : rows.flatMap((r) => (r.kind === "task" ? [{ projectId: r.pond, task: (r.data as TaskRec).task }] : []));
      // The tables first: one made inside a transaction that rolls back is gone while the store believes it exists.
      store.ensureRoomCardTables();
      store.transaction(() => {
        book.persist(tasks);
        sqlite.commit(rows, cursors);
      });
      written.push(...tasks);
    },
  };
  const raw = createWorkState({ store: port });

  /** A Task the table holds but WorkState does not (written before this build, or by a test): adopted as it is. */
  const adoptKnown = (fact: WorkFact): void => {
    if (!TASK_FACTS.has(fact.t) || !("task" in fact) || typeof fact.task !== "string") return;
    if (raw.read({ task: fact.task }).tasks.length > 0) return;
    const hit = book.get(fact.task);
    if (hit) apply({ t: "task.imported", pond: hit.projectId, task: hit.task, at: hit.task.updatedAt });
  };

  const apply: WorkState["apply"] = (fact) => {
    adoptKnown(fact);
    importing = fact.t === "task.imported";
    written = [];
    let r: ReturnType<WorkState["apply"]>;
    try {
      r = raw.apply(fact);
    } finally {
      importing = false;
    }
    const tasks = written;
    written = [];
    for (const e of tasks) {
      try {
        book.announce([e]);
      } catch (error) {
        logger.warn("work state task announce failed", { error: String(error) });
      }
    }
    if (!ACTOR_FACTS.has(fact.t) && r.effects.length > 0 && sink) {
      try {
        sink.run(r.effects);
      } catch (error) {
        logger.warn("work state effect sink failed", { error: String(error) });
      }
    }
    return r;
  };
  const work: WorkState = { ...raw, apply, task: (id) => raw.read({ task: id }).tasks[0] ?? null };

  // WorkState follows a row the legacy card writers put in `room_tasks`.
  book.adopt = (tasks) => {
    for (const { projectId, task } of tasks) apply({ t: "task.imported", pond: projectId, task, at: task.updatedAt });
  };

  const ports = createWorkPorts({
    store,
    apply: (fact) => void apply(fact),
    ...(deps.taskOf ? { taskOf: deps.taskOf } : {}),
    ...(deps.isPrivate ? { isPrivate: deps.isPrivate } : {}),
    flag,
    now,
  });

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
        if (d.ducklings.some((x) => x.status === "running") && !liveDucklings(d.sessionId)) {
          apply({ t: "ducklings", session: d.sessionId, items: [], at: now() });
        }
      }
    }
    return { replayed };
  };
  let hostPort: HostPort | undefined;
  const liveDucklings = (session: string): boolean => (hostPort?.helpersOf(session)?.running ?? 0) > 0;

  let stopClock: (() => void) | null = null;
  return {
    work,
    reader: work,
    apply,
    ports,
    attach(host) {
      hostPort = host;
      ports.attach(host);
    },
    backfill() {
      try {
        return backfillWorkState(store, now);
      } catch (error) {
        logger.warn("work state back-fill failed", { error: String(error) });
        return null;
      }
    },
    recover,
    start() {
      stopClock ??= startClock((f) => void apply(f), deps.tickMs, now);
    },
    dispose() {
      stopClock?.();
      stopClock = null;
      ports.dispose();
    },
  };
}
