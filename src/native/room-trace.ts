import { logger } from "../utils/logger.js";
import { pondOf } from "./pond-of.js";
import type { HostEvent } from "./host.js";
import { flag } from "../squeak/flags.js";
import { writeFinish, type FinishWriterPort } from "./room-finish.js";
import {
  cardOf,
  headlineOf,
  isRepeatable,
  milestoneKey,
  milestoneLine,
  milestonesOfCommand,
  nextLine,
  samePlan,
  stepLine,
  usableLine,
  type Milestone,
} from "./room-milestones.js";
import type { HostEvents, Room } from "./room.js";
import { askOfRequest, type TurnBase } from "./room-turns.js";
import { check, needsYouLine, personName, renderCard } from "./room-voice.js";
import type { RoomCardStatus } from "../shared/pond-documents.js";
import { TRACE_POST_PREFIX } from "../shared/room-documents.js";
import type { NativeStore, RoomPostRow } from "./store.js";

/**
 * RoomTrace, now the Milestone card (spec 29, ADR 0011). A Duck's work shows in the Room as ONE card per piece of work,
 * updated in place (`post-updated`, never moved) as Milestones land: a plan step done, a pull request merged, a push to
 * the default branch, a release. Squeak notices them from what happens (the progress strip, the Bash commands that
 * succeeded in the Duck's chat and in its Ducklings), not from the Duck posting. A Duckling's Milestones count as its
 * Duck's; the Room never names a Duckling.
 *
 * One card covers one plan (the Duck's progress strip; a different plan starts a new card), else one person's request
 * (consecutive turns for one person within 30 minutes). A Task's Milestones go to its Task card instead. A private Duck
 * and a turn started from the Room (it speaks there itself) leave nothing. Nothing is back-filled.
 *
 * Card updates never notify (`noWake`, no push). A question for a person is its own new line. When the work is done the
 * finish line at the bottom of the Room says so and points back at the card.
 */

/** A card's id starts with the trace prefix (so it is `onBehalf` on the wire); a replay is a no-op. */
export const TRACE_ID_PREFIX = TRACE_POST_PREFIX;

/** One person's requests this close together (end to end) are one piece of work when there is no plan. */
export const TRACE_COALESCE_MS = 30 * 60_000;

export interface RoomTraceOptions {
  store: NativeStore;
  room: Room;
  /** Writers tried in order for each Milestone's wording; each is checked by RoomVoice. Default: the fixed wording. */
  writers?: (line: string) => FinishWriterPort[];
  timeoutMs?: number;
  /** 16.2b: a private Duck leaves nothing. Flotilla owns the flag; main.ts injects this one question. Default: none is. */
  isPrivate?: (sessionId: string, projectId: string) => boolean;
  /** A Task's Duck: its Milestones go on the Task card. `has`: the chat holds a working Task; `add` puts a line on its card. */
  task?: {
    has(sessionId: string): boolean;
    add(sessionId: string, line: string): boolean;
    /** The open plan step's "Next: ..." line (null when none is open). */
    next?(sessionId: string, line: string | null): boolean;
  };
}

/** One piece of work of one Duck, in memory (a restart starts a new card, never a wrong one). */
interface Work {
  key: string;
  postId: string;
  sessionId: string;
  projectId: string;
  duck: string;
  person: string;
  headline: string;
  /** The Milestone words so far, oldest first. */
  milestones: string[];
  seen: Set<string>;
  plan?: { steps: string[]; current: number; done: Set<number>; number: number; finished: boolean };
  lastAt: number;
  /** The newest turn that served this work, and how it ended. */
  turn?: { id: string; ended: boolean; outcome?: TurnBase["outcome"] };
  /** The card has a row in the Room. */
  posted: boolean;
  /** The finish line was posted. */
  finishLine: boolean;
  /** Requests waiting on a person. */
  waiting: Set<string>;
  /** When the plan completed: a later turn starts new work. */
  completedAt?: number;
}

/** What one event says about the turn it happened in, captured when the event arrives. */
interface Where {
  sessionId: string;
  turn: TurnBase | undefined;
  at: number;
}

export class RoomTrace {
  private readonly inflight = new Set<Promise<void>>();
  /** One chain per Duck, so events settle in the order they arrived. */
  private readonly chains = new Map<string, Promise<void>>();
  private readonly works = new Map<string, Work>();
  /** Bash commands started and not yet answered, by tool-use id. */
  private readonly pending = new Map<string, { sessionId: string; command: string }>();
  private readonly seenCommands = new Set<string>();
  private readonly requests = new Map<string, string>();
  private readonly usedIds = new Set<string>();
  private planSeq = 0;

