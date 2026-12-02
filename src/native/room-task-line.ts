// The start line: waiting Tasks Squeak starts itself, oldest first, within the Pond's working-Duck limit, and the short
// retry of a start that failed for a moment (05.5, moved out of room-tasks.ts). It starts a Task only through `act`.

import { logger } from "../utils/logger.js";
import { TaskError, type RoomTask, type RoomTasksOptions, type StartRules } from "./room-task-types.js";

/** Why a start can work a moment later: the Task or its Duck was momentarily taken. */
const isTransientStart = (error: unknown): boolean =>
  error instanceof TaskError && /being handed over|busy in another stream/.test(error.message);

const DEFAULT_RETRY_DELAYS_MS = [2_000, 5_000, 15_000];

/** What the line asks of the RoomTasks that owns the Tasks. */
export interface TaskLineHost {
  o: RoomTasksOptions;
  /** Background work in flight; `idle()` waits on it. */
  inflight: Set<Promise<void>>;
  rules(projectId: string): StartRules;
  act(projectId: string, taskId: string, body: Record<string, unknown>): Promise<RoomTask>;
}

export class TaskLine {
  private readonly lining = new Set<string>();
  private readonly lineAgain = new Set<string>();
  /** Start retries so far per Task, and the Tasks with a retry already scheduled. */
  private readonly retries = new Map<string, number>();
  private readonly retryPending = new Set<string>();

  constructor(private readonly host: TaskLineHost) {}

  /** The Ducks working in a pond: a running chat, or a Task handed to it that has not ended. */
  private workingDucks(projectId: string): Set<string> {
    const out = new Set<string>();
    for (const d of this.host.o.store.listDucks(projectId)) {
      if (this.host.o.room.duckView(d).state === "working") out.add(d.id);
    }
    for (const r of this.host.o.store.roomTaskRows(projectId)) {
      const t = JSON.parse(r.data) as RoomTask;
      if (t.state === "working" && t.handedTo?.duckId) out.add(t.handedTo.duckId);
    }
    return out;
  }

  /** Starts what can start (in the background, never throwing into the caller). */
  startSoon(projectId: string): void {
    const run = this.startLine(projectId)
      .catch((error) => logger.warn("starting waiting tasks failed", { error: String(error) }))
      .finally(() => this.host.inflight.delete(run));
    this.host.inflight.add(run);
  }

  /** A Duck finished, a setting changed or a Task was dropped: whoever is waiting in line may start now. */
  startWaiting(projectId?: string): void {
    for (const p of projectId ? [projectId] : this.host.o.store.listProjects().map((x) => x.id)) {
      if (this.host.o.store.roomTaskRows(p).some((r) => (JSON.parse(r.data) as RoomTask).inLine)) this.startSoon(p);
    }
  }

  /**
   * Waiting Tasks that Squeak starts itself, oldest first. One that goes to a busy Duck queues behind that Duck's work
   * and takes no slot; one that needs an idle Duck waits while the pond is at its limit, and nobody jumps the line.
   */
  private async startLine(projectId: string): Promise<void> {
    if (this.lining.has(projectId)) {
      this.lineAgain.add(projectId);
      return;
    }
    this.lining.add(projectId);
    try {
      do {
        this.lineAgain.delete(projectId);
        await this.startLineOnce(projectId);
      } while (this.lineAgain.has(projectId));
    } finally {
      this.lining.delete(projectId);
    }
  }

  private async startLineOnce(projectId: string): Promise<void> {
    const rules = this.host.rules(projectId);
    if (rules.askBeforeStarting) return;
    const line = this.host.o.store
      .roomTaskRows(projectId)
      .map((r) => JSON.parse(r.data) as RoomTask)
      .filter((t) => t.inLine && t.state === "waiting" && !t.paused && !t.proposed && t.claim?.status !== "asking")
      .sort((a, b) => a.createdAt - b.createdAt);
    // Once a Task that needs a slot is stuck, later slot-takers wait behind it; Tasks that only queue still pass.
    let slotsFull = false;
    for (const t of line) {
      const duck = t.suggestion?.duckId ? this.host.o.store.duckRow(t.suggestion.duckId) : null;
      if (!duck) {
        // The decider chose a new Duck: it hatches (through ChatStarter) once the pond has a free slot.
        if (t.routing?.kind !== "hatch") continue;
        if (slotsFull || this.workingDucks(projectId).size >= rules.maxWorkingDucks) {
          slotsFull = true;
          continue;
        }
        await this.startFromLine(projectId, t.id, { action: "new" }, "could not hatch a duck for a waiting task");
        continue;
      }
      const working = this.workingDucks(projectId);
      const cur = duck.currentSessionId ? this.host.o.store.getSession(duck.currentSessionId) : null;
      const queues = working.has(duck.id) && cur && !cur.archivedAt;
      if (!queues && (slotsFull || working.size >= rules.maxWorkingDucks)) {
        slotsFull = true;
        continue;
      }
      await this.startFromLine(
        projectId,
        t.id,
        queues ? { action: "go", sessionId: cur.id } : { action: "go" },
        "could not start a waiting task",
      );
    }
  }

  /** One start from the line; a transient refusal is retried after a short backoff instead of waiting for a turn end. */
  private async startFromLine(
    projectId: string,
    taskId: string,
    body: Record<string, unknown>,
    warning: string,
  ): Promise<void> {
    try {
      await this.host.act(projectId, taskId, body);
      this.retries.delete(taskId);
    } catch (error) {
      logger.warn(warning, { error: String(error) });
      if (isTransientStart(error)) this.retryLater(projectId, taskId);
    }
  }

  private retryLater(projectId: string, taskId: string): void {
    const delays = this.host.o.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
    const attempt = this.retries.get(taskId) ?? 0;
    if (attempt >= delays.length || this.retryPending.has(taskId)) return;
    this.retries.set(taskId, attempt + 1);
    this.retryPending.add(taskId);
    const run = () => {
      this.retryPending.delete(taskId);
      this.startWaiting(projectId);
    };
    const schedule =
      this.host.o.schedule ??
      ((fn: () => void, ms: number) => {
        setTimeout(fn, ms).unref();
      });
    schedule(run, delays[attempt]!);
  }
}
