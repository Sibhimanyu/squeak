import { describe, expect, it } from "vitest";

import { CallPolicy } from "./policy.js";

const at = (clock: string) => new Date(`2026-10-28T${clock}:00`).getTime();

describe("CallPolicy", () => {
  it("calls an episode once", () => {
    const policy = new CallPolicy({ minGapMs: 0, quiet: null });
    expect(policy.refusal("a", at("12:00"))).toBeNull();
    policy.record("a", at("12:00"));
    expect(policy.refusal("a", at("13:00"))).toBe("already called for this");
    expect(policy.refusal("b", at("13:00"))).toBeNull();
  });

  it("never rings in quiet hours, even across midnight", () => {
    const policy = new CallPolicy({ minGapMs: 0, quiet: { from: "22:00", to: "07:00" } });
    expect(policy.refusal("a", at("23:30"))).toBe("quiet hours");
    expect(policy.refusal("a", at("03:00"))).toBe("quiet hours");
    expect(policy.refusal("a", at("12:00"))).toBeNull();
  });

  it("allows one retry of an episode after its own call, once", () => {
    const policy = new CallPolicy({ minGapMs: 5 * 60_000, quiet: null });
    expect(policy.refusal("a", at("12:00"), true)).toBe("not called yet");
    policy.record("a", at("12:00"));
    expect(policy.refusal("a", at("12:02"))).toBe("already called for this");
    expect(policy.refusal("a", at("12:02"), true)).toBeNull();
    policy.record("a", at("12:02"), true);
    expect(policy.refusal("a", at("12:10"), true)).toBe("already retried");
  });
});
