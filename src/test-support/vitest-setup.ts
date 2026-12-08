// vitest `setupFiles` entry: runs in every worker before any test file. See docs/agents/testing.md.
import { afterAll } from "vitest";

import { installLogCanary } from "./log-canary.js";
import { clearGuardViolations, guardViolations, installTestSafetyGuard } from "./safety-guard.js";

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
