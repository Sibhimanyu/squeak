/* eslint-disable @typescript-eslint/no-explicit-any -- Task items are built loosely in tests */
import { describe, expect, it } from "vitest";

import { buildTasksView, nowWords, type TasksViewDuckInput } from "./tasks-view.js";

const NOW = new Date(2026, 11, 6, 15, 0, 0).getTime();
const MIN = 60_000;

function task(over: Record<string, any>): any {
  return {
    id: "t",
    messageId: "m",
    text: "x",
    title: "A task",
    state: "working",
    discussion: [],
    createdAt: NOW - 20 * MIN,
    updatedAt: NOW - 5 * MIN,
    ...over,
  };
}

const card = (over: Record<string, any> = {}) => ({
  title: "A task",
  duck: { duckId: "d", name: "Kiwi", sessionId: "s-kiwi" },
  status: "working",
  stepCount: 0,
  files: [],
  startedAt: NOW - 12 * MIN,
  decisions: [],
  version: 1,
  settled: false,
  ...over,
});

const owner = (name: string, sessionId: string) => ({ name, sessionId });

const ducks: TasksViewDuckInput[] = [
  { sessionId: "s-pip", name: "Pip", status: "idle", activeAt: NOW - 120 * MIN },
  { sessionId: "s-kiwi", name: "Kiwi", status: "working", activeAt: NOW - MIN },
  { sessionId: "s-roti", name: "Roti", status: "awaiting_approval", activeAt: NOW - 4 * MIN },
];

describe("buildTasksView lanes", () => {
  const items = [
    task({
      id: "work",
      title: "Fix relay 429 retries",
      owner: owner("Kiwi", "s-kiwi"),
      milestones: ["a", "b", "c"],
      nextStep: "run tests",
      card: card({ title: "Fix relay 429 retries", stepCount: 4, currentStep: "Editing relay/retry.ts" }),
    }),
    task({
      id: "approve",
      title: "Publish the 2.49.1 Pages",
      state: "working",
      owner: owner("Roti", "s-roti"),
      card: card({
        status: "asking",
        duck: { duckId: "r", name: "Roti", sessionId: "s-roti" },
        moment: { kind: "approval", requestId: "r1", text: "push to gh-pages", answered: undefined },
      }),
    }),
    task({
      id: "ask",
      title: "Retry budget",
      owner: owner("Kiwi", "s-other"),
      card: card({
        status: "asking",
        moment: {
          kind: "question",
          requestId: "q1",
          text: "Which retry budget?",
          options: ["3 tries", "5 tries (recommended)"],
        },
      }),
    }),
    task({
      id: "blocked",
      title: "Stuck",
      state: "blocked",
      needsYou: { reason: "Failed three times", at: NOW - 2 * MIN },
    }),
    task({ id: "wait", title: "Tidy the Room hover", state: "waiting", createdAt: NOW - 2 * MIN }),
    task({ id: "proposed", state: "waiting", proposed: true }),
    task({ id: "dropped", state: "dropped" }),
    task({
      id: "doneNew",
      state: "done",
      title: "Stage fidelity pass",
      owner: owner("Bean", "s-bean"),
      updatedAt: NOW - 60 * MIN,
      card: card({
        status: "done",
        stepCount: 41,
        endedAt: NOW - 60 * MIN,
        moment: { kind: "result", pr: { number: 898, url: "u", state: "merged" } },
      }),
    }),
    task({
      id: "doneOld",
      state: "done",
      updatedAt: NOW - 120 * MIN,
      card: card({ status: "done", endedAt: NOW - 120 * MIN }),
    }),
    task({ id: "doneYesterday", state: "done", updatedAt: new Date(2026, 11, 5, 23, 0).getTime() }),
  ];
  const v = buildTasksView({ items, ducks, now: NOW });

  it("puts a Task in exactly one lane by the rule", () => {
    expect(v.lanes.needsYou.map((i) => i.taskId)).toEqual(["blocked", "approve", "ask"]);
    expect(v.lanes.working.map((i) => i.taskId)).toEqual(["work", "wait"]);
    expect(v.lanes.done.map((i) => i.taskId)).toEqual(["doneNew", "doneOld"]);
  });

  it("words the lines", () => {
    const byId = (id: string) =>
      [...v.lanes.needsYou, ...v.lanes.working, ...v.lanes.done].find((i) => i.taskId === id)!;
    expect(byId("work").line).toBe("3 of 4 steps · editing relay/retry.ts");
    expect(byId("work").steps).toEqual({ done: 3, total: 4 });
    expect(byId("wait").line).toBe("The router will give it to a free Duck.");
    expect(byId("wait").state).toBe("waiting");
    expect(byId("approve").line).toBe("Roti wants to push to gh-pages");
    expect(byId("blocked").line).toBe("Failed three times");
    expect(byId("doneNew").line).toBe("Done · PR #898 · 41 steps");
    expect(byId("doneNew").pr?.number).toBe(898);
  });

  it("carries the answer a needs-you Task takes inline", () => {
    const ask = v.lanes.needsYou.find((i) => i.taskId === "ask")!;
    expect(ask.title).toBe("Which retry budget?");
    expect(ask.ask).toEqual({
      taskId: "ask",
      requestId: "q1",
      kind: "question",
      options: [
        { key: "A", label: "3 tries" },
        { key: "B", label: "5 tries", recommended: true },
      ],
    });
    expect(ask.line).toBe("A · 3 tries   B · 5 tries (recommended)");
    expect(v.lanes.needsYou.find((i) => i.taskId === "approve")!.ask).toMatchObject({
      kind: "approval",
      requestId: "r1",
      options: [],
    });
    expect(v.lanes.needsYou.find((i) => i.taskId === "blocked")!.ask).toBeUndefined();
  });

  it("summarises", () => {
    expect(v.summary).toBe("3 need you · 2 working · 2 done today");
    expect(v.headline).toBe("3 need you");
  });

  it("orders the Ducks: needs you, working, idle", () => {
    expect(v.ducks.map((d) => [d.name, d.state])).toEqual([
      ["Roti", "needsYou"],
      ["Kiwi", "working"],
      ["Pip", "idle"],
    ]);
    const kiwi = v.ducks[1]!;
    expect(kiwi.taskTitle).toBe("Fix relay 429 retries");
    expect(kiwi.nowLine).toBe("now: editing relay/retry.ts");
    expect(kiwi.steps).toEqual({ done: 3, total: 4 });
    expect(kiwi.since).toBe(NOW - 12 * MIN);
    expect(v.ducks[0]!.nowLine).toBe("waiting for your OK");
    expect(v.ducks[2]!.since).toBe(NOW - 120 * MIN);
  });
});

