// The reducer: `reduce(pond, fact) -> { state, changes, effects }`. Pure: no I/O, no clock (time rides on the fact), and it
// never throws (an unknown session, a turn that never started, an illegal move: counted, ignored). It never mutates the
// state it is given; records are replaced, not edited.

import type { RoomTask } from "../room-task-types.js";
import { taskTitle } from "../room-task-text.js";
import { firstSentence } from "../room-turns.js";
import { admit } from "./admit.js";
import {
  apply as move,
  claimRefusal,
  newTask,
  refusal,
  unboundDue,
  whoMay,
  type TaskAction,
  type TaskEffect,
  type TaskEvent,
} from "./moves.js";
import { needOfReply } from "./needs.js";
import {
  SPEC_KEYS,
  type Change,
  type DuckRec,
  type PondWork,
  type SpecPatch,
  type TaskRec,
  type WorkEffect,
  type WorkFact,
} from "./types.js";
import { drawn, duckView, heldTask, isWorking, taskView } from "./views.js";

export interface Reduced {
  state: PondWork;
  changes: Change[];
  effects: WorkEffect[];
}

const OUTCOME_BULLETS_MAX = 4;
const OUTSIDE_TEXT_MAX = 500;

/** A chat becomes a Duck of the Pond (the shell calls this once it knows the chat's Pond and Duck id). */
export function registerDuck(state: PondWork, sessionId: string, duckId: string): PondWork {
  const known = state.ducks[sessionId];
  // a chat first seen before the directory knew its Duck carries its own id until then: the Duck's id replaces it
  if (known)
    return known.id === duckId || known.id !== sessionId
      ? state
      : { ...state, ducks: { ...state.ducks, [sessionId]: { ...known, id: duckId } } };
  const duck: DuckRec = { id: duckId, pond: state.pond, sessionId, ducklings: [], version: 0, changedAt: 0 };
  return { ...state, ducks: { ...state.ducks, [sessionId]: duck } };
}

const draft = (s: PondWork): PondWork => ({
  ...s,
  tasks: { ...s.tasks },
  ducks: { ...s.ducks },
  cursors: { ...s.cursors },
});

export function reduce(state: PondWork, fact: WorkFact): Reduced {
  let s = draft(state);
  const effects: WorkEffect[] = [];
  try {
    run(s, fact, effects);
  } catch {
    s = draft(state);
    s.refused += 1;
    effects.length = 0;
  }
  return finish(state, s, fact.at, effects);
}

// ---- the version rule: a version moves only when a drawn view changes ----

function finish(before: PondWork, s: PondWork, at: number, effects: WorkEffect[]): Reduced {
  const tasks = new Set<string>();
  const ducks = new Set<string>();
  for (const [id, rec] of Object.entries(s.tasks)) {
    if (rec === before.tasks[id]) continue;
    tasks.add(id);
    for (const r of [rec, before.tasks[id]]) {
      const sid = r?.task.handedTo?.sessionId;
      if (sid) ducks.add(sid);
    }
  }
  for (const [sid, d] of Object.entries(s.ducks)) {
    if (d === before.ducks[sid]) continue;
    ducks.add(sid);
    for (const [id, rec] of Object.entries(s.tasks)) if (rec.task.handedTo?.sessionId === sid) tasks.add(id);
  }
  const changes: Change[] = [];
  for (const id of tasks) {
    const rec = s.tasks[id];
    if (!rec) continue;
    const old = before.tasks[id];
    if (old && drawn(taskView(before, old)) === drawn(taskView(s, rec))) continue;
    const next = { ...rec, version: rec.version + 1, changedAt: at };
    s.tasks[id] = next;
    changes.push({ kind: "task", pond: s.pond, id, version: next.version });
  }
  for (const sid of ducks) {
    const duck = s.ducks[sid];
    if (!duck) continue;
    const old = before.ducks[sid];
    if (old && drawn(duckView(before, old)) === drawn(duckView(s, duck))) continue;
    const next = { ...duck, version: duck.version + 1, changedAt: at };
    s.ducks[sid] = next;
    changes.push({ kind: "duck", pond: s.pond, id: next.id, version: next.version });
  }
  return { state: s, changes, effects };
}

