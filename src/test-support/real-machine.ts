import { afterAll } from "vitest";

import { guardState, setRealMachineAllowed } from "./safety-guard.js";

/**
 * Opt a whole test file out of the test safety guard: HOME and the config env vars go back to the real values and
 * writes, live-port connections and machine commands stop throwing until the file ends.
 *
 * Nothing in the repo uses this. If you think you need it, the test almost certainly should inject a runner or use a
 * temp dir instead (docs/agents/testing.md). A reason is mandatory so a reviewer can judge it.
 */
export function allowRealMachine(reason: string): void {
  if (!reason || reason.trim().length < 10) {
    throw new Error('allowRealMachine("why") needs a real reason (at least a sentence) so a reviewer can judge it.');
  }
  if (!guardState()) return;
  setRealMachineAllowed(reason.trim());
  afterAll(() => setRealMachineAllowed(null));
}
