import { classify, rollup } from "../shared/chat-status.js";
import type { FleetSession } from "./types.js";

/**
 * What one pond or one stream says at a glance, decided here so every surface (the Mac sidebar, the phone's lists,
 * `/state`) draws the same mark: needs you wins, then working, then error, else idle. A running duckling (background
 * helper) keeps its chat working. Optional on the wire; an older client ignores it.
 */
export type RollupActivity = "working" | "needs_you" | "error" | "idle";

export interface StatusRollup {
  activity: RollupActivity;
  working: number;
  needsYou: number;
}

type RollupInput = Pick<FleetSession, "state" | "asks"> &
  Partial<Pick<FleetSession, "looping" | "retired" | "hostState" | "ducklings" | "errorSeenAt" | "lastActivityAt">> & {
    /** The caller measured that the turn is hanging (`isStalled`). */
    stalled?: boolean | undefined;
  };

/**
 * `needsYou` is the count by the one rule (`needsYouReason`): waiting, looping and an unseen failure all count. The
 * mark still tells them apart: a pond with only failures draws the failed mark (`error`), anything waiting draws
 * the triangle.
 */
export function rollupStatus(sessions: readonly RollupInput[], nowMs: number = Date.now()): StatusRollup {
  return rollup(
    sessions.map((session) =>
      classify(
        {
          status: session.state,
          asks: session.asks,
          looping: session.looping,
          retired: session.retired,
          hostState: session.hostState,
          errorSeenAt: session.errorSeenAt,
          stalled: session.stalled,
          updatedAt: session.lastActivityAt,
          ducklingsRunning: session.ducklings?.running,
        },
        { nowMs },
      ),
    ),
  );
}