  constructor(private readonly o: RoomTraceOptions) {}

  /** Watches the Duck's chat. Returns the detach. */
  attach(host: HostEvents): () => void {
    const onEvent = (e: HostEvent): void => {
      try {
        if (e.type === "message") this.onMessage(e);
        else if (e.type === "timeline") this.onTimeline(e.sessionId, e.event);
        else if (e.type === "request") this.onRequest(e.request);
        else if (e.type === "request-resolved") this.onResolved(e.requestId);
      } catch (error) {
        logger.warn("room milestones failed", { error: String(error) });
      }
    };
    host.on("event", onEvent);
    return () => host.off("event", onEvent);
  }

  /** Resolves when the work being written is done (tests). */
  idle(): Promise<void> {
    return Promise.all([...this.inflight]).then(() => undefined);
  }

  private enqueue(sessionId: string, job: () => Promise<void>): void {
    const prev = this.chains.get(sessionId) ?? Promise.resolve();
    const run: Promise<void> = prev
      .then(job)
      .catch((error) => logger.warn("room milestone failed", { error: String(error) }))
      .finally(() => {
        this.inflight.delete(run);
        if (this.chains.get(sessionId) === run) this.chains.delete(sessionId);
      });
    this.chains.set(sessionId, run);
    this.inflight.add(run);
  }

  private where(sessionId: string, at: number, turnId?: string): Where {
    const turns = this.o.room.sessionTurns(sessionId);
    let turn: TurnBase | undefined;
    if (turnId) turn = turns.find((t) => t.turnId === turnId);
    else {
      for (let i = turns.length - 1; i >= 0 && !turn; i--) if (turns[i]!.endedAt === undefined) turn = turns[i];
      turn ??= turns.at(-1);
    }
    return { sessionId, turn, at };
  }

  // ---- what happens: commands, the progress strip, turns, questions ----

  private onMessage(e: Extract<HostEvent, { type: "message" }>): void {
    const p = e.payload as {
      type?: string;
      message?: { content?: unknown };
      command?: unknown;
      id?: unknown;
      status?: unknown;
      exitCode?: unknown;
    } | null;
    if (!p || typeof p !== "object") return;
    const at = Date.parse(e.createdAt) || Date.now();
    if (e.kind === "assistant" && Array.isArray(p.message?.content)) {
      for (const raw of p.message.content as unknown[]) {
        const b = raw as { type?: string; name?: string; id?: string; input?: { command?: unknown } };
        if (
          b?.type === "tool_use" &&
          b.name === "Bash" &&
          typeof b.id === "string" &&
          typeof b.input?.command === "string"
        ) {
          this.pending.set(b.id, { sessionId: e.sessionId, command: b.input.command });
          if (this.pending.size > 500) this.pending.delete(this.pending.keys().next().value!);
        }
      }
    } else if (e.kind === "user" && Array.isArray(p.message?.content)) {
      for (const raw of p.message.content as unknown[]) {
        const b = raw as { type?: string; tool_use_id?: string; is_error?: boolean };
        if (b?.type !== "tool_result" || typeof b.tool_use_id !== "string") continue;
        const call = this.pending.get(b.tool_use_id);
        if (!call) continue;
        this.pending.delete(b.tool_use_id);
        if (b.is_error !== true) this.command(call.sessionId, call.command, b.tool_use_id, at);
      }
    } else if (e.kind === "item/commandExecution" && typeof p.command === "string") {
      const status = typeof p.status === "string" ? p.status : "completed";
      const ok =
        status !== "failed" &&
        status !== "inProgress" &&
        status !== "running" &&
        (p.exitCode === undefined || p.exitCode === 0);
      const id = typeof p.id === "string" ? p.id : `seq${e.seq}`;
      if (ok) this.command(e.sessionId, p.command, id, at);
    }
  }

  /** A shell command succeeded in the Duck's chat or in one of its Ducklings. */
  private command(sessionId: string, command: string, callId: string, at: number): void {
    if (this.seenCommands.has(`${sessionId}:${callId}`)) return;
    const found = (() => {
      const s = this.o.store.getSession(sessionId);
      const pond = s ? pondOf(this.o.store, s, { lenient: true }) : null;
      return pond ? milestonesOfCommand(command, this.o.store.getProject(pond.id)?.defaultBranch ?? "main") : [];
    })();
    if (found.length === 0) return;
    this.seenCommands.add(`${sessionId}:${callId}`);
    if (this.seenCommands.size > 2000) this.seenCommands.delete(this.seenCommands.values().next().value!);
    const where = this.where(sessionId, at);
    for (const m of found) this.enqueue(sessionId, () => this.milestone(where, m, callId));
  }