// ---- the facts ----

function run(s: PondWork, f: WorkFact, fx: WorkEffect[]): void {
  switch (f.t) {
    case "turn.started":
      return turnStarted(s, f);
    case "turn.ended":
      return turnEnded(s, f, fx);
    case "step":
      return step(s, f);
    case "ducklings":
      return ducklings(s, f, fx);
    case "request":
      return request(s, f, fx);
    case "task.made": {
      // a dropped Task made again (the same message) is a new creation under its old id; any other repeat is a no-op
      const old = s.tasks[f.task];
      if (old && old.task.state !== "dropped") return;
      const spec = f.spec;
      const task = newTask({
        id: f.task,
        messageId: spec.messageId ?? "",
        text: spec.text,
        title: spec.title,
        ...(spec.proposed ? { proposed: true } : {}),
        ...(spec.parentTaskId ? { parentTaskId: spec.parentTaskId } : {}),
        discussion: spec.discussion ?? [],
        createdAt: spec.createdAt ?? f.at,
        at: f.at,
      });
      if (spec.approval) task.approval = { ...spec.approval };
      s.tasks[f.task] = { task, origin: spec.origin ?? "task", version: old?.version ?? 0, changedAt: f.at };
      return;
    }
    case "routed": {
      const rec = s.tasks[f.task];
      if (!rec) return void s.unmatched++;
      const next: TaskRec = { ...rec, routing: f.route };
      if (f.patch) next.task = patched(rec.task, f.patch, f.at);
      s.tasks[f.task] = next;
      return;
    }
    case "task.imported": {
      const old = s.tasks[f.task.id];
      const task: RoomTask = structuredClone(f.task);
      const rec: TaskRec = old
        ? { ...old, task }
        : { task, origin: task.id.startsWith("task:outside:") ? "outside" : "task", version: 0, changedAt: f.at };
      if (task.state === "done" && !rec.outcome) {
        rec.outcome = {
          sentence: task.result || firstSentence(task.summary ?? "") || task.title,
          bullets: (task.milestones ?? []).slice(-OUTCOME_BULLETS_MAX),
          chips: [],
        };
        rec.outcomeFinal = true;
      }
      s.tasks[task.id] = rec;
      return;
    }
    case "spec": {
      const rec = s.tasks[f.task];
      if (!rec) return void s.unmatched++;
      s.tasks[f.task] = { ...rec, task: patched(rec.task, f.patch, f.at) };
      return;
    }
    case "move": {
      const rec = s.tasks[f.task];
      if (!rec) return void s.unmatched++;
      const task: RoomTask = structuredClone(rec.task);
      return runMoves(s, rec, task, [f.event], f.at, fx);
    }
    case "act":
      return act(s, f, fx);
    case "pr": {
      const rec = s.tasks[f.task];
      if (!rec) return void s.unmatched++;
      const next: TaskRec = { ...rec };
      if (f.pr) next.pr = f.pr;
      else delete next.pr;
      s.tasks[f.task] = next;
      return;
    }
    case "outcome": {
      const rec = s.tasks[f.task];
      if (!rec) return void s.unmatched++;
      if (rec.task.state !== "done") return void s.refused++;
      // 7: replaces the reply-sentence fallback in place, once
      if (rec.outcomeFinal) return;
      // the row's `summary` (what the card draws as the finish) follows the outcome, unless a Duck's own words are there
      const task: RoomTask =
        rec.task.summary || !f.outcome.sentence ? rec.task : { ...rec.task, summary: f.outcome.sentence };
      s.tasks[f.task] = {
        ...rec,
        task,
        outcome: { ...f.outcome, bullets: f.outcome.bullets.slice(0, OUTCOME_BULLETS_MAX) },
        outcomeFinal: true,
      };
      return;
    }
    case "tick":
      return tick(s, f.at);
  }
}

