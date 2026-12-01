import { describe, expect, it } from "vitest";

import { AUTO_COMPACT_MIN_GAP_MS } from "./api-wait.js";
import { compactThresholdOf, shouldAutoCompact } from "./compaction-policy.js";

const ctx = (used: number) => ({ used, limit: 1_000_000, percent: used / 10_000 });

describe("compaction policy", () => {
  it("threshold: 90% of the window by default, 0 = off, a setting is clamped, codex has none", () => {
    expect(compactThresholdOf("claude", "claude-opus-5[1m]", null)).toBe(900_000);
    expect(compactThresholdOf("claude", "claude-opus-5", null)).toBe(180_000);
    expect(compactThresholdOf("claude", "claude-opus-5[1m]", 0)).toBeNull();
    expect(compactThresholdOf("claude", "claude-opus-5[1m]", 300_000)).toBe(300_000);
    expect(compactThresholdOf("codex", "gpt-5", null)).toBeNull();
  });

  it("trigger: at or past the point, Claude only, not within the minimum gap of the last one", () => {
    const now = 10_000_000;
    expect(shouldAutoCompact("claude", ctx(900_000), 900_000, undefined, now)).toBe(true);
    expect(shouldAutoCompact("claude", ctx(899_999), 900_000, undefined, now)).toBe(false);
    expect(shouldAutoCompact("claude", ctx(950_000), null, undefined, now)).toBe(false);
    expect(shouldAutoCompact("claude", null, 900_000, undefined, now)).toBe(false);
    expect(shouldAutoCompact("codex", ctx(950_000), 900_000, undefined, now)).toBe(false);
    expect(shouldAutoCompact("claude", ctx(950_000), 900_000, now - AUTO_COMPACT_MIN_GAP_MS + 1, now)).toBe(false);
    expect(shouldAutoCompact("claude", ctx(950_000), 900_000, now - AUTO_COMPACT_MIN_GAP_MS, now)).toBe(true);
  });
});