  private onTimeline(sessionId: string, raw: object): void {
    const event = raw as { type: string } & Record<string, unknown>;
    const at = typeof event.at === "string" ? Date.parse(event.at) || Date.now() : Date.now();
    if (event.type === "step.updated" && event.stepId === "progress") {
      const detail = (event.detail ?? {}) as { steps?: unknown; current?: unknown; percent?: unknown };
      const steps = Array.isArray(detail.steps) ? detail.steps.map(String) : [];
      const current = typeof detail.current === "number" ? detail.current : 0;
      const percent = typeof detail.percent === "number" ? detail.percent : undefined;
      const where = this.where(sessionId, at, typeof event.turnId === "string" ? event.turnId : undefined);
      this.enqueue(sessionId, () => this.plan(where, steps, current, percent));
    } else if (event.type === "turn.started" || event.type === "turn.ended") {
      const turnId = String(event.turnId);
      const where = this.where(sessionId, at, turnId);
      this.enqueue(sessionId, () => this.turnEdge(where, event.type === "turn.ended"));
    }
  }

  private onRequest(r: { id: string; sessionId: string; kind: string; payload: unknown }): void {
    this.requests.set(r.id, r.sessionId);
    const where = this.where(r.sessionId, Date.now());
    this.enqueue(r.sessionId, async () => {
      const w = this.works.get(r.sessionId);
      if (w) {
        w.waiting.add(r.id);
        await this.write(w);
      }
      if (r.kind === "question") await this.askLine(where, r);
    });
  }

  private onResolved(requestId: string): void {
    const sessionId = this.requests.get(requestId);
    if (!sessionId) return;
    this.requests.delete(requestId);
    this.enqueue(sessionId, async () => {
      const w = this.works.get(sessionId);
      if (w?.waiting.delete(requestId)) await this.write(w);
    });
  }

  // ---- the work and its card ----

  /** The Duck's pond, unless the Duck is private or has none. */
  private pondOfDuck(sessionId: string): { projectId: string; duck: string } | null {
    const s = this.o.store.getSession(sessionId);
    const pond = s ? pondOf(this.o.store, s, { lenient: true }) : null;
    if (!s || !pond || this.o.isPrivate?.(sessionId, pond.id)) return null;
    return { projectId: pond.id, duck: this.o.room.duckName(s) };
  }

  /** The Duck's question is its own new line: a direct turn's question is not in the Room otherwise. */
  private async askLine(where: Where, r: { id: string; payload: unknown }): Promise<void> {
    if (where.turn?.room) return; // the Room shows a Room turn's question itself
    const home = this.pondOfDuck(where.sessionId);
    if (!home) return;
    const id = `ask:${r.id}`;
    if (this.o.store.roomPostById(id)) return;
    const ask = askOfRequest(r.id, r.payload);
    const text =
      ask && [...ask.question].length <= 300 && check(ask.question).ok ? ask.question : needsYouLine(home.duck);
    this.o.room.post({
      id,
      projectId: home.projectId,
      author: { kind: "agent", id: where.sessionId, name: home.duck },
      sessionId: where.sessionId,
      kind: "needs",
      text,
    });
  }

  /** The work a Milestone belongs to: the plan's, else the person's request within 30 minutes, else new work. */
  private workFor(where: Where, home: { projectId: string; duck: string }): Work {
    const turn = where.turn;
    const person = personName(turn?.authorName ?? this.o.room.ownerName());
    const prev = this.works.get(where.sessionId);
    const alive = prev && this.o.store.roomPostById(prev.postId)?.deletedAt == null;
    const startedAt = turn?.startedAt ?? where.at;
    if (prev && alive && prev.person === person) {
      const planOpen = prev.plan && !prev.plan.finished;
      const afterDone = prev.completedAt !== undefined && startedAt > prev.completedAt;
      if (
        !afterDone &&
        (planOpen ||
          (!prev.plan && startedAt - prev.lastAt <= TRACE_COALESCE_MS && startedAt >= prev.lastAt - TRACE_COALESCE_MS))
      ) {
        return prev;
      }
    }
    const key = turn?.turnId ?? `at${where.at}`;
    let postId = `${TRACE_ID_PREFIX}${where.sessionId}:${key}`;
    // A second piece of work in one turn (a new plan) is a new card with its own id.
    for (let n = 2; this.usedIds.has(postId); n++) postId = `${TRACE_ID_PREFIX}${where.sessionId}:${key}:${n}`;
    this.usedIds.add(postId);
    const work: Work = {
      key,
      postId,
      sessionId: where.sessionId,
      projectId: home.projectId,
      duck: home.duck,
      person,
      headline: headlineOf(turn?.prompt ?? "", `${home.duck}'s work`),
      milestones: [],
      seen: new Set(),
      lastAt: where.at,
      posted: false,
      finishLine: false,
      waiting: new Set(),
      ...(turn
        ? {
            turn: {
              id: turn.turnId,
              ended: turn.endedAt !== undefined,
              ...(turn.outcome ? { outcome: turn.outcome } : {}),
            },
          }
        : {}),
    };
    this.works.set(where.sessionId, work);
    return work;
  }

