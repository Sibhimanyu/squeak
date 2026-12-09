import { describe, expect, it } from "vitest";

import {
  Decider,
  LocalSimilarity,
  parseModelChoice,
  type DeciderDuck,
  type DeciderModelPort,
  type ModelChoice,
  type SimilarityPort,
} from "./decider.js";

/** Fixed similarity per Duck text: the Duck's first task text is its key. */
function fixed(by: Record<string, number>): SimilarityPort {
  return { similarities: async (_t, texts) => texts.map((t) => by[t] ?? 0) };
}

function fakeModel(answer: ModelChoice | null | Error) {
  const asked: Array<{ ids: string[] }> = [];
  const port: DeciderModelPort = {
    async choose(input) {
      asked.push({ ids: input.ducks.map((d) => d.duckId) });
      if (answer instanceof Error) throw answer;
      return answer;
    },
  };
  return { port, asked };
}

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

const SMALL = "tweak the icon";
const LARGE = Array.from({ length: 90 }, (_, i) => `word${i}`).join(" ");

describe("decider scoring", () => {
  it("gives a related Task to the Duck, hatches an unrelated one", async () => {
    const d = new Decider({ similarity: fixed({ "a work": 0.8, "b work": 0.05 }) });
    expect(await d.decide(SMALL, [duck("a"), duck("b")])).toMatchObject({ kind: "duck", duckId: "a" });
    const none = new Decider({ similarity: fixed({ "a work": 0.05 }) });
    expect(await none.decide(SMALL, [duck("a")])).toMatchObject({ kind: "hatch" });
  });

  it("hatches when the Pond has no Duck, waits on an empty Task", async () => {
    const d = new Decider();
    expect(await d.decide(SMALL, [])).toMatchObject({ kind: "hatch" });
    expect(await d.decide("   ", [duck("a")])).toMatchObject({ kind: "wait" });
  });

  it("a Duck past half full is penalised heavily, one under half barely", async () => {
    const d = new Decider({ similarity: fixed({ "a work": 0.6, "b work": 0.6 }) });
    const ranked = await d.rank(LARGE, [duck("a", { contextPercent: 85 }), duck("b", { contextPercent: 30 })]);
    expect(ranked[0]!.duckId).toBe("b");
    const a = ranked.find((r) => r.duckId === "a")!;
    const b = ranked.find((r) => r.duckId === "b")!;
    expect(b.contextPenalty).toBeLessThan(0.1);
    expect(a.contextPenalty).toBeGreaterThan(0.4);
    // The same Duck goes from a clear yes to hatching a new one.
    expect((await d.decide(LARGE, [duck("b", { contextPercent: 30 })])).kind).toBe("duck");
    expect((await d.decide(LARGE, [duck("a", { contextPercent: 95 })])).kind).toBe("hatch");
  });

  it("A Closed Duck is as eligible as an open one", async () => {
    const d = new Decider({ similarity: fixed({ "a work": 0.8, "b work": 0.8 }) });
    const [on, off] = await Promise.all([d.rank(SMALL, [duck("a")]), d.rank(SMALL, [duck("b", { open: false })])]);
    expect(off[0]!.score).toBe(on[0]!.score);
    expect(await d.decide(SMALL, [duck("b", { open: false })])).toMatchObject({ kind: "duck", duckId: "b" });
  });

  it("files the Duck touched add to a modest text match", async () => {
    const d = new Decider({ similarity: fixed({ "a work": 0.3, "b work": 0.3 }) });
    const files = ["/app/Sources/IconBadge.swift", "/app/Sources/Toolbar.swift"];
    const ranked = await d.rank("fix the icon badge toolbar", [duck("a", { touched: files }), duck("b")]);
    expect(ranked[0]).toMatchObject({ duckId: "a" });
    expect(ranked[0]!.overlap).toBeGreaterThan(0);
    expect(ranked[0]!.reason).toMatch(/^knows /);
    expect(ranked[1]!.overlap).toBe(0);
  });
});

describe("decider model", () => {
  const unsure = { "a work": 0.35 };

  it("an unsure score asks the model, which may pick a Duck, hatch or wait", async () => {
    const pick = fakeModel({ kind: "duck", duckId: "a" });
    const d = new Decider({ similarity: fixed(unsure), model: pick.port });
    expect(await d.decide(SMALL, [duck("a")])).toMatchObject({ kind: "duck", duckId: "a" });
    expect(pick.asked).toEqual([{ ids: ["a"] }]);

    const hatch = new Decider({ similarity: fixed(unsure), model: fakeModel({ kind: "hatch" }).port });
    expect(await hatch.decide(SMALL, [duck("a")])).toMatchObject({ kind: "hatch", reason: "not sure who fits" });
    const wait = new Decider({ similarity: fixed(unsure), model: fakeModel({ kind: "wait" }).port });
    expect((await wait.decide(SMALL, [duck("a")])).kind).toBe("wait");
  });

  it("never asks the model for a clear yes or a clear no", async () => {
    const m = fakeModel({ kind: "hatch" });
    const d = new Decider({ similarity: fixed({ "a work": 0.9, "b work": 0.01 }), model: m.port });
    await d.decide(SMALL, [duck("a")]);
    await d.decide(SMALL, [duck("b")]);
    expect(m.asked).toEqual([]);
  });

  it("when the model is unsure, errors, names a Duck it was not shown, or is absent, it hatches", async () => {
    const ports = [
      fakeModel(null).port,
      fakeModel(new Error("down")).port,
      fakeModel({ kind: "duck", duckId: "zz" }).port,
    ];
    for (const port of ports) {
      const d = new Decider({ similarity: fixed(unsure), model: port });
      expect((await d.decide(SMALL, [duck("a")])).kind).toBe("hatch");
    }
    expect((await new Decider({ similarity: fixed(unsure) }).decide(SMALL, [duck("a")])).kind).toBe("hatch");
  });
});

