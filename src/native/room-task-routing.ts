// Routing a new Task: runs the decider once, records its choice (the suggestion, the other Ducks, the place and the one
// routing line) and joins the start line when it can (05.5, moved out of room-tasks.ts). The person's own choice stands.

import { flag } from "../squeak/flags.js";
import { logger } from "../utils/logger.js";
import { postContextLine, readPostContext } from "./post-context.js";
import { stripAttachmentLines } from "./room-attachments.js";
import type { TaskBook } from "./room-task-book.js";
import type { TaskLine } from "./room-task-line.js";
import type { TaskWrites } from "./room-task-writes.js";
import { ref, pitchOf, tokens } from "./room-task-text.js";
import {
  TASK_CONTINUE_SCORE,
  type RoomTask,
  type RoomTasksOptions,
  type TaskPlace,
  type TaskThreadRef,
} from "./room-task-types.js";
import { firstSentence } from "./room-turns.js";
import { likelyPaths } from "./board-paths.js";
import { PondBoard } from "./pond-board.js";
import { planFirstFor, type Decider, type DeciderDuck, type ScoredDuck } from "./decider.js";
import type { RoomThread } from "./room.js";
import type { DuckRow } from "./store.js";
import { trySplit, type SplitPart, type TaskSplitPort } from "./task-split.js";
import type { SessionRow } from "./types.js";
import type { GoesTo } from "./task-suggester.js";

export class TaskRouter {
  constructor(
    private readonly o: RoomTasksOptions,
    private readonly decider: Decider,
    private readonly book: TaskBook,
    private readonly line: TaskLine,
    private readonly writes: TaskWrites,
    /** Spec 30: makes the sub-Tasks of a split (each routes like any Task) and marks the parent; RoomTasks owns Task creation. */
    private readonly splitInto: (projectId: string, parent: RoomTask, parts: SplitPart[]) => void = () => undefined,
    private readonly splitter: TaskSplitPort | null = null,
  ) {}

