// The production EffectSink (design 3.4, the last port): runs the effects of a turn-driven commit. The reducer states
// each effect once, when the fact that causes it is folded: a Task done gets one react and one title look, a finished
// Task asks the outcome writers once, a freed Duck lets the start line move. Squeak writes no Room line here.

import { logger } from "../../utils/logger.js";
import { writeFinishLine, type FinishWriterPort } from "../room-finish.js";
import type { RoomTask } from "../room-task-types.js";
import type { EffectSink } from "./ports.js";
import type { Outcome, WorkEffect, WorkFact } from "./types.js";

export interface SinkDeps {
  /** A Task's row (the projection), for the Pond and the text an effect needs. */
  taskOf(taskId: string): { projectId: string; task: RoomTask } | null;
  /** Lets the start line go (a Pond, or every Pond). */
  startWaiting(projectId?: string): void;
  startSoon(projectId: string): void;
  /** A message to a chat on a Task's behalf (the drop notice). */
  tell(sessionId: string, text: string, taskId: string): Promise<unknown>;
  interrupt?: (sessionId: string) => Promise<unknown>;
  /** The reaction on a Task's card (19.2). */
  react(messageId: string, who: string, emoji: string): void;
  /** The chat's title is looked at again (once per finish). */
  titleDone?: (sessionId: string) => void;
  /** A Duck is asked to open (a Duckling of a Closed Duck reported in); the Room's presence decides. */
  wake?: (sessionId: string, reason: "duckling") => void;
  /** The outcome writers (on-device, then Haiku); absent: the reply's first sentence stands. */
  writers?: () => FinishWriterPort[] | undefined;
  timeoutMs?: number;
  /** The writer's answer comes back as an `outcome` fact (WorkState replaces the fallback in place, once). */
  apply(fact: WorkFact): unknown;
  now(): number;
  /** Runs a background job; `idle()` waits for it (tests). */
  track?: (job: Promise<void>) => void;
}

export function productionSink(d: SinkDeps): EffectSink {
  const outcomeOf = (line: { text: string; card?: { headline: string; points: string[] } }): Outcome => ({
    sentence: line.card?.headline ?? line.text,
    bullets: (line.card?.points ?? []).slice(0, 4),
    chips: [],
  });

  const writeOutcome = async (taskId: string, reply: string): Promise<void> => {
    const writers = d.writers?.();
    const hit = d.taskOf(taskId);
    if (!writers?.length || !hit || !reply.trim()) return;
    try {
      const line = await writeFinishLine(
        writers,
        { task: hit.task.text, reply: reply.trim() },
        d.timeoutMs ?? 12_000,
        (error) =>
          logger.warn("outcome writer failed", { error: error instanceof Error ? error.message : String(error) }),
      );
      if (line) d.apply({ t: "outcome", task: taskId, outcome: outcomeOf(line), at: d.now() });
    } catch (error) {
      logger.warn("outcome skipped", { error: String(error) });
    }
  };

  const run = (e: WorkEffect): void => {
    const taskId = e.task;
    switch (e.type) {
      case "start-waiting":
        d.startWaiting(taskId ? d.taskOf(taskId)?.projectId : undefined);
        return;
      case "start-soon": {
        const projectId = taskId ? d.taskOf(taskId)?.projectId : undefined;
        if (projectId) queueMicrotask(() => d.startSoon(projectId));
        return;
      }
      case "tell":
        void d
          .tell(e.sessionId, e.text, taskId ?? "")
          .catch((error) => logger.warn("task notice failed", { error: String(error) }));
        return;
      case "interrupt":
        void d
          .interrupt?.(e.sessionId)
          ?.catch((error) => logger.warn("task interrupt failed", { error: String(error) }));
        return;
      case "react": {
        const to = taskId ? d.taskOf(taskId)?.task : undefined;
        // an outside Task has no Room post: nothing to react on
        if (to?.messageId && to.handedTo) d.react(to.messageId, to.handedTo.duckId ?? to.handedTo.sessionId, "✅");
        return;
      }
      case "titleDone": {
        const to = taskId ? d.taskOf(taskId)?.task.handedTo : undefined;
        if (to) d.titleDone?.(to.sessionId);
        return;
      }
      case "writeOutcome": {
        const job = writeOutcome(taskId ?? "", e.reply);
        d.track?.(job);
        return;
      }
      case "wake":
        // needsYou: Attention subscribes to the commit feed, nothing else to wake. A Duckling's report opens a Closed Duck.
        if (e.reason === "duckling" && e.session) d.wake?.(e.session, "duckling");
        return;
    }
  };

  return {
    run(list) {
      for (const e of list) {
        try {
          run(e);
        } catch (error) {
          // a title or a reaction is never worth a Task's bookkeeping
          logger.warn("work state effect failed", { type: e.type, error: String(error) });
        }
      }
    },
  };
}
