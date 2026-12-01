import { classify, failureCounts as sharedFailureCounts, RECENT_MS } from "../shared/chat-status.js";
import type { FleetSession } from "./types.js";

/**
 * The one rule for "needs you" lives in `src/shared/chat-status.ts` (the reasons and the failure window are
 * explained there). This file keeps the fleet's names and its 5-value reason: `plan` exists only in the shared rule,
 * so it cannot reach the phone wire or the Swift decoders.
 */
export type NeedsYouReason = "approval" | "question" | "looping" | "stalled" | "failed";

/** How long an unseen failure keeps counting. Same window the Mac keeps finished and failed chats in its lists. */
export const FAILED_COUNTS_FOR_MS = RECENT_MS;

export interface NeedsYouInput {
  state: FleetSession["state"];
  asks?: FleetSession["asks"] | undefined;
  looping?: FleetSession["looping"] | undefined;
  retired?: boolean | undefined;
  hostState?: FleetSession["hostState"] | undefined;
  /** When the person opened or dismissed the failure; absent or null = not yet. */
  errorSeenAt?: string | null | undefined;
  /** When the chat last changed (ISO): the failure's age. */
  updatedAt?: string | null | undefined;
  /** The caller measured that the turn is hanging (`isStalled`). */
  stalled?: boolean | undefined;
}

export function needsYouReason(session: NeedsYouInput, nowMs: number): NeedsYouReason | null {
  const reason = classify(
    {
      status: session.state,
      asks: session.asks,
      looping: session.looping,
      retired: session.retired,
      hostState: session.hostState,
      errorSeenAt: session.errorSeenAt,
      updatedAt: session.updatedAt,
      stalled: session.stalled,
    },
    { nowMs },
  ).needsYou?.reason;
  // A fleet state has no awaiting_plan and no access request, so `plan` and `access` are unreachable here; never widen the old union.
  return !reason || reason === "plan" || reason === "access" ? null : reason;
}

/** An error the person has not seen, still young enough to count. */
export function failureCounts(
  session: Pick<NeedsYouInput, "errorSeenAt" | "updatedAt" | "retired">,
  nowMs: number,
): boolean {
  return sharedFailureCounts(session, nowMs);
}