  /** A word for the Milestone: a model's when one is given and is clean, else the fixed one. */
  private async word(fixed: string): Promise<string> {
    if (!this.o.writers) return fixed;
    const timeoutMs = this.o.timeoutMs ?? 5_000;
    const written = await writeFinish(
      this.o.writers(fixed),
      {
        task: `Say this milestone as one short plain line of at most 80 characters, not in the first person: ${fixed}`,
        reply: fixed,
      },
      timeoutMs,
      (error) =>
        logger.warn("room milestone wording failed", { error: error instanceof Error ? error.message : String(error) }),
    );
    return usableLine(written) ?? fixed;
  }

  /** Counts one Milestone onto the Duck's work (or its Task card) and rewrites the card. */
  private async milestone(where: Where, m: Milestone | { key: string; fixed: string }, callId?: string): Promise<void> {
    const home = this.pondOfDuck(where.sessionId);
    if (!home) return;
    const fixed = "fixed" in m ? m.fixed : milestoneLine(m);
    const key = "key" in m ? m.key : isRepeatable(m) ? `${milestoneKey(m)}:${callId}` : milestoneKey(m);
    if (this.o.task?.has(where.sessionId)) {
      // The Duck holds a Task: its Milestone belongs on the Task's card.
      if (!this.taskSeen(where.sessionId, key)) this.o.task.add(where.sessionId, await this.word(fixed));
      return;
    }
    if (where.turn?.room) return; // a Room turn speaks in the Room itself
    const w = this.workFor(where, home);
    if (w.seen.has(key)) return;
    w.seen.add(key);
    w.milestones.push(await this.word(fixed));
    w.lastAt = Math.max(w.lastAt, where.at);
    await this.write(w);
  }

  private readonly taskKeys = new Set<string>();
  private taskSeen(sessionId: string, key: string): boolean {
    const k = `${sessionId}:${key}`;
    if (this.taskKeys.has(k)) return true;
    this.taskKeys.add(k);
    return false;
  }

  /** The progress strip moved: steps before `current` are done; the open one is "Next". */
  private async plan(where: Where, steps: string[], current: number, percent: number | undefined): Promise<void> {
    const home = this.pondOfDuck(where.sessionId);
    if (!home || steps.length === 0) return;
    const index = Math.max(0, Math.min(steps.length - 1, current));
    const complete = percent !== undefined && percent >= 100;
    const upto = complete ? steps.length : index;
    if (this.o.task?.has(where.sessionId)) {
      for (let i = 0; i < upto; i++) {
        if (!this.taskSeen(where.sessionId, `step:${i}:${steps[i]}`)) {
          this.o.task.add(where.sessionId, await this.word(stepLine(steps[i]!)));
        }
      }
      this.o.task.next?.(where.sessionId, complete ? null : nextLine(steps[index]!));
      return;
    }
    if (where.turn?.room) return;
    const had = this.works.get(where.sessionId);
    // A different plan starts a new card.
    if (had?.plan && !samePlan(had.plan.steps, steps)) this.works.delete(where.sessionId);
    const w = this.workFor(where, home);
    w.plan ??= { steps, current: index, done: new Set(), number: ++this.planSeq, finished: false };
    const state = w.plan;
    state.steps = steps;
    state.current = index;
    for (let i = 0; i < upto; i++) {
      if (state.done.has(i)) continue;
      state.done.add(i);
      await this.milestone(where, { key: `step:${state.number}:${i}`, fixed: stepLine(steps[i]!) });
    }
    if (complete) this.finishPlan(w, where.at);
    await this.write(w);
  }

  private finishPlan(w: Work, at: number): void {
    if (!w.plan || w.plan.finished) return;
    w.plan.finished = true;
    w.completedAt = at;
  }

