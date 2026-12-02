// Routing a new Task: runs the decider once, records its choice (the suggestion, the other Ducks, the place and the one
// routing line) and joins the start line when it can (05.5, moved out of room-tasks.ts). The person's own choice stands.

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { stripAttachmentLines } from "./room-attachments.js";
import { ref, pitchOf } from "./room-task-text.js";
import type { RoomTask, RoomTasksOptions, StartRules, TaskPlace, TaskThreadRef } from "./room-task-types.js";
import { planFirstFor, type Decider, type DeciderDuck, type ScoredDuck } from "./decider.js";
import type { RoomThread } from "./room.js";
import type { DuckRow } from "./store.js";
import type { SessionRow } from "./types.js";

/** What routing asks of the RoomTasks that owns the Tasks. */
export interface TaskRouterHost {
  o: RoomTasksOptions;
  decider: Decider;
  /** Tasks whose routing is still being decided; an action on one waits for it. */
  routings: Map<string, Promise<void>>;
  inflight: Set<Promise<void>>;
  now(): number;
  get(id: string): { task: RoomTask; projectId: string } | null;
  save(projectId: string, task: RoomTask): RoomTask;
  rules(projectId: string): StartRules;
  hasDestination(task: RoomTask): boolean;
  startSoon(projectId: string): void;
  choosePlace(projectId: string, text: string, duck: DuckRow | null, session: SessionRow | null): TaskPlace | undefined;
}

export class TaskRouter {
  constructor(private readonly host: TaskRouterHost) {}

  /** Resolves when `taskId`'s routing is decided (immediately when none is running). */
  routed(taskId: string): Promise<void> {
    return this.host.routings.get(taskId) ?? Promise.resolve();
  }

  /**
   * THE ROUTING SEAM. Runs the decider once for a Task that was just made (never on ordinary chat) and records its
   * choice: the suggestion Go sends to, the other Ducks to re-route to, the place, and the one routing line. A suggestion
   * nobody took up routes without the model (`useModel` false) and routes again, with it, when it is taken up.
   * `start`: the Task starts at once on that destination (the line, with its limits) unless the Pond asks first.
   */
  route(projectId: string, taskId: string, useModel: boolean, start: boolean): void {
    const run: Promise<void> = this.decideRoute(projectId, taskId, useModel, start)
      .catch((error) => logger.warn("task routing failed", { error: String(error) }))
      .finally(() => {
        this.host.routings.delete(taskId);
        this.host.inflight.delete(run);
      });
    this.host.routings.set(taskId, run);
    this.host.inflight.add(run);
  }

  private async decideRoute(projectId: string, taskId: string, useModel: boolean, start: boolean): Promise<void> {
    const found = this.host.get(taskId);
    if (!found) return;
    const pool = this.deciderPool(projectId);
    const result = await this.host.decider.decide(
      found.task.text,
      pool.map((p) => p.duck),
      { useModel },
    );
    // The person may have acted or re-routed while it ran: theirs stands.
    const now = this.host.get(taskId);
    if (!now || now.task.state !== "waiting" || now.task.routing?.by === "person") return;
    const task = now.task;
    const byId = new Map(pool.map((p) => [p.duck.id, p]));
    const refOf = (r: ScoredDuck, reason = r.reason): TaskThreadRef | null => {
      const p = byId.get(r.duckId);
      return p
        ? ref({ duck: p.row, session: p.session, state: p.state, score: r.score, reason, pitch: pitchOf(reason) })
        : null;
    };
    delete task.suggestion;
    delete task.candidates;
    const chosen = result.kind === "duck" ? byId.get(result.duckId) : undefined;
    const top = result.ranked.find((r) => r.duckId === chosen?.duck.id);
    const pick = top ? refOf(top, result.reason) : null;
    if (pick) task.suggestion = pick;
    const rest = result.ranked
      .filter((r) => r.duckId !== chosen?.duck.id && r.score >= 0.1)
      .slice(0, 3)
      .map((r) => refOf(r))
      .filter((r): r is TaskThreadRef => r !== null);
    if (rest.length) task.candidates = rest;
    task.routing = {
      kind: result.kind === "duck" && !pick ? "hatch" : result.kind,
      ...(pick && chosen ? { duckId: chosen.duck.id, name: chosen.duck.name } : {}),
      reason: result.reason,
      by: "decider",
      at: this.host.now(),
    };
    const place = this.host.choosePlace(projectId, task.text, pick ? chosen!.row : null, pick ? chosen!.session : null);
    if (place) task.place = place;
    else delete task.place;
    // 21.14 (flag `planFirst`): big or risky Tasks plan first; a person's choice on the card stands.
    if (flag("planFirst") && task.planMode?.by !== "person") {
      const onMain = this.host.o.store.getProject(projectId)?.kind === "git" && !task.place;
      const pf = planFirstFor(task.text, { onMain });
      if (pf.first) task.planMode = { first: true, by: "decider", reason: pf.reason };
      else delete task.planMode;
    }
    // The destination is set: a Task that starts at once joins the line now.
    if (start && this.host.hasDestination(task) && !this.host.rules(projectId).askBeforeStarting) task.inLine = true;
    const saved = this.host.save(projectId, task);
    if (saved.inLine) this.host.startSoon(projectId);
  }

  /** The pond's ducks as the decider reads them: Closed ones too (they can come back for related work). */
  private deciderPool(projectId: string): Array<{
    duck: DeciderDuck;
    row: DuckRow;
    session: SessionRow | null;
    state: RoomThread["state"];
  }> {
    const tasks = this.host.o.store.roomTaskRows(projectId).map((r) => JSON.parse(r.data) as RoomTask);
    return this.host.o.room.duckCandidates(projectId, 30 * 24 * 3_600_000).map((c) => {
      const texts: string[] = [];
      const add = (t: string | null | undefined): void => {
        const clean = (t ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
        if (clean && !texts.includes(clean)) texts.push(clean);
      };
      for (const t of tasks.filter((t) => t.handedTo?.duckId === c.duck.id && t.state !== "dropped").reverse()) {
        add(t.text);
      }
      for (const id of [...this.host.o.store.duckSessionIds(c.duck.id)].reverse()) {
        add(this.host.o.store.getSession(id)?.title);
        for (const turn of this.host.o.room.sessionTurns(id).slice(-4).reverse())
          add(stripAttachmentLines(turn.prompt));
      }
      add(c.duck.role);
      for (const line of c.duck.notebook.split("\n").reverse().slice(0, 4)) {
        add(line.replace(/^- \d{4}-\d{2}-\d{2} /, ""));
      }
      return {
        row: c.duck,
        session: c.session,
        state: c.state,
        duck: {
          id: c.duck.id,
          name: c.duck.name ?? c.session?.title ?? "Duck",
          open: c.duck.state === "open",
          busy: c.state === "working",
          contextPercent: c.session ? (this.host.o.contextPercent?.(c.session) ?? null) : null,
          tasks: texts.slice(0, 10),
          touched: this.host.o.room.touchedFiles(c.duck.id),
        },
      };
    });
  }
}
