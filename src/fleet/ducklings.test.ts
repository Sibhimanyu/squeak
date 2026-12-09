import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { detectClaudeLoop, loopingSteer, loopingText } from "./looping.js";
import { classifyAttentions } from "./attention.js";
import { withHost } from "./host-fixtures.js";
import {
  attachDucklings,
  ducklingsRunning,
  helpersKeepWorking,
  onlyDucklingsWork,
  type TimelineEventLike,
} from "./ducklings.js";
import { applyHookEvents, mergeObservations } from "./merge.js";
import type { FleetDucklings, HookEvent, ObservedSession } from "./types.js";

const NOW = "2026-11-12T07:31:26.000Z";

function native(): ObservedSession {
  return {
    key: "squeak-native:n1",
    source: "squeak-native",
    agent: "claude",
    origin: "squeak",
    sourceId: "n1",
    agentSessionId: "a1",
    hostSessionId: null,
    cwd: "/w",
    repoName: "r",
    branch: "b",
    title: "t",
    state: "finished",
    detail: null,
    lastActivityAt: NOW,
    transcriptPath: null,
    contextPercent: null,
    retired: false,
    baseRef: null,
    costUsd: null,
    ...withHost({}),
  } as ObservedSession;
}

const running: FleetDucklings = {
  running: 1,
  items: [{ id: "toolu_1", kind: "agent", title: "scan", status: "running", startedAt: NOW }],
};

describe("ducklings on a Squeak chat", () => {
  const [base] = mergeObservations([native()]);

  it("keep a finished chat working while a subagent runs", () => {
    const held = attachDucklings(base!, running, Date.parse(NOW));
    expect(held.state).toBe("working");
    expect(held.ducklings?.running).toBe(1);
    expect(ducklingsRunning([held, base!])).toBe(1);
  });

  it("hold the finish: no finished_unreviewed while one runs, one when none does (a question still counts)", () => {
    const at = Date.parse(NOW);
    expect(classifyAttentions(attachDucklings(base!, running, at))).toEqual([]);
    expect(classifyAttentions(base!)).toEqual(["finished_unreviewed"]);
    const done: FleetDucklings = { running: 0, items: [{ ...running.items[0]!, status: "done" }] };
    const later = at + 10 * 60_000;
    expect(classifyAttentions(attachDucklings(base!, done, later))).toEqual(["finished_unreviewed"]);
    expect(classifyAttentions({ ...base!, ducklings: running, asks: "Open a PR?" })).toEqual(["asked_question"]);
  });

  it("one finish across several workers: working until the last report is taken in, then finished once", () => {
    const at = Date.parse(NOW);
    const w = (id: string, status: "running" | "done", extra = {}) => ({
      id,
      kind: "agent" as const,
      title: id,
      status,
      startedAt: NOW,
      ...extra,
    });
    const pushes = (items: FleetDucklings["items"], t: number) =>
      classifyAttentions(
        attachDucklings(base!, { running: items.filter((i) => i.status === "running").length, items }, t),
      );
    // worker 1 reported, worker 2 running: working
    expect(pushes([w("a", "done", { endedAt: NOW, reportedAt: NOW }), w("b", "running")], at)).toEqual([]);
    // worker 2 just ended, its report not yet taken in: still working (no finish between the last worker and the follow-up turn)
    expect(
      pushes([w("a", "done", { endedAt: NOW, reportedAt: NOW }), w("b", "done", { endedAt: NOW })], at + 5_000),
    ).toEqual([]);
    // follow-up turn ended with the report taken in: finished
    expect(
      pushes(
        [w("a", "done", { endedAt: NOW, reportedAt: NOW }), w("b", "done", { endedAt: NOW, reportedAt: NOW })],
        at + 20_000,
      ),
    ).toEqual(["finished_unreviewed"]);
  });

  it("an old shell does not hold a chat; a fresh one does; a subagent beats both", () => {
    const at = Date.parse(NOW);
    const shell = (startedAt: string): FleetDucklings => ({
      running: 1,
      items: [{ id: "sh", kind: "shell", title: "npm run dev", status: "running", startedAt }],
    });
    expect(helpersKeepWorking(shell(NOW), at + 30_000)).toBe(true);
    expect(helpersKeepWorking(shell(NOW), at + 61_000)).toBe(false);
    expect(attachDucklings(base!, shell(NOW), at + 61_000).state).toBe("finished");
    expect(classifyAttentions(attachDucklings(base!, shell(NOW), at + 61_000))).toEqual(["finished_unreviewed"]);
  });
});

