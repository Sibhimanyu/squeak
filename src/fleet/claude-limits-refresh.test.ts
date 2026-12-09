import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";

import { ClaudeLimitsStore, parseRateLimitEvent, type ClaudeLimits } from "./claude-limits.js";
import { CLAUDE_REFRESH_MIN_INTERVAL_MS, ClaudeLimitsRefresher } from "./claude-limits-refresh.js";
import type { ClaudeUsageOutcome } from "../usage/claude-usage-api.js";

const OLD = "2026-10-16T00:00:00.000Z";
const RESET = "2026-10-19T12:00:00.000Z";

function oldLimits(): ClaudeLimits {
  return { fiveHour: { utilization: 0.4, resetsAt: RESET }, sevenDay: null, observedAt: OLD };
}

function harness(fetchUsage: () => Promise<ClaudeUsageOutcome>) {
  let latest: ClaudeLimits | null = oldLimits();
  let now = Date.parse("2026-10-19T09:00:00.000Z");
  const record = vi.fn((l: ClaudeLimits) => {
    latest = l;
  });
  const run = vi.fn(fetchUsage);
  const refresher = new ClaudeLimitsRefresher({ latest: () => latest, record }, run, () => now);
  return { refresher, run, record, advance: (ms: number) => (now += ms) };
}

const good: ClaudeUsageOutcome = {
  ok: true,
  fiveHour: { utilization: 0.37, resetsAt: RESET },
  sevenDay: null,
};

describe("ClaudeLimitsRefresher", () => {
  it("records a successful reading, keeping a missing window null", async () => {
    const h = harness(async () => good);
    const result = await h.refresher.refresh();
    expect(result).toMatchObject({ throttled: false, refreshed: true });
    expect(result.error).toBeUndefined();
    expect(h.record).toHaveBeenCalledWith({
      fiveHour: { utilization: 0.37, resetsAt: RESET },
      sevenDay: null,
      observedAt: "2026-10-19T09:00:00.000Z",
    });
    expect(result.claudeLimits?.observedAt).toBe("2026-10-19T09:00:00.000Z");
  });

  it("answers a second press within a minute from the cache, without a fetch", async () => {
    const h = harness(async () => good);
    await h.refresher.refresh();
    h.advance(CLAUDE_REFRESH_MIN_INTERVAL_MS - 1);
    const again = await h.refresher.refresh();
    expect(again).toMatchObject({ throttled: true, refreshed: false });
    expect(again.claudeLimits?.observedAt).toBe("2026-10-19T09:00:00.000Z");
    expect(h.run).toHaveBeenCalledTimes(1);
    h.advance(2);
    await h.refresher.refresh();
    expect(h.run).toHaveBeenCalledTimes(2);
  });

  it("says so, and keeps the old reading and its timestamp, when the fetch fails", async () => {
    const h = harness(async () => ({ ok: false, error: "Claude Code is not signed in on this Mac." }));
    const result = await h.refresher.refresh();
    expect(result).toMatchObject({ refreshed: false, error: "Claude Code is not signed in on this Mac." });
    expect(result.claudeLimits?.observedAt).toBe(OLD);
    expect(h.record).not.toHaveBeenCalled();
  });

  it("waits out a 429's Retry-After even when it is longer than a minute", async () => {
    let calls = 0;
    const h = harness(async () => {
      calls += 1;
      return calls === 1 ? { ok: false, error: "Claude asked Squeak to slow down.", retryAfterMs: 5 * 60_000 } : good;
    });
    expect(await h.refresher.refresh()).toMatchObject({ refreshed: false, throttled: false });
    h.advance(4 * 60_000);
    const blocked = await h.refresher.refresh();
    expect(blocked).toMatchObject({ throttled: true, refreshed: false, error: "Claude asked Squeak to slow down." });
    expect(blocked.claudeLimits?.observedAt).toBe(OLD);
    expect(h.run).toHaveBeenCalledTimes(1);
    h.advance(60_001);
    expect(await h.refresher.refresh()).toMatchObject({ refreshed: true });
  });

  it("waits at least a minute after a 429 with a shorter hint", async () => {
    const h = harness(async () => ({ ok: false, error: "slow", retryAfterMs: 0 }));
    await h.refresher.refresh();
    h.advance(CLAUDE_REFRESH_MIN_INTERVAL_MS - 1);
    expect(await h.refresher.refresh()).toMatchObject({ throttled: true });
    h.advance(2);
    await h.refresher.refresh();
    expect(h.run).toHaveBeenCalledTimes(2);
  });
});

// Captured from Claude Code 2.1.280's stream-json output on a real machine.
const REAL_EVENT = {
  type: "rate_limit_event",
  rate_limit_info: {
    status: "allowed",
    resetsAt: 1790689800,
    rateLimitType: "five_hour",
    overageStatus: "rejected",
    overageDisabledReason: "org_level_disabled",
    isUsingOverage: false,
    unifiedWindows: {
      five_hour: { utilization: 0.14, resetsAt: 1790689800 },
      seven_day: { utilization: 0.05, resetsAt: 1791201600 },
    },
  },
  uuid: "de331376-e97b-4af5-9282-f48690982946",
  session_id: "2be656c8-bd61-47bf-9ab9-2b19827ba00f",
};

describe("claude limits parse and store", () => {
  it("reads both windows from a real event", () => {
    const now = Date.parse("2026-09-29T09:00:00.000Z");
    expect(parseRateLimitEvent(REAL_EVENT, now)).toEqual({
      fiveHour: { utilization: 0.14, resetsAt: new Date(1790689800 * 1000).toISOString() },
      sevenDay: { utilization: 0.05, resetsAt: new Date(1791201600 * 1000).toISOString() },
      observedAt: "2026-09-29T09:00:00.000Z",
    });
  });

  it("keeps the latest reading across a restart", () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "squeak-limits-")), "claude-limits.json");
    const limits = parseRateLimitEvent(REAL_EVENT, 0)!;
    expect(new ClaudeLimitsStore(file).latest()).toBeNull();
    new ClaudeLimitsStore(file).record(limits);
    expect(new ClaudeLimitsStore(file).latest()).toEqual(limits);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
  });
});
