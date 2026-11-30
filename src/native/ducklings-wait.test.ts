import { describe, expect, it } from "vitest";

import { helpersKeepWorking } from "../fleet/ducklings.js";
import { DucklingTracker, timerSeconds } from "./ducklings.js";
import type { MessageRow } from "./types.js";

let seq = 0;
const at = (s: number) => new Date(Date.parse("2026-11-30T09:00:00Z") + s * 1000).toISOString();
const launch = (id: string, command: string, s = 0): MessageRow => ({
  seq: ++seq,
  sessionId: "x",
  role: "agent",
  kind: "assistant",
  payload: {
    type: "assistant",
    message: {
      content: [
        { type: "tool_use", id, name: "Bash", input: { command, description: "Wait", run_in_background: true } },
      ],
    },
  },
  createdAt: at(s),
});

describe("timerSeconds: a command that only waits", () => {
  it("reads sleep, with the && / ; forms and bash -c wrapping", () => {
    expect(timerSeconds("sleep 600")).toBe(600);
    expect(timerSeconds("sleep 600 && echo done")).toBe(600);
    expect(timerSeconds("sleep 1200; true")).toBe(1200);
    expect(timerSeconds(`bash -c 'sleep 90 && echo "time is up"'`)).toBe(90);
    expect(timerSeconds(`/bin/zsh -lc "sleep 30"`)).toBe(30);
    expect(timerSeconds("sleep 10m")).toBe(600);
    expect(timerSeconds("sleep 1h")).toBe(3600);
    expect(timerSeconds("sleep 5 && sleep 5")).toBe(10);
  });

  it("is not a wait when the command does real work", () => {
    expect(timerSeconds("sleep 5 && npm test")).toBeUndefined();
    expect(timerSeconds("npm run dev")).toBeUndefined();
    expect(timerSeconds("sleep 60 | tee out.txt")).toBeUndefined();
    expect(timerSeconds("sleep 60 && curl -s https://x.test")).toBeUndefined();
    expect(timerSeconds("for i in 1 2 3; do sleep 10; done")).toBeUndefined();
    expect(timerSeconds("echo hello")).toBeUndefined();
    expect(timerSeconds("sleep")).toBeUndefined();
  });
});

describe("a wait is not a Duckling", () => {
  const now = Date.parse("2026-11-30T09:00:20Z");

  it("a timer-only background shell carries `wait.until` and does not count as running", () => {
    const t = new DucklingTracker();
    t.feed(launch("toolu_w", "sleep 600 && echo done"));
    const list = t.list(now);
    expect(list.running).toBe(0);
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ id: "toolu_w", kind: "shell", status: "running", wait: { until: at(600) } });
  });

  it("a shell that does real work still counts", () => {
    const t = new DucklingTracker();
    t.feed(launch("toolu_a", "sleep 5 && npm test"));
    t.feed(launch("toolu_b", "sleep 600", 1));
    const list = t.list(now);
    expect(list.running).toBe(1);
    expect(list.items.find((i) => i.id === "toolu_a")?.wait).toBeUndefined();
    expect(list.items.find((i) => i.id === "toolu_b")?.wait).toBeDefined();
  });

  it("a wait does not keep the chat working", () => {
    const t = new DucklingTracker();
    t.feed(launch("toolu_w", "sleep 600"));
    expect(helpersKeepWorking(t.list(now), now)).toBe(false);
  });

  it("the wait's CLI task id is known, so Cancel can stop it", () => {
    const t = new DucklingTracker();
    t.feed(launch("toolu_w", "sleep 600"));
    t.feed({
      seq: ++seq,
      sessionId: "x",
      role: "agent",
      kind: "system/task_started",
      payload: { task_id: "bw1", tool_use_id: "toolu_w" },
      createdAt: at(1),
    });
    expect(t.taskIdOf("toolu_w")).toBe("bw1");
    expect(t.taskIdOf("nope")).toBeUndefined();
  });
});
