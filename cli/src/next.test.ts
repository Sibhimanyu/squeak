import { describe, expect, it } from "vitest";
import { parseArgs } from "./args.js";
import { everyStep, nextFor } from "./next.js";
import { TOPIC_NAMES } from "./playbooks.js";
import { COMMANDS } from "./run.js";
import type { InboxItem } from "./types.js";

const item = (why: string, event: Record<string, unknown> = {}) => ({ why, event }) as unknown as InboxItem;

describe("what an agent is told to do next", () => {
  it("follows the situation around what happened", () => {
    const bg = { background: true, setupPending: true };
    expect(nextFor("in_pond", { after: "board" }, bg)).toEqual({
      next: "squeak wait",
      more: ["squeak board", expect.stringContaining("squeak setup")],
    });
    expect(nextFor("in_pond", { after: "board", cd: "cd api && " }, { background: true })).toEqual({
      next: "cd api && squeak wait",
      more: ["cd api && squeak board"],
    });
    expect(nextFor("said_hello", { hasGoal: false })).toEqual({ next: 'squeak goal "<what you\'re doing>"' });
    expect(nextFor("claimed", {})).toEqual({ next: "squeak check <paths>" });
    expect(nextFor("claimed", {}, { overlap: true }).next).toContain("squeak guide overlap");
    expect(nextFor("task_taken", {}, { overlap: true }).next).toContain("squeak guide overlap");
    expect(nextFor("inbox_read", { items: [item("question", { question: 2 })] }).next).toBe(
      'squeak answer q2 "<their answer>"; more: squeak guide person',
    );
    expect(nextFor("inbox_read", { items: [] }).next).toBe("squeak inbox --wait 60");
    expect(nextFor("signed_in", { then: "squeak join acme/api" }).next).toBe("squeak join acme/api");
    expect(nextFor("setup_done", { undo: true }).next).toBe("squeak start");
  });

  it("only ever names commands that exist", () => {
    for (const step of everyStep()) {
      for (const line of [step.next, ...(step.more ?? [])]) {
        for (const m of line.matchAll(/(?:^|[\s;`])squeak ([^;`]*)/g)) {
          const a = parseArgs((m[1] ?? "").trim().split(/\s+/));
          const [name, topic] = a.pos;
          expect(Object.keys(COMMANDS), line).toContain(name);
          if (name === "guide" && topic) expect(TOPIC_NAMES, line).toContain(topic);
        }
        expect(line).toMatch(/squeak |^git |^ask your person/);
      }
    }
  });
});
