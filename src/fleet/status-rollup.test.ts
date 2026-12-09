import { describe, expect, it } from "vitest";
import { pondStatusOf } from "./pond-status.js";
import { rollupStatus } from "./status-rollup.js";
import { needsYouReason } from "./needs-you.js";
import { pondCounts } from "./pond-counts.js";

const s = (state: string, extra: Record<string, unknown> = {}) => ({ state, ...extra }) as never;

describe("rollupStatus", () => {
  it("needs you wins over working and error", () => {
    const r = rollupStatus([s("working"), s("error"), s("awaiting_approval"), s("finished", { asks: "q?" })]);
    expect(r.activity).toBe("needs_you");
    // Waiting, a question and an unseen failure all count by the one rule.
    expect(r.needsYou).toBe(3);
    expect(r.working).toBe(1);
  });
  it("counts an unseen failure as needing you but draws only the failed mark when nothing waits", () => {
    expect(rollupStatus([s("error"), s("finished")])).toEqual({ activity: "error", working: 0, needsYou: 1 });
  });
  it("working beats error, error beats idle", () => {
    expect(rollupStatus([s("error"), s("working")]).activity).toBe("working");
    expect(rollupStatus([s("error"), s("finished")]).activity).toBe("error");
  });
});

describe("pondStatusOf", () => {
  it("groups by pond id and skips chats without one", () => {
    const out = pondStatusOf(
      [s("working", { p: "a" }), s("finished", { p: "b" }), s("working", { p: null })],
      (x) => (x as unknown as { p: string | null }).p,
    );
    expect(Object.keys(out).sort()).toEqual(["a", "b"]);
    expect(out.a?.activity).toBe("working");
    expect(out.b?.activity).toBe("idle");
  });
});

const now = Date.parse("2026-11-26T12:00:00Z");

const ago = (ms: number) => new Date(now - ms).toISOString();

describe("needs-you", () => {
  it("names the waiting kinds", () => {
    expect(needsYouReason({ state: "awaiting_approval" }, now)).toBe("approval");
    expect(needsYouReason({ state: "awaiting_input" }, now)).toBe("question");
    expect(needsYouReason({ state: "finished", asks: "Open a PR?" }, now)).toBe("question");
  });

  it("counts a failure the person has not seen", () => {
    expect(needsYouReason({ state: "error", updatedAt: ago(60_000) }, now)).toBe("failed");
  });
});

describe("pond-counts", () => {
  it("counts open, working, needs you and closed, with the total", () => {
    const c = pondCounts([
      { open: true, working: true, needsYou: false },
      { open: true, working: false, needsYou: true },
      { open: true, working: false, needsYou: false },
      { open: false, working: false, needsYou: false },
      { open: false, working: true, needsYou: true },
    ]);
    // Needs you counts every duck the rule names, Closed ones too: a failure there still waits for you.
    expect(c).toEqual({ open: 3, working: 1, needsYou: 2, closed: 2, total: 5 });
  });
});
