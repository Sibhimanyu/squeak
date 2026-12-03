import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  chatStatusWire,
  classify,
  isBusyStatus,
  isWaitingStatus,
  needsYouOrder,
  RECENT_MS,
  rollup,
  STALL_MS,
  STALL_TOOL_MS,
  stallOf,
  transition,
  type ChatStatusInput,
} from "./chat-status.js";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const ctx = { nowMs: NOW };
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const reasonOf = (input: ChatStatusInput) => classify(input, ctx).needsYou?.reason ?? null;

describe("classify: reasons", () => {
  it("reads awaiting_plan as plan", () => {
    expect(classify({ status: "awaiting_plan" }, ctx).needsYou?.reason).toBe("plan");
  });

  const table: Array<[string, ChatStatusInput, string | null]> = [
    ["awaiting_approval", { status: "awaiting_approval" }, "approval"],
    ["legacy needs_user_permission", { status: "needs_user_permission" }, "approval"],
    ["legacy needs_plan_response", { status: "needs_plan_response" }, "plan"],
    ["awaiting_answer", { status: "awaiting_answer" }, "question"],
    ["legacy needs_user_input", { status: "needs_user_input" }, "question"],
    ["fleet awaiting_input", { status: "awaiting_input" }, "question"],
    ["finished asking", { status: "finished", asks: "q?" }, "question"],
    ["finished quietly", { status: "finished" }, null],
    ["working", { status: "working" }, null],
    ["working and looping", { status: "working", looping: { n: 3 } }, "looping"],
    ["host working and looping", { status: "finished", hostState: "working", looping: {} }, "looping"],
    ["looping but idle", { status: "idle", looping: {} }, null],
    ["looping but retired", { status: "working", looping: {}, retired: true }, null],
    ["stalled", { status: "working", stalled: true }, "stalled"],
    ["unseen fresh error", { status: "error", updatedAt: ago(2 * 3600_000) }, "failed"],
    ["unseen error, no date", { status: "error" }, "failed"],
    ["error at the 24 h edge", { status: "error", updatedAt: ago(RECENT_MS) }, "failed"],
    ["error just past 24 h", { status: "error", updatedAt: ago(RECENT_MS + 1) }, null],
    ["seen error", { status: "error", errorSeenAt: ago(1000), updatedAt: ago(2000) }, null],
    ["retired error", { status: "error", retired: true }, null],
    ["approval beats looping", { status: "awaiting_approval", looping: {} }, "approval"],
    ["looping beats stalled", { status: "working", looping: {}, stalled: true }, "looping"],
    ["a stall needs the Duck's own turn open", { status: "error", stalled: true }, "failed"],
    ["finished with a silent Duck-level stall flag is not stalled", { status: "finished", stalled: true }, null],
    ["idle", { status: "idle" }, null],
    ["unknown string", { status: "whatever" }, null],
  ];
  it.each(table)("%s", (_name, input, reason) => {
    expect(reasonOf(input)).toBe(reason);
  });

  it("carries since from updatedAt", () => {
    const at = ago(1000);
    expect(classify({ status: "awaiting_plan", updatedAt: at }, ctx).needsYou).toEqual({ reason: "plan", since: at });
  });
});

describe("classify: activity, busy, recent", () => {
  it("draws the activity", () => {
    expect(classify({ status: "working" }, ctx).activity).toBe("working");
    expect(classify({ status: "stopping" }, ctx).activity).toBe("working");
    expect(classify({ status: "awaiting_plan" }, ctx).activity).toBe("needs_you");
    expect(classify({ status: "error" }, ctx).activity).toBe("error");
    expect(classify({ status: "error", errorSeenAt: ago(1) }, ctx).activity).toBe("idle");
    expect(classify({ status: "idle" }, ctx).activity).toBe("idle");
  });
  it("a finished turn with a Duckling running is not working: idle, turn closed, ducklingsRunning 1, still busy", () => {
    const c = classify({ status: "finished", ducklingsRunning: 1 }, ctx);
    expect(c.activity).toBe("idle");
    expect(c.turnOpen).toBe(false);
    expect(c.ducklingsRunning).toBe(1);
    expect(c.busy).toBe(true);
    expect(chatStatusWire(c)).toMatchObject({ working: false, turnOpen: false, ducklingsRunning: 1 });
  });
  it("an open turn reports turnOpen and working, with or without Ducklings", () => {
    expect(classify({ status: "working" }, ctx)).toMatchObject({
      turnOpen: true,
      activity: "working",
      ducklingsRunning: 0,
    });
    expect(classify({ status: "working", ducklingsRunning: 1 }, ctx)).toMatchObject({
      turnOpen: true,
      activity: "working",
    });
    expect(chatStatusWire(classify({ status: "idle" }, ctx))).not.toHaveProperty("ducklingsRunning");
  });
  it("a silent Duckling is its own stall, never the Duck's", () => {
    const stalledDuckling = { taskId: "t1", title: "Review", since: ago(200_000) };
    const c = classify({ status: "finished", ducklingsRunning: 1, stalledDuckling }, ctx);
    expect(c.needsYou).toBeUndefined();
    expect(c.activity).toBe("idle");
    expect(chatStatusWire(c).stalledDuckling).toEqual(stalledDuckling);
  });
  it("an open silent turn is the Duck's stall", () => {
    const c = classify({ status: "working", stalled: true, ducklingsRunning: 1 }, ctx);
    expect(c.needsYou?.reason).toBe("stalled");
    expect(c.stalledDuckling).toBeUndefined();
  });
  it("busy follows the native busy set", () => {
    expect(classify({ status: "idle" }, ctx).busy).toBe(false);
    expect(classify({ status: "awaiting_approval" }, ctx).busy).toBe(true);
    expect(classify({ status: "error" }, ctx).busy).toBe(false);
  });
  it("recent flips after exactly 24 h", () => {
    expect(classify({ status: "idle", updatedAt: ago(RECENT_MS) }, ctx).recent).toBe(true);
    expect(classify({ status: "idle", updatedAt: ago(RECENT_MS + 1) }, ctx).recent).toBe(false);
    expect(classify({ status: "idle" }, ctx).recent).toBe(true);
  });
});

