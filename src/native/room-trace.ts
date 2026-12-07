import { logger } from "../utils/logger.js";
import { pondOf } from "./pond-of.js";
import type { HostEvent } from "./host.js";
import { writeFinish, type FinishWriterPort } from "./room-finish.js";
import {
  isRepeatable,
  milestoneKey,
  milestoneLine,
  milestonesOfCommand,
  nextLine,
  stepLine,
  usableLine,
  type Milestone,
} from "./room-milestones.js";
import type { HostEvents, Room } from "./room.js";
import { askOfRequest, type TurnBase } from "./room-turns.js";
import { check, needsYouLine } from "./room-voice.js";
import { TRACE_POST_PREFIX } from "../shared/room-documents.js";
import type { NativeStore } from "./store.js";

/**
 * RoomTrace: a Duck's Milestones (spec 29, ADR 0011) go on its Task card. Squeak notices them from what happens (the
 * progress strip, the Bash commands that succeeded in the Duck's chat and in its Ducklings), not from the Duck posting.
 * A Duckling's Milestones count as its Duck's; the Room never names a Duckling.
 *
 * Every piece of work has a Task card: a Room request, and every turn a person starts outside the Room (WorkState's origin rule:
 * an `outside` turn opens a Task when the Duck holds none). A
 * Milestone lands on the card of the Task the Duck holds; with no Task there is nothing to put it on, and nothing is
 * posted (the standalone `fb:trace:` card and its finish line are gone; `traces-to-cards` turned the old ones into
 * Tasks). A private Duck leaves nothing. A question for a person is its own new line.
 */

/** The id prefix the old standalone Milestone cards had (`onBehalf` on the wire). Nothing writes one now. */
export const TRACE_ID_PREFIX = TRACE_POST_PREFIX;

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
  /** Bash commands started and not yet answered, by tool-use id. */
  private readonly pending = new Map<string, { sessionId: string; command: string }>();
  private readonly seenCommands = new Set<string>();

  constructor(private readonly o: RoomTraceOptions) {}

  /** Watches the Duck's chat. Returns the detach. */
  attach(host: HostEvents): () => void {
    const onEvent = (e: HostEvent): void => {
      try {
        if (e.type === "message") this.onMessage(e);
        else if (e.type === "timeline") this.onTimeline(e.sessionId, e.event);
        else if (e.type === "request") this.onRequest(e.request);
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
    }
  }

  private onRequest(r: { id: string; sessionId: string; kind: string; payload: unknown }): void {
    if (r.kind !== "question") return;
    const where = this.where(r.sessionId, Date.now());
    this.enqueue(r.sessionId, () => this.askLine(where, r));
  }

  // ---- the Duck and its Task card ----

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

  /** Puts one Milestone on the card of the Task the Duck holds. With no Task there is no card to put it on. */
  private async milestone(where: Where, m: Milestone | { key: string; fixed: string }, callId?: string): Promise<void> {
    const home = this.pondOfDuck(where.sessionId);
    if (!home) return;
    const fixed = "fixed" in m ? m.fixed : milestoneLine(m);
    const key = "key" in m ? m.key : isRepeatable(m) ? `${milestoneKey(m)}:${callId}` : milestoneKey(m);
    if (!this.o.task?.has(where.sessionId)) return;
    if (!this.taskSeen(where.sessionId, key)) this.o.task.add(where.sessionId, await this.word(fixed));
  }

  private readonly taskKeys = new Set<string>();
  private taskSeen(sessionId: string, key: string): boolean {
    const k = `${sessionId}:${key}`;
    if (this.taskKeys.has(k)) return true;
    this.taskKeys.add(k);
    return false;
  }

  /** The progress strip moved: steps before `current` are done; the open one is "Next". Only a held Task's card shows it. */
  private async plan(where: Where, steps: string[], current: number, percent: number | undefined): Promise<void> {
    const home = this.pondOfDuck(where.sessionId);
    if (!home || steps.length === 0 || !this.o.task?.has(where.sessionId)) return;
    const index = Math.max(0, Math.min(steps.length - 1, current));
    const complete = percent !== undefined && percent >= 100;
    const upto = complete ? steps.length : index;
    for (let i = 0; i < upto; i++) {
      if (!this.taskSeen(where.sessionId, `step:${i}:${steps[i]}`)) {
        this.o.task.add(where.sessionId, await this.word(stepLine(steps[i]!)));
      }
    }
    this.o.task.next?.(where.sessionId, complete ? null : nextLine(steps[index]!));
  }
}