  /** A turn started or ended: the card's status follows it. The last step of a plan is done when its turn ends finished. */
  private async turnEdge(where: Where, ended: boolean): Promise<void> {
    const w = this.works.get(where.sessionId);
    const turn = where.turn;
    if (!w || !turn) return;
    const person = personName(turn.authorName ?? this.o.room.ownerName());
    if (!ended) {
      // The next turn continues this work only when it would be this work's turn.
      const same =
        w.person === person &&
        ((w.plan && !w.plan.finished) || (!w.plan && turn.startedAt - w.lastAt <= TRACE_COALESCE_MS));
      if (!same || w.completedAt !== undefined) return;
      w.turn = { id: turn.turnId, ended: false };
      await this.write(w);
      return;
    }
    if (w.turn?.id !== turn.turnId) return;
    w.turn = { id: turn.turnId, ended: true, ...(turn.outcome ? { outcome: turn.outcome } : {}) };
    w.lastAt = Math.max(w.lastAt, turn.endedAt ?? where.at);
    w.waiting.clear();
    if (turn.outcome === "finished" && w.plan && !w.plan.finished && w.plan.current >= w.plan.steps.length - 1) {
      const last = w.plan.steps.length - 1;
      if (!w.plan.done.has(last)) {
        w.plan.done.add(last);
        await this.milestone(where, { key: `step:${w.plan.number}:${last}`, fixed: stepLine(w.plan.steps[last]!) });
      }
      this.finishPlan(w, turn.endedAt ?? where.at);
    }
    await this.write(w);
  }

  private statusOf(w: Work): RoomCardStatus {
    if (w.waiting.size > 0) return "Needs you";
    if (w.turn?.ended && (w.turn.outcome === "error" || w.turn.outcome === "stopped")) return "Blocked";
    if (w.plan) return w.plan.finished ? "Done" : "In progress";
    return w.turn?.ended && w.turn.outcome === "finished" ? "Done" : "In progress";
  }

  /** Posts the card on its first Milestone, then rewrites it in place; at the end of the work, the finish line. */
  private async write(w: Work): Promise<void> {
    if (w.milestones.length === 0) return;
    const status = this.statusOf(w);
    const open = w.plan && !w.plan.finished ? w.plan.steps[w.plan.current] : undefined;
    const card = cardOf({
      headline: w.headline,
      status,
      milestones: w.milestones,
      ...(open && status !== "Done" ? { next: nextLine(open) } : {}),
    });
    if (!check(card).ok) {
      logger.warn("room milestone card refused by the voice check", { reason: JSON.stringify(check(card)) });
      return;
    }
    const text = renderCard(card);
    const stored = flag("roomCards") ? card : null;
    if (!w.posted) {
      if (this.o.store.roomPostById(w.postId)) {
        w.posted = true;
      } else {
        this.o.room.post({
          id: w.postId,
          projectId: w.projectId,
          author: { kind: "agent", id: w.sessionId, name: w.duck },
          sessionId: w.sessionId,
          kind: "message",
          text,
          ...(stored ? { card: stored } : {}),
          // Squeak wrote it for the Duck: it must not wake anyone it names.
          noWake: true,
          at: w.lastAt,
        });
        w.posted = true;
      }
    } else if (this.o.store.updateRoomPostLine(w.postId, text, stored)) {
      // Readers (the Room, the web, Members through room-sync) hear `post-updated`; the card keeps its id and place.
      this.o.room.emit("post-updated", this.o.store.roomPostById(w.postId)!);
    }
    if (status === "Done" && !w.finishLine) this.finishLine(w);
  }

  /** The line at the bottom of the Room: the work is done. It points back at the card (`replyTo`) and wakes no one. */
  private finishLine(w: Work): void {
    w.finishLine = true;
    const id = `${w.postId}:done`;
    if (this.o.store.roomPostById(id)) return;
    const said = `${w.duck} finished: ${w.headline}`;
    const text = check(said).ok && [...said].length <= 500 ? said : `${w.duck} finished the work`;
    const row: RoomPostRow = this.o.store.addRoomPost({
      id,
      projectId: w.projectId,
      authorKind: "agent",
      authorId: w.sessionId,
      authorName: w.duck,
      sessionId: w.sessionId,
      kind: "message",
      level: "room",
      text,
      toSessionId: null,
      detail: null,
      replyTo: w.postId,
      at: Math.max(Date.now(), w.lastAt),
    });
    this.o.room.emit("post", row);
  }
}
