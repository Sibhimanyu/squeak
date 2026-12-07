// WorkState's production ports (design 3.4): the mappers from what the daemon already emits to facts. Each is one small
// function over one source: the timeline (`host.on("event")`), the Duckling snapshot (the host's `status` event, the ONE
// source), requests, and the clock. The effect sink is the last port: in shadow mode it only logs.
//
// Nothing here decides anything about work: a mapper states what happened (and the two flags the reducer cannot read
// itself, `admitOutside` and `taskPause`); WorkState folds it.

import type { StepKind, TimelineEvent, TurnOrigin } from "../../shared/timeline-event.js";
import { logger } from "../../utils/logger.js";
import type { HostEvent } from "../host.js";
import type { Ducklings } from "../ducklings.js";
import { momentOf } from "../room-task-decide.js";
import type { RoomTask } from "../room-task-types.js";
import type { NativeStore } from "../store.js";
import type { RequestRow } from "../types.js";
import type { WorkState } from "./index.js";
import { needOfRequest } from "./needs.js";
import type { Duckling, Need, Routing, WorkEffect, WorkFact } from "./types.js";

// ---- the effect sink ----

/** Where a commit's effects go. Production runs them (the actor, the Room); shadow mode only logs them. */
export interface EffectSink {
  run(effects: WorkEffect[]): void;
}

/** The test sink: keeps every effect, in order. */
export interface RecorderSink extends EffectSink {
  readonly effects: WorkEffect[];
}

export function recorderSink(): RecorderSink {
  const effects: WorkEffect[] = [];
  return {
    effects,
    run(list) {
      effects.push(...list);
    },
  };
}

/** Shadow mode's sink: nothing is executed, each effect is logged at debug. */
export function loggingSink(): EffectSink {
  return {
    run(list) {
      for (const e of list) logger.debug("work.shadow.effect (not run)", e);
    },
  };
}

// ---- requests ----

/** The Need a request row holds (a question with its options, or an approval with the command). */
export function needOfRequestRow(r: RequestRow): Need {
  const m = momentOf(r);
  if (m.kind === "question") {
    return (
      needOfRequest(r.id, r.payload) ?? { kind: "question", requestId: r.id, text: m.text, options: m.options ?? [] }
    );
  }
  return { kind: "approval", requestId: r.id, command: m.command ?? "", why: m.text };
}

// ---- Ducklings ----

/** The host's Ducklings as WorkState's three states: stopped counts as done, an unknown end as failed (never running). */
export function ducklingsOf(list: Ducklings | null | undefined): Duckling[] {
  return (list?.items ?? []).map((d) => ({
    id: d.id,
    name: d.title,
    status: d.status === "running" ? "running" : d.status === "done" || d.status === "stopped" ? "done" : "failed",
  }));
}

// ---- the ports over a host ----

/** What the ports need of the host: its event feed and the Ducklings count the Pond roster reads. */
export interface HostPort {
  on(event: "event", fn: (e: HostEvent) => void): unknown;
  off(event: "event", fn: (e: HostEvent) => void): unknown;
  helpersOf(id: string): { running: number } | null;
}

export interface WorkPortsDeps {
  host: HostPort;
  store: NativeStore;
  /** The shell's `apply`: folds the fact and hands its effects to the sink. */
  apply: (fact: WorkFact) => void;
  /** Reads, to know what WorkState holds (a Task made already). */
  work: Pick<WorkState, "read">;
  /** The Task a chat holds right now (today's binder): the `taskId` of a Room turn's origin. */
  taskOf?: (sessionId: string) => string | undefined;
  /** The Pond's Private rule (Flotilla); false when no Flotilla runs. */
  isPrivate?: (pondId: string, sessionId: string) => boolean;
  /** The two flags the mappers state on facts: `roomCards` (an off switch) and `taskPause`. */
  flag: (name: "roomCards" | "taskPause") => boolean;
  now?: () => number;
}

export interface WorkPorts {
  /** Folds one timeline event of a chat (what `host.on("event")` and a restart's replay both do). */
  timeline(sessionId: string, event: TimelineEvent): void;
  /** A Task the Room changed: WorkState learns of it (made, handed, dropped). */
  task(pondId: string, task: RoomTask): void;
  /** Stops listening. */
  dispose(): void;
}

/** The fields a `turn.started` carries beyond its declared shape: `origin` once the sender stamps it (ADR 0016). */
type StartedExtras = {
  origin?: TurnOrigin;
  room?: true;
  auto?: true;
  fromRoom?: { postId: string; threadId?: string };
  author?: { id: string; name: string; kind?: string };
};