/** The effects a move asks for, as WorkEffects of this Task. */
function tag(fx: WorkEffect[], taskId: string, effects: TaskEffect[]): void {
  for (const e of effects) {
    if (e.type === "settle-finish") continue; // Squeak writes no Room lines on a Duck's behalf
    if (e.type === "done-now") fx.push({ type: "react", task: taskId }, { type: "titleDone", task: taskId });
    else fx.push({ ...e, task: taskId });
  }
}

/** The chat's newest handed Task, unless it is done or dropped. */
function unsettledOf(s: PondWork, session: string): TaskRec | undefined {
  let last: TaskRec | undefined;
  for (const rec of Object.values(s.tasks)) {
    const t = rec.task;
    if (t.handedTo?.sessionId !== session || t.proposed) continue;
    if (!last || t.createdAt > last.task.createdAt || (t.createdAt === last.task.createdAt && t.id > last.task.id))
      last = rec;
  }
  return last && last.task.state !== "done" && last.task.state !== "dropped" ? last : undefined;
}

/** Seq gate for a session fact: the Duck, or null for an unknown session (counted) or a replay (a no-op). */
function gate(s: PondWork, session: string, seq: number): DuckRec | null {
  const duck = s.ducks[session];
  if (!duck) {
    s.unmatched++;
    return null;
  }
  const cursor = s.cursors[session];
  if (cursor !== undefined && seq <= cursor) return null;
  s.cursors[session] = seq;
  return duck;
}

function turnStarted(s: PondWork, f: Extract<WorkFact, { t: "turn.started" }>): void {
  const duck = gate(s, f.session, f.seq);
  if (!duck) return;
  const d: DuckRec = { ...duck, open: { turnId: f.turnId, origin: f.origin } };
  delete d.now;
  // a question asked in a reply is answered by the next turn
  if (d.need && d.need.kind === "question" && d.need.requestId.startsWith("reply:")) delete d.need;
  s.ducks[f.session] = d;
  const adm = admit(f.origin, { holdsUnsettled: !!unsettledOf(s, f.session), admitOutside: f.admitOutside ?? true });
  let rec: TaskRec | undefined;
  switch (adm.action) {
    case "bind":
      rec = s.tasks[adm.taskId!];
      if (!rec) s.unmatched++;
      break;
    case "hold":
      rec = heldTask(s, f.session);
      break;
    case "open": {
      const text = f.text.replace(/\s+/g, " ").trim().slice(0, OUTSIDE_TEXT_MAX);
      const id = `task:outside:${f.session}:${f.turnId}`;
      if (!text || s.tasks[id]) break;
      const task = newTask({
        id,
        messageId: "",
        text,
        title: taskTitle(text),
        discussion: [],
        createdAt: f.at,
        at: f.at,
      });
      // who asked: the person whose turn it was (no `by`: the Owner, which the card falls back to)
      if (f.origin.kind === "outside" && f.origin.by) task.askedBy = { id: f.origin.by.id, name: f.origin.by.name };
      rec = {
        task,
        origin: "outside",
        anchor: { kind: "turn", sessionId: f.session, turnId: f.turnId },
        version: 0,
        changedAt: f.at,
      };
      break;
    }
    case "none":
      break;
  }
  if (!rec) return;
  const task: RoomTask = structuredClone(rec.task);
  if (task.state === "waiting" && !task.handedTo) {
    move(task, {
      type: "hand",
      to: { sessionId: f.session, duckId: duck.id, title: "Duck", newThread: false },
    });
  }
  if (task.state !== "working") {
    // a settled Task takes no turn; an opened one is still new
    if (adm.action === "open") s.tasks[task.id] = rec;
    return;
  }
  if (task.handedTo?.sessionId === f.session) task.handedTo.turnId = `${f.session}:${f.turnId}`;
  task.updatedAt = f.at;
  const bound: TaskRec = { ...rec, task };
  delete bound.pendingEnd;
  s.tasks[task.id] = bound;
  s.ducks[f.session] = { ...d, open: { ...d.open!, taskId: task.id } };
}

