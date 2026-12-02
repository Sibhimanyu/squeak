// vitest `setupFiles` entry: runs in every worker before any test file. See docs/agents/testing.md.
import { installTestSafetyGuard } from "./safety-guard.js";

installTestSafetyGuard();
