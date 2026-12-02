// Whether a call is up, and how long the line is held while a chat works. Pure over a clock the caller passes in:
// no store, no timers. The hold ceiling itself is `MEMO_HOLD_MAX_MS` in voice-constants.ts; this file only reads it.
import { MEMO_HOLD_MAX_MS } from "./voice-constants.js";

/** A call counts as up while the gateway sent something in the last 3 minutes. */
export const CALL_BUSY_MS = 3 * 60_000;

export type CallActivity = { since: number; last: number };

/** The activity after the gateway sent something at `now`: a gap longer than the hold ceiling starts a new call. */
export function touchedActivity(a: CallActivity | null, now: number): CallActivity {
  return a && now - a.last <= MEMO_HOLD_MAX_MS ? { since: a.since, last: now } : { since: now, last: now };
}

/** Whether a phone call looks to be up at `now`. */
export function busyAt(a: CallActivity | null, now: number): { busy: boolean; since?: number } {
  if (!a) return { busy: false };
  return now - a.last <= CALL_BUSY_MS ? { busy: true, since: a.since } : { busy: false };
}