export function attachWorkPorts(deps: WorkPortsDeps): WorkPorts {
  const { host, store } = deps;
  const now = deps.now ?? Date.now;
  const at = (iso: string): number => Date.parse(iso) || now();
  /** The last reply of each chat's turn, until the turn ends. */
  const replies = new Map<string, { turnId: string; text: string }>();
  /** The chats whose last Duckling snapshot had one running (so a snapshot-less status can end them). */
  const running = new Set<string>();

  const duckOf = (session: string): string => store.duckBySession(session)?.id ?? session;

  /** What started this turn: the stamped origin, else derived from the older fields (design section 2). */
  const originOf = (session: string, e: StartedExtras): TurnOrigin => {
    if (e.origin) return e.origin;
    if (e.fromRoom?.threadId) {
      return { kind: "thread", duckId: duckOf(session), postId: e.fromRoom.postId };
    }
    if (e.fromRoom) return { kind: "mention", postId: e.fromRoom.postId };
    if (e.room) return { kind: "task", taskId: deps.taskOf?.(session) ?? "" };
    if (e.auto) return { kind: "auto", by: "agent" };
    // a Duck or the Room speaking to the chat is not new work a person started
    if (e.author?.kind === "duck" || e.author?.kind === "room") return { kind: "auto", by: "agent" };
    return { kind: "outside", ...(e.author ? { by: { id: e.author.id, name: e.author.name } } : {}) };
  };

  const timeline = (session: string, event: TimelineEvent): void => {
    switch (event.type) {
      case "turn.started": {
        const x = event as unknown as StartedExtras;
        const pond = store.duckBySession(session)?.projectId;
        deps.apply({
          t: "turn.started",
          session,
          seq: event.seq,
          turnId: event.turnId,
          origin: originOf(session, x),
          text: event.text,
          at: at(event.at),
          admitOutside: deps.flag("roomCards") && !(pond && deps.isPrivate?.(pond, session)),
        });
        return;
      }
      case "reply.done":
        replies.set(session, { turnId: event.turnId, text: event.text });
        return;
      case "turn.ended": {
        const r = replies.get(session);
        replies.delete(session);
        deps.apply({
          t: "turn.ended",
          session,
          seq: event.seq,
          turnId: event.turnId,
          outcome: event.outcome,
          ...(r && r.turnId === event.turnId ? { reply: r.text } : event.error ? { reply: event.error } : {}),
          at: at(event.at),
          taskPause: deps.flag("taskPause"),
        });
        return;
      }
      case "step.added":
      case "step.updated":
        deps.apply({
          t: "step",
          session,
          seq: event.seq,
          turnId: event.turnId,
          stepId: event.stepId,
          kind: event.kind as StepKind,
          label: event.label,
          status: event.status,
          at: at(event.at),
        });
        return;
      default:
        return; // queue events are not work
    }
  };

  const onEvent = (e: HostEvent): void => {
    try {
      switch (e.type) {
        case "timeline":
          if (e.event.type !== "reply.delta" && "seq" in e.event) timeline(e.sessionId, e.event as TimelineEvent);
          return;
        case "status": {
          // The host's Duckling snapshot is the one source. It leaves `ducklings` off when the chat has none, but a
          // context-size status leaves it off too: absent means empty only when the host says nothing runs.
          if (e.ducklings) {
            const items = ducklingsOf(e.ducklings);
            if (items.some((d) => d.status === "running")) running.add(e.sessionId);
            else running.delete(e.sessionId);
            deps.apply({ t: "ducklings", session: e.sessionId, items, at: now() });
            return;
          }
          if (running.has(e.sessionId) && (deps.host.helpersOf(e.sessionId)?.running ?? 0) === 0) {
            running.delete(e.sessionId);
            deps.apply({ t: "ducklings", session: e.sessionId, items: [], at: now() });
          }
          return;
        }
        case "request":
          deps.apply({
            t: "request",
            session: e.sessionId,
            id: e.request.id,
            need: e.request.resolvedAt ? null : needOfRequestRow(e.request),
            at: now(),
          });
          return;
        case "request-resolved":
          deps.apply({ t: "request", session: e.sessionId, id: e.requestId, need: null, at: now() });
          return;
        default:
          return;
      }
    } catch (error) {
      logger.warn("work state port failed", { error: String(error) });
    }
  };
  host.on("event", onEvent);

  const routeOf = (t: RoomTask): Routing | null => {
    const r = t.routing;
    if (!r) return null;
    return { duck: "existing", duckId: r.duckId ?? "", reason: r.reason, by: r.by, legacy: true };
  };

  const task = (pond: string, t: RoomTask): void => {
    try {
      // work a person started outside the Room: WorkState opens that Task itself, from the turn
      if (t.messageId.startsWith("ot:")) return;
      const known = deps.work.read({ task: t.id }).tasks[0];
      const by = { id: "owner", name: "Owner" };
      if (!known) {
        deps.apply({
          t: "task.made",
          pond,
          task: t.id,
          spec: {
            messageId: t.messageId,
            text: t.text,
            title: t.title,
            ...(t.proposed ? { proposed: true } : {}),
            ...(t.parentTaskId ? { parentTaskId: t.parentTaskId } : {}),
            discussion: t.discussion,
            createdAt: t.createdAt,
            origin: "task",
          },
          at: t.createdAt,
        });
        const route = routeOf(t);
        if (route) deps.apply({ t: "routed", task: t.id, route, at: t.updatedAt });
      }
      const view = deps.work.read({ task: t.id }).tasks[0];
      if (!view) return;
      if (t.handedTo && view.status.k === "queued" && t.state !== "waiting") {
        deps.apply({ t: "act", task: t.id, action: "go", by, args: { to: t.handedTo }, at: t.updatedAt });
      }
      if (t.state === "dropped" && view.status.k !== "dropped") {
        deps.apply({ t: "act", task: t.id, action: "drop", by, at: t.updatedAt });
      }
    } catch (error) {
      logger.warn("work state task port failed", { error: String(error) });
    }
  };

  return {
    timeline,
    task,
    dispose() {
      host.off("event", onEvent);
    },
  };
}

// ---- the clock ----

/** The clock port: a `tick` fact every `everyMs` (the unbound-Task timeout reads it). Unref'd; the returned function stops it. */
export function startClock(
  apply: (fact: WorkFact) => void,
  everyMs = 30_000,
  now: () => number = Date.now,
): () => void {
  const timer = setInterval(() => {
    try {
      apply({ t: "tick", at: now() });
    } catch (error) {
      logger.warn("work state tick failed", { error: String(error) });
    }
  }, everyMs);
  timer.unref();
  return () => clearInterval(timer);
}
