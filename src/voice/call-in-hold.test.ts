import { describe, expect, it } from "vitest";

import { busyAt, CALL_BUSY_MS, touchedActivity } from "./call-in-hold.js";
import { MEMO_HOLD_MAX_MS } from "./voice-constants.js";

describe("call activity", () => {
  it("keeps the constants the line has always used", () => {
    expect(CALL_BUSY_MS).toBe(180_000);
    expect(MEMO_HOLD_MAX_MS).toBe(600_000);
  });

  it("starts a call at the first message and extends it while messages keep coming", () => {
    const first = touchedActivity(null, 1_000);
    expect(first).toEqual({ since: 1_000, last: 1_000 });
    expect(touchedActivity(first, 1_000 + MEMO_HOLD_MAX_MS)).toEqual({ since: 1_000, last: 1_000 + MEMO_HOLD_MAX_MS });
  });

  it("starts a new call after a gap longer than the hold ceiling", () => {
    const first = touchedActivity(null, 1_000);
    expect(touchedActivity(first, 1_001 + MEMO_HOLD_MAX_MS)).toEqual({
      since: 1_001 + MEMO_HOLD_MAX_MS,
      last: 1_001 + MEMO_HOLD_MAX_MS,
    });
  });

  it("is busy for three minutes after the last message, not after", () => {
    const a = { since: 0, last: 10_000 };
    expect(busyAt(null, 0)).toEqual({ busy: false });
    expect(busyAt(a, 10_000 + CALL_BUSY_MS)).toEqual({ busy: true, since: 0 });
    expect(busyAt(a, 10_001 + CALL_BUSY_MS)).toEqual({ busy: false });
  });
});
