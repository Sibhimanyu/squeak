import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { buildWordsFixture, WORDS_FIXTURE } from "../../scripts/make-words-fixture.js";
import { ago, count, duckStatusLine, noun } from "./words.js";

// The Mac's wording is the spec (05.1): each line below is what the Mac says today. The fixture test is what makes the
// Swift module (SqueakMacCore Words.swift) say the same bytes.
describe("words", () => {
  it("counts and plurals", () => {
    expect(count(1, "file")).toBe("1 file");
    expect(count(0, "file")).toBe("0 files");
    expect(count(2, "step")).toBe("2 steps");
    expect(count(3, "person", "people")).toBe("3 people");
    expect(noun(1, "duck")).toBe("duck");
    expect(noun(2, "duck")).toBe("ducks");
  });

  it("ago is the Mac's short sentence form", () => {
    expect(ago(10)).toBe("just now");
    expect(ago(44)).toBe("just now");
    expect(ago(45)).toBe("1m ago");
    expect(ago(5 * 60)).toBe("5m ago");
    expect(ago(2 * 3600)).toBe("2h ago");
    expect(ago(86_399)).toBe("23h ago");
    expect(ago(86_400)).toBe("yesterday");
    expect(ago(2 * 86_400)).toBe("2d ago");
    expect(ago(-30)).toBe("just now");
    expect(ago(Number.NaN)).toBe("just now");
  });

  it("status lines use the Mac's words", () => {
    const base = { open: true, task: null, progress: null, idleSeconds: null };
    expect(duckStatusLine({ ...base, activity: "working", progress: [3, 5] })).toBe("Working · 3 of 5");
    expect(duckStatusLine({ ...base, activity: "working", task: " Fix login " })).toBe("Working on Fix login");
    expect(duckStatusLine({ ...base, activity: "working" })).toBe("Working");
    expect(duckStatusLine({ ...base, activity: "needsYou" })).toBe("Waiting on you");
    expect(duckStatusLine({ ...base, activity: "ready" })).toBe("Ready for a job");
    expect(duckStatusLine({ ...base, activity: "idle", idleSeconds: 7200 })).toBe("Idle · 2h ago");
    expect(duckStatusLine({ ...base, activity: "idle" })).toBe("Idle");
    expect(duckStatusLine({ ...base, activity: "error", idleSeconds: 300 })).toBe("Hit an error · 5m ago");
    expect(duckStatusLine({ ...base, activity: "idle", open: false, idleSeconds: 3 * 86_400 })).toBe("Closed 3d ago");
    expect(duckStatusLine({ ...base, activity: "idle", open: false, idleSeconds: 5 })).toBe("Closed just now");
    expect(duckStatusLine({ ...base, activity: "idle", open: false })).toBe("Closed");
  });

  it("the checked-in fixture is current (regenerate: npx tsx scripts/make-words-fixture.ts)", () => {
    expect(readFileSync(WORDS_FIXTURE, "utf8")).toBe(buildWordsFixture());
  });
});