describe("isBusyStatus", () => {
  it("is the native busy set, legacy names included", () => {
    for (const s of ["working", "stopping", "awaiting_approval", "awaiting_plan", "awaiting_answer", "cancelling"])
      expect(isBusyStatus(s), s).toBe(true);
    for (const s of ["idle", "error", "finished"]) expect(isBusyStatus(s), s).toBe(false);
  });
});

describe("rollup", () => {
  const c = (input: ChatStatusInput) => classify(input, ctx);
  it("is idle with nothing or only finished chats", () => {
    expect(rollup([])).toEqual({ activity: "idle", working: 0, needsYou: 0 });
    expect(rollup([c({ status: "finished" }), c({ status: "idle" })]).activity).toBe("idle");
  });
  it("counts only a chat with its own turn running as working (Ducklings alone do not)", () => {
    const r = rollup([
      c({ status: "working" }),
      c({ status: "finished", ducklingsRunning: 2 }),
      c({ status: "finished" }),
    ]);
    expect(r).toEqual({ activity: "working", working: 1, needsYou: 0 });
  });
  it("needs you wins over working and error", () => {
    const r = rollup([
      c({ status: "working" }),
      c({ status: "error" }),
      c({ status: "awaiting_approval" }),
      c({ status: "finished", asks: "q?" }),
    ]);
    expect(r).toEqual({ activity: "needs_you", working: 1, needsYou: 3 });
  });
  it("a failed-only set draws error but still counts needs you", () => {
    expect(rollup([c({ status: "error" }), c({ status: "finished" })])).toEqual({
      activity: "error",
      working: 0,
      needsYou: 1,
    });
  });
  it("working beats error, error beats idle", () => {
    expect(rollup([c({ status: "error" }), c({ status: "working" })]).activity).toBe("working");
    expect(rollup([c({ status: "error" }), c({ status: "idle" })]).activity).toBe("error");
  });
  it("a plan wait draws needs_you", () => {
    expect(rollup([c({ status: "awaiting_plan" })]).activity).toBe("needs_you");
  });
});

describe("transition", () => {
  const c = (input: ChatStatusInput) => classify(input, ctx);
  it("yields one notice on entering a needs-you reason", () => {
    expect(transition(c({ status: "working" }), c({ status: "awaiting_approval" }))).toEqual({ kind: "approval" });
    expect(transition(null, c({ status: "awaiting_plan" }))).toEqual({ kind: "plan" });
  });
  it("yields one notice when the reason changes with no calm state between", () => {
    expect(transition(c({ status: "awaiting_approval" }), c({ status: "awaiting_plan" }))).toEqual({ kind: "plan" });
    expect(transition(c({ status: "awaiting_approval" }), c({ status: "awaiting_answer" }))).toEqual({
      kind: "question",
    });
  });
  it("yields none for the same state twice, or when leaving needs-you", () => {
    const waiting = c({ status: "awaiting_approval" });
    expect(transition(waiting, c({ status: "awaiting_approval" }))).toBeNull();
    expect(transition(waiting, c({ status: "working" }))).toBeNull();
    expect(transition(c({ status: "working" }), c({ status: "working" }))).toBeNull();
  });
});

describe("transition honours notify settings", () => {
  const c = (input: ChatStatusInput) => classify(input, ctx);
  const working = c({ status: "working" });
  it("a disabled kind yields none, the others still do", () => {
    expect(transition(working, c({ status: "awaiting_answer" }), { question: false })).toBeNull();
    expect(transition(working, c({ status: "awaiting_plan" }), { question: false })).toBeNull();
    expect(transition(working, c({ status: "awaiting_approval" }), { question: false })).toEqual({ kind: "approval" });
    expect(transition(working, c({ status: "awaiting_approval" }), { approval: false })).toBeNull();
  });
  it("muted yields none for every kind; no settings means all on", () => {
    expect(transition(working, c({ status: "awaiting_approval" }), { muted: true })).toBeNull();
    expect(transition(working, c({ status: "awaiting_approval" }), {})).toEqual({ kind: "approval" });
  });
});

