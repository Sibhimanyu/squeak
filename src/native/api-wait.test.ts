import { describe, expect, it } from "vitest";

import {
  ApiWaitTracker,
  autoCompactDue,
  autoCompactThreshold,
  chatSize,
  classifyConnectionFailure,
} from "./api-wait.js";

describe("wait status mapping", () => {
  it("sent -> waiting, retry -> retrying (keeps the original start), stream -> cleared", () => {
    const t = new ApiWaitTracker();
    t.requestSent(1000);
    expect(t.state).toEqual({ phase: "waiting", since: 1000 });
    expect(t.observe({ type: "system", subtype: "api_retry", attempt: 2, max_retries: 10 }, 5000)).toBe(true);
    expect(t.state).toMatchObject({ phase: "retrying", since: 1000, attempt: 2 });
    expect(t.observe({ type: "stream_event", event: { type: "content_block_start" } }, 6000)).toBe(true);
    expect(t.state).toBeNull();
    expect(t.event(7000)).toEqual({ type: "squeak_phase", phase: "none" });
  });
});

describe("connection failures", () => {
  it("recognises dropped, timed out, overloaded, server and stall; not a refusal", () => {
    expect(
      classifyConnectionFailure("API Error: Connection dropped (ECONNRESET). Check the proxy set in https_proxy"),
    ).toBe("dropped");
    expect(classifyConnectionFailure("socket hang up")).toBe("dropped");
    expect(classifyConnectionFailure("Request timed out")).toBe("timeout");
    expect(classifyConnectionFailure("API Error: 529 overloaded_error")).toBe("overloaded");
    expect(classifyConnectionFailure("API Error: 502 Bad Gateway")).toBe("server");
    expect(classifyConnectionFailure("No response from Claude")).toBe("stalled");
    expect(classifyConnectionFailure("Not logged in · Please run /login")).toBeNull();
  });
});

describe("size threshold", () => {
  const ctx = (used: number, limit = 1_000_000) => ({ used, limit, percent: Math.round((used / limit) * 1000) / 10 });
  it("large above 60% of the window or above 20 MB of transcript", () => {
    expect(chatSize(ctx(660_000), null, 200_000)).toMatchObject({ large: true, reason: "context", compacting: true });
    expect(chatSize(ctx(132_000), 45 * 1024 * 1024, 200_000).large).toBe(false);
    expect(chatSize(ctx(210_000), null, 200_000).large).toBe(true);
    expect(chatSize(ctx(300_000), null, null).large).toBe(false);
    expect(chatSize(ctx(660_000), null, null)).toMatchObject({ large: true, compacting: false });
    expect(chatSize(null, null).large).toBe(false);
  });
});

describe("auto-compaction threshold", () => {
  it("defaults to 90% of the model's window, honours a setting (100k to the window) and 0 = off", () => {
    expect(autoCompactThreshold(null, "claude-opus-5[1m]")).toBe(900_000);
    expect(autoCompactThreshold(undefined, "opus-5-1m")).toBe(900_000);
    expect(autoCompactThreshold(null, "claude-opus-5")).toBe(180_000);
    expect(autoCompactThreshold(350_000, "claude-opus-5[1m]")).toBe(350_000);
    expect(autoCompactThreshold(50_000, "claude-opus-5[1m]")).toBe(100_000);
    expect(autoCompactThreshold(900_000, "claude-opus-5")).toBe(200_000);
    expect(autoCompactThreshold(0, "claude-opus-5[1m]")).toBeNull();
  });

  it("is due at or past the threshold, not when off, unknown, or just compacted", () => {
    const c = (used: number) => ({ used, limit: 1_000_000, percent: used / 10_000 });
    const now = 10_000_000;
    expect(autoCompactDue(c(199_999), 200_000, undefined, now)).toBe(false);
    expect(autoCompactDue(c(200_000), 200_000, undefined, now)).toBe(true);
    expect(autoCompactDue(c(660_579), null, undefined, now)).toBe(false);
    expect(autoCompactDue(null, 200_000, undefined, now)).toBe(false);
    expect(autoCompactDue(c(300_000), 200_000, now - 60_000, now)).toBe(false);
    expect(autoCompactDue(c(300_000), 200_000, now - 6 * 60_000, now)).toBe(true);
  });
});
