import { describe, expect, it } from "vitest";
import {
  chatStatusWire,
  classify,
  isBusyStatus,
  RECENT_MS,
  rollup,
  STALL_MS,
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
});

describe("classify: activity, busy, recent", () => {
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
  it("busy follows the native busy set", () => {
    expect(classify({ status: "idle" }, ctx).busy).toBe(false);
    expect(classify({ status: "awaiting_approval" }, ctx).busy).toBe(true);
    expect(classify({ status: "error" }, ctx).busy).toBe(false);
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
  it("working beats error, error beats idle", () => {
    expect(rollup([c({ status: "error" }), c({ status: "working" })]).activity).toBe("working");
    expect(rollup([c({ status: "error" }), c({ status: "idle" })]).activity).toBe("error");
  });
});

describe("transition", () => {
  const c = (input: ChatStatusInput) => classify(input, ctx);
  it("yields one notice on entering a needs-you reason", () => {
    expect(transition(c({ status: "working" }), c({ status: "awaiting_approval" }))).toEqual({ kind: "approval" });
    expect(transition(null, c({ status: "awaiting_plan" }))).toEqual({ kind: "plan" });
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
});

describe("stallOf: the one clock (01.10a)", () => {
  const stalled = (silentMs: number, toolOpen = false) =>
    stallOf({ lastEventAt: NOW - silentMs, toolOpen, nowMs: NOW });

  it("181 s of silence is stalled, 179 s is not", () => {
    expect(STALL_MS).toBe(180_000);
    expect(stalled(179_000)).toBe(false);
    expect(stalled(181_000)).toBe(true);
  });
});
