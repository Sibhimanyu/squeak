import { describe, expect, it } from "vitest";
import { Quota } from "./quota.js";

const HOUR = 3_600_000;

describe("Quota", () => {
  it("allows the limit, refuses the next, and frees a slot after the window", () => {
    let now = 1_000_000;
    const q = new Quota(2, HOUR, () => now);
    expect([q.take("a"), q.take("a"), q.take("a")]).toEqual([true, true, false]);
    now += HOUR;
    expect(q.take("a")).toBe(true);
  });

  it("a refused take records nothing", () => {
    let now = 0;
    const q = new Quota(1, 100, () => now);
    expect(q.take("a")).toBe(true);
    now = 50;
    expect(q.take("a")).toBe(false);
    now = 100;
    expect(q.take("a")).toBe(true);
  });

  it("keeps keys independent", () => {
    const q = new Quota(1, HOUR, () => 5);
    expect(q.take("a")).toBe(true);
    expect(q.take("b")).toBe(true);
    expect(q.take("a")).toBe(false);
  });

  it("an explicit earlier `at` does not count later entries", () => {
    const q = new Quota(2, HOUR, () => 0);
    expect(q.take("a", 5000)).toBe(true);
    expect(q.take("a", 6000)).toBe(true);
    expect(q.take("a", 1000)).toBe(true); // 5000 and 6000 are later than 1000
    expect(q.take("a", 1500)).toBe(true);
    expect(q.take("a", 1600)).toBe(false);
  });

  it("full() and record() split the check from the count", () => {
    const q = new Quota(1, HOUR, () => 0);
    expect(q.full("a")).toBe(false);
    expect(q.full("a")).toBe(false);
    q.record("a");
    expect(q.full("a")).toBe(true);
  });

  it("oldest() says when the first slot in the window was taken", () => {
    let now = 10;
    const q = new Quota(2, 100, () => now);
    expect(q.oldest("a")).toBeNull();
    q.take("a");
    now = 40;
    q.take("a");
    expect(q.oldest("a")).toBe(10);
    now = 120;
    expect(q.oldest("a")).toBe(40);
  });
});