describe("isWaitingStatus", () => {
  const table: Array<[string, boolean]> = [
    ["awaiting_approval", true],
    ["awaiting_plan", true],
    ["awaiting_answer", true],
    ["needs_user_permission", true],
    ["needs_plan_response", true],
    ["needs_user_input", true],
    ["working", false],
    ["stopping", false],
    ["cancelling", false],
    ["idle", false],
    ["error", false],
    ["finished", false],
    ["nonsense", false],
  ];
  it.each(table)("%s -> %s", (status, expected) => {
    expect(isWaitingStatus(status)).toBe(expected);
  });
  it("waiting is a subset of busy", () => {
    for (const [status, waiting] of table) if (waiting) expect(isBusyStatus(status)).toBe(true);
  });
});

describe("one busy predicate", () => {
  it("no src/native module declares its own busy status set", () => {
    const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "native");
    const offenders = readdirSync(dir)
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .filter((f) => /\[\s*"working",\s*"stopping"/.test(readFileSync(join(dir, f), "utf8")));
    expect(offenders).toEqual([]);
  });
});

describe("stallOf: the one clock (01.10a)", () => {
  const stalled = (silentMs: number, toolOpen = false) =>
    stallOf({ lastEventAt: NOW - silentMs, toolOpen, nowMs: NOW });

  it("progress every 8 s for 4 min stays working", () => {
    for (let t = 0; t <= 240_000; t += 8_000) {
      const lastEventAt = t - (t % 8_000);
      expect(stallOf({ lastEventAt, toolOpen: false, nowMs: t + 7_999 })).toBe(false);
    }
  });

  it("181 s of silence is stalled, 179 s is not", () => {
    expect(STALL_MS).toBe(180_000);
    expect(stalled(179_000)).toBe(false);
    expect(stalled(181_000)).toBe(true);
  });

  it("an open tool call stays working until 10 min, stalled after", () => {
    expect(STALL_TOOL_MS).toBe(600_000);
    expect(stalled(181_000, true)).toBe(false);
    expect(stalled(599_000, true)).toBe(false);
    expect(stalled(601_000, true)).toBe(true);
  });

  it("no clock yet (0, null, undefined) is never stalled", () => {
    for (const lastEventAt of [0, null, undefined, Number.NaN])
      expect(stallOf({ lastEventAt, toolOpen: false, nowMs: NOW })).toBe(false);
  });

  it("feeds classify: stalled needs you", () => {
    expect(reasonOf({ status: "working", stalled: stalled(200_000) })).toBe("stalled");
  });
});

describe("urgency (13.7b)", () => {
  const c = (input: ChatStatusInput) => classify(input, ctx);
  const working = c({ status: "working" });
  it("Needs-you order puts now before whenever, then newest first", () => {
    const items = [
      { id: "old-now", urgency: "now" as const, since: ago(3000) },
      { id: "new-whenever", urgency: "whenever" as const, since: ago(1000) },
      { id: "new-now", since: ago(2000) },
      { id: "old-whenever", urgency: "whenever" as const, since: ago(5000) },
    ];
    const ordered = needsYouOrder(items, (i) => ({ urgency: i.urgency, since: i.since }));
    expect(ordered.map((i) => i.id)).toEqual(["new-now", "old-now", "new-whenever", "old-whenever"]);
    expect(items[0]?.id).toBe("old-now"); // input untouched
  });
  it("ties and missing dates stay stable", () => {
    const items = [{ id: "a" }, { id: "b" }];
    expect(needsYouOrder(items, () => ({})).map((i) => i.id)).toEqual(["a", "b"]);
  });
  it("classify carries the ask's urgency onto needsYou", () => {
    expect(c({ status: "awaiting_answer", askUrgency: "whenever" }).needsYou?.urgency).toBe("whenever");
    expect(c({ status: "awaiting_answer" }).needsYou?.urgency).toBeUndefined();
  });
  it("transition emits no notice for a whenever ask", () => {
    expect(transition(working, c({ status: "awaiting_answer", askUrgency: "whenever" }))).toBeNull();
    expect(transition(working, c({ status: "awaiting_answer", askUrgency: "now" }))).toEqual({ kind: "question" });
  });
  it("a whenever ask that becomes urgent notices once", () => {
    const quiet = c({ status: "awaiting_answer", askUrgency: "whenever" });
    expect(transition(quiet, c({ status: "awaiting_answer", askUrgency: "now" }))).toEqual({ kind: "question" });
    expect(
      transition(c({ status: "awaiting_answer" }), c({ status: "awaiting_answer", askUrgency: "now" })),
    ).toBeNull();
  });
});
