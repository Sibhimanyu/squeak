// vitest `setupFiles` entry: runs in every worker before any test file. See docs/agents/testing.md.
import { afterAll } from "vitest";

import { installLogCanary } from "./log-canary.js";
import { clearGuardViolations, guardViolations, installTestSafetyGuard } from "./safety-guard.js";

// The `cloud` switch is off by default (docs/flags.md); the suite exercises the cloud code with it on, and the tests of
// the off state clear it themselves (`src/cloud/cloud-off.test.ts`).
process.env.SQUEAK_CLOUD = "on";

installTestSafetyGuard();
installLogCanary();
clearGuardViolations();

// A test (or the code under it) that catches the guard's error must still fail: the refusal is a bug in the test.
afterAll(() => {
  const violations = [...guardViolations()];
  clearGuardViolations();
  if (violations.length > 0) {
    throw new Error(
      `Test safety guard refused ${violations.length} call(s) in this file:\n  ${violations.join("\n  ")}`,
    );
  }
});
