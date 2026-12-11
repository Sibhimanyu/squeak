import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const { presenceOf } = createRequire(import.meta.url)("../appsail/presence.js");

const MIN = 60 * 1000;
const now = 10_000_000_000;
const duck = { id: "d", helloAt: now - 48 * 60 * MIN };

type Facts = {
  seen?: Record<string, unknown>;
  listeners?: number;
  question?: boolean;
  paused?: boolean;
  hasTask?: boolean;
  claim?: string[];
};
const verdict = (f: Facts) =>
  presenceOf({
    duck: { ...duck, claim: f.claim },
    seen: f.seen,
    listeners: f.listeners,
    question: f.question,
    paused: f.paused,
    hasTask: f.hasTask,
    now,
  });
const ago = (min: number, extra = {}) => ({ at: now - min * MIN, ...extra });

describe("what a Duck is doing", () => {
  const cases: [string, Facts, Record<string, unknown>][] = [
    ["just active, no wait: working", { seen: ago(0.5) }, { status: "working", presence: "active", live: true }],
    [
      "live wait, long quiet: waiting",
      { seen: ago(30), listeners: 1 },
      { status: "waiting", presence: "active", live: true },
    ],
    [
      "goodbye flag beats a live wait: away at once",
      { seen: ago(0, { away: true }), listeners: 1 },
      { status: "away", presence: "away", live: false },
    ],
    ["paused and away stays away", { seen: ago(10), paused: true }, { status: "away" }],
    ["paused and active is paused", { seen: ago(0.5), paused: true }, { status: "paused" }],
    ["Task taken, no activity: away, not working", { seen: ago(10), hasTask: true }, { status: "away", state: "idle" }],
    [
      "seen 3 min ago without a wait: away but not launchable",
      { seen: ago(3) },
      { status: "away", presence: "away", live: true },
    ],
    ["seen 6 min ago: away and launchable", { seen: ago(6) }, { status: "away", live: false }],
    ["Question open while away stays away", { seen: ago(10), question: true }, { status: "away", state: "waiting" }],
    ["Question open while active needs you", { seen: ago(0.5), question: true }, { status: "needs_you" }],
    ["Question beats paused", { seen: ago(0.5), question: true, paused: true }, { status: "needs_you" }],
    ["Task and recent: working state", { seen: ago(0.5), hasTask: true }, { state: "working" }],
    ["claims held 1 h, released after 2 h", { seen: ago(60), claim: ["a/**"] }, { claimsStale: false, goodbye: false }],
    ["claims released at 2 h", { seen: ago(121), claim: ["a/**"] }, { claimsStale: true, goodbye: false }],
    ["no claim, nothing to release", { seen: ago(121) }, { claimsStale: false }],
    ["gone after 24 h", { seen: ago(25 * 60) }, { goodbye: true }],
  ];
  it.each(cases)("%s", (_name, facts, want) => {
    expect(verdict(facts)).toMatchObject(want);
  });
});