function turnEnded(s: PondWork, f: Extract<WorkFact, { t: "turn.ended" }>, fx: WorkEffect[]): void {
  const duck = gate(s, f.session, f.seq);
  if (!duck) return;
  if (!duck.open || duck.open.turnId !== f.turnId) return void s.unmatched++;
  const taskId = duck.open.taskId;
  // a Duck is free again: whoever waits in the start line may go (the sink runs it)
  fx.push({ type: "start-waiting", session: f.session });
  const d: DuckRec = { ...duck };
  delete d.open;
  delete d.now;
  // 3: a request's need is left when the turn ends
  if (d.need && d.need.kind !== "failures" && !d.need.requestId.startsWith("reply:")) delete d.need;
  const ask = f.outcome === "done" ? needOfReply(f.turnId, f.reply) : null;
  if (ask) {
    d.need = ask;
    fx.push({ type: "wake", reason: "needsYou", session: f.session, ...(taskId ? { task: taskId } : {}) });
  }
  s.ducks[f.session] = d;
  const rec = taskId ? s.tasks[taskId] : undefined;
  if (!rec) return;
  // a Duck that asked has not finished: the Task stays working, needing the person
  if (ask) return;
  const taskPause = f.taskPause ?? true;
  const finished = f.outcome === "done";
  if (finished && d.ducklings.some((x) => x.status === "running")) {
    // 1: done needs the turn ended AND no running Duckling
    s.tasks[rec.task.id] = {
      ...rec,
      pendingEnd: {
        ...(f.reply ? { reply: f.reply } : {}),
        ...(f.ownPost ? { ownPost: f.ownPost } : {}),
        taskPause,
        at: f.at,
      },
    };
    return;
  }
  settle(
    s,
    rec,
    {
      outcome: f.outcome,
      ...(f.reply ? { reply: f.reply } : {}),
      ...(f.ownPost ? { ownPost: f.ownPost } : {}),
      taskPause,
      at: f.at,
    },
    fx,
  );
}

/** The Task's turn is over for good: run the `turn-ended` move and what follows it. */
function settle(
  s: PondWork,
  rec: TaskRec,
  e: { outcome: "done" | "stopped" | "failed"; reply?: string; ownPost?: string; taskPause: boolean; at: number },
  fx: WorkEffect[],
): void {
  const task: RoomTask = structuredClone(rec.task);
  const was = task.state;
  const ev: TaskEvent = {
    type: "turn-ended",
    outcome: e.outcome === "done" ? "finished" : e.outcome === "stopped" ? "stopped" : "error",
    ...(e.reply ? { reply: e.reply } : {}),
    taskPause: e.taskPause,
    now: e.at,
  };
  tag(fx, task.id, move(task, ev));
  const next: TaskRec = { ...rec, task };
  delete next.pendingEnd;
  delete next.reason;
  if (task.state === "blocked") {
    next.reason = e.outcome === "failed" ? firstSentence(e.reply ?? "") || "The turn failed." : "The turn stopped.";
  }
  if (task.state === "done" && was !== "done") {
    // 7: the reply's first sentence stands in until the `outcome` fact replaces it
    next.outcome = { sentence: (e.reply ? firstSentence(e.reply) : "") || task.result || "", bullets: [], chips: [] };
    delete next.outcomeFinal;
    const own = e.ownPost?.trim();
    if (own) {
      // the Duck's own Room post during the turn is the outcome: no writer call, nothing Squeak writes
      next.outcome = { sentence: own, bullets: [], chips: [] };
      next.outcomeFinal = true;
      next.task = { ...task, summary: own };
    } else fx.push({ type: "writeOutcome", task: task.id, reply: e.reply ?? "" });
  }
  if (task.needsYou && !rec.task.needsYou) {
    fx.push({
      type: "wake",
      reason: "needsYou",
      task: task.id,
      ...(task.handedTo ? { session: task.handedTo.sessionId } : {}),
    });
  }
  s.tasks[task.id] = next;
}

