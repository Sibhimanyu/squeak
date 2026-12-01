// Owns when a chat compacts itself: the compaction point for a chat and the between-turns trigger.
// Pure: the host passes the chat, its project's setting and the clock; it sends nothing itself.
import { autoCompactDue, autoCompactThreshold } from "./api-wait.js";
import type { ContextUsage } from "./context-usage.js";

/** The context size at which a chat compacts itself (its project's setting; 90% of the model's window by default; null = off or not Claude). */
export function compactThresholdOf(
  agent: string,
  model: string,
  projectAutoCompactTokens: number | null,
): number | null {
  if (agent !== "claude") return null;
  return autoCompactThreshold(projectAutoCompactTokens, model);
}

/** A Claude chat whose last request was at or past its compaction point compacts now (and not just compacted). */
export function shouldAutoCompact(
  agent: string,
  context: ContextUsage | null,
  threshold: number | null,
  lastCompactAt: number | undefined,
  now: number,
): boolean {
  if (agent !== "claude") return false;
  return autoCompactDue(context, threshold, lastCompactAt, now);
}
