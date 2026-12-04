import { describe, expect, it } from "vitest";

import { likelyPaths, pathOverlapOf, pathsMatch } from "./board-paths.js";
import { Decider, type DeciderDuck, type SimilarityPort } from "./decider.js";

const duck = (id: string, over: Partial<DeciderDuck> = {}): DeciderDuck => ({
  id,
  name: id,
  open: true,
  busy: false,
  contextPercent: 10,
  tasks: [`${id} work`],
  touched: [],
  ...over,
});

/** Fixed similarity per Duck text. */
const fixed = (by: Record<string, number>): SimilarityPort => ({
  similarities: async (_t, texts) => texts.map((t) => by[t] ?? 0),
});

const FILES = [
  "macos/Room/RoomView.swift",
  "macos/Room/Badge.swift",
  "macos/Settings/General.swift",
  "src/native/decider.ts",
  "src/native/room-tasks.ts",
  "docs/specs/30-the-board.md",
];

describe("likelyPaths (spec 30)", () => {
  it("takes named files and directories, resolved against the Pond's file list", () => {
    expect(likelyPaths("the badge in macos/Room/ looks off", FILES).named).toEqual(["macos/Room"]);
    expect(likelyPaths("open Badge.swift and fix it", FILES).named).toEqual(["macos/Room/Badge.swift"]);
    expect(likelyPaths("see src/native/decider.ts", FILES).named).toEqual(["src/native/decider.ts"]);
    // Not a path in this Pond: not named.
    expect(likelyPaths("and/or maybe, a 1.2 release", FILES).named).toEqual([]);
    expect(likelyPaths("see https://example.com/a/b.ts", FILES).named).toEqual([]);
  });

  it("without a file list only tokens that read as a path count", () => {
    expect(likelyPaths("fix macos/Room/Badge.swift and I/O").named).toEqual(["macos/Room/Badge.swift"]);
    expect(likelyPaths("tidy src/native/").named).toEqual(["src/native"]);
  });

  it("infers files whose path shares two or more words with the text", () => {
    const p = likelyPaths("the room tasks routing is slow", FILES);
    expect(p.named).toEqual([]);
    expect(p.inferred).toContain("src/native/room-tasks.ts");
    expect(likelyPaths("something about weather", FILES).inferred).toEqual([]);
  });

  it("matches a path inside a directory, either way, and a bare file name", () => {
    expect(pathsMatch("macos/Room/", "macos/Room/Badge.swift")).toBe(true);
    expect(pathsMatch("macos/Room/Badge.swift", "macos/Room")).toBe(true);
    expect(pathsMatch("macos/Room/", "macos/Rooms/x.swift")).toBe(false);
    expect(pathsMatch("Badge.swift", "macos/Room/Badge.swift")).toBe(true);
    expect(pathsMatch("macos/A/Badge.swift", "macos/B/Badge.swift")).toBe(false);
  });

  it("scores named overlap above inferred", () => {
    expect(pathOverlapOf({ named: ["macos/Room"], inferred: [] }, ["macos/Room/"])).toEqual({
      overlap: 1,
      path: "macos/Room/",
    });
    expect(pathOverlapOf({ named: [], inferred: ["src/a.ts"] }, ["src/a.ts"]).overlap).toBe(0.5);
    expect(pathOverlapOf({ named: ["x"], inferred: [] }, ["y/"]).overlap).toBe(0);
  });
});

