import { describe, expect, it } from "vitest";

import {
  buildSnapshotStages,
  newSnapshotContext,
  runStages,
  validateStages,
  type Stage,
  type StageHost,
} from "./snapshot-stages.js";

const noop = (): void => undefined;

describe("validateStages", () => {
  it("accepts needs that name earlier stages", () => {
    const stages: Stage[] = [
      { name: "a", run: noop },
      { name: "b", needs: ["a"], run: noop },
      { name: "c", needs: ["a", "b"], run: noop },
    ];
    expect(() => validateStages(stages)).not.toThrow();
  });

  it("throws when two dependent stages are reordered", () => {
    const stages: Stage[] = [
      { name: "retire-temp", needs: ["alive"], run: noop },
      { name: "alive", run: noop },
    ];
    expect(() => validateStages(stages)).toThrow(/"retire-temp" needs "alive", which is not an earlier stage/);
  });

  it("throws on an unknown need and on a duplicate name", () => {
    expect(() => validateStages([{ name: "a", needs: ["ghost"], run: noop }])).toThrow(/"ghost"/);
    expect(() =>
      validateStages([
        { name: "a", run: noop },
        { name: "a", run: noop },
      ]),
    ).toThrow(/declared twice/);
  });
});

describe("runStages", () => {
  it("runs the stages in list order, awaiting each", async () => {
    const seen: string[] = [];
    const stages: Stage[] = [
      {
        name: "slow",
        run: async () => {
          await new Promise((resolve) => setTimeout(resolve, 5));
          seen.push("slow");
        },
      },
      { name: "fast", needs: ["slow"], run: () => void seen.push("fast") },
    ];
    await runStages(stages, newSnapshotContext());
    expect(seen).toEqual(["slow", "fast"]);
  });
});

describe("buildSnapshotStages", () => {
  const stages = buildSnapshotStages({} as StageHost);

  it("declares a valid pipeline", () => {
    expect(() => validateStages(stages)).not.toThrow();
  });

  it("keeps liveness before every stage that reads `alive`", () => {
    const names = stages.map((stage) => stage.name);
    expect(names.indexOf("alive")).toBeLessThan(names.indexOf("retire-temp"));
    expect(stages.find((stage) => stage.name === "retire-temp")?.needs).toContain("alive");
    expect(stages.find((stage) => stage.name === "hold-terminal-helpers")?.needs).toContain("alive");
  });

  it("refuses the real list once retire-temp is moved ahead of alive", () => {
    const swapped = [...stages];
    const a = swapped.findIndex((stage) => stage.name === "alive");
    const r = swapped.findIndex((stage) => stage.name === "retire-temp");
    [swapped[a], swapped[r]] = [swapped[r] as Stage, swapped[a] as Stage];
    expect(() => validateStages(swapped)).toThrow(/needs/);
  });
});