describe("buildTasksView edges", () => {
  it("says so when nothing is going on and a Duck with a working chat but no Task still reads working", () => {
    const v = buildTasksView({
      items: [],
      ducks: [{ sessionId: "s", name: "Pip", status: "working", activeAt: NOW }],
      now: NOW,
    });
    expect(v.summary).toBe("Nothing yet");
    expect(v.headline).toBeUndefined();
    expect(v.ducks[0]).toMatchObject({ state: "working", since: NOW });
    expect(v.ducks[0]!.taskTitle).toBeUndefined();
  });

  it("uses singular words for one", () => {
    const v = buildTasksView({
      items: [task({ id: "b", state: "blocked", needsYou: { reason: "x", at: NOW } })],
      ducks: [],
      now: NOW,
    });
    expect(v.summary).toBe("1 needs you");
  });

  it("an answered question is not asked again", () => {
    const v = buildTasksView({
      items: [
        task({
          id: "a",
          state: "blocked",
          card: card({
            moment: { kind: "question", requestId: "q", text: "?", options: ["x"], answered: { kind: "answer" } },
          }),
        }),
      ],
      ducks: [],
      now: NOW,
    });
    expect(v.lanes.needsYou[0]!.ask).toBeUndefined();
  });

  it("nowWords lowercases a verb and keeps a name", () => {
    expect(nowWords("Running swift test")).toBe("now: running swift test");
    expect(nowWords("SQL migration")).toBe("now: SQL migration");
    expect(nowWords("  ")).toBeUndefined();
  });
});