describe("one finish for a fan-out of three workers", () => {
  const [base] = mergeObservations([native()]);
  const t0 = Date.parse(NOW);
  const at = (s: number) => new Date(t0 + s * 1000).toISOString();
  const item = (id: string, endS: number | null, reportS: number | null) => ({
    id,
    kind: "agent" as const,
    title: id,
    status: endS === null ? ("running" as const) : ("done" as const),
    startedAt: NOW,
    ...(endS === null ? {} : { endedAt: at(endS) }),
    ...(reportS === null ? {} : { reportedAt: at(reportS) }),
  });
  const stop: HookEvent = {
    agent: "claude",
    event: "Stop",
    sessionId: "a1",
    cwd: "/w",
    transcriptPath: null,
    message: null,
    toolName: null,
    receivedAt: at(9999),
  };

  it("finishes once, after the last worker report and the follow-up turn, hooks or not", () => {
    // seconds -> (worker end, worker report) per worker; the chat's own turn ends at every report
    const w = (s: number) => [
      item("a", 10, s >= 12 ? 12 : null),
      item("b", s >= 40 ? 40 : null, s >= 42 ? 42 : null),
      item("c", s >= 90 ? 90 : null, s >= 92 ? 92 : null),
    ];
    let finishes = 0;
    let prev = "working";
    for (let s = 0; s <= 400; s += 5) {
      const items = w(s).map((d, i) => (i === 0 ? d : d));
      const d: FleetDucklings = { running: items.filter((x) => x.status === "running").length, items };
      const [hooked] = applyHookEvents(
        [attachDucklings(base!, d, t0 + s * 1000)],
        new Map([["a1", { ...stop, receivedAt: at(s) }]]),
      );
      const state = hooked!.state;
      if (state === "finished" && prev !== "finished") {
        finishes += 1;
        expect(s).toBeGreaterThanOrEqual(92);
      }
      prev = state;
    }
    expect(finishes).toBe(1);
  });
});

describe("background-only marking", () => {
  it("flags a Squeak chat held working by its helpers, and no other state", () => {
    const [base] = mergeObservations([native()]);
    const held = attachDucklings(base!, running, Date.parse(NOW));
    expect(held).toMatchObject({ state: "working", backgroundOnly: true });
    const done: FleetDucklings = {
      running: 0,
      items: [{ ...running.items[0]!, status: "done", endedAt: NOW, reportedAt: NOW }],
    };
    expect(attachDucklings(base!, done, Date.parse(NOW) + 10 * 60_000).backgroundOnly).toBeUndefined();
  });
});

describe("only ducklings work in the open turn (a foreground duckling Claude waits on)", () => {
  const fixtures = "../../macos/Tests/SqueakMacCoreTests/Fixtures/native";
  const read = (name: string): { events: TimelineEventLike[] } =>
    JSON.parse(readFileSync(new URL(`${fixtures}/${name}`, import.meta.url), "utf8")) as {
      events: TimelineEventLike[];
    };

  it("the duckling's result, then Claude thinking, turns it off; an ended turn is never 'only'", () => {
    const { events } = read("duckling-only-foreground-timeline.json");
    const id = "toolu_0124EKrK6HG87M5KHHeu3A17";
    const agents = new Set([id]);
    const done = { type: "step.updated", turnId: "t317648", stepId: id, kind: "tool", status: "done" };
    const think = { type: "step.added", turnId: "t317648", stepId: "m:0", kind: "thinking", status: "running" };
    expect(onlyDucklingsWork([...events, done], agents)).toBe(false);
    expect(onlyDucklingsWork([...events, done, think], agents)).toBe(false);
    expect(onlyDucklingsWork([...events, { type: "turn.ended", turnId: "t317648" }], agents)).toBe(false);
  });

  it("marks a working chat backgroundOnly when the host says only a duckling works, with no push-worthy state change", () => {
    const [base] = mergeObservations([{ ...native(), state: "working" }]);
    const only: FleetDucklings = { ...running, onlyDucklings: true };
    expect(attachDucklings(base!, only, Date.parse(NOW))).toMatchObject({ state: "working", backgroundOnly: true });
    expect(attachDucklings(base!, running, Date.parse(NOW)).backgroundOnly).toBeUndefined();
    // Never on a chat that is not working (blocked on you stays blocked).
    const [blocked] = mergeObservations([{ ...native(), state: "awaiting_input" }]);
    expect(attachDucklings(blocked!, only, Date.parse(NOW)).backgroundOnly).toBeUndefined();
  });
});

let n = 0;
const at = () => `2026-11-12T10:00:${String(n++).padStart(2, "0")}.000Z`;
const prompt = (text = "fix the build") => ({
  type: "user",
  timestamp: at(),
  message: { role: "user", content: text },
});
const call = (id: string, command: string, extra: Record<string, unknown> = {}) => ({
  type: "assistant",
  timestamp: at(),
  ...extra,
  message: {
    role: "assistant",
    stop_reason: "tool_use",
    content: [{ type: "tool_use", id, name: "Bash", input: { command } }],
  },
});
const result = (id: string, isError: boolean, extra: Record<string, unknown> = {}) => ({
  type: "user",
  timestamp: at(),
  ...extra,
  message: {
    role: "user",
    content: [
      { type: "tool_result", tool_use_id: id, is_error: isError, content: isError ? "Exit code 1\nboom" : "ok" },
    ],
  },
});

describe("detectClaudeLoop", () => {
  it("flags the same failing Bash command three times in a row, whitespace aside", () => {
    const entries = [
      prompt(),
      call("a", "npm test"),
      result("a", true),
      call("b", "npm   test "),
      result("b", true),
      call("c", "npm test"),
      result("c", true),
    ];
    const found = detectClaudeLoop(entries);
    expect(found).toMatchObject({ count: 3, label: "Run npm test" });
    expect(loopingText(found!)).toBe("Repeating a failing step: Run npm test ×3");
    expect(loopingSteer(found!)).toContain("same error 3 times running Run npm test");
  });
});
