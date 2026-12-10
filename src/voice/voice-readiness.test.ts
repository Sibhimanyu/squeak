import { describe, expect, it } from "vitest";

import { VOICE_FAILED_REASON, VoiceReadinessTracker, type VoiceReadiness } from "./voice-readiness.js";

function make() {
  let clock = 1000;
  const seen: Array<{ value: VoiceReadiness; progressOnly: boolean }> = [];
  const tracker = new VoiceReadinessTracker(
    (value, progressOnly) => seen.push({ value, progressOnly }),
    () => clock,
  );
  return {
    tracker,
    seen,
    tick: (ms: number) => {
      clock += ms;
    },
  };
}

describe("VoiceReadinessTracker", () => {
  it("records again in a further pass after sending, and is ready in full only at the end", () => {
    const { tracker } = make();
    tracker.begin("a", "Charlotte");
    tracker.recording("a");
    tracker.progress("a", 10, 34);
    tracker.sending("a", 10, 34);
    tracker.progress("a", 11, 34);
    expect(tracker.state).toMatchObject({ state: "preparing", step: "recording", done: 11, total: 34 });
    tracker.sending("a", 34, 34);
    tracker.ready("a");
    expect(tracker.state).toEqual({ state: "ready", voice: "Charlotte", since: 1000 });
  });

  it("goes loading, recording, sending, ready", () => {
    const { tracker, tick } = make();
    tracker.begin("a", "Sohee");
    expect(tracker.state).toEqual({ state: "preparing", step: "loading", voice: "Sohee", since: 1000 });
    tracker.recording("a");
    tracker.progress("a", 12, 34);
    expect(tracker.state).toMatchObject({ step: "recording", done: 12, total: 34 });
    tracker.sending("a", 34, 34);
    expect(tracker.state).toEqual({ state: "preparing", step: "sending", voice: "Sohee", since: 1000 });
    tick(5000);
    tracker.ready("a");
    expect(tracker.state).toEqual({ state: "ready", voice: "Sohee", since: 6000 });
  });

  it("is ready with a partial when fewer prompts came back than were wanted", () => {
    const { tracker } = make();
    tracker.begin("a", "Sohee");
    tracker.sending("a", 12, 34);
    tracker.ready("a");
    expect(tracker.state).toMatchObject({ state: "ready", partial: { recorded: 12, total: 34 } });
  });

  it("fails with a fixed sentence, stays failed, and recovers on the next change", () => {
    const { tracker } = make();
    tracker.begin("a", "Sohee");
    tracker.fail("a");
    expect(tracker.state).toEqual({ state: "failed", reason: VOICE_FAILED_REASON, voice: "Sohee", since: 1000 });
    tracker.sending("a", 1, 1);
    tracker.ready("a");
    expect(tracker.state?.state).toBe("failed");
    tracker.begin("b", "Ryan");
    expect(tracker.state?.state).toBe("preparing");
  });
});
