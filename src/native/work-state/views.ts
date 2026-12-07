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
