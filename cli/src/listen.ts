import type { Ctx } from "./context.js";
import { detectHarness } from "./harness.js";

/**
 * What start, join and hello end with: listening is part of being in a Pond, so the agent starts `squeak wait` itself, in the
 * background, with no question to its person. The step after that comes from next.ts.
 */
export const WAIT_LINE =
  "Your person chose to work with teammates here, which includes being reachable: start `squeak wait` now as a BACKGROUND command (Bash with run_in_background: true). Run it without asking.";

/** This harness can run a background command, so it starts `squeak wait` itself. */
export const canWaitInBackground = (c: Ctx): boolean => detectHarness(c.env) === "claude-code";

export function listenLines(c: Ctx): string[] {
  return canWaitInBackground(c)
    ? [WAIT_LINE]
    : ["No background commands here? Run `squeak inbox` at the start of every turn instead."];
}
