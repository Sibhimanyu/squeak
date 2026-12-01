import { describe, expect, it } from "vitest";
import {
  clockTime,
  HOUR_MS,
  LIMITS,
  MAX_STREAMS_PER_DUCK,
  MAX_STREAMS_PER_POND,
  messageTooLong,
  streamsPerDuckRefusal,
  streamsPerPondRefusal,
  waitUntil,
} from "./limits.js";

describe("Duck limits", () => {
  it("keeps the numbers", () => {
    expect(LIMITS).toEqual({
      perTargetPerHour: 6,
      perSenderPerHour: 30,
      startsPerHour: 5,
      maxMessage: 20_000,
      pondChangesPerHour: 10,
      imagesPerHour: 30,
    });
    expect([MAX_STREAMS_PER_DUCK, MAX_STREAMS_PER_POND]).toEqual([4, 24]);
  });

  it("clockTime reads like a clock, 12-hour, no seconds", () => {
    const at = (h: number, m: number) => new Date(2026, 0, 5, h, m).getTime();
    expect(clockTime(at(15, 40))).toBe("3:40 PM");
    expect(clockTime(at(0, 5))).toBe("12:05 AM");
    expect(clockTime(at(12, 0))).toBe("12:00 PM");
  });

  it("every time-window limit says wait until a clock time: the hour after the oldest use", () => {
    const oldest = new Date(2026, 0, 5, 14, 40).getTime();
    const base = "This chat started enough chats this hour.";
    const text = waitUntil(base, oldest);
    expect(text).toContain(base);
    expect(text).toMatch(/wait until 3:40 PM/i);
    expect(waitUntil(base, oldest, "or ask the person")).toMatch(/wait until 3:40 PM, or ask the person/i);
    expect(clockTime(oldest + HOUR_MS)).toBe("3:40 PM");
  });

  it("a Stream cap says to leave a Stream first", () => {
    expect(streamsPerDuckRefusal([{ branch: "a" }, { branch: "b" }])).toBe(
      "You are already in 2 branches (a, b). Leave one with leave_stream first.",
    );
    expect(streamsPerPondRefusal(24)).toBe(
      "This project already has 24 branches with working copies; join one with open_stream, or leave one first.",
    );
  });

  it("a too-long message says to shorten it", () => {
    expect(messageTooLong()).toBe(`Keep it under ${LIMITS.maxMessage} characters.`);
  });
});