function step(s: PondWork, f: Extract<WorkFact, { t: "step" }>): void {
  const duck = gate(s, f.session, f.seq);
  if (!duck) return;
  if (duck.open?.turnId !== f.turnId) return void s.unmatched++;
  const d: DuckRec = { ...duck };
  if (f.status === "running") d.now = { stepId: f.stepId, label: f.label };
  else if (d.now?.stepId === f.stepId) delete d.now;
  s.ducks[f.session] = d;
}

function ducklings(s: PondWork, f: Extract<WorkFact, { t: "ducklings" }>, fx: WorkEffect[]): void {
  const duck = s.ducks[f.session];
  if (!duck) return void s.unmatched++;
  const d: DuckRec = { ...duck, ducklings: f.items.map((i) => ({ id: i.id, name: i.name, status: i.status })) };
  s.ducks[f.session] = d;
  // a Duckling that was running and has reported in wakes a Closed Duck (it is absent from the snapshot or no longer running)
  const stillRunning = new Set(f.items.filter((i) => i.status === "running").map((i) => i.id));
  if (duck.ducklings.some((x) => x.status === "running" && !stillRunning.has(x.id)))
    fx.push({ type: "wake", reason: "duckling", session: f.session });
  if (isWorking(d)) return;
  // the last Duckling ended after its turn did: the held Tasks are done now, with no turn event
  for (const rec of Object.values(s.tasks)) {
    if (rec.pendingEnd && rec.task.handedTo?.sessionId === f.session) {
      const p = rec.pendingEnd;
      settle(
        s,
        rec,
        {
          outcome: "done",
          ...(p.reply ? { reply: p.reply } : {}),
          ...(p.ownPost ? { ownPost: p.ownPost } : {}),
          taskPause: p.taskPause,
          at: p.at,
        },
        fx,
      );
      fx.push({ type: "start-waiting", session: f.session });
    }
  }
}

function request(s: PondWork, f: Extract<WorkFact, { t: "request" }>, fx: WorkEffect[]): void {
  const duck = s.ducks[f.session];
  if (!duck) return void s.unmatched++;
  const d: DuckRec = { ...duck };
  if (f.need) {
    const fresh = !duck.need || !("requestId" in duck.need) || duck.need.requestId !== f.id;
    d.need = f.need;
    const held = heldTask(s, f.session);
    if (fresh)
      fx.push({ type: "wake", reason: "needsYou", session: f.session, ...(held ? { task: held.task.id } : {}) });
  } else if (d.need && "requestId" in d.need && d.need.requestId === f.id) delete d.need;
  s.ducks[f.session] = d;
}

function tick(s: PondWork, now: number): void {
  for (const rec of Object.values(s.tasks)) {
    const t = rec.task;
    if (!unboundDue(t, now) || rec.pendingEnd) continue;
    const duck = s.ducks[t.handedTo!.sessionId];
    if (duck && isWorking(duck)) continue;
    const task: RoomTask = structuredClone(t);
    move(task, { type: "unbound" });
    s.tasks[t.id] = { ...rec, task, reason: "No Duck picked this up." };
  }
}

// ---- a person's action ----

