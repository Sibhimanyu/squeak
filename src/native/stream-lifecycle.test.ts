import { describe, expect, it } from "vitest";

import {
  type PhaseReason,
  judgePhase,
  ACTIVE_WINDOW_MS,
  AUTO_CLEAN_AFTER_MERGE_MS,
  autoCleanVerdict,
  cleanVerdict,
  mergedAtOf,
  streamPhase,
  type StreamFacts,
} from "./stream-lifecycle.js";
import { streamPrOf } from "./pond-streams.js";

const NOW = Date.UTC(2026, 11, 7);
const DAY = 24 * 60 * 60 * 1000;

const facts = (o: Partial<StreamFacts> = {}): StreamFacts => ({
  main: false,
  openDucks: 0,
  dirtyFiles: 0,
  aheadOfBase: 0,
  merged: false,
  mergedAt: null,
  lastActivityAt: NOW - 30 * DAY,
  ...o,
});

describe("streamPhase: Active or Finished", () => {
  const table: Array<[string, Partial<StreamFacts>, "active" | "finished", PhaseReason | null]> = [
    ["Main is always active", { main: true, aheadOfBase: 0 }, "active", "main"],
    ["an open Duck keeps it active", { openDucks: 1 }, "active", "open-duck"],
    ["uncommitted changes keep it active", { dirtyFiles: 2 }, "active", "uncommitted"],
    [
      "unmerged commits with activity 1 day ago",
      { aheadOfBase: 3, lastActivityAt: NOW - DAY },
      "active",
      "recent-unmerged",
    ],
    [
      "unmerged commits just inside the 14-day window",
      { aheadOfBase: 3, lastActivityAt: NOW - ACTIVE_WINDOW_MS + 1 },
      "active",
      "recent-unmerged",
    ],
    [
      "unmerged commits idle for exactly 14 days",
      { aheadOfBase: 3, lastActivityAt: NOW - ACTIVE_WINDOW_MS },
      "finished",
      "stale",
    ],
    ["unmerged commits idle for 30 days", { aheadOfBase: 3 }, "finished", "stale"],
    [
      "ahead but merged (squash) and recent",
      { aheadOfBase: 3, merged: true, lastActivityAt: NOW - DAY },
      "finished",
      "merged",
    ],
    ["merged by history", { aheadOfBase: 0, merged: true }, "finished", "merged"],
    ["nothing ahead, clean, no Duck", { aheadOfBase: 0, lastActivityAt: NOW - DAY }, "finished", "no-commits"],
    ["Git not read yet is never Finished", { aheadOfBase: null, dirtyFiles: null }, "active", null],
    ["no base to compare is never Finished", { aheadOfBase: null }, "active", null],
    [
      "a missing folder or broken Git link is Finished (nothing to read)",
      { missing: true, aheadOfBase: null, dirtyFiles: null },
      "finished",
      "missing",
    ],
    ["an open Duck in a missing folder keeps it active", { missing: true, openDucks: 1 }, "active", "open-duck"],
  ];
  for (const [name, f, want, reason] of table) {
    it(name, () => {
      expect(streamPhase(facts(f), NOW)).toBe(want);
      expect(judgePhase(facts(f), NOW)).toEqual({ phase: want, reason });
    });
  }
});

describe("cleanVerdict (the Finished group's Clean up)", () => {
  it("never touches Main, an open Duck, a running chat or uncommitted changes", () => {
    expect(cleanVerdict(facts({ main: true }), NOW).ok).toBe(false);
    expect(cleanVerdict(facts({ openDucks: 1 }), NOW)).toEqual({ ok: false, reason: "a Duck is open in it" });
    expect(cleanVerdict(facts({ busyChat: true }), NOW)).toEqual({ ok: false, reason: "a chat is running in it" });
    expect(cleanVerdict(facts({ dirtyFiles: 1 }), NOW)).toEqual({ ok: false, reason: "it has uncommitted changes" });
  });
  it("never cleans a missing Stream: there is no folder to remove", () => {
    const missing = facts({
      missing: true,
      dirtyFiles: null,
      aheadOfBase: null,
      merged: true,
      mergedAt: NOW - 30 * DAY,
    });
    expect(cleanVerdict(missing, NOW).ok).toBe(false);
    expect(autoCleanVerdict(missing, NOW).ok).toBe(false);
  });
  it("refuses one that turned active since it was listed", () => {
    const v = cleanVerdict(facts({ aheadOfBase: 2, lastActivityAt: NOW - 1000 }), NOW);
    expect(v.ok).toBe(false);
  });
});

describe("autoCleanVerdict", () => {
  const merged = (o: Partial<StreamFacts> = {}) => facts({ merged: true, mergedAt: NOW - 8 * DAY, ...o });
  it("cleans a merged, clean, Duck-free Stream 7 days after the merge", () => {
    expect(autoCleanVerdict(merged(), NOW)).toEqual({ ok: true });
    expect(autoCleanVerdict(merged({ mergedAt: NOW - AUTO_CLEAN_AFTER_MERGE_MS }), NOW)).toEqual({ ok: true });
  });
  it("never with an open or running Duck, a running chat, or uncommitted changes", () => {
    expect(autoCleanVerdict(merged({ openDucks: 1 }), NOW).ok).toBe(false);
    expect(autoCleanVerdict(merged({ busyChat: true }), NOW).ok).toBe(false);
    expect(autoCleanVerdict(merged({ dirtyFiles: 1 }), NOW).ok).toBe(false);
    expect(autoCleanVerdict(merged({ dirtyFiles: null }), NOW).ok).toBe(false);
    expect(autoCleanVerdict(merged({ main: true }), NOW).ok).toBe(false);
  });
});

describe("mergedAtOf", () => {
  it("is the date of the first commit on the base that contains the tip", async () => {
    const calls: string[][] = [];
    const run = async (_d: string, args: string[]) => {
      calls.push(args);
      return "1700000000\n1700005000\n";
    };
    expect(await mergedAtOf(run, "/r", "HEAD", "origin/main")).toBe(1_700_000_000_000);
    expect(calls[0]).toEqual(["log", "--ancestry-path", "--reverse", "--format=%ct", "HEAD..origin/main"]);
  });
});

describe("streamPrOf", () => {
  it("keeps GitHub's merge time so a squash-merged Stream can be auto-cleaned", () => {
    const pr = {
      number: 7,
      state: "merged",
      checks: "passing",
      url: "https://example.test/pull/7",
      mergedAt: 1_700_000_000_000,
    } as const;
    expect(streamPrOf(pr)).toEqual(pr);
  });
});
