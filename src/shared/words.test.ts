import { describe, expect, it } from "vitest";

import { ago, agoLong, count, duckStatusLine, noun, pads, shortAge, span } from "./words.js";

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

  it("spans never go below a minute and drop a zero remainder", () => {
    expect(span(5)).toBe("1 min");
    expect(span(12 * 60)).toBe("12 min");
    expect(span(2 * 3600)).toBe("2 h");
    expect(span(2 * 3600 + 5 * 60)).toBe("2 h 5 min");
    expect(span(3 * 86_400 + 600)).toBe("3 d");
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

  it("agoLong is a span in words", () => {
    expect(agoLong(59)).toBe("just now");
    expect(agoLong(60)).toBe("1 min ago");
    expect(agoLong(2 * 3600 + 300)).toBe("2 h 5 min ago");
    expect(agoLong(4 * 86_400)).toBe("4 d ago");
  });

  it("shortAge is the corner age and gives up after eight weeks", () => {
    expect(shortAge(59)).toBe("now");
    expect(shortAge(120)).toBe("2m");
    expect(shortAge(3 * 3600)).toBe("3h");
    expect(shortAge(3 * 86_400)).toBe("3d");
    expect(shortAge(15 * 86_400)).toBe("2w");
    expect(shortAge(8 * 7 * 86_400)).toBeNull();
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

  it("Pads say Pad, never artboard", () => {
    expect(pads(1)).toBe("1 Pad");
    expect(pads(3)).toBe("3 Pads");
    expect(pads(1, true)).toBe("1 Lily Pad");
    expect(pads(0, true)).toBe("0 Lily Pads");
  });
});
