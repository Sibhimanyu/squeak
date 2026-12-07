// The views WorkState serves: pure functions of the records. Every surface reads these; none derives its own.

import type { DuckRec, DuckView, Need, PondWork, Status, TaskRec, TaskView } from "./types.js";

/** The Task a chat holds right now: its newest working Task handed to that chat. */
export function heldTask(state: PondWork, sessionId: string): TaskRec | undefined {
  let best: TaskRec | undefined;
  for (const rec of Object.values(state.tasks)) {
    const t = rec.task;
    if (t.state !== "working" || t.handedTo?.sessionId !== sessionId) continue;
    if (!best || t.createdAt > best.task.createdAt || (t.createdAt === best.task.createdAt && t.id > best.task.id))
      best = rec;
  }
  return best;
}

export function isWorking(duck: DuckRec): boolean {
  return !!duck.open || duck.ducklings.some((d) => d.status === "running");
}

function statusOf(state: PondWork, rec: TaskRec): Status {
  const t = rec.task;
  const duck = t.handedTo ? state.ducks[t.handedTo.sessionId] : undefined;
  switch (t.state) {
    case "waiting":
      return { k: "queued" };
    case "working": {
      const ducklings = duck?.ducklings ?? [];
      const need: Need | undefined =
        duck?.need ??
        (t.needsYou ? { kind: "failures", reason: t.needsYou.reason, count: t.failures ?? 0 } : undefined);
      if (need) return { k: "needsYou", need, ducklings };
      return { k: "working", ...(duck?.now ? { now: duck.now.label } : {}), ducklings };
    }
    case "blocked":
      if (t.needsYou) {
        return {
          k: "needsYou",
          need: { kind: "failures", reason: t.needsYou.reason, count: t.failures ?? 0 },
          ducklings: [],
        };
      }
      return { k: "failed", reason: rec.reason ?? "It stopped before finishing." };
    case "done":
      return { k: "done", outcome: rec.outcome ?? { sentence: t.result ?? "", bullets: [], chips: [] } };
    case "dropped":
      return { k: "dropped" };
  }
}

export function taskView(state: PondWork, rec: TaskRec): TaskView {
  const t = rec.task;
  const sessionId = t.handedTo?.sessionId;
  const duckId = t.handedTo?.duckId ?? (sessionId ? state.ducks[sessionId]?.id : undefined);
  const held =
    t.paused || t.stopped || t.plan
      ? {
          ...(t.paused ? { paused: true as const } : {}),
          ...(t.stopped ? { stopped: { id: t.stopped.by, name: t.stopped.by } } : {}),
          ...(t.plan ? { plan: t.plan.state } : {}),
        }
      : undefined;
  return {
    id: t.id,
    pond: state.pond,
    status: statusOf(state, rec),
    ...(held ? { held } : {}),
    ...(rec.routing ? { routing: rec.routing } : {}),
    origin: rec.origin,
    ...(duckId ? { duckId } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(rec.pr ? { pr: rec.pr } : {}),
    version: rec.version,
    changedAt: rec.changedAt,
  };
}

export function duckView(state: PondWork, duck: DuckRec): DuckView {
  const task = heldTask(state, duck.sessionId);
  return {
    id: duck.id,
    pond: state.pond,
    sessionId: duck.sessionId,
    working: isWorking(duck),
    ...(duck.now ? { now: duck.now.label } : {}),
    ducklings: duck.ducklings,
    ...(duck.need ? { need: duck.need } : {}),
    ...(task ? { taskId: task.task.id } : {}),
    version: duck.version,
    changedAt: duck.changedAt,
  };
}

/** A view without its counters: what "drawn" means for the version rule. */
export const drawn = (v: TaskView | DuckView): string => JSON.stringify({ ...v, version: 0, changedAt: 0 });

/**
 * One Duck from all its chats: working if any chat's turn is open or a Duckling runs; the newest chat's now and need;
 * every chat's Ducklings; the newest chat's session. A single chat is returned as is.
 */
export function mergeDuckViews(views: DuckView[]): DuckView | null {
  if (views.length === 0) return null;
  if (views.length === 1) return views[0]!;
  const newest = [...views].sort((a, b) => b.changedAt - a.changedAt || (a.sessionId < b.sessionId ? -1 : 1));
  const first = newest[0]!;
  const withNow = newest.find((v) => v.now);
  const withNeed = newest.find((v) => v.need);
  const withTask = newest.find((v) => v.taskId);
  return {
    id: first.id,
    pond: first.pond,
    sessionId: first.sessionId,
    working: views.some((v) => v.working),
    ...(withNow?.now ? { now: withNow.now } : {}),
    ducklings: views.flatMap((v) => v.ducklings),
    ...(withNeed?.need ? { need: withNeed.need } : {}),
    ...(withTask?.taskId ? { taskId: withTask.taskId } : {}),
    version: Math.max(...views.map((v) => v.version)),
    changedAt: first.changedAt,
  };
}

/** `RoomTask.state` as the wire draws it, computed from the Status (never stored apart from it). */
export function wireStateOf(status: Status): "waiting" | "working" | "done" | "blocked" | "dropped" {
  switch (status.k) {
    case "queued":
      return "waiting";
    case "working":
    case "needsYou":
      return "working";
    case "done":
      return "done";
    case "failed":
      return "blocked";
    case "dropped":
      return "dropped";
  }
}