function act(s: PondWork, f: Extract<WorkFact, { t: "act" }>, fx: WorkEffect[]): void {
  const rec = s.tasks[f.task];
  if (!rec) return void s.unmatched++;
  const refused = (): void => void s.refused++;
  if (whoMay(f.action, f.by.member ? f.by.id : undefined)) return refused();
  const task: RoomTask = structuredClone(rec.task);
  const args = f.args ?? {};
  if (refusal(task, f.action as TaskAction, { ...(args.claim ? { sessionId: args.claim.sessionId } : {}) }))
    return refused();
  if ((f.action === "allow" || f.action === "deny") && claimRefusal(task)) return refused();
  const events: TaskEvent[] = [];
  let duck: DuckRec | undefined = task.handedTo ? s.ducks[task.handedTo.sessionId] : undefined;
  switch (f.action) {
    case "go":
    case "new":
      if (!args.to) return refused();
      events.push({
        type: "hand",
        to: args.to,
        ...(args.place ? { place: args.place } : {}),
        ...(args.plan ? { plan: args.plan } : {}),
      });
      break;
    case "allow":
      events.push({ type: "claim-allowed" });
      if (args.to) events.push({ type: "hand", to: args.to, ...(args.place ? { place: args.place } : {}) });
      break;
    case "deny":
      events.push({ type: "deny" });
      break;
    case "approve":
      events.push({ type: "approve", line: !!args.line });
      break;
    case "continue":
      events.push({ type: "continue", now: f.at });
      break;
    case "pause":
      events.push({ type: "pause", at: f.at });
      break;
    case "resume":
      events.push({ type: "resume", now: f.at });
      break;
    case "drop":
      events.push({ type: "drop" });
      break;
    case "approve-plan":
      events.push({ type: "approve-plan", now: f.at });
      break;
    case "claim":
      if (!args.claim) return refused();
      events.push({ type: "claim", claim: args.claim });
      break;
    case "changes":
    case "retry":
      events.push({ type: "reopen", now: f.at });
      break;
    case "stop":
      events.push({ type: "stop", by: f.by.name, at: f.at });
      break;
    case "unsplit":
      if (task.split) task.split = { ...task.split, undone: true };
      break;
    case "answer":
      // 3: the person's answer leaves needs-you
      if (duck?.need && (!args.requestId || !("requestId" in duck.need) || duck.need.requestId === args.requestId)) {
        duck = { ...duck };
        delete duck.need;
        s.ducks[duck.sessionId] = duck;
      }
      break;
    case "reroute": // the new route arrives as a `routed` fact
    case "plan-mode":
    case "ship":
      break;
  }
  runMoves(s, rec, task, events, f.at, fx);
}

/** The ONE path a Task's moves run: each event in order on the clone, then the record's own bookkeeping. */
function runMoves(s: PondWork, rec: TaskRec, task: RoomTask, events: TaskEvent[], at: number, fx: WorkEffect[]): void {
  for (const e of events) tag(fx, task.id, move(task, e));
  task.updatedAt = Math.max(at, task.updatedAt);
  // The person's word reached the Duck before the move did (the send comes first): the turn it started is this Task's.
  const duck = task.handedTo ? s.ducks[task.handedTo.sessionId] : undefined;
  const open = duck?.open;
  if (
    task.state === "working" &&
    task.handedTo &&
    duck &&
    open &&
    !open.taskId &&
    open.origin.kind === "task" &&
    open.origin.taskId === task.id
  ) {
    task.handedTo.turnId = `${task.handedTo.sessionId}:${open.turnId}`;
    s.ducks[duck.sessionId] = { ...duck, open: { ...open, taskId: task.id } };
  }
  const next: TaskRec = { ...rec, task };
  if (task.state !== "blocked") delete next.reason;
  if (task.state === "done") delete next.pendingEnd;
  if (events.some((e) => ["reopen", "resume", "continue"].includes(e.type))) delete next.pendingEnd;
  s.tasks[task.id] = next;
}

/** A copy of `task` with the spec `patch` applied (`null` removes a field); time moves forward only. */
function patched(task: RoomTask, patch: SpecPatch, at: number): RoomTask {
  const next: RoomTask = structuredClone(task);
  const into = next as unknown as Record<string, unknown>;
  for (const key of SPEC_KEYS) {
    if (!(key in patch)) continue;
    const v = patch[key];
    if (v === null || v === undefined) delete into[key];
    else into[key] = structuredClone(v);
  }
  next.updatedAt = Math.max(at, next.updatedAt);
  return next;
}