describe("the decider reads the Board", () => {
  const task = "the badge in macos/Room/ is the wrong colour";

  it("routes a Task naming a path a Duck declared to it, over a Duck with more similar words", async () => {
    const d = new Decider({ similarity: fixed({ "near work": 0.7, "mine work": 0 }) });
    const ducks = [duck("near"), duck("mine", { paths: ["macos/Room/"], goal: "Room panel" })];
    const r = await d.decide(task, ducks, { files: FILES });
    expect(r).toMatchObject({ kind: "duck", duckId: "mine", reason: "works in macos/Room/" });
    expect(r.ranked[0]).toMatchObject({ duckId: "mine", pathOverlap: 1 });
    expect(r.ranked[1]).toMatchObject({ duckId: "near", pathOverlap: 0 });
    // The same Task and Ducks without the Board route on words, as before.
    const before = await d.decide(task, [duck("near"), duck("mine")], { files: FILES });
    expect(before).toMatchObject({ duckId: "near" });
  });

  it("a Task with no path signal routes as before, and an empty Board changes nothing", async () => {
    const d = new Decider({ similarity: fixed({ "a work": 0.8, "b work": 0.05 }) });
    const plain = await d.decide("tweak the icon", [duck("a"), duck("b")]);
    const withBoard = await d.decide(
      "tweak the icon",
      [duck("a", { paths: [], goal: "" }), duck("b", { paths: ["x/"] })],
      {
        files: FILES,
      },
    );
    expect(withBoard).toMatchObject({ kind: "duck", duckId: "a" });
    expect(withBoard.ranked.map((x) => [x.duckId, x.score])).toEqual(plain.ranked.map((x) => [x.duckId, x.score]));
  });

  it("an inferred overlap helps less than a named one", async () => {
    const d = new Decider({ similarity: fixed({}) });
    const ducks = [duck("a", { paths: ["src/native/room-tasks.ts"] })];
    const named = await d.rank("see src/native/room-tasks.ts", ducks, { files: FILES });
    const inferred = await d.rank("the room tasks routing is slow", ducks, { files: FILES });
    expect(named[0]!.pathOverlap).toBe(1);
    expect(inferred[0]!.pathOverlap).toBe(0.5);
    expect(named[0]!.score).toBeGreaterThan(inferred[0]!.score);
  });

  it("compares the Task's goal text too", async () => {
    const d = new Decider({ similarity: fixed({ "Fix badge colours": 0.9 }) });
    const r = await d.rank("badge colours", [
      duck("a", { goal: "Fix badge colours", tasks: [] }),
      duck("b", { tasks: [] }),
    ]);
    expect(r[0]).toMatchObject({ duckId: "a" });
    expect(r[0]!.similarity).toBe(0.9);
  });

  it("reads the discussion as well as the text", async () => {
    const d = new Decider({ similarity: fixed({}) });
    const ducks = [duck("mine", { paths: ["macos/Room/"] })];
    const bare = await d.decide("make the colours consistent", ducks, { files: FILES });
    expect(bare.ranked[0]!.pathOverlap).toBe(0);
    const withDiscussion = await d.decide("make the colours consistent", ducks, {
      files: FILES,
      discussion: "the badge in macos/Room/ is off",
    });
    expect(withDiscussion).toMatchObject({ kind: "duck", duckId: "mine" });
  });

  it("keeps context and busy penalties", async () => {
    const d = new Decider({ similarity: fixed({}) });
    const ducks = [
      duck("fresh", { paths: ["macos/Room/"], contextPercent: 5 }),
      duck("full", { paths: ["macos/Room/"], contextPercent: 95, busy: true }),
    ];
    const r = await d.rank(task, ducks, { files: FILES });
    expect(r[0]!.duckId).toBe("fresh");
    expect(r[1]!.contextPenalty).toBeGreaterThan(0);
    expect(r[1]!.busyPenalty).toBeGreaterThan(0);
  });
});

describe("the discussion never dilutes the Task (spec 30)", () => {
  const ducks = [
    duck("a", { tasks: ["fix the toolbar icon tint in dark mode"], contextPercent: 20 }),
    duck("b", { tasks: ["relay reconnect backoff for the phone channel"], contextPercent: 20 }),
  ];
  const chatter = [
    "lunch at noon?",
    "how was the weekend",
    "the release calendar moves a week",
    "standup is at ten today",
    "anyone seen my charger",
    "coffee run anyone",
    "the weekend hike was great",
    "lunch place is closed on friday",
    "release calendar needs an update",
    "standups are too long lately",
    "who is out next week",
    "happy friday everyone",
  ].join("\n");

  it("a clear Task still routes to its Duck beside twelve lines of unrelated chatter", async () => {
    const d = new Decider();
    const plain = await d.decide("fix the toolbar icon tint", ducks);
    const noisy = await d.decide("fix the toolbar icon tint", ducks, { discussion: chatter });
    expect(plain).toMatchObject({ kind: "duck", duckId: "a" });
    expect(noisy).toMatchObject({ kind: "duck", duckId: "a" });
    expect(noisy.ranked[0]!.score).toBeCloseTo(plain.ranked[0]!.score, 5);
  });

  it("a vague Task text routes on the discussion it closes", async () => {
    const d = new Decider();
    const r = await d.decide("do what we said", ducks, {
      discussion: "the toolbar icon tint looks wrong in dark mode\nlet's fix the toolbar icon tint",
    });
    expect(r).toMatchObject({ kind: "duck", duckId: "a" });
  });
});
