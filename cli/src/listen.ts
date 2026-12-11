import type { Ctx } from "./context.js";
import { detectHarness } from "./harness.js";

/**
 * What start, join and hello end with: listening is part of being in a Pond, so the agent starts `squeak wait` itself, in the
 * background, with no question to its person. `then` is the step after that; `cd` prefixes the wait when join cloned into a folder.
 */
export const WAIT_LINE =
  "Your person chose to work with teammates here, which includes being reachable: start `squeak wait` now as a BACKGROUND command (Bash with run_in_background: true). Run it without asking.";

export function listen(c: Ctx, then: string, cd = ""): { lines: string[]; next: string; more: string[] } {
  if (detectHarness(c.env) === "claude-code") {
    return {
      lines: [WAIT_LINE],
      next: `${cd}squeak wait`,
      more: [then],
    };
  }
  return {
    lines: ["No background commands here? Run `squeak inbox` at the start of every turn instead."],
    next: then,
    more: [],
  };
}
