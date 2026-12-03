// #144: what a person may do in a Pond comes from `canOf` (the shared `decide`), never from a view comparing a role. A
// comparison that only picks words to draw is listed here with its reason; a new one fails until it is classified.

import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { canOf, isFixedRow } from "../src/pond/can.js";
import { DEFAULT_POLICY } from "../../src/shared/pond-policy.js";

const views = new URL("../src/views/", import.meta.url);

/** "file: trimmed line" to why it is display, not a decision. */
const allowed: Record<string, string> = {
  'People.tsx: const owner = people?.members.find((m) => m.role === "owner");':
    "finds the Owner's name to draw in the lines (Ask <Owner>)",
};

const banned = [/\brole\s*[!=]==?\s*"/, /\.role\s*[!=]==?/];

describe("views compare no role", () => {
  it("every role comparison in webapp/src/views is on the allowlist", () => {
    const hits: string[] = [];
    const used = new Set<string>();
    const files = readdirSync(views).filter((f) => f.endsWith(".tsx") || f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(5);
    for (const f of files) {
      for (const [i, line] of readFileSync(new URL(f, views), "utf8").split("\n").entries()) {
        const code = line.split("//")[0]!;
        if (!banned.some((b) => b.test(code))) continue;
        const key = `${f}: ${code.trim()}`;
        if (allowed[key]) used.add(key);
        else hits.push(`${f}:${i + 1} ${code.trim()}`);
      }
    }
    expect(hits, "ask `canOf(...)` (or add an action to pond-policy `decide`), or list it in `allowed`").toEqual([]);
    expect([...used].sort()).toEqual(Object.keys(allowed).sort());
  });
});

describe("what the views drew from a role now comes from decide", () => {
  it("queued messages: the Owner changes any, a Member their own, a Viewer none", () => {
    const owner = canOf("owner", "O", DEFAULT_POLICY, "M");
    const member = canOf("member", "M", DEFAULT_POLICY, "M");
    const viewer = canOf("viewer", "V", DEFAULT_POLICY, "M");
    expect([owner.changeQueued(false), owner.changeQueued(true)]).toEqual([true, true]);
    expect(member.changeQueued(true)).toBe(true);
    expect(member.changeQueued(false)).toBe("Only the sender or the Owner can change a queued message.");
    expect(viewer.changeQueued(true)).toBe("viewers only watch");
  });

  it("the Owner's row in People is fixed; Members and Viewers are not", () => {
    expect(isFixedRow("owner", "O", DEFAULT_POLICY)).toBe(true);
    expect(isFixedRow("member", "M", DEFAULT_POLICY)).toBe(false);
    expect(isFixedRow("viewer", "V", DEFAULT_POLICY)).toBe(false);
  });
});