  /** Resolves when `taskId`'s routing is decided (immediately when none is running). */
  routed(taskId: string): Promise<void> {
    return this.book.routings.get(taskId) ?? Promise.resolve();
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
        this.book.routings.delete(taskId);
        this.book.inflight.delete(run);
      });
    this.book.routings.set(taskId, run);
    this.book.inflight.add(run);
  }

  /** Where the decider's rules would send `text` now (no model, no Task): an existing Duck by name, or a new one. */
  async pickFor(projectId: string, text: string): Promise<GoesTo | null> {
    const pool = this.deciderPool(projectId);
    const result = await this.decider.decide(
      text,
      pool.map((p) => p.duck),
      { useModel: false },
    );
    if (result.kind !== "duck") return result.kind === "hatch" ? { kind: "new" } : null;
    const name = pool.find((p) => p.duck.id === result.duckId)?.duck.name;
    return name ? { kind: "existing", duckName: name } : { kind: "new" };
  }

  private async decideRoute(projectId: string, taskId: string, useModel: boolean, start: boolean): Promise<void> {
    const found = this.book.get(taskId);
    if (!found) return;
    // Spec 30: the decider reads the Pond's file list and the discussion the Task carries, not its text alone.
    const files = (await this.o.files?.list(projectId).catch((): string[] => [])) ?? [];
    const pool = this.deciderPool(projectId);
    // A sub-Task of a split also carries the paths the split named: they route it, and reach no Duck's prompt.
    // What the person had open in the Stage when they wrote it routes the Task too (the artifact's path names the area).
    const open = postContextLine(readPostContext(this.o.store.roomPostById(found.task.messageId)?.context ?? null));
    const discussion = [discussionText(found.task), open ?? "", ...(found.task.splitPaths ?? [])]
      .filter(Boolean)
      .join("\n");
    const result = await this.decider.decide(
      found.task.text,
      pool.map((p) => p.duck),
      { useModel, discussion, files },
    );
    // The person may have acted or re-routed while it ran: theirs stands.
    const now = this.book.get(taskId);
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
      at: this.book.now(),
    };
    const place = this.choosePlace(projectId, task.text, pick ? chosen!.row : null, pick ? chosen!.session : null);
    if (place) task.place = place;
    else delete task.place;
    // Spec 30: another working Duck in the same Stream on paths this Task overlaps is a warning, never a block or a reroute.
    delete task.overlaps;
    const stream = PondBoard.streamOf(task.place);
    if (this.o.board && stream && result.kind !== "wait") {
      const likely = likelyPaths(`${task.text}\n${discussion}`, files);
      const overlaps = this.o.board.overlapsFor(projectId, {
        stream,
        paths: [...likely.named, ...likely.inferred],
        ...(chosen ? { excludeDuckId: chosen.duck.id } : {}),
      });
      if (overlaps.length > 0) {
        task.overlaps = overlaps;
        const who = chosen?.duck.name ?? "Another duck";
        for (const o of overlaps) {
          this.o.board.notify(projectId, o.duckId, `${who} took a task that touches ${o.path}, where you work too.`);
        }
      }
    }
    // 21.14 (flag `planFirst`): big or risky Tasks plan first; a person's choice on the card stands.
    const planned = flag("planFirst") && task.planMode?.by !== "person";
    if (planned) {
      const onMain = this.o.store.getProject(projectId)?.kind === "git" && !task.place;
      const pf = planFirstFor(task.text, { onMain });
      if (pf.first) task.planMode = { first: true, by: "decider", reason: pf.reason };
      else delete task.planMode;
    }
    let current = task;
    // Spec 30: a plan-first Task from the Room (not a sub-Task, not a hand-off, not an untaken suggestion, not one a
    // person un-split) may be cut once into sub-Tasks. It is saved routed but not in the line first, so nothing starts
    // it while the one model call runs; a person's own choice made meanwhile stands.
    if (planned && useModel && task.planMode?.first && !task.parentTaskId && !task.split && this.splitter) {
      this.writes.routed(task);
      const parts = await trySplit(
        this.splitter,
        { task: task.text, discussion, files },
        this.o.splitTimeoutMs,
        (error) => logger.warn("task split failed", { error: String(error) }),
      );
      const fresh = this.book.get(taskId)?.task;
      if (!fresh || fresh.state !== "waiting" || fresh.routing?.by === "person") return;
      current = fresh;
      if (parts && fresh.planMode?.by !== "person" && !fresh.split) {
        this.splitInto(projectId, fresh, parts);
        return;
      }
    }
    // The destination is set: a Task that starts at once joins the line now.
    if (start && this.book.hasDestination(current) && !this.book.rules(projectId).askBeforeStarting) {
      current.inLine = true;
    }
    const saved = this.writes.routed(current);
    if (saved.inLine) this.line.startSoon(projectId);
  }

  /**
   * Where a task runs. A duck that already works in a stream whose recent turns match the task strongly continues
   * there; anything else goes to a new stream off the default branch (a plain-folder pond has no streams: absent).
   */
  choosePlace(
    projectId: string,
    text: string,
    duck: DuckRow | null,
    session: SessionRow | null,
  ): TaskPlace | undefined {
    const project = this.o.store.getProject(projectId);
    if (!project || project.kind === "folder") return undefined;
    const here = this.o.room.placeOf(session);
    if (here && duck && this.streamScore(session!, tokens(text)) >= TASK_CONTINUE_SCORE) return here;
    const branch = this.o.newBranch?.(projectId, text);
    return branch ? { kind: "new", branch } : undefined;
  }

  /** How well a chat's stream (title, branch) and its last turns fit a task's words. */
  private streamScore(session: SessionRow, want: Set<string>): number {
    const ws = session.workspaceId ? this.o.store.getWorkspace(session.workspaceId) : null;
    const named = tokens(`${session.title ?? ""} ${ws?.title ?? ""} ${ws?.branch.replace(/[-_/]+/g, " ") ?? ""}`);
    const turns = this.o.room
      .sessionTurns(session.id)
      .slice(-4)
      .map((t) => tokens(`${t.prompt} ${firstSentence(t.reply ?? "")}`));
    let raw = 0;
    for (const w of want) raw += named.has(w) ? 3 : turns.some((x) => x.has(w)) ? 1.5 : 0;
    return raw;
  }

  /** The pond's ducks as the decider reads them: Closed ones too (they can come back for related work). */
  private deciderPool(projectId: string): Array<{
    duck: DeciderDuck;
    row: DuckRow;
    session: SessionRow | null;
    state: RoomThread["state"];
  }> {
    const tasks = this.o.store.roomTaskRows(projectId).map((r) => JSON.parse(r.data) as RoomTask);
    const board = new Map((this.o.board?.rows(projectId) ?? []).map((r) => [r.duckId, r]));
    return this.o.room.duckCandidates(projectId, 30 * 24 * 3_600_000).map((c) => {
      const texts: string[] = [];
      const add = (t: string | null | undefined): void => {
        const clean = (t ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
        if (clean && !texts.includes(clean)) texts.push(clean);
      };
      for (const t of tasks.filter((t) => t.handedTo?.duckId === c.duck.id && t.state !== "dropped").reverse()) {
        add(t.text);
      }
      for (const id of [...this.o.store.duckSessionIds(c.duck.id)].reverse()) {
        add(this.o.store.getSession(id)?.title);
        for (const turn of this.o.room.sessionTurns(id).slice(-4).reverse()) add(stripAttachmentLines(turn.prompt));
      }
      add(c.duck.role);
      for (const line of c.duck.notebook.split("\n").reverse().slice(0, 4)) {
        add(line.replace(/^- \d{4}-\d{2}-\d{2} /, ""));
      }
      const onBoard = board.get(c.duck.id);
      return {
        row: c.duck,
        session: c.session,
        state: c.state,
        duck: {
          id: c.duck.id,
          name: c.duck.name ?? c.session?.title ?? "Duck",
          open: c.duck.state === "open",
          busy: c.state === "working",
          contextPercent: c.session ? (this.o.contextPercent?.(c.session) ?? null) : null,
          tasks: texts.slice(0, 10),
          touched: this.o.room.touchedFiles(c.duck.id),
          paths: onBoard?.paths ?? [],
          goal: onBoard?.goal ?? "",
        },
      };
    });
  }
}

/** The Room discussion a Task carries as plain text (not the message that made it), read beside its text by the decider. */
function discussionText(task: RoomTask): string {
  return task.discussion
    .filter((m) => m.id !== task.messageId)
    .map((m) => stripAttachmentLines(m.text).replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 2000);
}