describe("local similarity", () => {
  it("scores related text above unrelated text", async () => {
    const [rel, unrel] = await new LocalSimilarity().similarities("fix the icon badge colour", [
      "icon badge looks wrong on the toolbar",
      "retry failed stripe webhook events",
    ]);
    expect(rel).toBeGreaterThan(0.2);
    expect(unrel).toBe(0);
  });
});

describe("Haiku adapter contract", () => {
  const input = {
    task: "fix the icon",
    ducks: [
      { duckId: "d1", name: "Pixel", summary: "Did: icon work" },
      { duckId: "d2", name: "Pip", summary: "" },
    ],
  };

  it("reads hatch and wait; anything else is not an answer", () => {
    expect(parseModelChoice('{"choice":"hatch"}', input)).toEqual({ kind: "hatch" });
    expect(parseModelChoice('{"choice":"wait"}', input)).toEqual({ kind: "wait" });
    expect(parseModelChoice('{"choice":1}', input)).toEqual({ kind: "duck", duckId: "d1" });
    expect(parseModelChoice('{"choice":"3"}', input)).toBeNull();
    expect(parseModelChoice('{"choice":"d1"}', input)).toBeNull();
    expect(parseModelChoice("no idea", input)).toBeNull();
    expect(parseModelChoice("{bad json}", input)).toBeNull();
  });
});

describe("pickRole", () => {
  const roles = [
    { name: "Reviewer", description: "Reads the change" },
    { name: "Tester", description: "Runs the tests" },
  ];
  const with_ = (answer: string | null) =>
    new Decider({ model: { choose: async () => null, chooseRole: async () => answer } });

  it("returns only an existing role, matched without case, from JSON or a bare name", async () => {
    expect(await with_('{"role":"tester"}').pickRole("run the suite", roles)).toBe("Tester");
    expect(await with_("Reviewer").pickRole("look at this", roles)).toBe("Reviewer");
    expect(await with_('{"role":"Poet"}').pickRole("write verse", roles)).toBeNull();
    expect(await with_('{"role":"none"}').pickRole("x y z", roles)).toBeNull();
    expect(await with_(null).pickRole("x y z", roles)).toBeNull();
  });
});

describe("the decider reads the Board (spec 30)", () => {
  const FILES = [
    "macos/Room/RoomView.swift",
    "macos/Room/Badge.swift",
    "macos/Settings/General.swift",
    "src/native/decider.ts",
    "src/native/room-tasks.ts",
    "docs/specs/30-the-board.md",
  ];

  it("routes a Task naming a path a Duck declared to it, over a Duck with more similar words", async () => {
    const task = "the badge in macos/Room/ is the wrong colour";
    const d = new Decider({ similarity: fixed({ "near work": 0.7, "mine work": 0 }) });
    const ducks = [duck("near"), duck("mine", { paths: ["macos/Room/"], goal: "Room panel" })];
    const r = await d.decide(task, ducks, { files: FILES });
    expect(r).toMatchObject({ kind: "duck", duckId: "mine", reason: "works in macos/Room/" });
    expect(r.ranked[0]).toMatchObject({ duckId: "mine", pathOverlap: 1 });
    expect(r.ranked[1]).toMatchObject({ duckId: "near", pathOverlap: 0 });
    const before = await d.decide(task, [duck("near"), duck("mine")], { files: FILES });
    expect(before).toMatchObject({ duckId: "near" });
  });

  it("a Task with no path signal routes as before, and an empty Board changes nothing", async () => {
    const d = new Decider({ similarity: fixed({ "a work": 0.8, "b work": 0.05 }) });
    const plain = await d.decide("tweak the icon", [duck("a"), duck("b")]);
    const withBoard = await d.decide(
      "tweak the icon",
      [duck("a", { paths: [], goal: "" }), duck("b", { paths: ["x/"] })],
      { files: FILES },
    );
    expect(withBoard).toMatchObject({ kind: "duck", duckId: "a" });
    expect(withBoard.ranked.map((x) => [x.duckId, x.score])).toEqual(plain.ranked.map((x) => [x.duckId, x.score]));
  });

  it("a clear Task still routes to its Duck beside twelve lines of unrelated chatter", async () => {
    const d = new Decider();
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
    const plain = await d.decide("fix the toolbar icon tint", ducks);
    const noisy = await d.decide("fix the toolbar icon tint", ducks, { discussion: chatter });
    expect(plain).toMatchObject({ kind: "duck", duckId: "a" });
    expect(noisy).toMatchObject({ kind: "duck", duckId: "a" });
    expect(noisy.ranked[0]!.score).toBeCloseTo(plain.ranked[0]!.score, 5);
  });
});
