import { describe, expect, it } from "vitest";

import { DucklingTracker } from "./ducklings.js";
import type { MessageRow } from "./types.js";

let seq = 0;
const at = (s: number) => new Date(Date.parse("2026-11-12T07:00:00Z") + s * 1000).toISOString();
const row = (role: MessageRow["role"], kind: string, payload: unknown, s: number): MessageRow => ({
  seq: ++seq,
  sessionId: "x",
  role,
  kind,
  payload,
  createdAt: at(s),
});
const now = Date.parse("2026-11-12T07:05:00Z");
const own = (parent: string, blocks: unknown[], s: number) =>
  row("agent", "assistant", { type: "assistant", parent_tool_use_id: parent, message: { content: blocks } }, s);
const tool = (id: string, name: string, input: Record<string, unknown>) => ({ type: "tool_use", id, name, input });

function started(): DucklingTracker {
  const t = new DucklingTracker();
  t.feed(
    row(
      "agent",
      "assistant",
      {
        type: "assistant",
        message: {
          content: [
            tool("toolu_A", "Agent", { description: "Compare dropdowns", prompt: "go", run_in_background: true }),
          ],
        },
      },
      0,
    ),
  );
  t.feed(
    row(
      "agent",
      "user",
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "toolu_A", content: "Async agent launched\nagentId: a1" }],
        },
        tool_use_result: { isAsync: true, agentId: "a1" },
      },
      1,
    ),
  );
  t.feed(row("agent", "system/task_started", { task_id: "a1", tool_use_id: "toolu_A" }, 2));
  return t;
}

describe("a running helper's live progress", () => {
  it("carries currentStep, stepCount and lastUpdateAt from the helper's own rows, updating in place", () => {
    const t = started();
    expect(t.list(now).items[0]).not.toHaveProperty("currentStep");
    t.feed(own("toolu_A", [tool("s1", "Read", { file_path: "/x/Select.tsx" })], 5));
    expect(t.list(now).items[0]).toMatchObject({ currentStep: "Read Select.tsx", stepCount: 1, lastUpdateAt: at(5) });
    t.feed(own("toolu_A", [tool("s2", "Grep", { pattern: "class" })], 9));
    // a block written again while streaming is the same step
    t.feed(own("toolu_A", [tool("s2", "Grep", { pattern: "class" })], 10));
    const items = t.list(now).items;
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ currentStep: "Search for “class”", stepCount: 2, lastUpdateAt: at(10) });
  });

  it("task_updated rows with a description are steps, in order; other patches are not steps", () => {
    const t = started();
    const upd = (patch: Record<string, unknown>, s: number) =>
      t.feed(row("agent", "system/task_updated", { task_id: "a1", patch }, s));
    upd({ description: "Comparing class dropdowns…" }, 6);
    expect(t.list(now).items[0]).toMatchObject({ currentStep: "Comparing class dropdowns…", stepCount: 1 });
    upd({ description: "Reading the test output…" }, 8);
    upd({ total_paused_ms: 0 }, 9);
    expect(t.list(now).items[0]).toMatchObject({
      currentStep: "Reading the test output…",
      stepCount: 2,
      lastUpdateAt: at(8),
    });
  });

  it("the same task_updated description again is not a new step, but keeps lastUpdateAt fresh", () => {
    const t = started();
    const upd = (d: string, s: number) =>
      t.feed(row("agent", "system/task_updated", { task_id: "a1", patch: { description: d } }, s));
    upd("Comparing class dropdowns…", 6);
    upd("Comparing class dropdowns…", 20);
    expect(t.list(now).items[0]).toMatchObject({ stepCount: 1, lastUpdateAt: at(20) });
    upd("Reading the test output…", 25);
    expect(t.list(now).items[0]).toMatchObject({ stepCount: 2, lastUpdateAt: at(25) });
  });

  it("leaves progress off a finished helper", () => {
    const t = started();
    t.feed(own("toolu_A", [tool("s1", "Read", { file_path: "/x/a.ts" })], 5));
    t.feed(
      row(
        "agent",
        "system/task_notification",
        { task_id: "a1", tool_use_id: "toolu_A", status: "completed", summary: "done" },
        7,
      ),
    );
    const item = t.list(now).items[0]!;
    expect(item.status).toBe("done");
    expect(item).not.toHaveProperty("currentStep");
    expect(item).not.toHaveProperty("stepCount");
    expect(item).not.toHaveProperty("lastUpdateAt");
  });
});
